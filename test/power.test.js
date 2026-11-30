'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { canTarget, makeStack } = require('./helpers');
const power = require('../server/lib/power');

const skip = !canTarget();
let st;
before(async () => { if (!skip) st = await makeStack(); });
after(() => { if (!skip) st.stop(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('the panel computer itself is never rebooted from the panel', async () => {
  await assert.rejects(() => power.reboot({ kind: 'local' }), /would stop the panel/);
});

test('reboot needs the server name typed, then starts a delayed reboot on the server', { skip }, async () => {
  const log = path.join(st.target.state, 'reboot.log');
  const name = st.app.servers.entry(st.serverId).host.name;
  for (const confirm of [undefined, '', 'wrong-name']) {
    const r = await st.call('POST', '/api/server/reboot', { confirm });
    assert.equal(r.status, 400, String(confirm)); assert.match(r.json.error, /Type the server name/);
  }
  assert.ok(!fs.existsSync(log), 'nothing happened yet');
  const r = await st.call('POST', '/api/server/reboot', { confirm: name });
  assert.equal(r.status, 200, r.raw); assert.equal(r.json.in, 3);
  assert.ok(!fs.existsSync(log), 'delayed: the answer comes back before the reboot starts');
  for (let i = 0; i < 20 && !fs.existsSync(log); i++) await sleep(500);
  assert.match(fs.readFileSync(log, 'utf8'), /^reboot \d+/, 'systemctl reboot ran');
  // the audit log records who did it
  assert.match(fs.readFileSync(path.join(st.dataDir, 'audit.log'), 'utf8'), /"action":"server_reboot"/);
  // and the panel reconnects afterwards
  await sleep(1500);
  assert.equal((await st.call('GET', '/api/system')).status, 200);
});

test('viewers cannot reboot', { skip }, async () => {
  await st.call('POST', '/api/users', { username: 'viewerx', password: 'viewerpassword1', role: 'viewer' });
  const login = await fetch(`${st.base}/api/login`, { method: 'POST', headers: { 'X-Panel-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'viewerx', password: 'viewerpassword1' }) });
  const r = await fetch(`${st.base}/api/server/reboot?server=${st.serverId}`, { method: 'POST', headers: { 'X-Panel-Request': '1', 'Content-Type': 'application/json', Cookie: login.headers.get('set-cookie').split(';')[0] }, body: '{"confirm":"x"}' });
  assert.equal(r.status, 403);
});
