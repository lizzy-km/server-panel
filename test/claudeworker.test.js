'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const W = require('../server/lib/claudeworker');
const { tmp } = require('./helpers');

const KEY = 'sk-ant-api03-abcdefghij_KLMNOP';
const bashOk = (script) => { const f = path.join(tmp('cw-'), 's.sh'); fs.writeFileSync(f, script); const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };

test('worker: the scripts are valid bash and Claude gets no tools', () => {
  bashOk(W.WORKER_SCRIPT);
  bashOk(W.installScript({ useSudo: true }, { database: 'shop', apiKey: KEY }));
  bashOk(W.installScript({ useSudo: false }, { database: 'my-app', apiKey: '' }));
  bashOk(W.removeScript({ useSudo: true }));
  assert.match(W.WORKER_SCRIPT, /--tools "" /);
});

test('worker: only an API key is accepted, and only an own database', () => {
  for (const apiKey of ['sk-ant-oat01-aaaaaaaaaaaaaaaa', 'password', `${KEY}'; rm -rf / #`, `${KEY}\nX=1`]) assert.throws(() => W.installScript({ useSudo: false }, { database: 'shop', apiKey }), /API key/);
  for (const database of ['', 'mysql', '--help', 'a`b', "a'b"]) assert.throws(() => W.installScript({ useSudo: false }, { database, apiKey: KEY }), /your own databases/);
});

test('worker: the plan sign-in stores no key, and a pasted token is refused', () => {
  const s = W.installScript({ useSudo: false }, { database: 'shop', auth: 'plan', apiKey: KEY });
  bashOk(s);
  assert.equal(s.includes(KEY), false);
  assert.equal(s.includes('ANTHROPIC_API_KEY='), false);
  assert.match(s, /claude auth status/);
  assert.match(s, /# auth=plan/);
  assert.throws(() => W.installScript({ useSudo: false }, { database: 'shop', auth: 'token' }), /API key or the plan/);
});
