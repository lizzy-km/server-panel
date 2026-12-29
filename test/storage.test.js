'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const storage = require('../server/lib/storage');
const swap = require('../server/lib/swap');
const { LocalHost } = require('../server/lib/host');
const { tmp } = require('./helpers');

const bashOk = (script) => { const f = path.join(tmp('st-'), 's.sh'); fs.writeFileSync(f, script); const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };

test('storage: every script is valid bash and only fixed cleanup targets exist', () => {
  for (const useSudo of [true, false]) {
    bashOk(storage.growScript({ useSudo })); bashOk(storage.dropCacheScript({ useSudo }));
    bashOk(swap.resizeScript({ useSudo }, 2048)); bashOk(swap.swappinessScript({ useSudo }, 10));
    for (const t of Object.keys(storage.CLEANUPS)) bashOk(storage.cleanupScript({ useSudo }, t));
  }
  for (const t of ['', 'constructor', '/', 'tmp; rm -rf /']) assert.throws(() => storage.cleanupScript({ useSudo: false }, t), /Invalid cleanup target/);
});

test('swap: resize and swappiness validate their numbers', () => {
  for (const v of [-1, 101, 1.5, '', null, 'x', '1; reboot']) assert.throws(() => swap.swappinessScript({ useSudo: false }, v), /0 to 100/);
  assert.throws(() => swap.resizeScript({ useSudo: false }, 100), /between/);
  assert.equal(swap.parseStatus('swappiness=60\n').swappiness, 60);
});

test('storage: inode use is read from df -i', () => {
  assert.deepEqual(storage.parseInodes('Filesystem Inodes IUsed IFree IUse% Mounted on\n/dev/a 100 40 60 40% /\nvfat 0 0 0 - /boot/efi\n'), { '/': 40 });
});

test('storage: a folder is measured, including odd names, and a missing one is refused', async () => {
  const dir = tmp('use-');
  fs.mkdirSync(path.join(dir, "it's big $(x)"));
  fs.writeFileSync(path.join(dir, "it's big $(x)", 'blob'), Buffer.alloc(52 * 1024 * 1024, 1));
  const host = new LocalHost(); host.useSudo = false;
  const u = await storage.usage(host, dir);
  assert.equal(u.folders[0].path, path.join(dir, "it's big $(x)"));
  assert.ok(u.total > 50 * 1024 * 1024);
  assert.deepEqual(u.files.map((f) => f.size), [52 * 1024 * 1024]);
  await assert.rejects(storage.usage(host, path.join(dir, 'nope')), /No such folder/);
  await assert.rejects(storage.usage(host, 'relative'), /full path/);
  fs.rmSync(dir, { recursive: true, force: true });
});
