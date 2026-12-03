'use strict';
/**
 * The panel can deploy ITSELF onto a managed server through its own Deploy page: clone this very project, install, start it as a
 * service on the assigned port, pass the health check, keep its data across deploys. Real sshd, real git, real node; only systemd is faked.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { canTarget, makeStack, waitDeploy, freePort, get, tmp } = require('./helpers');

const { loadConfig, defaultDataDir } = require('../server/config');

test('config: the port comes from PORT when PANEL_PORT is not set, and data goes to the shared folder of a release', () => {
  assert.equal(loadConfig({}).port, 8080);
  assert.equal(loadConfig({ PORT: '3999' }).port, 3999, 'what the Deploy page hands every app');
  assert.equal(loadConfig({ PORT: '3999', PANEL_PORT: '9090' }).port, 9090, 'an explicit panel setting wins');
  assert.equal(defaultDataDir('/srv/apps/panel/releases/20261202070342-b1ff'), '/srv/apps/panel/shared/data');
  assert.equal(defaultDataDir('/home/ec2-user/server-panel'), '/home/ec2-user/server-panel/data');
  assert.equal(defaultDataDir('/srv/releases-archive/server-panel'), '/srv/releases-archive/server-panel/data', 'only a real <app>/releases/<id> layout counts');
  assert.equal(loadConfig({ PANEL_DATA_DIR: '/var/lib/panel' }).dataDir, '/var/lib/panel');
});

const skip = !canTarget();
const ROOT = path.join(__dirname, '..');
let st; let repoDir; let port; let appId;
const git = (...a) => execFileSync('git', ['-C', repoDir, ...a], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }, encoding: 'utf8' });

/** A throw-away git repository holding this project exactly as it is on disk now (tracked files, working-tree versions). */
function copyProject() {
  repoDir = tmp('selfrepo-');
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT }).toString().split('\0').filter((f) => f && !f.startsWith('test/') && !f.startsWith('deploy/docker'));
  for (const f of files) { const src = path.join(ROOT, f); if (!fs.existsSync(src)) continue; fs.mkdirSync(path.dirname(path.join(repoDir, f)), { recursive: true }); fs.copyFileSync(src, path.join(repoDir, f)); }
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'panel v1');
}

before(async () => { if (skip) return; st = await makeStack(); copyProject(); port = await freePort(); });
after(() => {
  if (skip) return;
  // the fake systemd leaves the deployed panel running: stop whatever still runs from the test's app folder
  for (const pid of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try { if (fs.readlinkSync(`/proc/${pid}/cwd`).startsWith(st.target.dirs.apps)) process.kill(Number(pid), 'SIGKILL'); } catch { /* gone, or not ours */ }
  }
  st.stop(); fs.rmSync(repoDir, { recursive: true, force: true });
});

const deployAndWait = async () => { const r = await st.call('POST', '/api/apps/deploy', { id: appId }); assert.equal(r.status, 200, r.raw); return waitDeploy(st, r.json.deploy.id); };

test('the Server Panel project deploys itself with the default Node settings and answers on the assigned port', { skip, timeout: 300000 }, async () => {
  const c = await st.call('POST', '/api/apps', { name: 'panel', repoUrl: 'file://' + repoDir, branch: 'main', port, healthTimeout: 40, framework: 'node', env: { PANEL_STATELESS: 'false' } }); // the data-folder mode (stateless is the command-line default)
  assert.equal(c.status, 200, c.raw); appId = c.json.app.id;
  const { deploy, log } = await deployAndWait();
  assert.equal(deploy.status, 'success', log);
  const r = await fetch(`http://127.0.0.1:${port}/api/session`);
  assert.equal(r.status, 200, 'the panel answers on the port it was given (PORT), not only on its own default');
  const j = await r.json(); assert.equal(j.setupRequired, true, 'a fresh panel asks for its first admin');
});

test('the deployed panel keeps its data outside the release folder, so the next deploy does not wipe it', { skip, timeout: 300000 }, async () => {
  // set the new panel up (first admin), then deploy a second version
  const s = await fetch(`http://127.0.0.1:${port}/api/session`).then((x) => x.json());
  assert.ok(s.setupRequired);
  const appDir = path.join(st.target.dirs.apps, 'panel');
  const releases = fs.readdirSync(path.join(appDir, 'releases'));
  assert.equal(releases.length, 1);
  assert.ok(!fs.existsSync(path.join(appDir, 'releases', releases[0], 'data', 'panel.json')) || fs.lstatSync(path.join(appDir, 'releases', releases[0], 'data')).isSymbolicLink(), 'data is not stored inside the release');
  assert.ok(fs.existsSync(path.join(appDir, 'shared', 'data')), 'a shared data folder exists');
  fs.appendFileSync(path.join(repoDir, 'README.md'), '\nsecond\n'); git('add', '-A'); git('commit', '-q', '-m', 'panel v2');
  const { deploy, log } = await deployAndWait();
  assert.equal(deploy.status, 'success', log);
  assert.ok(fs.existsSync(path.join(appDir, 'shared', 'data')), 'the data folder survived the new release');
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/session`)).status, 200);
});
