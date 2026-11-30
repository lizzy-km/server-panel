'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { ComposeManager, jsonRows } = require('../server/lib/compose');
const S = require('../server/lib/scripts');
const { tmp } = require('./helpers');

const cm = new ComposeManager({ config: { composeDir: '/srv/compose' } });

test('compose: project and service names are validated', () => {
  for (const bad of ['', 'A', '-x', 'a b', 'a/b', '../x', 'a;id', '.hidden', 'x'.repeat(64)]) assert.throws(() => cm.dir(bad), (e) => e.status === 400, bad);
  assert.equal(cm.dir('my-app_1'), '/srv/compose/my-app_1');
  assert.throws(() => cm.actionScript({ useSudo: true }, 'a', 'up', { managed: true, service: '--rm' }), (e) => e.status === 400);
  assert.throws(() => cm.actionScript({ useSudo: true }, 'a', 'rm -rf', { managed: true }), (e) => e.status === 400);
});

test('compose: external projects only get stop/start/restart/down', () => {
  for (const a of ['stop', 'start', 'restart', 'down']) assert.ok(cm.actionScript({ useSudo: true }, 'ext', a, { managed: false }));
  for (const a of ['up', 'pull', 'build', 'recreate', 'delete']) assert.throws(() => cm.actionScript({ useSudo: true }, 'ext', a, { managed: false }), (e) => e.status === 400, a);
});

test('compose: action scripts are valid bash and delete stays inside the project folder', () => {
  const dir = tmp('compose-');
  for (const a of ['up', 'recreate', 'pull', 'build', 'down', 'stop', 'start', 'restart', 'delete']) {
    const sc = cm.actionScript({ useSudo: true }, 'shop', a, { managed: true, service: a === 'down' || a === 'delete' ? '' : 'web', removeVolumes: a === 'delete' });
    const f = path.join(dir, a + '.sh'); fs.writeFileSync(f, sc);
    assert.equal(spawnSync('bash', ['-n', f]).status, 0, a);
    assert.match(sc, /cd '\/srv\/compose\/shop'/);
  }
  const del = cm.actionScript({ useSudo: true }, 'shop', 'delete', { managed: true, removeVolumes: true });
  assert.match(del, /down --remove-orphans -v/);
  assert.match(del, /sudo -n rm -rf -- '\/srv\/compose\/shop'/);
  assert.ok(!/remove-orphans -v/.test(cm.actionScript({ useSudo: false }, 'shop', 'down', { managed: true })), 'volumes are only removed when asked');
});

test('compose: ps output parses as JSON lines and as an array', () => {
  assert.equal(jsonRows('{"Name":"a"}\n{"Name":"b"}\n').length, 2);
  assert.equal(jsonRows('[{"Name":"a"},{"Name":"b"}]').length, 2);
  assert.deepEqual(jsonRows(''), []);
  assert.deepEqual(jsonRows('garbage'), []);
});

test('compose: saveFiles rejects empty, oversized and binary input before touching the server', async () => {
  const host = { runPriv: async () => { throw new Error('must not be reached'); } };
  for (const spec of [{ yaml: '' }, { yaml: 'x'.repeat(300 * 1024) }, { yaml: 'services: {}', env: 'x'.repeat(70 * 1024) }, { yaml: 'a\0b' }]) {
    await assert.rejects(cm.saveFiles(host, 'p', spec), (e) => e.status === 400);
  }
  await assert.rejects(cm.saveFiles(host, '../x', { yaml: 'services: {}' }), (e) => e.status === 400);
});

test('compose: the Docker Compose installer script is valid bash and verifies its download', () => {
  const sc = S.installScript(['docker', 'dockercompose'], { useSudo: true, acmeRoot: '/var/www/letsencrypt', unitDir: '/etc/systemd/system' });
  const f = path.join(tmp('compose-i-'), 'i.sh'); fs.writeFileSync(f, sc);
  assert.equal(spawnSync('bash', ['-n', f]).status, 0);
  for (const needle of ['docker-compose-plugin', 'sha256sum', 'checksum mismatch', 'cli-plugins/docker-compose']) assert.ok(sc.includes(needle), needle);
});

test('compose: files are validated in a staging folder under their real names (env_file: .env and a new .env must resolve)', async () => {
  let script = '';
  const host = { runPriv: async (c, a, o) => { script = o.stdin; return { ok: true, code: 0, stdout: 'validated=ok\n', stderr: '' }; } };
  await cm.saveFiles(host, 'shop', { yaml: 'services:\n  a:\n    image: x\n    env_file: .env\n', env: 'A=1\n', create: true });
  assert.match(script, /STAGE=\$\(mktemp -d "\$D\/\.stage\.XXXXXX"\)/);
  assert.match(script, /"\$STAGE\/compose\.yaml"/);
  assert.match(script, /"\$STAGE\/\.env"/);
  assert.ok(!/\.env\.new|compose\.yaml\.new/.test(script), 'no more *.new names that a relative .env reference cannot find');
  assert.match(script, /trap 'rm -rf "\$STAGE"' EXIT/);
  const f = path.join(tmp('stage-'), 's.sh'); fs.writeFileSync(f, script);
  assert.equal(spawnSync('bash', ['-n', f]).status, 0);
});
