'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync, execFileSync } = require('child_process');
const ops = require('../server/lib/ops.js');
const { LocalHost } = require('../server/lib/host.js');

const sh = (...a) => spawnSync('docker', a, { encoding: 'utf8' });
const dockerUp = sh('info').status === 0;
const IMAGE = ['nginx:alpine', 'server-panel:test', 'fake-fpm:test'].find((i) => dockerUp && sh('image', 'inspect', i).status === 0);
const skip = !(dockerUp && IMAGE) && 'needs a running Docker daemon and a local image';
const N = `vt${process.pid}`;

test('parseMountUsers: which containers use which volume (named volumes and host folders)', () => {
  const u = ops.parseMountUsers('shop-db|shop_data,/srv/backups\nshop-web|shop_data\nold|\nbad line\n');
  assert.deepEqual(u, { shop_data: ['shop-db', 'shop-web'], '/srv/backups': ['shop-db'] });
  assert.deepEqual(ops.parseMountUsers(''), {});
});

after(() => { if (!dockerUp) return; sh('rm', '-f', `${N}-c`); sh('volume', 'rm', '-f', `${N}-data`, `${N}-idle`); sh('network', 'rm', `${N}-net`); });

test('volumes: used by, unused, and the size and creation time that come from a separate call (real Docker)', { skip }, async () => {
  const host = new LocalHost(); host.useSudo = false;
  sh('volume', 'create', `${N}-data`); sh('volume', 'create', `${N}-idle`);
  assert.equal(sh('create', '--name', `${N}-c`, '-v', `${N}-data:/data`, IMAGE).status, 0);
  assert.equal(sh('run', '--rm', '--entrypoint', 'sh', '-v', `${N}-data:/data`, IMAGE, '-c', 'head -c 2000000 /dev/zero > /data/big.bin').status, 0);
  const v = (await ops.dockerVolumes(host)).volumes;
  const used = v.find((x) => x.name === `${N}-data`); const idle = v.find((x) => x.name === `${N}-idle`);
  assert.deepEqual(used.usedBy, [`${N}-c`]); assert.equal(used.unused, false);
  assert.deepEqual(idle.usedBy, []); assert.equal(idle.unused, true);
  const s = (await ops.dockerVolumeSizes(host)).sizes;
  assert.ok(s[`${N}-data`].kb >= 1900, `2 MB written, got ${s[`${N}-data`].kb} KB`);
  assert.ok(s[`${N}-idle`].kb < 100);
  assert.match(s[`${N}-data`].created, /^\d{4}-\d\d-\d\dT/);
});

test('networks: subnet, gateway and the containers attached (real Docker)', { skip }, async () => {
  const host = new LocalHost(); host.useSudo = false;
  assert.equal(sh('network', 'create', `${N}-net`).status, 0);
  const before = (await ops.dockerNetworks(host)).networks.find((x) => x.name === `${N}-net`);
  assert.equal(before.containers, 0); assert.deepEqual(before.containerNames, []); assert.match(before.subnet, /\d+\.\d+\.\d+\.\d+\/\d+/); assert.match(before.gateway, /\d+\.\d+\.\d+\.\d+/);
  sh('rm', '-f', `${N}-c`);
  assert.equal(sh('run', '-d', '--name', `${N}-c`, '--network', `${N}-net`, '--entrypoint', 'sleep', IMAGE, '60').status, 0);
  const after = (await ops.dockerNetworks(host)).networks.find((x) => x.name === `${N}-net`);
  assert.equal(after.containers, 1); assert.deepEqual(after.containerNames, [`${N}-c`]);
  assert.equal((await ops.dockerNetworks(host)).networks.find((x) => x.name === 'bridge').builtin, true);
});
