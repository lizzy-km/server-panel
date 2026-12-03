'use strict';
/**
 * Re-adding a server: the panel keeps nothing itself (the browser does), so deployed apps are found again from the server.
 * Real sshd, git and node; systemd is faked.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { canTarget, makeStack, waitDeploy, makeRepo, freePort, tmp } = require('./helpers');

const skip = !canTarget();
let st; let repo; let port; let appId;

before(async () => { if (skip) return; st = await makeStack(); repo = makeRepo(tmp('rrepo-')); repo.commit(1); port = await freePort(); });
after(() => { if (!skip) { st.stop(); fs.rmSync(repo.dir, { recursive: true, force: true }); } });

test('a deployed app leaves its settings (without secrets) on the server', { skip, timeout: 120000 }, async () => {
  const c = await st.call('POST', '/api/apps', { name: 'web', repoUrl: 'file://' + repo.dir, branch: 'main', port, healthTimeout: 20, env: { GREETING: 'hi "there"' } });
  assert.equal(c.status, 200, c.raw); appId = c.json.app.id;
  const d = await st.call('POST', '/api/apps/deploy', { id: appId });
  const done = await waitDeploy(st, d.json.deploy.id);
  assert.equal(done.deploy.status, 'success', done.log);
  const file = path.join(st.target.dirs.apps, 'web', '.panel-app.json');
  assert.ok(fs.existsSync(file), 'manifest written');
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(m.name, 'web'); assert.equal(m.port, port); assert.equal(m.branch, 'main');
  assert.ok(!/secret|token|password/i.test(Object.keys(m).join(',')));
  // saving a change refreshes it
  assert.equal((await st.call('PUT', '/api/apps', { id: appId, keepReleases: 7 })).status, 200);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).keepReleases, 7);
});

test('after the server is re-added, its apps are found and restored with their settings and variables', { skip }, async () => {
  assert.equal((await st.call('GET', '/api/apps/discover')).json.found.length, 0, 'known apps are not offered again');
  // simulate a fresh browser: the panel has no record of the app any more
  st.app.store.data.apps = []; st.app.store.data.deploys = [];
  const found = (await st.call('GET', '/api/apps/discover')).json.found;
  assert.equal(found.length, 1);
  assert.deepEqual({ name: found[0].name, hasManifest: found[0].hasManifest, hasUnit: found[0].hasUnit, port: found[0].port }, { name: 'web', hasManifest: true, hasUnit: true, port });
  const r = await st.call('POST', '/api/apps/restore', { items: [{ name: 'web', baseDir: found[0].baseDir }, { name: 'nope', baseDir: found[0].baseDir }] });
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.restored.length, 1); assert.equal(r.json.restored[0].fromManifest, true);
  assert.equal(r.json.skipped[0].name, 'nope');
  const list = (await st.call('GET', '/api/apps')).json.apps;
  assert.equal(list.length, 1);
  assert.equal(list[0].port, port); assert.equal(list[0].keepReleases, 7); assert.deepEqual(list[0].envNames, ['GREETING']);
  assert.equal(st.app.deploy.envOf(st.app.store.data.apps[0]).GREETING, 'hi "there"');
  // and it deploys again
  const d = await st.call('POST', '/api/apps/deploy', { id: list[0].id });
  assert.equal((await waitDeploy(st, d.json.deploy.id)).deploy.status, 'success');
  assert.equal((await st.call('POST', '/api/apps/restore', { items: [{ name: 'web', baseDir: found[0].baseDir }] })).json.skipped[0].reason, 'Already in the panel');
});

test('sync restores apps with a settings file by itself, also from other usual folders such as /var/www', { skip }, async () => {
  st.app.store.data.apps = [];
  const unit = (await st.call('GET', '/api/apps/discover')).json.found[0];
  // a second app folder under another base directory, as a panel-deployed app in /var/www would be
  const www = path.join(path.dirname(st.target.dirs.apps), 'www');
  fs.mkdirSync(path.join(www, 'blog', 'releases'), { recursive: true });
  fs.writeFileSync(path.join(www, 'blog', '.panel-app.json'), JSON.stringify({ v: 1, name: 'blog', repoUrl: 'file://' + repo.dir, branch: 'main', framework: 'static-html', baseDir: www }));
  const orig = st.app.deploy.discover.bind(st.app.deploy);
  st.app.deploy.discover = (id, extra) => orig(id, [...(extra || []), www]);
  const r = (await st.call('POST', '/api/apps/sync', {})).json;
  assert.deepEqual(r.restored.map((x) => x.name).sort(), ['blog', 'web'], JSON.stringify(r.skipped));
  assert.equal(r.pending.length, 0);
  assert.equal((await st.call('GET', '/api/apps')).json.apps.length, 2);
  assert.equal((await st.call('POST', '/api/apps/sync', {})).json.restored.length, 0, 'a second sync changes nothing');
  st.app.deploy.discover = orig; st.app.store.data.apps = [];
  void unit;
});

test('an app deployed by an older panel (no settings file) needs its repository URL, then restores', { skip, timeout: 120000 }, async () => {
  const file = path.join(st.target.dirs.apps, 'web', '.panel-app.json');
  fs.rmSync(file);
  st.app.store.data.apps = [];
  const found = (await st.call('GET', '/api/apps/discover')).json.found;
  assert.equal(found[0].hasManifest, false); assert.equal(found[0].hasUnit, true);
  const bare = await st.call('POST', '/api/apps/restore', { items: [{ name: 'web', baseDir: found[0].baseDir }] });
  assert.equal(bare.json.restored.length, 0); assert.match(bare.json.skipped[0].reason, /enter its repository URL/);
  const r = await st.call('POST', '/api/apps/restore', { items: [{ name: 'web', baseDir: found[0].baseDir, repoUrl: 'file://' + repo.dir, branch: 'main' }] });
  assert.equal(r.json.restored.length, 1, r.raw); assert.equal(r.json.restored[0].fromManifest, false);
  assert.equal((await st.call('GET', '/api/apps')).json.apps[0].port, port, 'the port is read from the service unit');
});

test('a settings file naming an unknown framework (typo, old id) is restored with the closest one', { skip }, async () => {
  st.app.store.data.apps = [];
  const file = path.join(st.target.dirs.apps, 'web', '.panel-app.json');
  const m = { v: 1, name: 'web', repoUrl: 'file://' + repo.dir, branch: 'main', framework: 'ststic', baseDir: st.target.dirs.apps };
  fs.writeFileSync(file, JSON.stringify(m));
  const r = (await st.call('POST', '/api/apps/sync', {})).json;
  assert.equal(r.restored.length, 1, JSON.stringify(r));
  assert.equal(r.restored[0].frameworkFixed, 'ststic → static-spa');
  assert.equal((await st.call('GET', '/api/apps')).json.apps[0].framework, 'static-spa');
  st.app.store.data.apps = []; fs.writeFileSync(file, JSON.stringify({ ...m, framework: 'static' }));
  assert.equal((await st.call('POST', '/api/apps/sync', {})).json.restored[0].frameworkFixed, 'static → static-spa');
});

test('a disk device or system folder is refused as the apps folder, with a hint', { skip, timeout: 30000 }, async () => {
  const dev = await st.call('POST', '/api/apps', { name: 'chill', repoUrl: 'file://' + repo.dir, branch: 'main', port: await freePort(), baseDir: '/dev/nvme0n1p1/apps' });
  assert.equal(dev.status, 400); assert.match(dev.json.error, /disk device.*mounted/s);
  const sys = await st.call('POST', '/api/apps', { name: 'chill', repoUrl: 'file://' + repo.dir, branch: 'main', port: await freePort(), baseDir: '/etc/apps' });
  assert.equal(sys.status, 400); assert.match(sys.json.error, /cannot live under \/etc/);
});
