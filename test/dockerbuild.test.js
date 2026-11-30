'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ops = require('../server/lib/ops');
const { tmp } = require('./helpers');

test('docker run: builds a safe argument list, one argument per value', () => {
  const a = ops.dockerRunArgs({ image: 'nginx:alpine', name: 'web', ports: '8080:80\n127.0.0.1:5432:5432/tcp', env: 'A=1\nB=x y; rm -rf /', volumes: '/srv/d:/d:ro\nvol:/v', restart: 'always', command: 'nginx -g daemon' });
  assert.deepEqual(a.slice(0, 5), ['run', '-d', '--name', 'web', '--restart']);
  assert.ok(a.includes('B=x y; rm -rf /'), 'values stay single arguments, never shell text');
  assert.deepEqual(a.slice(-4), ['nginx:alpine', 'nginx', '-g', 'daemon']);
  assert.equal(ops.dockerRunArgs({ image: 'alpine', start: false })[0], 'create');
});

test('docker run: rejects option injection and malformed input', () => {
  const bad = [
    { image: '--privileged' }, { image: 'a b' }, { image: 'x;id' }, { image: '' },
    { image: 'a', name: '--rm' }, { image: 'a', restart: 'sometimes' },
    { image: 'a', ports: '80;id' }, { image: 'a', ports: '99999999:80' },
    { image: 'a', env: '1BAD=x' }, { image: 'a', env: 'A' }, { image: 'a', volumes: '/host:relative' }, { image: 'a', volumes: '/a:/b:/c:ro' },
  ];
  for (const spec of bad) assert.throws(() => ops.dockerRunArgs(spec), (e) => e.status === 400, JSON.stringify(spec));
});

test('docker image scripts: valid bash, quoted, validated', () => {
  const dir = tmp('dimg-');
  const check = (name, script) => { const f = path.join(dir, name); fs.writeFileSync(f, script); assert.equal(spawnSync('bash', ['-n', f]).status, 0, name); return script; };
  const pull = check('pull.sh', ops.dockerImageScript({ useSudo: true }, { action: 'pull', image: 'nginx:alpine' }));
  assert.match(pull, /sudo -n docker pull 'nginx:alpine'/);
  const df = 'FROM alpine\nRUN echo "$HOME" \'x\'\n';
  const build = check('build.sh', ops.dockerImageScript({ useSudo: false }, { action: 'build', source: 'dockerfile', tag: 'app:1', dockerfile: df }));
  assert.ok(build.includes(Buffer.from(df).toString('base64')), 'Dockerfile travels base64-encoded, never inline');
  assert.ok(!build.includes('$HOME'));
  check('git.sh', ops.dockerImageScript({ useSudo: true }, { action: 'build', source: 'git', tag: 'app:1', gitUrl: 'https://github.com/o/r.git#main' }));
  for (const spec of [
    { action: 'pull', image: 'x; id' }, { action: 'build', source: 'dockerfile', tag: 'a', dockerfile: 'RUN id' },
    { action: 'build', source: 'git', tag: 'a', gitUrl: 'http://x/y' }, { action: 'build', source: 'git', tag: 'a', gitUrl: 'https://x/y$(id)' },
    { action: 'build', source: 'dockerfile', tag: '-x', dockerfile: 'FROM a' },
  ]) assert.throws(() => ops.dockerImageScript({ useSudo: true }, spec), (e) => e.status === 400, JSON.stringify(spec));
});

test('docker run / rmi go through the host as plain arguments', async () => {
  const calls = [];
  const host = { runPriv: async (cmd, args) => { calls.push([cmd, args]); return { ok: true, stdout: 'abcdef0123456789\n', stderr: '' }; } };
  const r = await ops.dockerRun(host, { image: 'alpine', name: 'a1' });
  assert.equal(r.id, 'abcdef012345');
  await ops.dockerRemoveImage(host, 'alpine:3.20');
  assert.deepEqual(calls[1], ['docker', ['rmi', 'alpine:3.20']]);
  await assert.rejects(ops.dockerRemoveImage(host, '--force'), (e) => e.status === 400);
});
