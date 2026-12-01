'use strict';
/** One domain, several apps under paths: the whole flow through the panel API with the REAL nginx (nginx -t) validating what is generated. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createApp } = require('../server/index.js');

const hasNginx = spawnSync('sh', ['-c', 'command -v nginx']).status === 0;
let app; let port; let dir; let admin = ''; let viewer = ''; let oldPath; let site;
const call = (cookie, method, p, body) => new Promise((res) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', 'x-panel-request': '1', cookie } }, (r) => {
    let d = ''; r.on('data', (c) => (d += c));
    r.on('end', () => { if (r.headers['set-cookie']) cookie = r.headers['set-cookie'][0].split(';')[0]; let j; try { j = JSON.parse(d); } catch { j = d; } res({ status: r.statusCode, json: j, cookie }); });
  });
  req.end(body ? JSON.stringify(body) : undefined);
});
const confFile = () => fs.readFileSync(path.join(dir, 'conf.d', 'panel-multi.example.com.conf'), 'utf8');

before(async () => {
  if (!hasNginx) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sra-'));
  oldPath = process.env.PATH;
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/bash\nexit 0\n', { mode: 0o755 }); // nginx "reloads"
  process.env.PATH = `${bin}:${oldPath}`;
  fs.mkdirSync(path.join(dir, 'conf.d')); fs.mkdirSync(path.join(dir, 'log'));
  fs.copyFileSync('/etc/nginx/fastcgi_params', path.join(dir, 'fastcgi_params'));
  fs.writeFileSync(path.join(dir, 'nginx.conf'), `pid ${dir}/nginx.pid;\nerror_log ${dir}/log/error.log;\nevents { worker_connections 8; }\nhttp {\n  access_log off;\n  include ${dir}/conf.d/*.conf;\n}\n`);
  app = createApp({ dataDir: path.join(dir, 'data'), enableLocal: true, secret: 'x', nginxConfDir: path.join(dir, 'conf.d'), nginxLogDir: path.join(dir, 'log'), nginxConf: path.join(dir, 'nginx.conf'), acmeRoot: path.join(dir, 'acme'), phpSocket: 'unix:/run/php/test.sock', phpSocketAuto: false });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;
  admin = (await call('', 'POST', '/api/setup', { setupToken: app.auth.setupToken, username: 'admin', password: 'Correct-Horse-Battery-9' })).cookie;
  app.auth.createUser('viewer', 'Another-Strong-Pass-7', 'viewer');
  viewer = (await call('', 'POST', '/api/login', { username: 'viewer', password: 'Another-Strong-Pass-7' })).cookie;
});
after(() => { if (!hasNginx) return; app.server.close(); process.env.PATH = oldPath; fs.rmSync(dir, { recursive: true, force: true }); });

const opts = { skip: !hasNginx && 'needs nginx' };
const url = (u) => ({ type: 'url', url: u });

test('site paths: create a domain with a root app, then add /laravel, /react and /next', opts, async () => {
  const c = await call(admin, 'POST', '/api/sites?server=local', { domain: 'multi.example.com', upstream: url('http://127.0.0.1:4000') });
  assert.equal(c.status, 200, JSON.stringify(c.json)); site = c.json.site;
  const routes = [
    { path: '/laravel', upstream: { type: 'php', root: '/var/www/shop/public', framework: 'laravel' } },
    { path: '/react', upstream: { type: 'static', root: '/var/www/react/dist', spa: true } },
    { path: '/next', upstream: url('http://127.0.0.1:3000'), strip: true },
  ];
  const u = await call(admin, 'PUT', '/api/sites?server=local', { id: site.id, routes });
  assert.equal(u.status, 200, JSON.stringify(u.json));
  const text = confFile();
  for (const re of [/location \^~ \/laravel\/ \{\s+alias \/var\/www\/shop\/public\/;/, /location \^~ \/react\/ \{\s+alias \/var\/www\/react\/dist\/;/, /location \^~ \/next\/ \{\s+proxy_pass http:\/\/127\.0\.0\.1:3000\/;/, /fastcgi_pass unix:\/run\/php\/test\.sock;/, /proxy_pass http:\/\/127\.0\.0\.1:4000;/]) assert.match(text, re);
  const real = spawnSync('nginx', ['-t', '-c', path.join(dir, 'nginx.conf')], { encoding: 'utf8' });
  assert.equal(real.status, 0, `real nginx rejected it:\n${real.stderr}`);
  const d = await call(admin, 'GET', `/api/sites/detail?server=local&id=${site.id}`);
  assert.deepEqual(d.json.site.routes.map((r) => r.path), ['/laravel', '/react', '/next']);
  assert.match(d.json.site.upstreamLabel, /\+ 3 paths \(\/laravel, \/react, \/next\)/);
});

test('site paths: bad input is refused and the file on the server stays as it was', opts, async () => {
  const before = confFile();
  const send = (routes) => call(admin, 'PUT', '/api/sites?server=local', { id: site.id, routes });
  assert.equal((await send([{ path: '/', upstream: url('http://127.0.0.1:1') }])).status, 400);
  assert.equal((await send([{ path: '/a', upstream: url('http://127.0.0.1:1') }, { path: '/a/', upstream: url('http://127.0.0.1:2') }])).status, 400, 'duplicate');
  assert.equal((await send([{ path: '/a', upstream: { type: 'app', appId: 'nope' } }])).status, 400, 'unknown app');
  assert.equal((await send([{ path: '/a;b', upstream: url('http://127.0.0.1:1') }])).status, 400);
  assert.equal(confFile(), before);
});

test('site paths: "nothing at /" needs at least one path', opts, async () => {
  const bare = await call(admin, 'POST', '/api/sites?server=local', { domain: 'bare.example.com', upstream: { type: 'none' } });
  assert.equal(bare.status, 400); assert.match(bare.json.error, /at least one path/);
  const ok = await call(admin, 'PUT', '/api/sites?server=local', { id: site.id, upstream: { type: 'none' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.match(confFile(), /location \/ \{\s+return 404;/);
  const before = confFile();
  const empty = await call(admin, 'PUT', '/api/sites?server=local', { id: site.id, routes: [] });
  assert.equal(empty.status, 400); assert.equal(confFile(), before, 'a domain cannot be left with nothing at all');
  // remove one path at a time: fine while others remain
  const one = await call(admin, 'PUT', '/api/sites?server=local', { id: site.id, routes: [{ path: '/next', upstream: url('http://127.0.0.1:3000') }] });
  assert.equal(one.status, 200); assert.ok(!/\/laravel/.test(confFile()));
});

test('site paths: viewers cannot change them', opts, async () => {
  assert.equal((await call(viewer, 'PUT', '/api/sites?server=local', { id: site.id, routes: [] })).status, 403);
});
