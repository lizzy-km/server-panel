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

test('secrets are stored in the same vault, survive lock/unlock, and the old array format still opens', async () => {
  const mem = new Map();
  global.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } };
  try {
    await BrowserVault.create('longenough1');
    await BrowserVault.putSecret('bv:1', 'cloudflare-token-value');
    await BrowserVault.putSecret('bv:2', 'registry-token');
    assert.equal(BrowserVault.secretCount(), 2);
    assert.ok(!mem.get(BV_KEY).includes('cloudflare'));
    BrowserVault.lock();
    assert.deepEqual(BrowserVault.secrets(), {});
    await BrowserVault.unlock('longenough1');
    assert.equal(BrowserVault.secrets()['bv:1'], 'cloudflare-token-value');
    await BrowserVault.removeSecrets(['bv:1', 'bv:zz']);
    assert.deepEqual(Object.keys(BrowserVault.secrets()), ['bv:2']);
    await BrowserVault.put(srv);
    assert.equal(BrowserVault.count(), 1); assert.equal(BrowserVault.secretCount(), 1);
    BrowserVault.forget();

    // legacy blob: plaintext was a bare array of servers
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await bvDeriveKey('legacy pass', salt, ITER);
    const legacy = await bvSeal([srv], key, salt, ITER);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify([srv])));
    const b64 = (u) => Buffer.from(u).toString('base64');
    const old = { ...legacy, iv: b64(iv), ct: b64(ct) };
    const r = await bvOpen(old, 'legacy pass');
    assert.deepEqual(r.servers, [srv]); assert.deepEqual(r.secrets, {});
  } finally { delete global.localStorage; }
});

test('the whole panel state can be stored in the vault', async () => {
  const mem = new Map();
  global.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } };
  try {
    await BrowserVault.create('longenough1');
    assert.equal(BrowserVault.hasState(), false);
    await BrowserVault.setState({ data: { servers: [{ name: 'x', keyEnc: 'v1.zzz' }] }, key: 'ab'.repeat(32), rev: 4 });
    assert.equal(BrowserVault.hasState(), true);
    assert.ok(!mem.get(BV_KEY).includes('v1.zzz') && !mem.get(BV_KEY).includes('abab'));
    BrowserVault.lock(); assert.equal(BrowserVault.getState(), null);
    await BrowserVault.unlock('longenough1');
    assert.equal(BrowserVault.getState().rev, 4);
    assert.equal(BrowserVault.getState().data.servers[0].name, 'x');
  } finally { delete global.localStorage; }
});
