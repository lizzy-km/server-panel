'use strict';
/**
 * One domain, several apps under different paths (/laravel, /react, /next): validators, the generated nginx text,
 * and (when nginx and php-fpm are installed) REAL requests through a real nginx to a real PHP-FPM, a static folder and a Node app.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const os = require('os');
const { spawn, spawnSync, execFile } = require('child_process');
const { renderNginx, cleanSite, cleanRoutes } = require('../server/lib/domains');

const hasBin = (b) => spawnSync('sh', ['-c', `command -v ${b}`]).status === 0;
const FPM = ['php-fpm', 'php-fpm8.3', 'php-fpm8.4', 'php-fpm8.2'].find(hasBin);
const baseCtx = { upstreamUrl: null, tlsActive: false, letsencryptDir: '/etc/letsencrypt', acmeRoot: '/var/www/letsencrypt', logDir: '/var/log/nginx', http2: 'directive', ipv6: false };
const site = (over = {}) => ({ id: 'sid', domain: 'example.com', aliases: [], upstream: { type: 'none' }, forceHttps: true, hsts: false, maxBodyMb: 10, customConfig: '', tls: null, ...over });
const R = {
  next: { kind: 'proxy', path: '/next', url: 'http://127.0.0.1:3000', strip: true },
  react: { kind: 'static', path: '/react', root: '/var/www/react/dist', spa: true, strip: true },
  laravel: { kind: 'php', path: '/laravel', root: '/var/www/shop/public', fastcgi: 'unix:/run/php-fpm/www.sock', strip: true },
};

test('routes: paths are checked and cleaned', () => {
  const ok = cleanRoutes([{ path: '/Laravel/', upstream: { type: 'php', root: '/var/www/a/public', framework: 'laravel' } }, { path: '/admin/panel', upstream: { type: 'url', url: 'http://127.0.0.1:3000' }, strip: false }]);
  assert.deepEqual(ok.map((r) => [r.path, r.strip]), [['/laravel', true], ['/admin/panel', false]]);
  assert.deepEqual(cleanRoutes([]), []); assert.deepEqual(cleanRoutes(null), []);
  const up = { type: 'url', url: 'http://127.0.0.1:3000' };
  for (const bad of ['/', '', 'laravel', '/a b', '/a;b', '/a/../b', '/a//b', '/.well-known', '/.well-known/x', '/' + 'x'.repeat(30) + '/{', '/a/b/c/d/e', '/ä']) assert.throws(() => cleanRoutes([{ path: bad, upstream: up }]), /valid path|reserved/, bad);
  assert.throws(() => cleanRoutes([{ path: '/a', upstream: up }, { path: '/A/', upstream: up }]), /used twice/);
  assert.throws(() => cleanRoutes(Array.from({ length: 13 }, (_, i) => ({ path: `/p${i}`, upstream: up }))), /At most/);
  assert.throws(() => cleanRoutes([{ path: '/a', upstream: { type: 'none' } }]), /Upstream type/, 'a path cannot be "nothing"');
  assert.throws(() => cleanRoutes([{ path: '/a', upstream: { type: 'url', url: 'javascript:alert(1)' } }]), /Upstream/);
  assert.throws(() => cleanRoutes('x'), /list/);
});

test('routes: a site can serve nothing at / only when it has paths (cleanSite accepts both parts)', () => {
  const v = cleanSite({ domain: 'example.com', upstream: { type: 'none' }, routes: [{ path: '/a', upstream: { type: 'url', url: 'http://127.0.0.1:1' } }] });
  assert.equal(v.upstream.type, 'none'); assert.equal(v.routes.length, 1);
});

test('routes: generated nginx text for a proxy, a single-page app and a PHP app', () => {
  const c = renderNginx(site(), { ...baseCtx, routes: [R.next, R.react, R.laravel] });
  assert.match(c, /location = \/next \{\s+return 301 \/next\/\$is_args\$args;/);
  assert.match(c, /location \^~ \/next\/ \{\s+proxy_pass http:\/\/127\.0\.0\.1:3000\/;/, 'the prefix is stripped by a trailing slash');
  assert.match(c, /proxy_set_header X-Forwarded-Prefix \/next;/);
  assert.match(c, /location \^~ \/react\/ \{\s+alias \/var\/www\/react\/dist\/;[\s\S]*try_files \$uri \$uri\/ \/react\/index\.html;/);
  assert.match(c, /location \^~ \/laravel\/ \{\s+alias \/var\/www\/shop\/public\/;/);
  assert.match(c, /fastcgi_param SCRIPT_FILENAME \$request_filename;/);
  assert.match(c, /location @route_laravel \{\s+rewrite \^ \/laravel\/index\.php last;/);
  assert.match(c, /location \/ \{\s+return 404;/, 'nothing at /');
  assert.ok(c.indexOf('location ^~ /next/') < c.indexOf('location / {'), 'paths come before the root location');
});

test('routes: an app built for its base path keeps the prefix (no stripping)', () => {
  const c = renderNginx(site(), { ...baseCtx, routes: [{ ...R.next, strip: false }] });
  assert.match(c, /location = \/next \{\s+proxy_pass http:\/\/127\.0\.0\.1:3000;/);
  assert.match(c, /location \^~ \/next\/ \{\s+proxy_pass http:\/\/127\.0\.0\.1:3000;/);
  assert.ok(!/proxy_pass http:\/\/127\.0\.0\.1:3000\/;/.test(c));
});

test('routes: root app plus paths, in both the plain and the HTTPS server blocks', () => {
  const s = site({ upstream: { type: 'url', url: 'http://127.0.0.1:4000' }, tls: { certName: 'example.com' }, forceHttps: false });
  const c = renderNginx(s, { ...baseCtx, upstreamUrl: 'http://127.0.0.1:4000', tlsActive: true, routes: [R.next] });
  assert.equal(c.match(/location \^~ \/next\//g).length, 2, 'once per server block when HTTP is not forced to HTTPS');
  assert.match(c, /proxy_pass http:\/\/127\.0\.0\.1:4000;/);
  const forced = renderNginx({ ...s, forceHttps: true }, { ...baseCtx, upstreamUrl: 'http://127.0.0.1:4000', tlsActive: true, routes: [R.next] });
  assert.equal(forced.match(/location \^~ \/next\//g).length, 1, 'HTTP only redirects when HTTPS is forced');
});

test('routes: a redirect path', () => {
  const c = renderNginx(site(), { ...baseCtx, routes: [{ kind: 'redirect', path: '/old', url: 'https://new.example.org', permanent: true, strip: true }] });
  assert.match(c, /location \^~ \/old\/ \{\s+return 301 https:\/\/new\.example\.org\$request_uri;/);
});

// ---------------------------------------------------------------------------------------- real nginx + php-fpm
const E2E = hasBin('nginx') && !!FPM && hasBin('curl') && process.getuid && process.getuid() === 0;

// async: the Node backend lives in this very process, so a blocking curl would starve it
const curl = (url, host, extra = []) => new Promise((resolve) => {
  execFile('curl', ['-s', '-i', '-m', '10', '-H', `Host: ${host}`, ...extra, url], { encoding: 'utf8' }, (err, stdout) => {
    const [head, ...rest] = (stdout || '').split('\r\n\r\n');
    const status = Number((head.match(/^HTTP\/\S+ (\d+)/) || [])[1]);
    const headers = Object.fromEntries(head.split('\r\n').slice(1).map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
    resolve({ status, headers, body: rest.join('\r\n\r\n') });
  });
});

test('routes: real nginx + PHP-FPM + Node + static files behind ONE domain', { skip: !E2E && 'needs root, nginx, php-fpm and curl' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-')); fs.chmodSync(dir, 0o755);
  const procs = []; const servers = [];
  const free = () => new Promise((r) => { const s = require('net').createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  try {
    const [nginxPort, fpmPort, nodePort] = [await free(), await free(), await free()];
    // Node app on /next (strip) : answers with what it was asked
    const node = http.createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ url: q.url, prefix: q.headers['x-forwarded-prefix'], host: q.headers.host })); });
    await new Promise((r) => node.listen(nodePort, '127.0.0.1', r)); servers.push(node);
    // React-like single-page app on /react
    fs.mkdirSync(path.join(dir, 'react/assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'react/index.html'), '<html>REACT-INDEX</html>');
    fs.writeFileSync(path.join(dir, 'react/assets/app.js'), 'console.log("REACT-ASSET")');
    // Laravel-like app on /laravel: a front controller that reports what PHP sees
    fs.mkdirSync(path.join(dir, 'shop/public'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'shop/public/index.php'), '<?php header("Content-Type: application/json"); echo json_encode(["uri"=>$_SERVER["REQUEST_URI"],"script"=>$_SERVER["SCRIPT_NAME"],"get"=>$_GET,"file"=>basename($_SERVER["SCRIPT_FILENAME"])]);');
    fs.writeFileSync(path.join(dir, 'shop/public/robots.txt'), 'REAL-FILE');
    fs.writeFileSync(path.join(dir, 'shop/public/.env'), 'SECRET=1');
    spawnSync('chmod', ['-R', 'a+rX', dir]);
    // PHP-FPM
    fs.writeFileSync(path.join(dir, 'fpm.conf'), `[global]\npid = ${dir}/fpm.pid\nerror_log = ${dir}/fpm.log\ndaemonize = no\n[www]\nuser = www-data\ngroup = www-data\nlisten = 127.0.0.1:${fpmPort}\npm = static\npm.max_children = 2\n`);
    const fpm = spawn(FPM, ['-R', '-y', `${dir}/fpm.conf`, '-F'], { stdio: 'ignore' }); procs.push(fpm);
    // nginx: the site generated by the panel
    const conf = renderNginx(site({ domain: 'multi.test' }), {
      ...baseCtx, logDir: dir,
      routes: [{ ...R.next, url: `http://127.0.0.1:${nodePort}` }, { ...R.react, root: `${dir}/react` }, { ...R.laravel, root: `${dir}/shop/public`, fastcgi: `127.0.0.1:${fpmPort}` }],
    }).replace('listen 80;', `listen 127.0.0.1:${nginxPort};`);
    fs.writeFileSync(path.join(dir, 'site.conf'), conf);
    fs.copyFileSync('/etc/nginx/fastcgi_params', path.join(dir, 'fastcgi_params')); // `include fastcgi_params` is relative to the main config
    fs.writeFileSync(path.join(dir, 'nginx.conf'), `user root;\nworker_processes 1;\npid ${dir}/nginx.pid;\nerror_log ${dir}/nginx-error.log;\nevents { worker_connections 64; }\nhttp {\n  access_log off;\n  map $http_upgrade $connection_upgrade { default upgrade; '' close; }\n  client_body_temp_path ${dir}/t1; proxy_temp_path ${dir}/t2; fastcgi_temp_path ${dir}/t3; uwsgi_temp_path ${dir}/t4; scgi_temp_path ${dir}/t5;\n  include /etc/nginx/fastcgi_params;\n  include ${dir}/site.conf;\n}\n`);
    const test = spawnSync('nginx', ['-t', '-c', `${dir}/nginx.conf`], { encoding: 'utf8' });
    assert.equal(test.status, 0, `nginx -t:\n${test.stderr}\n${conf}`);
    procs.push(spawn('nginx', ['-c', `${dir}/nginx.conf`, '-g', 'daemon off;'], { stdio: 'ignore' }));
    for (let i = 0; i < 50; i++) { if ((await curl(`http://127.0.0.1:${nginxPort}/`, 'multi.test')).status) break; await new Promise((r) => setTimeout(r, 100)); }
    // PHP-FPM and the Node app must be accepting connections too, or the first request can race them under load
    for (const p of [fpmPort, nodePort]) {
      for (let i = 0; i < 100; i++) {
        const up = await new Promise((r) => { const sock = require('net').connect(p, '127.0.0.1', () => { sock.destroy(); r(true); }); sock.on('error', () => r(false)); });
        if (up) break; await new Promise((r) => setTimeout(r, 100));
      }
    }
    const get = (p, extra) => curl(`http://127.0.0.1:${nginxPort}${p}`, 'multi.test', extra);

    // / has nothing
    assert.equal((await get('/')).status, 404);
    // /next: Node app, prefix stripped, prefix reported, query kept
    const logs = () => ['nginx-error.log', 'fpm.log'].map((f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8').slice(-1500); } catch { return ''; } }).join('\n---\n');
    const n = await get('/next/api/users?id=7'); assert.equal(n.status, 200, logs());
    assert.deepEqual(JSON.parse(n.body), { url: '/api/users?id=7', prefix: '/next', host: 'multi.test' });
    const nb = await get('/next'); assert.equal(nb.status, 301); assert.equal(nb.headers.location.replace(/^https?:\/\/[^/]+/, ''), '/next/');
    // /react: index, real assets, and any unknown deep link falls back to index.html
    assert.match((await get('/react/')).body, /REACT-INDEX/);
    assert.match((await get('/react/assets/app.js')).body, /REACT-ASSET/);
    assert.match((await get('/react/some/deep/route')).body, /REACT-INDEX/);
    assert.equal((await get('/react')).status, 301);
    // /laravel: front controller gets every unknown path, with the original URI and query; real files are served directly; dotfiles are not
    const l = await get('/laravel/users/5?x=1&y=two'); assert.equal(l.status, 200, l.body);
    const j = JSON.parse(l.body);
    assert.equal(j.uri, '/laravel/users/5?x=1&y=two'); assert.deepEqual(j.get, { x: '1', y: 'two' }); assert.equal(j.file, 'index.php'); assert.equal(j.script, '/laravel/index.php');
    assert.equal(JSON.parse((await get('/laravel/')).body).uri, '/laravel/');
    assert.equal((await get('/laravel/robots.txt')).body, 'REAL-FILE');
    assert.ok([403, 404].includes((await get('/laravel/.env')).status), 'dotfiles are never served');
    assert.ok(!/SECRET/.test((await get('/laravel/.env')).body));
    assert.equal((await get('/laravel')).status, 301);
    // POST with a body reaches PHP too
    const post = await get('/laravel/submit', ['-X', 'POST', '-d', 'a=1']); assert.equal(post.status, 200);
  } finally {
    for (const p of procs.reverse()) { try { p.kill('SIGTERM'); } catch { /* gone */ } }
    for (const s of servers) s.close();
    spawnSync('pkill', ['-f', `${dir}/nginx.conf`]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nginx: port-80 block keeps body limit and custom config when HTTP is not forced; external certs keep their own paths', () => {
  const s = site({ upstream: { type: 'url', url: 'http://127.0.0.1:4000' }, tls: { certName: 'example.com' }, forceHttps: false, maxBodyMb: 77, customConfig: 'add_header X-Test 1;' });
  const c = renderNginx(s, { ...baseCtx, upstreamUrl: 'http://127.0.0.1:4000', tlsActive: true });
  assert.equal(c.match(/client_max_body_size 77m;/g).length, 2);
  assert.equal(c.match(/add_header X-Test 1;/g).length, 2);
  const ext = renderNginx({ ...s, tls: { external: true, certFile: '/etc/ssl/my/chain.pem', keyFile: '/etc/ssl/my/key.pem' } }, { ...baseCtx, upstreamUrl: 'http://127.0.0.1:4000', tlsActive: true });
  assert.match(ext, /ssl_certificate\s+\/etc\/ssl\/my\/chain\.pem;/);
  assert.match(ext, /ssl_certificate_key \/etc\/ssl\/my\/key\.pem;/);
  assert.ok(!/live\/undefined/.test(ext));
});

test('aws: Local Zone availability zones map to their parent region', () => {
  const { parseMetadata } = require('../server/lib/aws');
  const m = (az) => parseMetadata(`instance-id=i-0abc\nplacement/availability-zone=${az}\n`).region;
  assert.equal(m('eu-west-1a'), 'eu-west-1');
  assert.equal(m('us-west-2-lax-1a'), 'us-west-2');
});
