'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tcpReach } = require('../server/lib/netcheck.js');
const { createApp } = require('../server/index.js');

test('tcpReach: open, refused, and an address nothing answers on', async () => {
  const srv = net.createServer((s) => s.end()); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const open = await tcpReach('127.0.0.1', srv.address().port); assert.equal(open.state, 'open'); assert.equal(open.ok, true);
    const closed = net.createServer(); await new Promise((r) => closed.listen(0, '127.0.0.1', r)); const freePort = closed.address().port; await new Promise((r) => closed.close(r));
    const refused = await tcpReach('127.0.0.1', freePort); assert.equal(refused.state, 'refused'); assert.equal(refused.ok, false);
    // TEST-NET-3 never answers: a real network times out, a sandbox with an egress proxy may refuse at once. Either way it is not "open", and it says why.
    const silent = await tcpReach('203.0.113.1', 81, { timeout: 700 });
    assert.equal(silent.ok, false); assert.ok(['timeout', 'unreachable', 'refused', 'error'].includes(silent.state), silent.state);
  } finally { srv.close(); }
});

let app; let port; let dir; let admin = ''; let viewer = '';
const call = (cookie, method, p, body) => new Promise((res) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', 'x-panel-request': '1', cookie } }, (r) => {
    let d = ''; r.on('data', (c) => (d += c));
    r.on('end', () => { if (r.headers['set-cookie']) cookie = r.headers['set-cookie'][0].split(';')[0]; let j; try { j = JSON.parse(d); } catch { j = d; } res({ status: r.statusCode, json: j, cookie }); });
  });
  req.end(body ? JSON.stringify(body) : undefined);
});
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nr-'));
  app = createApp({ dataDir: dir, enableLocal: true, secret: 'x' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); port = app.server.address().port;
  admin = (await call('', 'POST', '/api/setup', { setupToken: app.auth.setupToken, username: 'admin', password: 'Correct-Horse-Battery-9' })).cookie;
  app.auth.createUser('viewer', 'Another-Strong-Pass-7', 'viewer');
  viewer = (await call('', 'POST', '/api/login', { username: 'viewer', password: 'Another-Strong-Pass-7' })).cookie;
});
after(() => { app.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('network reach API: refuses for the panel host itself, validates ports, admin only', async () => {
  const local = await call(admin, 'POST', '/api/network/reach?server=local', { port: 80 });
  assert.equal(local.status, 400); assert.match(local.json.error, /runs on this server itself/);
  for (const ports of [[0], [70000], ['x'], [], Array.from({ length: 41 }, (_, i) => i + 1)]) assert.equal((await call(admin, 'POST', '/api/network/reach?server=local', { ports })).status, 400, JSON.stringify(ports).slice(0, 30));
  assert.equal((await call(viewer, 'POST', '/api/network/reach?server=local', { port: 80 })).status, 403);
});
