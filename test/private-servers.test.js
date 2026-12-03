'use strict';
/** Browser-only ("private") servers: held in memory per login session, never written to disk. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createApp } = require('../server/index');
const { canSshd, tmp, genKey, startSshd, os } = require('./helpers');

const skip = !canSshd();
let app, base, dataDir, sshd, key, root, cookieA = '', cookieB = '';

async function call(method, url, body, cookie = cookieA) {
  const res = await fetch(base + url, {
    method,
    headers: { 'X-Panel-Request': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json, setCookie: res.headers.get('set-cookie'), raw: JSON.stringify(json) };
}
const payload = (over = {}) => ({ name: 'mine', host: '127.0.0.1', port: sshd.port, username: os.userInfo().username, privateKey: key.text, hostKey: sshd.hostKeyFp, fileRoot: root, ...over });

before(async () => {
  if (skip) return;
  const kdir = tmp('pkeys-');
  key = genKey(kdir, 'ed', 'ed25519'); key.dir = kdir;
  sshd = await startSshd({ authorizedKeys: [key.pub] });
  root = tmp('priv-root-');
  fs.writeFileSync(path.join(root, 'hello.txt'), 'hi');
  dataDir = tmp('priv-data-');
  app = createApp({ dataDir, port: 0, host: '127.0.0.1', enableLocal: false });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const setup = await call('POST', '/api/setup', { username: 'admin', password: 'longenoughpass', setupToken: app.auth.setupToken }, '');
  cookieA = setup.setCookie.split(';')[0];
  const u = await call('POST', '/api/users', { username: 'second', password: 'longenoughpass2', role: 'admin' });
  assert.equal(u.status, 200);
  const l = await call('POST', '/api/login', { username: 'second', password: 'longenoughpass2' }, '');
  cookieB = l.setCookie.split(';')[0];
});
after(() => {
  if (skip) return;
  app.servers.closeAll(); app.server.close(); sshd.stop();
  for (const d of [dataDir, root, key.dir]) fs.rmSync(d, { recursive: true, force: true });
});

test('a private server is usable by its own session, invisible to others, and never persisted', { skip }, async () => {
  const r = await call('POST', '/api/servers/private', payload());
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.server.private, true);
  assert.match(r.json.server.id, /^b-/);
  assert.ok(!('keyEnc' in r.json.server));
  const id = r.json.server.id;

  const mine = await call('GET', '/api/servers');
  assert.ok(mine.json.servers.some((s) => s.id === id && s.private));
  const theirs = await call('GET', '/api/servers', undefined, cookieB);
  assert.ok(!theirs.json.servers.some((s) => s.id === id));

  const files = await call('GET', `/api/files/list?server=${id}&path=/`);
  assert.equal(files.status, 200, files.raw);
  assert.ok(files.json.entries.some((e) => e.name === 'hello.txt'));
  assert.equal((await call('GET', `/api/files/list?server=${id}&path=/`, undefined, cookieB)).status, 404);

  // nothing about it reached disk
  await new Promise((r2) => setTimeout(r2, 200));
  const disk = ['panel.json', 'vault.key'].filter((f) => fs.existsSync(path.join(dataDir, f))).map((f) => fs.readFileSync(path.join(dataDir, f), 'utf8')).join('\n');
  assert.ok(!disk.includes(id));
  assert.ok(!disk.includes('BEGIN OPENSSH'));
  assert.ok(!disk.includes(key.text.split('\n')[1]));

  assert.equal((await call('DELETE', `/api/servers/private?id=${id}`, undefined, cookieB)).status, 404);
  assert.equal((await call('DELETE', `/api/servers/private?id=${id}`)).status, 200);
  assert.equal((await call('GET', `/api/files/list?server=${id}&path=/`)).status, 404);
});

test('validation: host key pin, bad key and host key mismatch are refused', { skip }, async () => {
  assert.equal((await call('POST', '/api/servers/private', payload({ hostKey: '' }))).status, 400);
  assert.equal((await call('POST', '/api/servers/private', payload({ hostKey: 'SHA256:' + 'A'.repeat(43) }))).status, 502);
  assert.equal((await call('POST', '/api/servers/private', payload({ privateKey: 'nope' }))).status, 400);
  assert.equal((await call('POST', '/api/servers/private/test', payload())).status, 200);
  assert.equal(app.servers.privates.size, 0);
});

test('replacing keeps the id; logout and expired sessions drop the server from memory', { skip }, async () => {
  const a = await call('POST', '/api/servers/private', payload({ name: 'one' }));
  const id = a.json.server.id;
  const again = await call('POST', '/api/servers/private', payload({ id, name: 'renamed' }));
  assert.equal(again.json.server.id, id);
  assert.equal(again.json.server.name, 'renamed');
  assert.equal(app.servers.privates.size, 1);
  // another session cannot overwrite it
  assert.equal((await call('POST', '/api/servers/private', payload({ id }), cookieB)).status, 404);
  // the browser can restore the same id after a panel restart
  const keep = 'b-' + require('crypto').randomUUID();
  assert.equal((await call('POST', '/api/servers/private', payload({ id: keep, name: 'restored' }))).json.server.id, keep);

  const l = await call('POST', '/api/login', { username: 'second', password: 'longenoughpass2' }, '');
  const ck = l.setCookie.split(';')[0];
  const b = await call('POST', '/api/servers/private', payload({ name: 'tmp' }), ck);
  assert.equal(b.status, 200);
  const before = app.servers.privates.size;
  await call('POST', '/api/logout', {}, ck);
  assert.equal(app.servers.privates.size, before - 1);

  // idle eviction
  app.servers.idleMs = 0; app.servers.sweep(); app.servers.idleMs = 240 * 60000;
  assert.equal(app.servers.privates.size, 0);
});

test('test and lock work on private servers', { skip }, async () => {
  const a = await call('POST', '/api/servers/private', payload({ name: 'lockme' }));
  const id = a.json.server.id;
  const t = await call('POST', '/api/servers/test', { id });
  assert.equal(t.status, 200, t.raw);
  assert.equal((await call('POST', '/api/servers/test', { id }, cookieB)).status, 404);
  assert.equal((await call('POST', '/api/servers/private/lock', {})).status, 200);
  assert.equal(app.servers.privates.size, 0);
  assert.ok(!(await call('GET', '/api/servers')).json.servers.some((s) => s.id === id));
});
