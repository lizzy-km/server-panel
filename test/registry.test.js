'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { RegistryManager, normalizeRegistry, parseConfig } = require('../server/lib/registry');
const { Vault } = require('../server/lib/vault');
const { JsonStore } = require('../server/lib/store');

const mk = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  const store = new JsonStore(path.join(dir, 'p.json'), { registries: [] });
  return { rm: new RegistryManager({ store, vault: new Vault(dir, 'secret') }), dir, store };
};

test('registry: addresses are normalised and validated', () => {
  assert.equal(normalizeRegistry(''), '');
  assert.equal(normalizeRegistry('docker.io'), '');
  assert.equal(normalizeRegistry('HTTPS://Index.Docker.io/'), '');
  assert.equal(normalizeRegistry('https://GHCR.io/'), 'ghcr.io');
  assert.equal(normalizeRegistry('registry.example.com:5000'), 'registry.example.com:5000');
  for (const bad of ['-x', 'a b', 'a;id', 'a$(id)', 'ghcr.io/../x/../../y/z/w/v', "x'y", 'a\nb']) assert.throws(() => normalizeRegistry(bad), (e) => e.status === 400, bad);
});

test('registry: config.json is reduced to registry + username; stored tokens never leave the parser', () => {
  const auth = Buffer.from('alice:s3cr3t-token').toString('base64');
  const cfg = JSON.stringify({ auths: { 'https://index.docker.io/v1/': { auth }, 'ghcr.io': { auth: Buffer.from('bob:ghp_abc').toString('base64') }, 'x.io': {} }, credHelpers: { '123.dkr.ecr.eu-west-1.amazonaws.com': 'ecr-login' } });
  const r = parseConfig(cfg);
  assert.deepEqual(r.logins.map((l) => [l.display, l.username]), [['Docker Hub', 'alice'], ['ghcr.io', 'bob'], ['x.io', ''], ['123.dkr.ecr.eu-west-1.amazonaws.com', '']]);
  const text = JSON.stringify(r);
  assert.ok(!/s3cr3t|ghp_abc|c2VjcjN0|auth"/.test(text), 'no token material in the result');
  assert.deepEqual(parseConfig('not json').logins, []);
  assert.deepEqual(parseConfig('').logins, []);
});

test('registry: the secret goes to docker on stdin only and is scrubbed from errors', async () => {
  const { rm } = mk();
  const calls = [];
  const ok = { runPriv: async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { ok: true, stdout: 'Login Succeeded', stderr: '' }; } };
  const r = await rm.login(ok, { registry: 'GHCR.io', username: 'bob', secret: 'ghp_topsecret' });
  assert.deepEqual(r, { ok: true, registry: 'ghcr.io', username: 'bob' });
  assert.deepEqual(calls[0].args, ['login', 'ghcr.io', '-u', 'bob', '--password-stdin']);
  assert.equal(calls[0].opts.stdin, 'ghp_topsecret');
  assert.ok(!JSON.stringify(calls[0].args).includes('topsecret'));
  await rm.login(ok, { registry: '', username: 'u', secret: 'x' });
  assert.deepEqual(calls[1].args, ['login', '-u', 'u', '--password-stdin'], 'Docker Hub: no registry argument');
  const bad = { runPriv: async () => ({ ok: false, stdout: '', stderr: 'unauthorized: bad credentials ghp_topsecret' }) };
  await assert.rejects(rm.login(bad, { registry: 'ghcr.io', username: 'bob', secret: 'ghp_topsecret' }), (e) => e.status === 400 && !/topsecret/.test(e.message) && /unauthorized/.test(e.message));
  for (const spec of [{ registry: 'ghcr.io', username: '--x y', secret: 'a' }, { registry: 'ghcr.io', username: 'bob', secret: '' }, { registry: 'ghcr.io', username: 'bob', secret: 'a\0b' }, { registry: 'a b', username: 'bob', secret: 'a' }]) {
    await assert.rejects(rm.login(ok, spec), (e) => e.status === 400, JSON.stringify(spec));
  }
  assert.equal(calls.length, 2, 'invalid input never reached docker');
});

test('registry: saved logins are encrypted, listed without secrets, upserted and removable', () => {
  const { rm, dir, store } = mk();
  const a = rm.save({ registry: 'ghcr.io', username: 'bob', secret: 'ghp_topsecret' });
  const b = rm.save({ registry: 'ghcr.io', username: 'bob', secret: 'ghp_rotated', name: 'CI pulls' });
  assert.equal(a.id, b.id, 'same registry + user updates the entry');
  assert.equal(rm.list().length, 1);
  assert.equal(rm.list()[0].name, 'CI pulls');
  assert.ok(!JSON.stringify(rm.list()).includes('ghp_'));
  const onDisk = fs.readFileSync(path.join(dir, 'p.json'), 'utf8');
  assert.ok(!onDisk.includes('ghp_rotated') && /secretEnc/.test(onDisk), 'only ciphertext is persisted');
  assert.equal(rm.secretOf(rm.find(a.id)), 'ghp_rotated');
  assert.throws(() => rm.remove('nope'), (e) => e.status === 404);
  rm.remove(a.id);
  assert.equal(rm.list().length, 0);
  assert.equal(store.data.registries.length, 0);
});

test('registry: logout validates its argument', async () => {
  const { rm } = mk();
  const calls = [];
  const host = { runPriv: async (c, args) => { calls.push(args); return { ok: true, stdout: '', stderr: '' }; } };
  await rm.logout(host, 'ghcr.io'); await rm.logout(host, 'https://index.docker.io/v1/'); await rm.logout(host, '');
  assert.deepEqual(calls, [['logout', 'ghcr.io'], ['logout'], ['logout']]);
  for (const bad of ['--all', 'a b', 'a;id', '-x']) await assert.rejects(rm.logout(host, bad), (e) => e.status === 400, bad);
  assert.equal(calls.length, 3);
});
