'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const R = require('../server/lib/redeploy.js');

const sh = (cwd, cmd) => execFileSync('bash', ['-ec', cmd], { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

/** An origin repo, a checkout of it (the "app"), and fake php / composer / npm that log what they are asked to do. */
function fixture({ real = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const log = path.join(dir, 'calls.log');
  for (const tool of (real ? ['npm', 'systemctl', 'sudo'] : ['php', 'composer', 'npm', 'systemctl', 'sudo'])) fs.writeFileSync(path.join(bin, tool), `#!/bin/bash\necho "${tool} $*" >> ${log}\n${tool === 'php' ? 'if [ "$2" = down ]; then mkdir -p storage/framework; touch storage/framework/down; fi; if [ "$2" = up ]; then rm -f storage/framework/down; fi\n' : ''}${process.env.RD_FAIL === tool ? 'exit 1' : 'exit 0'}\n`, { mode: 0o755 });
  const origin = path.join(dir, 'origin.git'); const app = path.join(dir, 'app');
  sh(dir, `git init -q --bare -b main origin.git && git clone -q origin.git seed 2>/dev/null && cd seed && git checkout -q -b main && echo '{}' > composer.json && touch artisan && echo v1 > a.txt && git add -A && git commit -qm 'first' && git push -q origin main && cd .. && git clone -q origin.git app`);
  return { dir, bin, log, origin, app, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), push: (msg, files = {}) => sh(path.join(dir, 'seed'), `${Object.entries(files).map(([f, c]) => `mkdir -p $(dirname ${f}) && echo '${c}' > ${f}`).join(' && ') || 'true'} && echo ${msg} >> a.txt && git add -A && git commit -qm '${msg}' && git push -q origin main`) };
}
const run = (fx, opts = {}, script = 'redeployScript') => {
  const text = R[script]({ path: fx.app, useSudo: false, gitUser: os.userInfo().username, runUser: os.userInfo().username, branch: 'main', maintenance: true, composer: true, noDev: true, recache: true, fpmUnit: 'php-fpm.service', ...opts });
  const r = spawnSync('bash', ['-s'], { input: text, encoding: 'utf8', env: { ...process.env, PATH: `${fx.bin}:${process.env.PATH}`, HOME: fx.dir } });
  const markers = {}; for (const l of (r.stdout + r.stderr).split('\n')) { const m = l.match(/^@@([A-Z]+) ?(.*)$/); if (m) markers[m[1]] = m[2]; }
  return { code: r.status, out: r.stdout + r.stderr, markers };
};

test('redeploy: pulls new commits, installs packages, caches, reloads and goes live again, in that order', () => {
  const fx = fixture(); fx.push('second', { 'database/migrations/2026_x.php': 'm' });
  const r = run(fx, { migrate: true });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.markers.STATE, 'ok');
  assert.notEqual(r.markers.FROM, r.markers.TO);
  assert.equal(fs.readFileSync(path.join(fx.app, 'a.txt'), 'utf8').trim().split('\n').pop(), 'second', 'the new code is on disk');
  const calls = fx.calls().split('\n').filter(Boolean).map((l) => l.replace(/^php artisan /, 'artisan ').replace(/ --no-interaction$/, ''));
  const order = ['artisan down', 'composer install', 'artisan migrate --force', 'artisan optimize:clear', 'artisan optimize', 'artisan queue:restart', 'systemctl reload', 'artisan up'];
  let at = -1; for (const c of order) { const i = calls.findIndex((x, j) => j > at && x.startsWith(c)); assert.ok(i > at, `${c} missing or out of order in:\n${calls.join('\n')}`); at = i; }
  assert.match(calls.find((x) => x.startsWith('composer')), /--no-dev/);
  assert.ok(!fs.existsSync(path.join(fx.app, 'storage/framework/down')), 'maintenance mode is off at the end');
});

test('redeploy: migrations, npm and maintenance only run when asked', () => {
  const fx = fixture(); fx.push('second');
  const r = run(fx, { maintenance: false, composer: false });
  assert.equal(r.code, 0, r.out);
  const calls = fx.calls();
  assert.ok(!/migrate|npm|composer|artisan down/.test(calls), calls);
});

test('redeploy: server edits to tracked files stop the run before anything changes, unless discard is chosen', () => {
  const fx = fixture(); fx.push('second');
  fs.writeFileSync(path.join(fx.app, 'a.txt'), 'edited on the server\n');
  const r = run(fx);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /Files with different content on the server/); assert.match(r.out, /a\.txt/);
  assert.equal(fs.readFileSync(path.join(fx.app, 'a.txt'), 'utf8'), 'edited on the server\n', 'untouched');
  assert.ok(!/artisan down/.test(fx.calls()), 'never reached maintenance mode');
  const d = run(fx, { discard: true });
  assert.equal(d.code, 0, d.out);
  assert.equal(fs.readFileSync(path.join(fx.app, 'a.txt'), 'utf8').trim().split('\n').pop(), 'second');
});

