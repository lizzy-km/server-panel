'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const S = require('../server/lib/scripts');
const P = require('../server/lib/presets');
const swap = require('../server/lib/swap');
const { tmp } = require('./helpers');

const app = { name: 'demo', framework: 'node', unit: 'panel-app-demo.service', port: 3000, keepReleases: 5, repoUrl: 'https://x/y.git', authType: 'none', healthHost: 'demo.example.com' };
const cfg = P.resolve(app);
const ctx = { appDir: '/srv/apps/demo', unitDir: '/etc/systemd/system', relId: '20260101000000-ab12', ref: 'main', useSudo: false, appUser: '', fpmUnit: 'php-fpm.service', secrets: {}, envFile: '', envShell: '', acmeRoot: '/var/www/letsencrypt', repoLabel: 'x/y' };
const deployText = S.deployScript(app, cfg, ctx);

/** Run just the generated as_app() on its own with a fake /proc/meminfo; prints what the install step would see. */
function runAsApp(memKb, cmd, extraEnv = '') {
  const dir = tmp('asapp-');
  fs.mkdirSync(path.join(dir, 'shared'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'shared', '.env.sh'), extraEnv);
  fs.writeFileSync(path.join(dir, 'meminfo'), `MemTotal:       ${memKb} kB\nSwapTotal:             0 kB\n`);
  const fn = deployText.slice(deployText.indexOf('as_app() {'), deployText.indexOf('\n}\n', deployText.indexOf('as_app() {')) + 3);
  const r = spawnSync('bash', ['-c', `set -euo pipefail\nAPP_DIR=${dir}\nREL=${dir}\nAPP_USER=''\n${fn}\nas_app '${cmd.replace(/'/g, `'\\''`)}'`], { encoding: 'utf8', env: { PATH: process.env.PATH, PANEL_MEMINFO: path.join(dir, 'meminfo') } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test('low memory: Node is capped to 60% of RAM on a small server and runs at low priority', () => {
  assert.equal(runAsApp(917504, 'printf "%s" "$NODE_OPTIONS"'), '--max-old-space-size=537', '896 MB of RAM');
  assert.equal(runAsApp(2097152, 'printf "%s" "$NODE_OPTIONS"'), '--max-old-space-size=1228', '2 GB of RAM');
  assert.equal(runAsApp(2900000, 'printf "%s" "$NODE_OPTIONS"'), '--max-old-space-size=1536', 'capped at 1.5 GB');
  assert.equal(runAsApp(16777216, 'printf "%s" "${NODE_OPTIONS:-unset}"'), 'unset', 'a big server is left alone');
  assert.equal(runAsApp(917504, 'printf "%s" "$NODE_OPTIONS"', 'NODE_OPTIONS=--max-old-space-size=2048\n'), '--max-old-space-size=2048', "the app's own setting wins");
  const nice = spawnSync('nice', { encoding: 'utf8' });
  if (nice.status === 0) assert.equal(runAsApp(917504, 'nice'), '10', 'installs run at nice 10');
});

test('low memory: the deploy script warns when a small server has no swap', () => {
  assert.match(deployText, /only \$MEM_MB MB of memory and no swap/);
  assert.match(deployText, /Server setup → Memory and swap/);
});

test('swap: /proc/meminfo, swapon and df output are turned into a status', () => {
  const st = swap.parseStatus(`memtotal=917504
memavailable=412000
swaptotal=0
swapfree=0
swapfile_exists=0
disk_free_mb=6100
`);
  assert.deepEqual([st.memTotalMb, st.swapTotalMb, st.swapFile.exists, st.diskFreeMb, st.atRisk, st.recommendedMb], [896, 0, false, 6100, true, 2048]);
  const withSwap = swap.parseStatus(`memtotal=917504
memavailable=400000
swaptotal=2097152
swapfree=2000000
swapfile_exists=1
disk_free_mb=4000
/swapfile file 2147483648 99614720
`);
  assert.deepEqual([withSwap.swapTotalMb, withSwap.swapFile.active, withSwap.swapFile.sizeMb, withSwap.atRisk, withSwap.swaps.length], [2048, true, 2048, false, 1]);
  assert.equal(swap.parseStatus('memtotal=16777216\nswaptotal=0\nswapfree=0\n').atRisk, false, 'a big server is not at risk');
  assert.deepEqual([512, 1024, 2048, 4096, 8192, 16384].map((m) => swap.recommendedSwapMb(m)), [1024, 2048, 4096, 2048, 2048, 1024]);
});

test('swap: scripts are valid bash, sizes are validated, only /swapfile is ever touched', () => {
  for (const mk of [() => swap.createScript({ useSudo: true }, 2048), () => swap.createScript({ useSudo: false }, 512), () => swap.removeScript({ useSudo: true })]) {
    const f = path.join(tmp('swap-'), 's.sh'); fs.writeFileSync(f, mk());
    assert.equal(spawnSync('bash', ['-n', f]).status, 0);
  }
  for (const bad of [0, 100, 255, 16385, 1.5, '1g', '2048; id', null, undefined, NaN, -1]) assert.throws(() => swap.createScript({ useSudo: true }, bad), (e) => e.status === 400, String(bad));
  const create = swap.createScript({ useSudo: true }, 2048);
  assert.match(create, /F=\/swapfile/); assert.match(create, /dd if=\/dev\/zero of="\$F" bs=1M count=2048/); assert.match(create, /chmod 600/);
  assert.match(create, /not enough disk space/i); assert.match(create, /\[ -e "\$F" \]/, 'refuses to overwrite an existing file');
  assert.ok(!/rm -rf|\/dev\/sd|\/dev\/nvme/.test(create + swap.removeScript({ useSudo: true })), 'no destructive commands beyond the swap file');
  assert.match(swap.removeScript({ useSudo: true }), /rm -f "\$F"/);
});
