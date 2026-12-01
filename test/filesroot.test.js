'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { ServerRegistry } = require('../server/lib/servers');
const { Vault } = require('../server/lib/vault');
const { JsonStore } = require('../server/lib/store');
const { FileManager } = require('../server/lib/ops');

const mk = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-'));
  const store = new JsonStore(path.join(dir, 'p.json'), { servers: [] });
  const reg = new ServerRegistry({ store, vault: new Vault(dir, 's'), config: { filesRoot: '/', enableLocal: false } });
  store.data.servers.push({ id: 'sv1', name: 'prod', host: 'example.com', port: 22, username: 'ec2-user', fileRoot: '/home/ec2-user', hostKey: 'SHA256:abc', keyType: 'ssh-ed25519', keyFingerprint: 'SHA256:def', keyEnc: 'x', useSudo: true });
  return reg;
};

test('servers: the file manager root can be widened to / with a partial update (no reconnect needed)', async () => {
  const reg = mk();
  const r = await reg.update('sv1', { id: 'sv1', fileRoot: '/' });
  assert.equal(r.server.fileRoot, '/');
  assert.equal(reg.records[0].fileRoot, '/');
  assert.equal(reg.records[0].host, 'example.com', 'nothing else changed');
  await assert.rejects(reg.update('sv1', { fileRoot: 'relative/path' }), (e) => e.status === 400);
  await assert.rejects(reg.update('sv1', { fileRoot: '/a\0b' }), (e) => e.status === 400);
});

test('files: with root / the usual server folders are reachable, a narrower root keeps them out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-'));
  for (const d of ['var/www/site', 'srv/apps', 'mnt/data']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const { LocalHost } = require('../server/lib/host');
  const whole = new FileManager(new LocalHost(), dir);
  for (const p of ['/var/www', '/srv/apps', '/mnt']) assert.ok((await whole.list(p)).entries, p);
  assert.ok((await whole.list('/var/www')).entries.some((e) => e.name === 'site'));
  await assert.rejects(whole.list('/../etc'), (e) => e.status === 403 || e.status === 400 || e.status === 404, 'cannot climb out of the root');
  const narrow = new FileManager(new LocalHost(), path.join(dir, 'var/www'));
  await assert.rejects(narrow.list('/../../mnt'), (e) => e.status === 403 || e.status === 400 || e.status === 404);
});
