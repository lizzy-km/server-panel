'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createApp } = require('../server/index.js');

let app; let port; let dir; let admin = ''; let viewer = ''; let repo; let seed; let id; const oldPath = process.env.PATH;
const sh = (cwd, cmd) => execFileSync('bash', ['-ec', cmd], { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const call = (cookie, method, p, body) => new Promise((res) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', 'x-panel-request': '1', cookie } }, (r) => {
    let d = ''; r.on('data', (c) => (d += c));
    r.on('end', () => { if (r.headers['set-cookie']) cookie = r.headers['set-cookie'][0].split(';')[0]; let j; try { j = JSON.parse(d); } catch { j = d; } res({ status: r.statusCode, json: j, cookie }); });
  });
  req.end(body ? JSON.stringify(body) : undefined);
});
const waitJob = async (jobId) => { for (let i = 0; i < 100; i++) { const r = await call(admin, 'GET', `/api/jobs/log?id=${jobId}&offset=0&server=local`); if (r.json.done) return r.json; await new Promise((x) => setTimeout(x, 150)); } throw new Error('job did not finish'); };

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lra-'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  for (const t of ['php', 'composer', 'systemctl']) fs.writeFileSync(path.join(bin, t), `#!/bin/bash\n${t === 'php' ? 'if [ "$2" = down ]; then mkdir -p storage/framework; touch storage/framework/down; fi; if [ "$2" = up ]; then rm -f storage/framework/down; fi\n' : ''}exit 0\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${oldPath}`;
  sh(dir, `git init -q --bare -b main origin.git && git clone -q origin.git seed 2>/dev/null && cd seed && git checkout -q -b main && echo '{}' > composer.json && touch artisan && mkdir -p storage && echo v1 > a.txt && git add -A && git commit -qm first && git push -q origin main && cd .. && git clone -q origin.git /tmp/lra-app-${process.pid}`);
  repo = `/tmp/lra-app-${process.pid}`; seed = path.join(dir, 'seed');
  app = createApp({ dataDir: path.join(dir, 'data'), enableLocal: true, secret: 'x' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;
  admin = (await call('', 'POST', '/api/setup', { setupToken: app.auth.setupToken, username: 'admin', password: 'Correct-Horse-Battery-9' })).cookie;
  app.auth.createUser('viewer', 'Another-Strong-Pass-7', 'viewer');
  viewer = (await call('', 'POST', '/api/login', { username: 'viewer', password: 'Another-Strong-Pass-7' })).cookie;
  const a = await call(admin, 'POST', '/api/laravel?server=local', { name: 'shop', path: repo });
  assert.equal(a.status, 200, JSON.stringify(a.json)); id = a.json.app.id;
});
after(() => { app.server.close(); process.env.PATH = oldPath; fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(repo, { recursive: true, force: true }); });

test('re-deploy API: preview, run, history, and roll back', async () => {
  sh(seed, `mkdir -p database/migrations && echo m > database/migrations/x.php && echo two >> a.txt && git add -A && git commit -qm second && git push -q origin main`);
  const pv = await call(admin, 'POST', '/api/laravel/redeploy/preview?server=local', { id });
  assert.equal(pv.status, 200, JSON.stringify(pv.json));
  assert.equal(pv.json.behind, 1); assert.equal(pv.json.newMigrations, 1); assert.equal(pv.json.current, 'main');
  const first = pv.json.sha;

  const go = await call(admin, 'POST', '/api/laravel/redeploy?server=local', { id, migrate: true });
  assert.equal(go.status, 200, JSON.stringify(go.json));
  const second = await call(admin, 'POST', '/api/laravel/redeploy?server=local', { id });
  assert.equal(second.status, 409, 'one re-deploy at a time');
  const log = await waitJob(go.json.id);
  assert.match(log.text, /Re-deploy finished/, log.text);
  await new Promise((r) => setTimeout(r, 200));
  const d = await call(admin, 'GET', `/api/laravel/detail?server=local&id=${id}&fresh=1`);
  const rec = d.json.app.redeploys[0];
  assert.equal(rec.status, 'ok'); assert.equal(rec.from, first); assert.notEqual(rec.to, first); assert.equal(rec.migrate, true);
  assert.equal(d.json.app.branch, 'main');
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').trim().split('\n').pop(), 'two');

  const back = await call(admin, 'POST', '/api/laravel/redeploy?server=local', { id, ref: first, rollback: true, composer: false, maintenance: false });
  await waitJob(back.json.id); await new Promise((r) => setTimeout(r, 200));
  const d2 = await call(admin, 'GET', `/api/laravel/detail?server=local&id=${id}&fresh=1`);
  assert.equal(d2.json.app.redeploys[0].status, 'ok'); assert.equal(d2.json.app.redeploys[0].kind, 'commit');
  assert.equal(d2.json.app.redeploys.length, 2);
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').trim(), 'v1');
  const audit = await call(admin, 'GET', '/api/audit?limit=20');
  assert.ok(audit.json.entries.some((e) => e.action === 'laravel_redeploy') && audit.json.entries.some((e) => e.action === 'laravel_rollback'));
});

test('re-deploy API: viewers cannot, and bad input is refused', async () => {
  assert.equal((await call(viewer, 'POST', '/api/laravel/redeploy?server=local', { id })).status, 403);
  assert.equal((await call(viewer, 'POST', '/api/laravel/redeploy/preview?server=local', { id })).status, 403);
  const bad = await call(admin, 'POST', '/api/laravel/redeploy?server=local', { id, ref: 'a;rm -rf /' });
  assert.equal(bad.status, 400);
  assert.equal((await call(admin, 'POST', '/api/laravel/redeploy?server=local', { id: 'nope' })).status, 404);
});
