'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index.js');

let app; let port; let dir; let admin = ''; let viewer = '';

const call = (cookie, method, p, body) => new Promise((res) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', 'x-panel-request': '1', cookie } }, (r) => {
    let d = ''; r.on('data', (c) => (d += c));
    r.on('end', () => { if (r.headers['set-cookie']) cookie = r.headers['set-cookie'][0].split(';')[0]; let j; try { j = JSON.parse(d); } catch { j = d; } res({ status: r.statusCode, json: j, cookie }); });
  });
  req.end(body ? JSON.stringify(body) : undefined);
});

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-'));
  app = createApp({ dataDir: dir, enableLocal: true, secret: 'x' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;
  admin = (await call('', 'POST', '/api/setup', { setupToken: app.auth.setupToken, username: 'admin', password: 'Correct-Horse-Battery-9' })).cookie;
  app.auth.createUser('viewer', 'Another-Strong-Pass-7', 'viewer');
  viewer = (await call('', 'POST', '/api/login', { username: 'viewer', password: 'Another-Strong-Pass-7' })).cookie;
});
after(() => { app.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('file pins: start empty, store what is sent (cleaned) and give it back', async () => {
  assert.deepEqual((await call(admin, 'GET', '/api/files/pins?server=local')).json, { groups: [] });
  const put = await call(admin, 'PUT', '/api/files/pins?server=local', { groups: [{ name: ' Sites ', items: [{ path: '/var/www/shop/', type: 'dir', label: ' Shop ' }, { path: '/etc/nginx/nginx.conf', type: 'file' }] }, { name: 'Empty' }] });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  const want = [{ name: 'Sites', items: [{ path: '/var/www/shop', type: 'dir', label: 'Shop' }, { path: '/etc/nginx/nginx.conf', type: 'file', label: '' }] }, { name: 'Empty', items: [] }];
  assert.deepEqual(put.json.groups, want);
  assert.deepEqual((await call(admin, 'GET', '/api/files/pins?server=local')).json.groups, want);
  // it is on disk (panel.json), under the server it belongs to, so it survives a restart and follows the user to any browser
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'panel.json'), 'utf8'));
  assert.deepEqual(saved.filePins.local.groups, want);
});

test('file pins: bad input is refused with a message and changes nothing', async () => {
  const before = (await call(admin, 'GET', '/api/files/pins?server=local')).json.groups;
  for (const groups of ['nope', [{ name: '' }], [{ name: 'A', items: [{ path: 'relative' }] }], [{ name: 'A', items: [{ path: '/a/../etc' }] }], [{ name: 'A' }, { name: 'a' }], [{ name: 'A', items: [{ path: '/a' }, { path: '/a' }] }]]) {
    const r = await call(admin, 'PUT', '/api/files/pins?server=local', { groups });
    assert.equal(r.status, 400, JSON.stringify(groups));
    assert.ok(typeof r.json.error === 'string' && r.json.error.length > 5);
  }
  assert.deepEqual((await call(admin, 'GET', '/api/files/pins?server=local')).json.groups, before);
});

test('file pins: only admins can read or change them; an unknown server is refused', async () => {
  assert.equal((await call(viewer, 'GET', '/api/files/pins?server=local')).status, 403);
  assert.equal((await call(viewer, 'PUT', '/api/files/pins?server=local', { groups: [] })).status, 403);
  assert.equal((await call('', 'GET', '/api/files/pins?server=local')).status, 401);
  const unknown = await call(admin, 'GET', '/api/files/pins?server=nope');
  assert.ok(unknown.status === 404 || unknown.status === 400, `unknown server -> ${unknown.status}`);
});

test('file pins: each server has its own pins, and they are deleted with the server', async () => {
  // a second server (a stand-in record and connection: the pins code only needs its id)
  app.store.data.servers.push({ id: 'sv2', name: 'second', host: 'example.com', port: 22, username: 'ec2-user', fileRoot: '/', hostKey: 'SHA256:x', keyType: 'ssh-ed25519', keyFingerprint: 'SHA256:y', keyEnc: 'x', useSudo: true });
  app.servers.entries.set('sv2', { id: 'sv2', host: { name: 'second', close() {} }, fileRoot: '/', sampler: { stop() {} } });
  assert.deepEqual((await call(admin, 'GET', '/api/files/pins?server=sv2')).json.groups, [], 'a new server starts with nothing pinned');
  assert.equal((await call(admin, 'PUT', '/api/files/pins?server=sv2', { groups: [{ name: 'Pinned', items: [{ path: '/srv/apps', type: 'dir' }] }] })).status, 200);
  const local = (await call(admin, 'GET', '/api/files/pins?server=local')).json.groups;
  assert.ok(!JSON.stringify(local).includes('/srv/apps'), 'the other server is untouched');
  assert.ok(JSON.stringify(local).includes('/var/www/shop'), 'and keeps its own');
  assert.equal((await call(admin, 'DELETE', '/api/servers?id=sv2')).status, 200);
  assert.equal(app.store.data.filePins.sv2, undefined, 'removing the server removes its pins');
  assert.ok(app.store.data.filePins.local, 'but not anyone else\'s');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'panel.json'), 'utf8'));
  assert.ok(!('sv2' in saved.filePins));
});
