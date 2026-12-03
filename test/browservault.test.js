'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bvDeriveKey, bvSeal, bvOpen, BrowserVault, BV_KEY } = require('../public/browservault');

// small iteration count keeps the tests quick; the real value is BV_ITER
const ITER = 1000;
const srv = { id: 'b-1', name: 'Prod', host: 'h', port: 22, username: 'root', privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET\n', hostKey: 'SHA256:x' };

test('seal/open round-trips and the ciphertext hides the key material', async () => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await bvDeriveKey('correct horse', salt, ITER);
  const blob = await bvSeal([srv], key, salt, ITER);
  assert.equal(blob.count, 1);
  assert.ok(!JSON.stringify(blob).includes('SECRET') && !JSON.stringify(blob).includes('root'));
  const r = await bvOpen(blob, 'correct horse');
  assert.deepEqual(r.servers, [srv]);
});

test('wrong passphrase and tampering are rejected', async () => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await bvDeriveKey('correct horse', salt, ITER);
  const blob = await bvSeal([srv], key, salt, ITER);
  await assert.rejects(bvOpen(blob, 'wrong one'), /Wrong passphrase/);
  const bad = { ...blob, ct: blob.ct.slice(0, -4) + (blob.ct.endsWith('AAAA') ? 'BBBB' : 'AAAA') };
  await assert.rejects(bvOpen(bad, 'correct horse'), /Wrong passphrase/);
  await assert.rejects(bvOpen({ v: 9 }, 'x'), /Unsupported/);
});

test('every seal uses a fresh IV', async () => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await bvDeriveKey('correct horse', salt, ITER);
  const a = await bvSeal([srv], key, salt, ITER); const b = await bvSeal([srv], key, salt, ITER);
  assert.notEqual(a.iv, b.iv); assert.notEqual(a.ct, b.ct);
});

test('BrowserVault lifecycle on a fake localStorage', async () => {
  const mem = new Map();
  global.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } };
  try {
    assert.equal(BrowserVault.exists(), false);
    await assert.rejects(BrowserVault.create('short'), /at least 8/);
    await BrowserVault.create('longenough1');
    assert.equal(BrowserVault.unlocked(), true);
    await BrowserVault.put(srv);
    await BrowserVault.put({ ...srv, name: 'Renamed' });
    await BrowserVault.put({ ...srv, id: 'b-2', name: 'Other' });
    assert.equal(BrowserVault.count(), 2);
    assert.ok(!mem.get(BV_KEY).includes('SECRET'));

    BrowserVault.lock();
    assert.equal(BrowserVault.unlocked(), false);
    assert.deepEqual(BrowserVault.list(), []);
    await assert.rejects(BrowserVault.unlock('nope nope'), /Wrong passphrase/);
    assert.equal((await BrowserVault.unlock('longenough1')).length, 2);
    assert.equal(BrowserVault.get('b-1').name, 'Renamed');

    await BrowserVault.remove('b-2');
    assert.equal(BrowserVault.count(), 1);
    await assert.rejects(BrowserVault.changePassphrase('bad', 'newpassphrase'), /Wrong passphrase/);
    await BrowserVault.changePassphrase('longenough1', 'newpassphrase');
    BrowserVault.lock();
    await assert.rejects(BrowserVault.unlock('longenough1'), /Wrong passphrase/);
    assert.equal((await BrowserVault.unlock('newpassphrase')).length, 1);

    BrowserVault.forget();
    assert.equal(BrowserVault.exists(), false);
    assert.equal(BrowserVault.unlocked(), false);
  } finally { delete global.localStorage; }
});

test('blocked storage is reported, not thrown from reads', async () => {
  global.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  try {
    assert.equal(BrowserVault.exists(), false);
    assert.equal(BrowserVault.storageOk(), false);
    await assert.rejects(BrowserVault.create('longenough1'), /local storage and a secure page/);
  } finally { delete global.localStorage; }
});
