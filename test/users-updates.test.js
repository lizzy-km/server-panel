'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index.js');
const pkg = require('../server/lib/pkg.js');

let app; let port; let dir; let admin = ''; let viewer = ''; let ids = {};
const call = (cookie, method, p, body) => new Promise((res) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', 'x-panel-request': '1', cookie } }, (r) => {
    let d = ''; r.on('data', (c) => (d += c));
    r.on('end', () => { if (r.headers['set-cookie']) cookie = r.headers['set-cookie'][0].split(';')[0]; let j; try { j = JSON.parse(d); } catch { j = d; } res({ status: r.statusCode, json: j, cookie }); });
  });
  req.end(body ? JSON.stringify(body) : undefined);
});

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ur-'));
  app = createApp({ dataDir: dir, enableLocal: true, secret: 'x' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;
  admin = (await call('', 'POST', '/api/setup', { setupToken: app.auth.setupToken, username: 'admin', password: 'Correct-Horse-Battery-9' })).cookie;
  app.auth.createUser('viewer', 'Another-Strong-Pass-7', 'viewer');
  viewer = (await call('', 'POST', '/api/login', { username: 'viewer', password: 'Another-Strong-Pass-7' })).cookie;
  const list = (await call(admin, 'GET', '/api/users')).json.users; ids = Object.fromEntries(list.map((u) => [u.username, u.id]));
});
after(() => { app.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('users: last sign-in and open sessions are reported', async () => {
  const list = (await call(admin, 'GET', '/api/users')).json.users;
  const v = list.find((u) => u.username === 'viewer');
  assert.ok(v.lastLogin && Date.now() - Date.parse(v.lastLogin) < 60000, 'viewer signed in just now');
  assert.equal(v.sessions, 1);
  assert.ok(!JSON.stringify(list).includes('hash'), 'no password material in the list');
});

test('users: change a role; never your own, never the last admin, viewers cannot', async () => {
  assert.equal((await call(admin, 'POST', '/api/users/role', { id: ids.viewer, role: 'admin' })).json.user.role, 'admin');
  // the new admin can now do admin things at once (the role is read per request)
  assert.equal((await call(viewer, 'GET', '/api/users')).status, 200);
  assert.equal((await call(admin, 'POST', '/api/users/role', { id: ids.viewer, role: 'viewer' })).json.user.role, 'viewer');
  assert.equal((await call(viewer, 'GET', '/api/users')).status, 403);
  const self = await call(admin, 'POST', '/api/users/role', { id: ids.admin, role: 'viewer' });
  assert.equal(self.status, 400); assert.match(self.json.error, /own role/);
  assert.equal((await call(admin, 'POST', '/api/users/role', { id: ids.viewer, role: 'root' })).status, 400);
  assert.equal((await call(admin, 'POST', '/api/users/role', { id: 'nope', role: 'viewer' })).status, 404);
  // last-admin rule at the model level (the route blocks self-change first)
  assert.throws(() => app.auth.setRole(ids.admin, 'viewer'), /last admin/);
  assert.equal((await call(viewer, 'POST', '/api/users/role', { id: ids.admin, role: 'viewer' })).status, 403);
  let audit = [];
  for (let i = 0; i < 20; i++) { audit = (await call(admin, 'GET', '/api/audit?limit=50')).json.entries; if (audit.some((e) => e.action === 'user_role')) break; await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(audit.some((e) => e.action === 'user_role' && /viewer -> admin/.test(e.detail)));
});

test('users: signing someone out everywhere ends their sessions', async () => {
  assert.equal((await call(viewer, 'GET', '/api/session')).json.user.username, 'viewer');
  assert.equal((await call(admin, 'POST', '/api/users/signout', { id: ids.viewer })).status, 200);
  assert.equal((await call(viewer, 'GET', '/api/session')).json.user, null, 'their cookie no longer works');
  assert.equal((await call(admin, 'POST', '/api/users/signout', { id: ids.admin })).status, 400, 'not your own session');
  assert.equal((await call(admin, 'GET', '/api/users')).json.users.find((u) => u.username === 'viewer').sessions, 0);
  let seen = false;
  for (let i = 0; i < 20 && !seen; i++) { seen = (await call(admin, 'GET', '/api/audit?limit=50')).json.entries.some((e) => e.action === 'user_signout'); if (!seen) await new Promise((r) => setTimeout(r, 100)); } // the audit log is written a moment after the response
  assert.ok(seen);
});

test('updates: services that need a restart and the dnf history are read from dnf output', () => {
  assert.deepEqual(pkg.parseRestartServices('nginx.service\nphp-fpm.service\n  1234 : /usr/sbin/crond\nnginx.service\nCore libraries or services have been updated:\n'), ['nginx.service', 'php-fpm.service']);
  assert.deepEqual(pkg.parseRestartServices(''), []);
  const h = pkg.parseHistory(`ID     | Command line                     | Date and time    | Action(s)      | Altered
-------------------------------------------------------------------------------
    12 | upgrade -y                       | 2026-12-01 05:00 | Upgrade        |    9
    11 | install nginx                    | 2026-11-20 10:12 | Install        |    3 EE
     1 |                                  | 2026-11-01 08:00 | Install        |  211
`);
  assert.deepEqual(h.map((x) => [x.id, x.command, x.altered]), [[12, 'upgrade -y', 9], [11, 'install nginx', 3], [1, '', 211]]);
  assert.equal(h[0].when, '2026-12-01 05:00');
});

test('updates: the upgrade script is built only from checked names, and runs through a live job', async () => {
  const host = { useSudo: true };
  const s = pkg.upgradeScript(host, { packages: ['curl', 'openssl-libs'] });
  assert.match(s, /priv dnf -y upgrade curl openssl-libs 2>&1/); assert.match(s, /@@STATE ok/);
  assert.match(pkg.upgradeScript(host, { securityOnly: true }), /priv dnf -y upgrade --security 2>&1/);
  for (const bad of [['a;b'], ['$(id)'], ['-y'], [' x'], ['x'.repeat(200)], 'curl', Array.from({ length: 201 }, (_, i) => `p${i}`)]) assert.throws(() => pkg.upgradeScript(host, { packages: bad }), /Invalid package list/, JSON.stringify(bad).slice(0, 40));
  // through the API: bad input is a 400, a viewer is refused
  assert.equal((await call(admin, 'POST', '/api/packages/upgrade', { packages: ['a;b'] })).status, 400);
  assert.equal((await call(viewer, 'POST', '/api/packages/upgrade', { packages: ['curl'] })).status, 401 || 403);
});
