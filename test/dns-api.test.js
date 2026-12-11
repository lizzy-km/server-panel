'use strict';
/** Domain control through the panel API against a fake Cloudflare API: accounts, records, subdomain → app, mail forwarding, health. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index.js');
const { cleanRecord, cleanRule } = require('../server/lib/dnsprovider.js');

const TOKEN = 'cf_' + 'x'.repeat(30);
let cf; let cfPort; let app; let port; let dir; let admin = ''; let viewer = '';
const { startFakeCloudflare, newState } = require('./shims/fakecloudflare.js');
const cfState = newState();

const call = (cookie, method, p, body) => new Promise((res) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', 'x-panel-request': '1', cookie } }, (r) => {
    let d = ''; r.on('data', (c) => (d += c));
    r.on('end', () => { if (r.headers['set-cookie']) cookie = r.headers['set-cookie'][0].split(';')[0]; let j; try { j = JSON.parse(d); } catch { j = d; } res({ status: r.statusCode, json: j, raw: d, cookie }); });
  });
  req.end(body ? JSON.stringify(body) : undefined);
});
const resolverWith = (map) => () => {
  const get = (k, name) => { const v = (map[name] || {})[k]; if (v === undefined) { const e = new Error('ENODATA'); e.code = 'ENODATA'; return Promise.reject(e); } return Promise.resolve(v); };
  return { resolveNs: (n) => get('ns', n), resolve4: (n) => get('a', n), resolve6: (n) => get('aaaa', n), resolveMx: (n) => get('mx', n), resolveTxt: (n) => get('txt', n), resolveCaa: (n) => get('caa', n) };
};

before(async () => {
  ({ server: cf, port: cfPort } = await startFakeCloudflare(TOKEN, cfState));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnsapi-'));
  app = createApp({ dataDir: dir, enableLocal: true, secret: 'x', cloudflarePages: true, dnsApiBase: `http://127.0.0.1:${cfPort}` });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;
  admin = (await call('', 'POST', '/api/setup', { setupToken: app.auth.setupToken, username: 'admin', password: 'Correct-Horse-Battery-9' })).cookie;
  app.auth.createUser('viewer', 'Another-Strong-Pass-7', 'viewer');
  viewer = (await call('', 'POST', '/api/login', { username: 'viewer', password: 'Another-Strong-Pass-7' })).cookie;
});
after(() => { app.server.close(); cf.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('record and rule forms are validated before anything is sent', () => {
  assert.deepEqual(cleanRecord({ type: 'a', name: 'shop', content: '203.0.113.5', proxied: true }, 'example.com'), { type: 'A', name: 'shop.example.com', content: '203.0.113.5', ttl: 1, proxied: true });
  assert.equal(cleanRecord({ type: 'TXT', name: '@', content: 'v=spf1 -all' }, 'example.com').name, 'example.com');
  assert.equal(cleanRecord({ type: 'MX', name: '@', content: 'Mail.Example.com.', priority: 5 }, 'example.com').content, 'mail.example.com');
  assert.throws(() => cleanRecord({ type: 'A', name: 'x', content: 'not-an-ip' }, 'example.com'), /IPv4/);
  assert.throws(() => cleanRecord({ type: 'CNAME', name: '@', content: 'a.example.net' }, 'example.com'), /bare domain/);
  assert.throws(() => cleanRecord({ type: 'A', name: 'bad name', content: '1.2.3.4' }, 'example.com'), /Invalid record name/);
  assert.throws(() => cleanRecord({ type: 'A', name: 'x', content: '1.2.3.4', ttl: 5 }, 'example.com'), /TTL/);
  assert.throws(() => cleanRecord({ type: 'SOA', name: 'x', content: 'y' }, 'example.com'), /type must be/);
  assert.deepEqual(cleanRule({ address: 'info', to: 'Me@Gmail.com' }, 'example.com'), { catchAll: false, address: 'info@example.com', to: 'me@gmail.com', enabled: true, name: 'Forward info@example.com' });
  assert.equal(cleanRule({ address: '*', to: 'me@gmail.com' }, 'example.com').catchAll, true);
  assert.throws(() => cleanRule({ address: 'info@other.com', to: 'me@gmail.com' }, 'example.com'), /must be at example.com/);
  assert.throws(() => cleanRule({ address: 'info', to: 'nope' }, 'example.com'), /not a valid email/);
  assert.throws(() => cleanRule({ address: 'info', to: 'a@b.com, c@d.com' }, 'example.com'), /one address per rule/);
});

test('only admins can use domain control; a wrong token is refused and nothing is saved', async () => {
  assert.equal((await call(viewer, 'GET', '/api/dns/accounts')).status, 403);
  assert.equal((await call(viewer, 'GET', '/api/dns/zones')).status, 403);
  const bad = await call(admin, 'POST', '/api/dns/accounts', { token: 'z'.repeat(30) });
  assert.equal(bad.status, 400); assert.match(bad.json.error, /rejected the API token/);
  assert.equal((await call(admin, 'POST', '/api/dns/accounts', { token: 'short' })).status, 400);
  assert.equal((await call(admin, 'GET', '/api/dns/accounts')).json.accounts.length, 0);
});

let acc; let zone;
test('connecting an account stores the token encrypted and never returns it', async () => {
  const r = await call(admin, 'POST', '/api/dns/accounts', { name: 'Main', token: TOKEN });
  assert.equal(r.status, 200, r.raw); assert.equal(r.json.zones, 1);
  acc = r.json.account.id;
  assert.ok(!r.raw.includes(TOKEN));
  assert.ok(!(await call(admin, 'GET', '/api/dns/accounts')).raw.includes(TOKEN));
  assert.ok(!fs.readFileSync(path.join(dir, 'panel.json'), 'utf8').includes(TOKEN), 'the token is encrypted at rest');
  assert.ok(!fs.readFileSync(path.join(dir, 'audit.log'), 'utf8').includes(TOKEN));
  const z = await call(admin, 'GET', '/api/dns/zones');
  zone = z.json.accounts[0].zones[0].id;
  assert.equal(z.json.accounts[0].zones[0].name, 'example.com');
});

test('records can be created, changed and deleted', async () => {
  const c = await call(admin, 'POST', '/api/dns/records', { account: acc, zone, record: { type: 'A', name: 'blog', content: '203.0.113.9' } });
  assert.equal(c.status, 200, c.raw); assert.equal(c.json.record.name, 'blog.example.com');
  const bad = await call(admin, 'POST', '/api/dns/records', { account: acc, zone, record: { type: 'A', name: 'blog', content: 'x' } });
  assert.equal(bad.status, 400);
  const u = await call(admin, 'PUT', '/api/dns/records', { account: acc, zone, id: c.json.record.id, record: { type: 'A', name: 'blog', content: '203.0.113.10', ttl: 300 } });
  assert.equal(u.json.record.content, '203.0.113.10'); assert.equal(u.json.record.ttl, 300);
  const l = await call(admin, 'GET', `/api/dns/records?account=${acc}&zone=${zone}`);
  assert.equal(l.json.zone, 'example.com'); assert.equal(l.json.records.length, 1);
  assert.equal((await call(admin, 'DELETE', `/api/dns/records?account=${acc}&zone=${zone}&id=${c.json.record.id}`)).status, 200);
  assert.equal((await call(admin, 'GET', `/api/dns/records?account=${acc}&zone=${zone}`)).json.records.length, 0);
  assert.equal((await call(admin, 'DELETE', `/api/dns/records?account=${acc}&zone=${zone}&id=nope`)).status, 400);
});

test('subdomain → app creates the DNS record and the site, and undoes the record if the site fails', async () => {
  const sid = app.servers.list()[0].id;
  const made = [];
  app.domains.serverIps = async () => ['198.51.100.7'];
  app.domains.create = async (serverId, input) => { made.push(input); if (input.domain === 'fail.example.com') throw Object.assign(new Error('nginx -t failed'), { status: 400 }); return { id: 's1', serverId, domain: input.domain, aliases: [], upstream: input.upstream, tls: null }; };
  const ok = await call(admin, 'POST', `/api/dns/subdomain?server=${sid}`, { account: acc, zone, sub: 'shop', upstream: { type: 'port', port: 3000 } });
  assert.equal(ok.status, 200, ok.raw); assert.equal(ok.json.fqdn, 'shop.example.com');
  assert.deepEqual(made[0], { domain: 'shop.example.com', upstream: { type: 'port', port: 3000 } });
  assert.equal(cfState.records.find((r) => r.name === 'shop.example.com').content, '198.51.100.7');
  // same again: the matching record is kept and the site is refused as already present only if it exists; the record is reused
  const again = await call(admin, 'POST', `/api/dns/subdomain?server=${sid}`, { account: acc, zone, sub: 'shop2', upstream: { type: 'port', port: 3001 } });
  assert.equal(again.status, 200);
  // a different record already there: refused until the caller confirms replacing it
  cfState.records.push({ id: 'rx', type: 'A', name: 'api.example.com', content: '192.0.2.1' });
  const conflict = await call(admin, 'POST', `/api/dns/subdomain?server=${sid}`, { account: acc, zone, sub: 'api', upstream: { type: 'port', port: 3002 } });
  assert.equal(conflict.status, 409); assert.equal(conflict.json.reason, 'record_exists'); assert.match(conflict.json.error, /A → 192\.0\.2\.1/);
  assert.equal(cfState.records.find((r) => r.id === 'rx').content, '192.0.2.1', 'nothing changed');
  const rep = await call(admin, 'POST', `/api/dns/subdomain?server=${sid}`, { account: acc, zone, sub: 'api', upstream: { type: 'port', port: 3002 }, replace: true });
  assert.equal(rep.status, 200); assert.equal(rep.json.replaced, 1);
  assert.equal(cfState.records.filter((r) => r.name === 'api.example.com').length, 1);
  // site creation fails: the DNS record this call made is removed again
  const before = cfState.records.length;
  const fail = await call(admin, 'POST', `/api/dns/subdomain?server=${sid}`, { account: acc, zone, sub: 'fail', upstream: { type: 'port', port: 3003 } });
  assert.equal(fail.status, 400); assert.match(fail.json.error, /nginx -t failed/);
  assert.equal(cfState.records.length, before, 'no stray record');
  assert.equal((await call(admin, 'POST', `/api/dns/subdomain?server=${sid}`, { account: acc, zone, sub: 'bad_name!', upstream: {} })).status, 400);
});

test('subdomains lists what belongs to this server, including sites that still lack a DNS record', async () => {
  const sid = app.servers.list()[0].id;
  app.domains.serverIps = async () => ['198.51.100.7'];
  const keep = app.domains.sites.slice();
  app.domains.sites.push({ id: 's-a', serverId: sid, domain: 'shop.example.com', aliases: [], upstream: { type: 'url' }, tls: { issued: 1 } }, { id: 's-b', serverId: sid, domain: 'norecord.example.com', aliases: [], upstream: { type: 'app' }, tls: null }, { id: 's-c', serverId: sid, domain: 'other.org', aliases: [], upstream: { type: 'app' }, tls: null });
  cfState.records.push({ id: 'o1', type: 'A', name: 'elsewhere.example.com', content: '192.0.2.50' }, { id: 'o2', type: 'TXT', name: 'example.com', content: 'hello' });
  const r = await call(admin, 'GET', `/api/dns/subdomains?server=${sid}&account=${acc}&zone=${zone}`);
  app.domains.sites.length = 0; app.domains.sites.push(...keep);
  assert.equal(r.status, 200, r.raw);
  const by = Object.fromEntries(r.json.items.map((x) => [x.name, x]));
  assert.equal(by['shop.example.com'].here, true); assert.equal(by['shop.example.com'].https, true); assert.equal(by['shop.example.com'].siteId, 's-a');
  assert.equal(by['norecord.example.com'].missing, true); assert.equal(by['norecord.example.com'].siteId, 's-b');
  assert.ok(!by['elsewhere.example.com'], 'records pointing elsewhere are not this server\'s'); assert.ok(!by['other.org'], 'other zones are left out');
  assert.ok(r.json.taken.some((x) => x.name === 'elsewhere.example.com' && x.content === '192.0.2.50'));
  assert.ok(!r.json.taken.some((x) => x.type === 'TXT'));
  assert.deepEqual(r.json.serverIps, ['198.51.100.7']);
});

test('mail forwarding: enable, confirm the destination first, then rules and the catch-all', async () => {
  assert.equal((await call(admin, 'GET', `/api/mail?account=${acc}&zone=${zone}`)).json.status.enabled, false);
  assert.equal((await call(admin, 'POST', '/api/mail/enable', { account: acc, zone })).json.enabled, true);
  // a new destination is not accepted by the rule yet: a confirmation mail is requested first
  const first = await call(admin, 'POST', '/api/mail/rules', { account: acc, zone, rule: { address: 'info', to: 'me@gmail.com' } });
  assert.equal(first.status, 200); assert.equal(first.json.needsVerification, true); assert.equal(first.json.sent, true);
  assert.equal(cfState.rules.length, 0);
  const second = await call(admin, 'POST', '/api/mail/rules', { account: acc, zone, rule: { address: 'info', to: 'me@gmail.com' } });
  assert.equal(second.json.needsVerification, true); assert.equal(second.json.sent, false, 'not asked twice');
  cfState.addresses[0].verified = true; // the person clicked the link
  const ok = await call(admin, 'POST', '/api/mail/rules', { account: acc, zone, rule: { address: 'info', to: 'me@gmail.com' } });
  assert.equal(ok.json.rule.address, 'info@example.com'); assert.equal(ok.json.rule.to, 'me@gmail.com');
  assert.deepEqual(cfState.rules[0].matchers, [{ type: 'literal', field: 'to', value: 'info@example.com' }]);
  const upd = await call(admin, 'POST', '/api/mail/rules', { account: acc, zone, id: ok.json.rule.id, rule: { address: 'info', to: 'me@gmail.com', enabled: false } });
  assert.equal(upd.json.rule.enabled, false);
  const all = await call(admin, 'POST', '/api/mail/rules', { account: acc, zone, rule: { address: '*', to: 'me@gmail.com' } });
  assert.equal(all.json.rule.catchAll, true);
  const st = (await call(admin, 'GET', `/api/mail?account=${acc}&zone=${zone}`)).json;
  assert.equal(st.rules.length, 1); assert.equal(st.rules[0].destinationConfirmed, true); assert.equal(st.catchAll.catchAll, true); assert.equal(st.addresses[0].verified, true);
  assert.equal((await call(admin, 'PUT', '/api/mail/catchall', { account: acc, zone, enabled: true })).json.rule.action, 'drop');
  assert.equal((await call(admin, 'DELETE', `/api/mail/rules?account=${acc}&zone=${zone}&id=${ok.json.rule.id}`)).status, 200);
  assert.equal(cfState.rules.length, 0);
  assert.equal((await call(admin, 'POST', '/api/mail/rules', { account: acc, zone, rule: { address: 'x', to: 'bad' } })).status, 400);
});

test('health check explains what is missing and offers the record that fixes it', async () => {
  const sid = app.servers.list()[0].id;
  app.domains.serverIps = async () => ['198.51.100.7'];
  app.dnsm.config.dnsResolverFactory = resolverWith({
    'example.com': { ns: ['ann.ns.cloudflare.com'], a: ['198.51.100.7'], mx: [{ priority: 1, exchange: 'route1.mx.cloudflare.net' }], txt: [['v=spf1 include:_spf.mx.cloudflare.net ~all']] },
    'cf2024-1._domainkey.example.com': { txt: [['v=DKIM1; p=abc']] },
  });
  const r = await call(admin, 'GET', `/api/dns/health?server=${sid}&domain=example.com&account=${acc}&zone=${zone}`);
  assert.equal(r.status, 200, r.raw);
  const by = Object.fromEntries(r.json.checks.map((c) => [c.id, c]));
  assert.equal(by.ns.status, 'ok'); assert.equal(by.a.status, 'ok'); assert.equal(by.mx.status, 'ok'); assert.equal(by.spf.status, 'ok'); assert.equal(by.dkim.status, 'ok');
  assert.equal(by.dmarc.status, 'info'); assert.deepEqual(by.dmarc.fix, { type: 'TXT', name: '_dmarc.example.com', content: 'v=DMARC1; p=none' });
  // broken: wrong nameservers, no A, two SPF records, CAA excluding Let's Encrypt
  app.dnsm.config.dnsResolverFactory = resolverWith({ 'example.com': { ns: ['ns1.oldhost.net'], txt: [['v=spf1 a ~all'], ['v=spf1 mx ~all']], caa: [{ critical: 0, issue: 'digicert.com' }] } });
  const bad = (await call(admin, 'GET', `/api/dns/health?server=${sid}&domain=example.com&account=${acc}&zone=${zone}`)).json;
  const b2 = Object.fromEntries(bad.checks.map((c) => [c.id, c]));
  assert.equal(b2.ns.status, 'bad'); assert.match(b2.ns.detail, /ns1\.oldhost\.net/); assert.equal(b2.a.status, 'warn'); assert.deepEqual(b2.a.fix, { type: 'A', name: 'example.com', content: '198.51.100.7' });
  assert.equal(b2.spf.status, 'bad'); assert.equal(b2.caa.status, 'bad'); assert.equal(bad.worst, 'bad');
  assert.equal((await call(admin, 'GET', `/api/dns/health?server=${sid}&domain=${encodeURIComponent('bad domain')}`)).status, 400);
});

test('removing the account forgets the token; changes are in the audit log without secrets', async () => {
  assert.equal((await call(admin, 'DELETE', `/api/dns/accounts?id=${acc}`)).status, 200);
  assert.equal((await call(admin, 'GET', '/api/dns/accounts')).json.accounts.length, 0);
  assert.equal((await call(admin, 'GET', `/api/dns/records?account=${acc}&zone=${zone}`)).status, 404);
  let log = '';
  for (let i = 0; i < 40; i++) { log = fs.readFileSync(path.join(dir, 'audit.log'), 'utf8'); if (log.includes('dns_account_remove')) break; await new Promise((r) => setTimeout(r, 50)); } // the audit log is written asynchronously
  for (const a of ['dns_account_add', 'dns_record_create', 'dns_subdomain', 'mail_rule', 'dns_account_remove']) assert.ok(log.includes(a), a);
  assert.ok(!log.includes(TOKEN));
});

test('a browser-held token: the panel stores only a reference, works while unlocked, and is locked after lock/logout', async () => {
  const ref = 'bv:' + require('crypto').randomUUID();
  // not registered yet: refused, nothing saved
  const before = (await call(admin, 'GET', '/api/dns/accounts')).json.accounts.length;
  const early = await call(admin, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: ref, name: 'browser' });
  assert.equal(early.status, 409); assert.match(early.json.error, /locked/);
  assert.equal((await call(viewer, 'POST', '/api/secrets', { id: ref, value: TOKEN })).status, 403);
  assert.equal((await call(admin, 'POST', '/api/secrets', { id: 'nope', value: TOKEN })).status, 400);
  assert.equal((await call(admin, 'POST', '/api/secrets', { id: ref, value: TOKEN })).status, 200);
  const ok = await call(admin, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: ref, name: 'browser' });
  assert.equal(ok.status, 200, ok.raw);
  const id = ok.json.account.id;
  assert.equal((await call(admin, 'GET', '/api/dns/accounts')).json.accounts.length, before + 1);
  // on disk: the reference only, never the token
  const disk = JSON.stringify(app.store.data);
  assert.ok(disk.includes(ref)); assert.ok(!disk.includes(TOKEN));
  const zonesOf = async () => (await call(admin, 'GET', '/api/dns/zones')).json.accounts.find((a) => a.account.id === id);
  assert.equal((await zonesOf()).error, undefined);
  // the panel can tell which references it still uses
  const other = 'bv:' + require('crypto').randomUUID();
  await call(admin, 'POST', '/api/secrets', { id: other, value: 'unused-secret-value' });
  assert.deepEqual((await call(admin, 'POST', '/api/secrets/referenced', { ids: [ref, other] })).json.referenced, [ref]);
  assert.equal(app.vault.held.has(other), false);
  // lock: the account stays listed but cannot be used until the browser unlocks again
  assert.equal((await call(admin, 'POST', '/api/servers/private/lock', {})).status, 200);
  assert.match((await zonesOf()).error, /locked/);
  await call(admin, 'POST', '/api/secrets', { items: [{ id: ref, value: TOKEN }] });
  assert.equal((await zonesOf()).error, undefined);
  // idle eviction
  app.vault.sweepHeld(() => true, -1);
  assert.match((await zonesOf()).error, /locked/);
});

test('an account-owned token (its /user/tokens/verify answers 403) can still be connected; a token that cannot list zones is explained', async () => {
  cfState.accountToken = true;
  try {
    const r = await call(admin, 'POST', '/api/dns/accounts', { name: 'Account token', token: TOKEN });
    assert.equal(r.status, 200, r.raw); assert.equal(r.json.zones >= 1, true);
    await call(admin, 'DELETE', `/api/dns/accounts?id=${r.json.account.id}`);
  } finally { cfState.accountToken = false; }
  // a 403 on a real call names the endpoint and the permissions that are needed
  const { CloudflareProvider } = require('../server/lib/dnsprovider');
  const p = new CloudflareProvider(TOKEN, { base: `http://127.0.0.1:${cfPort}`, fetch: async () => new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }), { status: 403 }) });
  await assert.rejects(() => p.zones(), (e) => e.status === 403 && /code 10000/.test(e.message) && /GET \/zones/.test(e.message) && /Zone . Zone . Read/.test(e.message));
});

test('a 403 names the permission that call needs (Email Routing differs from DNS)', async () => {
  const { CloudflareProvider } = require('../server/lib/dnsprovider');
  const p = new CloudflareProvider(TOKEN, { base: 'http://x', fetch: async () => new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }), { status: 403 }) });
  await assert.rejects(() => p.call('GET', '/accounts/abc123/email/routing/addresses?per_page=100'), (e) => /Account . Email Routing Addresses . Edit/.test(e.message) && /accounts\/<id>\/email/.test(e.message) && !/abc123/.test(e.message));
  await assert.rejects(() => p.call('GET', '/zones/z9/email/routing'), (e) => /Zone . Email Routing Rules . Edit/.test(e.message));
  await assert.rejects(() => p.call('POST', '/zones/z9/dns_records', {}), (e) => /Zone . DNS . Edit/.test(e.message));
});

test('Cloudflare Pages: accounts, projects, deployments, domains through the panel API', async () => {
  const acc = (await call(admin, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: TOKEN, name: 'pg' })).json.account.id;
  const a = await call(admin, 'GET', '/api/pages/accounts');
  assert.equal(a.status, 200);
  const cfAcc = a.json.accounts.find((x) => x.account.id === acc).cf.find((c) => c.id === 'acc1');
  assert.equal(cfAcc.name, 'My Account');
  const base = `account=${acc}&cf=acc1`;
  assert.equal((await call(viewer, 'GET', `/api/pages/projects?${base}`)).status, 403);
  assert.equal((await call(admin, 'POST', '/api/pages/projects', { account: acc, cf: 'acc1', name: 'Bad Name!' })).status, 400);
  const made = await call(admin, 'POST', '/api/pages/projects', { account: acc, cf: 'acc1', name: 'site-one', productionBranch: 'main' });
  assert.equal(made.status, 200); assert.equal(made.json.productionBranch, 'main');
  assert.deepEqual((await call(admin, 'GET', `/api/pages/projects?${base}`)).json.projects.map((p) => p.name), ['site-one']);
  const deps = (await call(admin, 'GET', `/api/pages/deployments?${base}&project=site-one`)).json.deployments;
  assert.equal(deps[0].commit, 'abcdef12');
  assert.equal((await call(admin, 'POST', '/api/pages/deploy', { account: acc, cf: 'acc1', project: 'site-one', branch: 'dev' })).json.branch, 'dev');
  assert.equal((await call(admin, 'POST', '/api/pages/rollback', { account: acc, cf: 'acc1', project: 'site-one', id: 'd1' })).status, 200);
  assert.equal((await call(admin, 'POST', '/api/pages/retry', { account: acc, cf: 'acc1', project: 'site-one', id: 'd1' })).status, 200);
  assert.equal((await call(admin, 'DELETE', `/api/pages/deployments?${base}&project=site-one&id=d1`)).status, 200);
  assert.equal((await call(admin, 'POST', '/api/pages/domains', { account: acc, cf: 'acc1', project: 'site-one', domain: 'not a domain' })).status, 400);
  assert.equal((await call(admin, 'POST', '/api/pages/domains', { account: acc, cf: 'acc1', project: 'site-one', domain: 'WWW.Example.com' })).json.name, 'www.example.com');
  assert.equal((await call(admin, 'GET', `/api/pages/domains?${base}&project=site-one`)).json.domains.length, 1);
  assert.equal((await call(admin, 'DELETE', `/api/pages/domains?${base}&project=site-one&domain=www.example.com`)).status, 200);
  assert.equal((await call(admin, 'DELETE', `/api/pages/projects?${base}&project=site-one&confirm=nope`)).status, 400);
  assert.equal((await call(admin, 'DELETE', `/api/pages/projects?${base}&project=site-one&confirm=site-one`)).status, 200);
  assert.equal((await call(admin, 'GET', `/api/pages/projects?${base}`)).json.projects.length, 0);
});

test('Cloudflare Pages can be hidden (it is off unless PANEL_CF_PAGES=true)', async () => {
  const acc = app.dnsm.accounts.find((a) => a.name === 'pg').id;
  app.config.cloudflarePages = false;
  try {
    assert.equal((await call(admin, 'GET', '/api/pages/accounts')).status, 404);
    assert.equal((await call(admin, 'GET', `/api/pages/projects?account=${acc}&cf=acc1`)).status, 404);
    assert.equal((await call(admin, 'POST', '/api/pages/projects', { account: acc, cf: 'acc1', name: 'x' })).status, 404);
    assert.equal((await call(admin, 'GET', '/api/session')).json.features.cloudflarePages, false);
  } finally { app.config.cloudflarePages = true; }
  assert.equal((await call(admin, 'GET', '/api/pages/accounts')).status, 200);
});

test('Cloudflare Pages: upload a folder (stage files, hash, upload missing, create deployment)', async () => {
  const acc = app.dnsm.accounts.find((a) => a.name === 'pg').id;
  const raw = (cookie, p, buf) => new Promise((res) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: p, headers: { 'content-type': 'application/octet-stream', 'x-panel-request': '1', cookie } }, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => res({ status: r.statusCode, json: JSON.parse(d || '{}') })); });
    req.end(buf);
  });
  await call(admin, 'POST', '/api/pages/projects', { account: acc, cf: 'acc1', name: 'up-site' });
  assert.equal((await call(viewer, 'POST', '/api/pages/upload/start')).status, 403);
  const id = (await call(admin, 'POST', '/api/pages/upload/start')).json.id;
  assert.equal((await raw(admin, `/api/pages/upload/file?id=${id}&path=${encodeURIComponent('../evil.txt')}`, Buffer.from('x'))).status, 400);
  assert.equal((await raw(admin, `/api/pages/upload/file?id=${id}&path=index.html`, Buffer.from('<h1>hi</h1>'))).status, 200);
  assert.equal((await raw(admin, `/api/pages/upload/file?id=${id}&path=${encodeURIComponent('assets/app.js')}`, Buffer.from('console.log(1)'))).status, 200);
  assert.equal((await raw(admin, `/api/pages/upload/file?id=${id}&path=assets/copy.js`, Buffer.from('console.log(1)'))).status, 200);
  assert.equal((await raw(admin, `/api/pages/upload/file?id=${id}&path=_redirects`, Buffer.from('/a /b 301'))).status, 200);
  const pub = await call(admin, 'POST', '/api/pages/upload/publish', { id, account: acc, cf: 'acc1', project: 'up-site', branch: 'main' });
  assert.equal(pub.status, 200, pub.raw);
  assert.equal(pub.json.files, 3); assert.equal(pub.json.uploaded, 2, 'identical files are uploaded once');
  const up = cfState.uploads;
  assert.deepEqual(up.uploaded.map((f) => f.metadata.contentType).sort(), ['text/html', 'text/javascript']);
  assert.ok(up.uploaded.every((f) => /^[0-9a-f]{32}$/.test(f.key) && f.base64 === true));
  assert.match(cfState.lastMultipart, /name="manifest"/);
  assert.ok(cfState.lastMultipart.includes('"/index.html"') && cfState.lastMultipart.includes('"/assets/app.js"') && !cfState.lastMultipart.includes('"/_redirects"'));
  assert.match(cfState.lastMultipart, /name="_redirects"/);
  assert.match(cfState.lastMultipart, /name="branch"[\s\S]*main/);
  assert.equal((await call(admin, 'POST', '/api/pages/upload/publish', { id, account: acc, cf: 'acc1', project: 'up-site' })).status, 404, 'the staged upload is gone after publishing');
  // a second upload of the same files sends nothing new
  const id2 = (await call(admin, 'POST', '/api/pages/upload/start')).json.id;
  await raw(admin, `/api/pages/upload/file?id=${id2}&path=index.html`, Buffer.from('<h1>hi</h1>'));
  assert.equal((await call(admin, 'POST', '/api/pages/upload/publish', { id: id2, account: acc, cf: 'acc1', project: 'up-site' })).json.uploaded, 0);
  // a worker bundle is refused
  const id3 = (await call(admin, 'POST', '/api/pages/upload/start')).json.id;
  await raw(admin, `/api/pages/upload/file?id=${id3}&path=_worker.js`, Buffer.from('x'));
  assert.equal((await call(admin, 'POST', '/api/pages/upload/publish', { id: id3, account: acc, cf: 'acc1', project: 'up-site' })).status, 400);
});

test('Cloudflare Pages: create a project connected to a Git repository', async () => {
  const acc = app.dnsm.accounts.find((a) => a.name === 'pg').id;
  const mk = (git) => call(admin, 'POST', '/api/pages/projects', { account: acc, cf: 'acc1', name: 'git-site', productionBranch: 'main', git });
  assert.equal((await mk({ provider: 'bitbucket', owner: 'o', repo: 'r' })).status, 400);
  assert.equal((await mk({ provider: 'github', owner: 'o', repo: 'bad repo' })).status, 400);
  assert.equal((await mk({ provider: 'github', owner: 'o', repo: 'r', rootDir: '../x' })).status, 400);
  const r = await mk({ provider: 'github', owner: 'my-org', repo: 'my-site', buildCommand: 'npm run build', outputDir: '/dist/', rootDir: '' });
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.git, 'my-org/my-site');
  const made = cfState.pages.projects.find((p) => p.name === 'git-site');
  assert.equal(made.source.type, 'github');
  assert.equal(made.source.config.repo_name, 'my-site');
  assert.deepEqual(made.build_config, { build_command: 'npm run build', destination_dir: 'dist', root_dir: '' });
});