test('redeploy: permission-only changes (chmod) are not edits and do not block; line-ending-only edits are named as such', () => {
  const fx = fixture(); fx.push('second');
  sh(fx.app, 'chmod 775 a.txt composer.json && chmod 775 artisan');
  assert.match(sh(fx.app, 'git -c core.fileMode=true status --porcelain'), /a\.txt/, 'git itself sees the mode change');
  const r = run(fx);
  assert.equal(r.code, 0, r.out);
  const fx2 = fixture(); fx2.push('third');
  fs.writeFileSync(path.join(fx2.app, 'a.txt'), 'v1\r\n');
  const r2 = run(fx2);
  assert.notEqual(r2.code, 0); assert.match(r2.out, /only difference is line endings/);
});

test('redeploy: a lock file that needs a newer PHP than the server has is caught BEFORE anything changes (real composer)', () => {
  const fx = fixture({ real: true });
  const lock = { _readme: ['x'], 'content-hash': 'x', packages: [{ name: 'fake/newphp', version: '1.0.0', require: { php: '>=99.0.1' }, type: 'library' }], 'packages-dev': [], aliases: [], 'minimum-stability': 'stable', 'stability-flags': [], 'prefer-stable': false, 'prefer-lowest': false, platform: [], 'platform-dev': [], 'plugin-api-version': '2.6.0' };
  fx.push('needs new php', { 'composer.lock': JSON.stringify(lock) });
  const before = sh(fx.app, 'git rev-parse HEAD').trim();
  const r = run(fx);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /NOTHING was changed/); assert.match(r.out, /PHP >=99\.0\.1 is required by fake\/newphp/);
  assert.equal(r.markers.HINT, 'php:99.0');
  assert.equal(sh(fx.app, 'git rev-parse HEAD').trim(), before, 'the code was not touched');
  assert.ok(!fs.existsSync(path.join(fx.app, 'storage/framework/down')), 'never went into maintenance mode');
  assert.ok(!/Maintenance mode on|Updated /.test(r.out));
  // a lock that fits goes through
  const fx2 = fixture({ real: true });
  const ok = { ...lock, packages: [{ name: 'fake/ok', version: '1.0.0', require: { php: '>=7.0' }, type: 'library' }] };
  fx2.push('fits', { 'composer.lock': JSON.stringify(ok) });
  const r2 = run(fx2, { composer: false });
  assert.equal(r2.code, 0, r2.out);
});

test('redeploy: after a failed run left the app in maintenance mode, the next successful run brings it live', () => {
  const fx = fixture(); fx.push('second');
  fs.mkdirSync(path.join(fx.app, 'storage/framework'), { recursive: true }); fs.writeFileSync(path.join(fx.app, 'storage/framework/down'), '');
  const stays = run(fx);
  assert.equal(stays.code, 0, stays.out); assert.ok(fs.existsSync(path.join(fx.app, 'storage/framework/down')), 'a maintenance page someone else switched on stays');
  const fx2 = fixture(); fx2.push('second');
  fs.mkdirSync(path.join(fx2.app, 'storage/framework'), { recursive: true }); fs.writeFileSync(path.join(fx2.app, 'storage/framework/down'), '');
  const live = run(fx2, { resume: true });
  assert.equal(live.code, 0, live.out); assert.ok(!fs.existsSync(path.join(fx2.app, 'storage/framework/down')));
});

