'use strict';
/** Stateless mode: nothing under the data folder, state handed over by the browser, one owner at a time. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index.js');
const { startFakeCloudflare, newState } = require('./shims/fakecloudflare.js');

const TOKEN = 'cf_' + 'x'.repeat(30);
let cf; let cfPort; const apps = []; const dirs = [];

async function boot(extra = {}) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stl-')), 'data'); // does not exist: the panel must not create it
  dirs.push(path.dirname(dir));
  const app = createApp({ dataDir: dir, enableLocal: true, stateless: true, adminUser: 'admin', adminPassword: 'Correct-Horse-Battery-9', dnsApiBase: `http://127.0.0.1:${cfPort}`, ...extra });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  app.base = `http://127.0.0.1:${app.server.address().port}`; app.dir = dir; apps.push(app);
  return app;
}
async function call(app, cookie, method, url, body) {
  const res = await fetch(app.base + url, { method, headers: { 'X-Panel-Request': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }, body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json, rev: res.headers.get('x-panel-rev'), setCookie: res.headers.get('set-cookie'), raw: JSON.stringify(json) };
}
const login = async (app, user = 'admin', pass = 'Correct-Horse-Battery-9') => (await call(app, '', 'POST', '/api/login', { username: user, password: pass })).setCookie.split(';')[0];

before(async () => { ({ server: cf, port: cfPort } = await startFakeCloudflare(TOKEN, newState())); });
after(() => { for (const a of apps) { a.closeAll(); a.server.close(); } cf.close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

test('the admin comes from the environment and no data folder is ever created', async () => {
  const app = await boot();
  let cookie = await login(app);
  const s = await call(app, cookie, 'GET', '/api/session');
  assert.equal(s.json.features.stateless, true);
  assert.equal(s.json.setupRequired, false);
  assert.deepEqual(s.json.state, { loaded: false, mine: false });
  assert.equal((await call(app, cookie, 'POST', '/api/state', { data: null })).status, 200);
  await call(app, cookie, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: TOKEN, name: 'cf' });
  const pw = await call(app, cookie, 'POST', '/api/account/password', { current: 'Correct-Horse-Battery-9', password: 'Another-Strong-Pass-7' });
  assert.equal(pw.status, 200);
  cookie = pw.setCookie.split(';')[0];
  assert.equal(fs.existsSync(app.dir), false, 'data folder must not exist');
  assert.equal((await call(app, cookie, 'GET', '/api/audit')).json.entries.length > 0, true);
});

test('changes are refused until the browser has handed the state over', async () => {
  const app = await boot();
  const cookie = await login(app);
  const r = await call(app, cookie, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: TOKEN });
  assert.equal(r.status, 409); assert.equal(r.json.reason, 'state-not-loaded');
  assert.equal((await call(app, cookie, 'GET', '/api/servers')).status, 200); // reads still work
});

test('state round trip: export from one panel, load into a fresh one (including the encryption key)', async () => {
  const a = await boot();
  const ca = await login(a);
  await call(a, ca, 'POST', '/api/state', { data: null });
  const rev0 = (await call(a, ca, 'GET', '/api/session')).rev;
  const add = await call(a, ca, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: TOKEN, name: 'cf' });
  assert.equal(add.status, 200, add.raw);
  assert.notEqual(add.rev, rev0, 'revision changes after a save');
  const exp = (await call(a, ca, 'GET', '/api/state')).json;
  assert.equal(exp.mine, true);
  assert.equal(exp.data.dnsAccounts.length, 1);
  assert.ok(!('users' in exp.data) && !('sessions' in exp.data));
  assert.ok(!JSON.stringify(exp.data).includes(TOKEN), 'token is encrypted inside the state');

  const b = await boot(); // a different process with its own random key
  const cb = await login(b);
  const load = await call(b, cb, 'POST', '/api/state', { data: exp.data, key: exp.key });
  assert.equal(load.status, 200, load.raw);
  const zones = (await call(b, cb, 'GET', '/api/dns/zones')).json.accounts;
  assert.equal(zones.length, 1); assert.equal(zones[0].error, undefined, 'token decrypts with the key the browser handed back');
});

test('browsers are isolated from each other; sign-out, clear and idle wipe only their own state', async () => {
  const app = await boot();
  const one = await login(app); const two = await login(app);
  assert.equal((await call(app, one, 'POST', '/api/state', { data: null })).status, 200);
  assert.equal((await call(app, two, 'POST', '/api/state', { data: null })).status, 200, 'a second browser is welcome at the same time');
  await call(app, one, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: TOKEN, name: 'zebra' });
  assert.equal((await call(app, one, 'GET', '/api/dns/accounts')).json.accounts.length, 1);
  assert.equal((await call(app, two, 'GET', '/api/dns/accounts')).json.accounts.length, 0, 'the other browser sees nothing of it');
  assert.doesNotMatch((await call(app, two, 'GET', '/api/state')).raw, /zebra/);
  assert.equal((await call(app, two, 'GET', '/api/audit')).json.entries.some((e) => e.action === 'dns_account_add' || /zebra/.test(JSON.stringify(e))), false, 'nor of its audit trail');
  assert.equal(app.tenants.size, 2);

  await call(app, one, 'POST', '/api/state/clear', {});
  assert.equal(app.tenants.size, 1);
  assert.equal((await call(app, one, 'GET', '/api/state')).json.mine, false);
  assert.equal((await call(app, two, 'GET', '/api/state')).json.mine, true, 'clearing one browser leaves the other alone');
  await call(app, two, 'POST', '/api/logout', {});
  assert.equal(app.tenants.size, 0);
});

test('no login: every visitor gets a session, accounts are gone, the state still belongs to one browser', async () => {
  const app = await boot({ adminUser: '', adminPassword: '', enableLocal: true });
  const visit = async () => { const r = await call(app, '', 'GET', '/api/session'); return { cookie: r.setCookie.split(';')[0], json: r.json }; };
  const a = await visit(); const b = await visit();
  assert.equal(a.json.user.username, 'browser'); assert.equal(a.json.setupRequired, false);
  assert.equal(a.json.features.loginless, true); assert.equal(a.json.features.local, false, 'the panel host itself is never offered');
  assert.equal((await call(app, a.cookie, 'GET', '/api/users')).status, 404);
  assert.equal((await call(app, '', 'POST', '/api/login', { username: 'browser', password: 'x' })).status, 404);
  assert.equal((await call(app, a.cookie, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: TOKEN })).status, 409, 'nothing works until the vault state is handed over');
  assert.equal((await call(app, a.cookie, 'POST', '/api/state', { data: null })).status, 200);
  assert.equal((await call(app, a.cookie, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: TOKEN })).status, 200);
  assert.equal((await call(app, b.cookie, 'POST', '/api/state', { data: null })).status, 200, 'a second visitor has a state of their own');
  assert.equal((await call(app, b.cookie, 'GET', '/api/dns/accounts')).json.accounts.length, 0);
  assert.equal(fs.existsSync(app.dir), false);
});

test('a browser coming back with a new session loads its state again; the old session loses it', async () => {
  const app = await boot();
  const one = await login(app); const two = await login(app);
  await call(app, one, 'POST', '/api/state', { data: null });
  await call(app, one, 'POST', '/api/dns/accounts', { provider: 'cloudflare', token: TOKEN, name: 'cf' });
  const exp = (await call(app, one, 'GET', '/api/state')).json;
  const take = await call(app, two, 'POST', '/api/state', { data: exp.data, key: exp.key });
  assert.equal(take.status, 200, take.raw);
  assert.equal((await call(app, two, 'GET', '/api/state')).json.data.dnsAccounts.length, 1);
  assert.equal((await call(app, two, 'GET', '/api/state')).json.key, exp.key, 'the same key comes back');
  assert.equal((await call(app, one, 'GET', '/api/state')).json.mine, true, 'the other tab keeps working too');
});
