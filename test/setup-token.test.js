'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index.js');
const { loadConfig } = require('../server/config');

const call = (port, method, p, body) => new Promise((res) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', 'x-panel-request': '1' } }, (r) => {
    let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => { let j; try { j = JSON.parse(d); } catch { j = d; } res({ status: r.statusCode, json: j }); });
  });
  req.end(body ? JSON.stringify(body) : undefined);
});
const start = async (over) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-'));
  const app = createApp({ dataDir: dir, enableLocal: true, secret: 'x', ...over });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  return { app, dir, port: app.server.address().port, stop: () => { app.server.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
};

test('PANEL_SETUP_TOKEN: only a well-formed token is accepted as the setting', () => {
  assert.equal(loadConfig({ PANEL_SETUP_TOKEN: 'my-own-token-123' }).setupToken, 'my-own-token-123');
  for (const bad of ['short', 'has space in it 12345', 'quote"quote12345', 'x'.repeat(200)]) { const c = loadConfig({ PANEL_SETUP_TOKEN: bad }); assert.equal(c.setupToken, ''); assert.equal(c.setupTokenInvalid, true, bad); }
  assert.equal(loadConfig({}).setupTokenInvalid, false);
});

test('a token chosen with PANEL_SETUP_TOKEN works, and the setup screen is told where the token comes from', async () => {
  const s = await start({ setupToken: 'my-own-token-123' });
  try {
    s.app.auth.ensureSetupToken();
    const sess = (await call(s.port, 'GET', '/api/session')).json;
    assert.equal(sess.setupRequired, true); assert.deepEqual(sess.setupHelp, { how: 'env' });
    assert.ok(!JSON.stringify(sess).includes('my-own-token'), 'the token itself is never sent');
    const wrong = await call(s.port, 'POST', '/api/setup', { setupToken: 'nope', username: 'admin', password: 'Correct-Horse-Battery-9' });
    assert.equal(wrong.status, 403);
    const ok = await call(s.port, 'POST', '/api/setup', { setupToken: 'my-own-token-123', username: 'admin', password: 'Correct-Horse-Battery-9' });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const after = (await call(s.port, 'GET', '/api/session')).json;
    assert.equal(after.setupRequired, false); assert.equal(after.setupHelp, undefined, 'no hints once setup is over');
  } finally { s.stop(); }
});

test('without a chosen token the setup screen is told how the panel runs (terminal, service or container)', async () => {
  const s = await start({});
  try {
    const sess = (await call(s.port, 'GET', '/api/session')).json;
    assert.ok(['terminal', 'systemd', 'docker'].includes(sess.setupHelp.how), JSON.stringify(sess.setupHelp));
    if (sess.setupHelp.how === 'systemd') assert.match(sess.setupHelp.unit, /^[A-Za-z0-9@._-]+$/);
  } finally { s.stop(); }
});