test('redeploy: a failing composer leaves the app in maintenance mode and says so; a bad branch name is refused before maintenance mode', () => {
  process.env.RD_FAIL = 'composer';
  let fx; try { fx = fixture(); } finally { delete process.env.RD_FAIL; } // the fake composer is written to fail
  fx.push('second');
  const r = run(fx);
  assert.notEqual(r.code, 0); assert.equal(r.markers.STATE, 'failed');
  assert.match(r.out, /LEFT IN MAINTENANCE MODE/);
  assert.ok(fs.existsSync(path.join(fx.app, 'storage/framework/down')));
  // an unknown branch fails after "down" but before any change: back live
  const fx2 = fixture();
  const r2 = run(fx2, { ref: 'nope' });
  assert.notEqual(r2.code, 0); assert.match(r2.out, /not a branch, tag or commit/); assert.ok(!/Maintenance mode on/.test(r2.out), 'a bad branch name is found before the site goes into maintenance mode');
  assert.ok(!fs.existsSync(path.join(fx2.app, 'storage/framework/down')));
});

test('redeploy: a branch that diverged from origin is never merged or reset', () => {
  const fx = fixture(); fx.push('second');
  sh(fx.app, `echo local >> b.txt && git add -A && git commit -qm local`);
  const r = run(fx);
  assert.notEqual(r.code, 0); assert.match(r.out, /Cannot fast-forward/);
  assert.match(sh(fx.app, 'git log -1 --pretty=%s'), /local/);
});

test('redeploy: rolling back checks out an older commit (detached) and a later deploy of the branch returns to it', () => {
  const fx = fixture(); const first = sh(fx.app, 'git rev-parse HEAD').trim(); fx.push('second');
  assert.equal(run(fx).code, 0);
  const back = run(fx, { ref: first.slice(0, 12), recache: false });
  assert.equal(back.code, 0, back.out); assert.equal(back.markers.KIND, 'commit'); assert.equal(back.markers.TO, first);
  assert.equal(sh(fx.app, 'git rev-parse --abbrev-ref HEAD').trim(), 'HEAD');
  const fwd = run(fx, { ref: 'main' });
  assert.equal(fwd.code, 0, fwd.out); assert.equal(sh(fx.app, 'git rev-parse --abbrev-ref HEAD').trim(), 'main');
});

test('redeploy preview: says what is new and what to do about it', () => {
  const fx = fixture(); fx.push('second', { 'database/migrations/2026_x.php': 'm', 'package.json': '{}' }); fx.push('third', { 'resources/js/app.js': 'x' });
  const p = R.parsePreview(run(fx, {}, 'previewScript').out);
  assert.equal(p.behind, 2); assert.equal(p.ahead, 0); assert.equal(p.current, 'main'); assert.equal(p.kind, 'branch');
  assert.equal(p.newMigrations, 1); assert.equal(p.packageChanged, true); assert.equal(p.frontendChanged, true); assert.equal(p.composerChanged, false);
  assert.deepEqual(p.commits.map((c) => c.replace(/^\S+ /, '')), ['third', 'second']);
  assert.equal(fx.calls(), '', 'a preview never runs php, composer or npm');
});

test('redeploy: names are checked before they reach a script', () => {
  assert.equal(R.cleanRef('  v1.2.3 '), 'v1.2.3'); assert.equal(R.cleanRef(''), '');
  for (const bad of ['-rf', 'a b', 'a;b', '$(x)', 'a..b', 'x/', 'main.lock', '`id`', 'a\nb', 'x'.repeat(101)]) assert.throws(() => R.cleanRef(bad), /not a valid/, bad);
  assert.throws(() => R.redeployScript({ path: '/x', branch: '' }), /Choose the branch/);
});
