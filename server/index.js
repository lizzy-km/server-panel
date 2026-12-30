'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./config');
const os = require('os');
const { JsonStore, AuditLog, MemoryStore, MemoryAudit } = require('./lib/store');
const { AsyncLocalStorage } = require('async_hooks');
const { snapshot: stateSnapshot } = require('./lib/state');
const { Auth, httpError, safeEq, verifyPassword } = require('./lib/auth');
const { Vault } = require('./lib/vault');
const { ServerRegistry } = require('./lib/servers');
const { sendJson, readJson, parseCookies, serveStatic, applyHeaders } = require('./lib/http');
const sys = require('./lib/sys');
const ops = require('./lib/ops');
const pkg = require('./lib/pkg');
const { DeployManager } = require('./lib/deploy');
const { DomainManager } = require('./lib/domains');
const { DnsManager } = require('./lib/dnsmanager');
const { LaravelManager } = require('./lib/laravel');
const { DatabaseManager } = require('./lib/databases');
const { BackupManager } = require('./lib/backups');
const { ComposeManager } = require('./lib/compose');
const { RegistryManager } = require('./lib/registry');
const swap = require('./lib/swap');
const storage = require('./lib/storage');
const claudeWorker = require('./lib/claudeworker');
const claudeApi = require('./lib/claudeapi');
const claudeSkills = require('./lib/claudeskills');
const pins = require('../public/pins.js'); // the same module the Files page uses, so what is stored is checked by the rules the page follows
const { SecurityManager } = require('./lib/security');
const { SshConfigManager } = require('./lib/sshconfig');
const { ClaudeManager } = require('./lib/claude');
const { MysqlPanel } = require('./lib/mysqlpanel');
const zlib = require('zlib');
const power = require('./lib/power');
const { summarizeFile } = require('./lib/nginxparse');
const { readBody } = require('./lib/http');

const COOKIE = 'panel_session';

/** Set or add KEY=value lines in .env text without touching anything else (comments, order, other keys). */
function mergeEnvText(text, vars) {
  let out = String(text);
  for (const [k, v] of Object.entries(vars)) {
    const line = `${k}=${/[\s"'#\\]/.test(v) ? `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : v}`;
    const re = new RegExp(`^${k}=.*$`, 'm');
    out = re.test(out) ? out.replace(re, () => line) : out.replace(/\n*$/, '\n') + line + '\n';
  }
  return out;
}

function createApp(overrides = {}) {
  const config = { ...loadConfig(), ...overrides };
  const defaults = {
    users: [], sessions: {}, servers: [], apps: [], sites: [], deploys: [], laravel: [], registries: [], filePins: {}, backups: [], claudeContent: [], dnsAccounts: [], dbconns: [], settings: { alerts: { cpu: 90, mem: 90, disk: 90 } },
  };
  // stateless: nothing is written under the data folder; scratch files (deploy logs, DB safety dumps) go to a temp folder removed on exit
  if (config.stateless) {
    config.workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-work-'));
    process.once('exit', () => { try { fs.rmSync(config.workDir, { recursive: true, force: true }); } catch { /* ignore */ } });
  } else config.workDir = config.dataDir;
  // Stateless mode is multi-tenant: every signed-in browser session that hands over its encrypted state gets a tenant of its own (own store,
  // vault key, audit ring and managers). Login accounts and sessions are shared and are never part of any tenant. The handlers below keep
  // using the plain names (store, servers, deploy, ...): those resolve to the tenant of the request being served.
  const tenantDefaults = { ...defaults }; delete tenantDefaults.users; delete tenantDefaults.sessions;
  const fileStore = config.stateless ? null : new JsonStore(path.join(config.dataDir, 'panel.json'), defaults);
  const authStore = config.stateless ? new MemoryStore({ users: [], sessions: {} }) : fileStore;
  const authVault = new Vault(config.dataDir, config.secret, { memory: config.stateless });
  const auth = new Auth(authStore, { sessionHours: config.sessionHours, setupToken: config.setupToken });
  if (config.stateless && config.adminUser && config.adminPassword && auth.needsSetup()) auth.createUser(config.adminUser, config.adminPassword, 'admin');
  // No login: with everything kept in the browser the passphrase is the only gate. Every visitor gets a session of one built-in admin
  // with a state of their own, and managing the panel's own host is switched off.
  config.loginless = config.stateless && !config.adminUser;
  let openUser = null;
  if (config.loginless) {
    config.enableLocal = false;
    openUser = auth.createUser('browser', require('crypto').randomBytes(24).toString('base64url') + 'aA1', 'admin');
  }
  auth.vault = authVault;
  const sha = (t) => require('crypto').createHash('sha256').update(String(t)).digest('hex');
  const stateAlive = (h) => { const s = authStore.data.sessions[h]; return !!s && s.expires > Date.now(); };

  function makeTenant() {
    const t = { owner: null, lastUsed: Date.now() };
    t.store = config.stateless ? new MemoryStore(tenantDefaults) : fileStore;
    t.audit = config.stateless ? new MemoryAudit() : new AuditLog(path.join(config.dataDir, 'audit.log'));
    t.vault = config.stateless ? new Vault(config.dataDir, config.secret, { memory: true }) : authVault;
    const { store, vault } = t;
    t.servers = new ServerRegistry({ store, vault, config });
    t.servers.sessionAlive = stateAlive;
    t.deploy = new DeployManager({ store, vault, servers: t.servers, config });
    t.domains = new DomainManager({ store, servers: t.servers, deploy: t.deploy, config });
    t.dnsm = new DnsManager({ store, vault, domains: t.domains, config });
    t.laravel = new LaravelManager({ store, servers: t.servers, config, runner: t.deploy.runner });
    t.databases = new DatabaseManager({ servers: t.servers, config });
    t.claude = new ClaudeManager({ store, servers: t.servers, runner: t.deploy.runner, databases: t.databases });
    t.compose = new ComposeManager({ config });
    t.registry = new RegistryManager({ store, vault });
    t.sshconfig = new SshConfigManager({ servers: t.servers, config });
    t.mysqlp = new MysqlPanel({ store, vault, servers: t.servers, config });
    t.security = new SecurityManager({ servers: t.servers, config, ssh: t.sshconfig });
    t.backups = new BackupManager({ store, vault, servers: t.servers, config, databases: t.databases, deploy: t.deploy });
    // an app's port changed and a deploy has made the new port live: repoint nginx sites that proxy to it
    t.deploy.onPortChanged = async (app) => {
      for (const site of t.domains.sites.filter((x) => x.serverId === app.serverId && x.upstream.type === 'app' && x.upstream.appId === app.id)) {
        await t.domains.apply(site);
        t.audit.write({ user: 'system', action: 'site_apply', detail: `${site.domain} repointed to port ${app.port}`, server: t.servers.entry(app.serverId).host.name });
      }
    };
    t.dispose = () => { try { t.mysqlp.closeAll(); } catch { /* ignore */ } t.servers.closeAll(); };
    return t;
  }
  const base = makeTenant(); // the one tenant when state lives on disk; in stateless mode the empty one every browser sees before it loads its state
  const tenants = new Map(); // stateless: session hash -> tenant
  const als = new AsyncLocalStorage();
  const cur = () => als.getStore() || base;
  const tenantProxy = (k) => new Proxy({}, {
    get(_, p) { const o = cur()[k]; const v = o[p]; return typeof v === 'function' ? v.bind(o) : v; },
    set(_, p, v) { cur()[k][p] = v; return true; },
    has(_, p) { return p in cur()[k]; },
  });
  const [store, audit, vault, servers, deploy, domains, dnsm, laravel, databases, compose, registry, sshconfig, mysqlp, security, backups, claude] = [
    'store', 'audit', 'vault', 'servers', 'deploy', 'domains', 'dnsm', 'laravel', 'databases', 'compose', 'registry', 'sshconfig', 'mysqlp', 'security', 'backups', 'claude',
  ].map(tenantProxy);
  const tenantOf = (token) => (config.stateless && token ? tenants.get(sha(token)) || null : null);
  const hasState = (token) => !!tenantOf(token);
  const dropTenant = (hash) => { const t = tenants.get(hash); if (t) { tenants.delete(hash); t.dispose(); } };
  const MAX_TENANTS = 200;
  const stateSweep = config.stateless ? setInterval(() => {
    const idle = config.privateIdleMinutes * 60000;
    for (const [h, t] of [...tenants]) if (!stateAlive(h) || Date.now() - t.lastUsed > idle) dropTenant(h);
  }, 30000) : null;
  if (stateSweep && stateSweep.unref) stateSweep.unref();
  const closeEverything = () => { for (const h of [...tenants.keys()]) dropTenant(h); base.dispose(); };
  auth.ensureSetupToken();

  // ---- route table ----
  // perm: 'public' | 'user' (any signed-in user) | 'admin'
  // scoped routes act on one managed server, chosen with ?server=<id>; they get ctx.srv
  const routes = [];
  const route = (method, p, perm, handler) => routes.push({ method, p, perm, handler, scoped: false });
  const scoped = (method, p, perm, handler) => routes.push({ method, p, perm, handler, scoped: true });

  const q = (ctx, k, d = '') => ctx.url.searchParams.get(k) ?? d;
  const note = (ctx, action, detail) => audit.write({
    user: ctx.user ? ctx.user.username : null, ip: ctx.ip, action, detail,
    server: ctx.srv ? ctx.srv.host.name : undefined,
  });

  // --- session / auth ---
  // which code is running (a restart is needed after updating the files)
  const appVersion = (() => {
    let v = require('../package.json').version;
    try { const sha = require('child_process').execFileSync('git', ['-C', path.join(__dirname, '..'), 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); if (sha) v += ` · ${sha}`; } catch { /* not a git checkout */ }
    return v;
  })();
  // where the first-run token can be found, so the setup screen can say so (only while setup is open)
  const runtimeHow = (() => {
    if (config.setupToken) return { how: 'env' };
    try { const m = /([A-Za-z0-9@._-]+\.service)/.exec(fs.readFileSync('/proc/self/cgroup', 'utf8')); if (m && process.env.INVOCATION_ID) return { how: 'systemd', unit: m[1].replace(/\.service$/, '') }; } catch { /* not systemd, or not Linux */ }
    try { if (fs.existsSync('/.dockerenv')) return { how: 'docker' }; } catch { /* ignore */ }
    return { how: 'terminal' };
  })();
  route('GET', '/api/session', 'public', async (ctx) => {
    if (config.loginless && !ctx.user) {
      auth.prune();
      if (Object.keys(authStore.data.sessions).length > 500) throw httpError(429, 'Too many open sessions. Try again later.');
      ctx.setCookie = auth.createSession(openUser.id);
      ctx.user = openUser; ctx.token = ctx.setCookie;
    }
    return sessionInfo(ctx);
  });
  const sessionInfo = (ctx) => ({
    setupRequired: auth.needsSetup(),
    setupHelp: auth.needsSetup() ? runtimeHow : undefined,
    user: ctx.user ? auth.publicUser(ctx.user) : null,
    features: { exec: config.enableExec, local: config.enableLocal, vault: vault.source, stateless: config.stateless, loginless: !!config.loginless, cloudflarePages: config.cloudflarePages !== false },
    state: config.stateless ? { loaded: hasState(ctx.token), mine: hasState(ctx.token) } : undefined,
    version: appVersion,
  });

  route('POST', '/api/setup', 'public', async (ctx) => {
    if (!auth.needsSetup()) throw httpError(403, 'Setup already completed');
    auth.checkThrottle(ctx.ip);
    const b = await readJson(ctx.req);
    if (!auth.setupToken || !safeEq(b.setupToken || '', auth.setupToken)) {
      auth.recordFailure(ctx.ip);
      throw httpError(403, 'Invalid setup token (see the server console)');
    }
    const user = auth.createUser(b.username, b.password, 'admin');
    auth.setupToken = null;
    ctx.setCookie = auth.createSession(user.id);
    audit.write({ user: user.username, ip: ctx.ip, action: 'setup', detail: 'initial admin created' });
    return { user: auth.publicUser(user) };
  });

  route('POST', '/api/login', 'public', async (ctx) => {
    const b = await readJson(ctx.req);
    try {
      const r = auth.login(ctx.ip, b.username, b.password, b.code);
      if (r.needs2fa) return { needs2fa: true };
      const { user, token } = r;
      ctx.setCookie = token;
      audit.write({ user: user.username, ip: ctx.ip, action: 'login' });
      return { user: auth.publicUser(user) };
    } catch (e) {
      audit.write({ user: String(b.username || '').slice(0, 64), ip: ctx.ip, action: 'login_failed' });
      throw e;
    }
  });

  route('POST', '/api/logout', 'user', async (ctx) => {
    if (config.stateless && ctx.token) dropTenant(sha(ctx.token));
    if (ctx.token) servers.dropOwner(require('crypto').createHash('sha256').update(String(ctx.token)).digest('hex'));
    auth.destroySession(ctx.token);
    ctx.clearCookie = true;
    note(ctx, 'logout');
    return { ok: true };
  });

  // two-step verification (authenticator app)
  route('POST', '/api/account/2fa/start', 'user', async (ctx) => {
    const b = await readJson(ctx.req);
    if (!verifyPassword(String(b.password || ''), ctx.user.hash)) throw httpError(403, 'Password is incorrect');
    return auth.beginTotp(ctx.user);
  });
  route('POST', '/api/account/2fa/enable', 'user', async (ctx) => {
    const b = await readJson(ctx.req);
    const recovery = auth.enableTotp(ctx.user, b.code);
    note(ctx, 'two_step_on');
    return { recovery };
  });
  route('POST', '/api/account/2fa/disable', 'user', async (ctx) => {
    const b = await readJson(ctx.req);
    if (!verifyPassword(String(b.password || ''), ctx.user.hash)) throw httpError(403, 'Password is incorrect');
    if (!auth.verifySecondFactor(ctx.user, b.code)) throw httpError(403, 'Enter a current code or a recovery code to turn it off');
    auth.disableTotp(ctx.user);
    note(ctx, 'two_step_off');
    return { ok: true };
  });
  route('POST', '/api/users/2fa/reset', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const u = auth.users.find((x) => x.id === b.id);
    if (!u) throw httpError(404, 'Unknown user');
    auth.disableTotp(u); auth.revokeSessions(u.id);
    note(ctx, 'two_step_reset', u.username);
    return { ok: true };
  });

  route('POST', '/api/account/password', 'user', async (ctx) => {
    const b = await readJson(ctx.req);
    if (!verifyPassword(String(b.current || ''), ctx.user.hash)) throw httpError(403, 'Current password is incorrect');
    auth.setPassword(ctx.user.id, b.password);
    ctx.setCookie = auth.createSession(ctx.user.id);
    note(ctx, 'password_change');
    return { ok: true };
  });

  // --- stateless mode: the browser keeps the encrypted configuration, the panel holds it in memory for one signed-in session ---
  route('GET', '/api/state', 'admin', async (ctx) => {
    if (!config.stateless) return { stateless: false };
    const t = tenantOf(ctx.token);
    return { stateless: true, loaded: !!t, mine: !!t, rev: t ? t.store.rev : 0, ...(t ? { data: stateSnapshot(t.store), key: t.vault.exportKey() } : {}) };
  });
  route('POST', '/api/state', 'admin', async (ctx) => {
    if (!config.stateless) throw httpError(400, 'This panel is not running in stateless mode');
    const b = await readJson(ctx.req, 64 * 1024 * 1024);
    if (b.data !== null && b.data !== undefined && (typeof b.data !== 'object' || Array.isArray(b.data))) throw httpError(400, 'Invalid state');
    const me = sha(ctx.token);
    if (!tenants.has(me) && tenants.size >= MAX_TENANTS) throw httpError(429, 'Too many browsers are using this panel right now. Try again later.');
    dropTenant(me); // loading again replaces whatever this browser had loaded
    const t = makeTenant();
    for (const [k, v] of Object.entries(b.data || {})) if (k in tenantDefaults) t.store.data[k] = v;
    if (b.key) t.vault.setKey(b.key);
    t.owner = me; t.store.rev += 1;
    tenants.set(me, t);
    als.enterWith(t); // the rest of this request (audit note, reply) belongs to the new tenant
    note(ctx, 'state_load', `${(b.data && b.data.servers ? b.data.servers.length : 0)} server(s) loaded from the browser`);
    return { ok: true, rev: t.store.rev, key: t.vault.exportKey() };
  });
  route('POST', '/api/state/clear', 'user', async (ctx) => {
    if (config.stateless) dropTenant(sha(ctx.token));
    return { ok: true };
  });

  // --- managed servers ---
  const ownerOf = (ctx) => sha(ctx.token);
  route('GET', '/api/servers', 'user', async (ctx) => ({ servers: servers.list(ownerOf(ctx)) }));

  // Browser-only servers: the browser keeps them encrypted in localStorage and registers them here (memory only) once unlocked.
  route('POST', '/api/servers/private', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    const r = await servers.registerPrivate(ownerOf(ctx), b);
    note(ctx, 'server_unlock', `${r.server.name} (${r.server.username}@${r.server.host}:${r.server.port}, browser-only, key ${r.server.keyFingerprint})`);
    return r;
  });
  route('POST', '/api/servers/private/test', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    return servers.testPrivate(b);
  });
  route('POST', '/api/servers/private/lock', 'user', async (ctx) => {
    servers.dropOwner(ownerOf(ctx));
    return { ok: true };
  });
  // Secrets (DNS tokens, registry/Git credentials, DB and S3 passwords) kept only in the browser: held in memory while unlocked.
  route('POST', '/api/secrets', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 128 * 1024);
    const items = Array.isArray(b.items) ? b.items : [{ id: b.id, value: b.value }];
    if (items.length > 500) throw httpError(400, 'Too many secrets');
    for (const i of items) vault.hold(ownerOf(ctx), String(i.id || ''), i.value);
    return { ok: true, held: items.length };
  });
  route('DELETE', '/api/secrets', 'admin', async (ctx) => { vault.release(ownerOf(ctx), q(ctx, 'id')); return { ok: true }; });
  // Which of these secret ids does the panel still refer to? (the browser prunes the rest from its vault)
  route('POST', '/api/secrets/referenced', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 128 * 1024);
    const dump = JSON.stringify(store.data);
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter((id) => Vault.isRef(id));
    const referenced = ids.filter((id) => dump.includes(id));
    for (const id of ids) if (!referenced.includes(id)) vault.release(ownerOf(ctx), id);
    return { referenced };
  });
  route('DELETE', '/api/servers/private', 'admin', async (ctx) => {
    const id = q(ctx, 'id');
    const rec = servers.removePrivate(ownerOf(ctx), id);
    deploy.forgetServer(id);
    claude.forgetServer(id);
    if (store.data.filePins && store.data.filePins[id]) { delete store.data.filePins[id]; store.save(); }
    note(ctx, 'server_remove', `${rec.name} (browser-only)`);
    return { ok: true };
  });

  route('POST', '/api/servers/probe', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    return servers.probe(b.host, b.port);
  });

  route('POST', '/api/servers', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    const r = await servers.create(b, ctx.user.username);
    note(ctx, 'server_add', `${r.server.name} (${r.server.username}@${r.server.host}:${r.server.port}, key ${r.server.keyFingerprint})`);
    return r;
  });

  route('PUT', '/api/servers', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    const r = await servers.update(String(b.id || ''), b);
    note(ctx, 'server_update', `${r.server.name}${b.privateKey ? ' (key replaced)' : ''}${b.hostKey ? ' (host key re-pinned)' : ''}`);
    return r;
  });

  route('DELETE', '/api/servers', 'admin', async (ctx) => {
    const id = q(ctx, 'id');
    const rec = servers.records.find((r) => r.id === id);
    servers.remove(id);
    deploy.forgetServer(id);
    claude.forgetServer(id);
    if (store.data.filePins && store.data.filePins[id]) { delete store.data.filePins[id]; store.save(); } // its pins go with it
    note(ctx, 'server_remove', rec ? rec.name : id);
    return { ok: true };
  });

  route('POST', '/api/servers/test', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    return servers.test(String(b.id || ''), ownerOf(ctx));
  });

  // --- overview / metrics (per server) ---
  scoped('GET', '/api/system', 'user', async (ctx) => {
    const e = ctx.srv;
    const [info, disks] = await Promise.all([servers.info(e), sys.disks(e.host)]);
    const aws = servers.awsMeta(e);
    const up = e.sampler.latest();
    return { info: { ...info, uptime: up ? up.uptime : 0, bootTime: up ? Date.now() - up.uptime * 1000 : 0 }, disks, aws };
  });

  scoped('GET', '/api/metrics', 'user', async (ctx) => {
    await ctx.srv.sampler.touch();
    const since = Number(q(ctx, 'since', 0));
    return { intervalMs: config.sampleIntervalMs, points: ctx.srv.sampler.history.filter((p) => p.t > since) };
  });

  scoped('GET', '/api/alerts', 'user', async (ctx) => {
    await ctx.srv.sampler.touch();
    const t = store.data.settings.alerts;
    const l = ctx.srv.sampler.latest();
    const out = [];
    if (l && l.cpu >= t.cpu) out.push({ level: 'warn', message: `CPU usage is ${l.cpu.toFixed(0)}% (threshold ${t.cpu}%)` });
    if (l && l.mem.percent >= t.mem) out.push({ level: 'warn', message: `Memory usage is ${l.mem.percent.toFixed(0)}% (threshold ${t.mem}%)` });
    for (const d of await sys.disks(ctx.srv.host)) {
      if (d.percent >= t.disk) out.push({ level: d.percent >= 97 ? 'crit' : 'warn', message: `Disk ${d.mount} is ${d.percent}% full (threshold ${t.disk}%)` });
    }
    return { alerts: out, thresholds: t };
  });

  route('PUT', '/api/alerts/thresholds', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const next = {};
    for (const k of ['cpu', 'mem', 'disk']) {
      const v = Number(b[k]);
      if (!Number.isFinite(v) || v < 1 || v > 100) throw httpError(400, `Invalid ${k} threshold`);
      next[k] = v;
    }
    store.data.settings.alerts = next;
    store.save();
    note(ctx, 'alert_thresholds', JSON.stringify(next));
    return { ok: true };
  });

  // --- processes ---
  scoped('GET', '/api/processes', 'user', async (ctx) => sys.processes(ctx.srv.host));
  scoped('POST', '/api/processes/kill', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    await sys.killProcess(ctx.srv.host, Number(b.pid), b.signal || 'SIGTERM');
    note(ctx, 'process_signal', `pid=${b.pid} ${b.signal || 'SIGTERM'}`);
    return { ok: true };
  });
  scoped('GET', '/api/network/ports', 'user', async (ctx) => sys.listeningPorts(ctx.srv.host));
  // "Is this port reachable from outside?": the panel itself tries to connect to the server's address. Only meaningful for a remote server.
  scoped('POST', '/api/network/reach', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const ports = [...new Set((Array.isArray(b.ports) ? b.ports : [b.port]).map(Number))];
    if (!ports.length || ports.length > 40 || !ports.every((p) => Number.isInteger(p) && p >= 1 && p <= 65535)) throw httpError(400, 'Give up to 40 ports between 1 and 65535');
    const address = ctx.srv.host.address;
    if (!address) throw httpError(400, 'The panel runs on this server itself, so a connection from here says nothing about the internet. Add the server over SSH to test its ports from outside.');
    const results = await Promise.all(ports.map((p) => require('./lib/netcheck').tcpReach(address, p)));
    return { address, results };
  });

  // --- services ---
  scoped('GET', '/api/services', 'user', async (ctx) => ops.listServices(ctx.srv.host));
  scoped('GET', '/api/services/status', 'user', async (ctx) => ops.serviceStatus(ctx.srv.host, q(ctx, 'unit')));
  scoped('POST', '/api/services/action', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.serviceAction(ctx.srv.host, String(b.unit || ''), String(b.action || ''));
    note(ctx, 'service_' + b.action, b.unit);
    return r;
  });

  // --- packages (dnf) ---
  scoped('GET', '/api/packages', 'user', async (ctx) => pkg.listUpdates(ctx.srv.host, { refresh: q(ctx, 'refresh') === '1' }));
  scoped('POST', '/api/packages/upgrade', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    note(ctx, 'package_upgrade', b.securityOnly ? 'security updates' : (Array.isArray(b.packages) && b.packages.length ? b.packages.slice(0, 20).map(String).join(' ') : 'all packages'));
    return pkg.startUpgrade(ctx.srv.host, deploy.runner, { packages: b.packages || [], securityOnly: !!b.securityOnly });
  });
  scoped('GET', '/api/packages/history', 'admin', async (ctx) => pkg.history(ctx.srv.host));

  // --- docker ---
  scoped('GET', '/api/docker', 'user', async (ctx) => ops.dockerOverview(ctx.srv.host));
  scoped('GET', '/api/docker/logs', 'admin', async (ctx) => ops.dockerLogs(ctx.srv.host, q(ctx, 'id'), q(ctx, 'lines', 200)));
  scoped('POST', '/api/docker/action', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.dockerAction(ctx.srv.host, String(b.id || ''), String(b.action || ''));
    note(ctx, 'docker_' + b.action, b.id);
    return r;
  });

  scoped('POST', '/api/docker/run', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.dockerRun(ctx.srv.host, b);
    note(ctx, b.start === false ? 'docker_create' : 'docker_run', `${b.name || ''} ${b.image}`.trim());
    return r;
  });
  scoped('POST', '/api/docker/image/remove', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.dockerRemoveImage(ctx.srv.host, b.image);
    note(ctx, 'docker_rmi', b.image);
    return r;
  });
  // pull / build run as live jobs (same log viewer as installs)
  scoped('POST', '/api/docker/image', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    if (!['pull', 'build'].includes(b.action)) throw httpError(400, 'action must be pull or build');
    const script = ops.dockerImageScript({ useSudo: ctx.srv.host.useSudo }, b);
    await ctx.srv.host.connect();
    const id = require('crypto').randomUUID();
    deploy.runner.run({ id, host: ctx.srv.host, script, timeout: 30 * 60 * 1000 }).catch(() => {});
    note(ctx, 'docker_image_' + b.action, b.action === 'pull' ? b.image : b.tag);
    return { id };
  });

  scoped('GET', '/api/docker/stats', 'user', async (ctx) => ops.dockerStats(ctx.srv.host, q(ctx, 'id'), { withTop: ctx.user.role === 'admin' }));
  scoped('POST', '/api/docker/exec', 'admin', async (ctx) => {
    if (!config.enableExec) throw httpError(403, 'Command execution is disabled (PANEL_ENABLE_EXEC=false)');
    const b = await readJson(ctx.req);
    note(ctx, 'docker_exec', `${String(b.id || '')}${b.user ? ' as ' + b.user : ''}: ${String(b.command || '').slice(0, 500)}`);
    return ops.dockerExec(ctx.srv.host, b);
  });
  scoped('GET', '/api/docker/limits', 'admin', async (ctx) => ops.dockerLimits(ctx.srv.host, q(ctx, 'id')));
  scoped('POST', '/api/docker/update', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.dockerUpdate(ctx.srv.host, String(b.id || ''), b);
    note(ctx, 'docker_update', `${b.id}: ${['memory', 'memoryReservation', 'swap', 'cpus', 'pidsLimit', 'restart'].filter((k) => b[k] !== undefined && b[k] !== 'keep').map((k) => `${k}=${b[k]}`).join(' ')}`);
    return r;
  });
  scoped('POST', '/api/docker/probe', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.dockerProbe(ctx.srv.host, String(b.id || ''), b.port);
    note(ctx, 'docker_probe', `${b.id}:${b.port} -> ${r.verdict.code}`);
    return r;
  });
  scoped('GET', '/api/docker/df', 'user', async (ctx) => ops.dockerDiskUsage(ctx.srv.host));
  scoped('POST', '/api/docker/prune', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.dockerPrune(ctx.srv.host, b);
    note(ctx, 'docker_prune', `${b.target}${b.all === true ? ' (all unused)' : ''}${b.olderThanHours ? ` older than ${b.olderThanHours}h` : ''} reclaimed ${r.reclaimed || '0B'}`);
    return r;
  });
  scoped('GET', '/api/docker/volumes', 'user', async (ctx) => ops.dockerVolumes(ctx.srv.host));
  scoped('GET', '/api/docker/volumes/sizes', 'admin', async (ctx) => ops.dockerVolumeSizes(ctx.srv.host));
  scoped('GET', '/api/docker/networks', 'user', async (ctx) => ops.dockerNetworks(ctx.srv.host));
  scoped('GET', '/api/docker/inspect', 'admin', async (ctx) => ops.dockerInspect(ctx.srv.host, q(ctx, 'kind'), q(ctx, 'name')));
  scoped('POST', '/api/docker/volume', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.dockerVolumeAction(ctx.srv.host, b);
    note(ctx, 'docker_volume_' + b.action, b.action === 'prune' ? (b.all === true ? 'all unused, named too' : 'anonymous only') : b.name || '');
    return r;
  });
  scoped('POST', '/api/docker/network', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.dockerNetworkAction(ctx.srv.host, b);
    note(ctx, 'docker_network_' + b.action, b.name || '');
    return r;
  });

  // --- docker registry logins (secrets travel on stdin only and are never logged or returned) ---
  route('GET', '/api/registry/saved', 'admin', async () => ({ saved: registry.list() }));
  route('POST', '/api/registry/saved', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = registry.save(b);
    audit.write({ user: ctx.user.username, ip: ctx.ip, action: 'registry_save', detail: `${b.registry || 'Docker Hub'} as ${b.username}` });
    return r;
  });
  route('POST', '/api/registry/saved/delete', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const rec = registry.find(String(b.id || ''));
    registry.remove(rec.id);
    audit.write({ user: ctx.user.username, ip: ctx.ip, action: 'registry_forget', detail: `${rec.registry || 'Docker Hub'} as ${rec.username}` });
    return { ok: true };
  });
  scoped('GET', '/api/registry/logins', 'admin', async (ctx) => registry.logins(ctx.srv.host));
  scoped('POST', '/api/registry/login', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const cred = b.savedId ? (() => { const rec = registry.find(String(b.savedId)); return { registry: rec.registry, username: rec.username, secret: registry.secretOf(rec) }; })() : b;
    const r = await registry.login(ctx.srv.host, cred);
    note(ctx, 'registry_login', `${r.registry} as ${r.username}`);
    if (!b.savedId && b.remember === true) { registry.save({ ...cred, name: b.name }); note(ctx, 'registry_save', `${r.registry} as ${r.username}`); }
    return r;
  });
  scoped('POST', '/api/registry/logout', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await registry.logout(ctx.srv.host, b.registry);
    note(ctx, 'registry_logout', String(b.registry || 'Docker Hub'));
    return r;
  });

  // --- memory and swap ---
  scoped('GET', '/api/swap', 'user', async (ctx) => swap.status(ctx.srv.host));
  const swapJob = async (ctx, script, what) => {
    await ctx.srv.host.connect();
    const id = require('crypto').randomUUID();
    deploy.runner.run({ id, host: ctx.srv.host, script, timeout: 15 * 60 * 1000 }).catch(() => {});
    note(ctx, what, '');
    return { id };
  };
  scoped('POST', '/api/swap/create', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const mb = swap.checkSize(b.sizeMb);
    return swapJob(ctx, swap.createScript({ useSudo: ctx.srv.host.useSudo }, mb), `swap_create ${mb}MB`);
  });
  scoped('POST', '/api/swap/remove', 'admin', async (ctx) => swapJob(ctx, swap.removeScript({ useSudo: ctx.srv.host.useSudo }), 'swap_remove'));

  scoped('POST', '/api/swap/resize', 'admin', async (ctx) => {
    const mb = swap.checkSize((await readJson(ctx.req)).sizeMb);
    return swapJob(ctx, swap.resizeScript(ctx.srv.host, mb), `swap_resize ${mb}MB`);
  });
  scoped('POST', '/api/swap/swappiness', 'admin', async (ctx) => {
    const { value } = await readJson(ctx.req);
    return swapJob(ctx, swap.swappinessScript(ctx.srv.host, value), `swappiness ${value}`);
  });

  // --- disks ---
  scoped('GET', '/api/storage', 'user', async (ctx) => storage.overview(ctx.srv.host));
  scoped('GET', '/api/storage/usage', 'admin', async (ctx) => storage.usage(ctx.srv.host, q(ctx, 'path', '/')));
  scoped('GET', '/api/storage/cleanup', 'admin', async (ctx) => ({ sizes: await storage.cleanupSizes(ctx.srv.host) }));
  scoped('POST', '/api/storage/cleanup', 'admin', async (ctx) => {
    const target = String((await readJson(ctx.req)).target || '');
    return swapJob(ctx, storage.cleanupScript(ctx.srv.host, target), `disk_cleanup ${target}`);
  });
  scoped('POST', '/api/storage/grow', 'admin', async (ctx) => swapJob(ctx, storage.growScript(ctx.srv.host), 'disk_grow'));
  scoped('POST', '/api/memory/drop-cache', 'admin', async (ctx) => swapJob(ctx, storage.dropCacheScript(ctx.srv.host), 'memory_drop_cache'));

  // --- docker compose projects ---
  scoped('GET', '/api/compose', 'user', async (ctx) => compose.list(ctx.srv.host));
  scoped('GET', '/api/compose/ps', 'user', async (ctx) => compose.ps(ctx.srv.host, q(ctx, 'name')));
  scoped('GET', '/api/compose/file', 'admin', async (ctx) => compose.readFiles(ctx.srv.host, q(ctx, 'name')));
  scoped('PUT', '/api/compose/file', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 1024 * 1024);
    const r = await compose.saveFiles(ctx.srv.host, String(b.name || ''), { yaml: b.yaml, env: b.env, create: b.create === true });
    note(ctx, b.create === true ? 'compose_create' : 'compose_save', b.name);
    return r;
  });
  scoped('GET', '/api/compose/logs', 'admin', async (ctx) => compose.logs(ctx.srv.host, q(ctx, 'name'), { service: q(ctx, 'service'), lines: q(ctx, 'lines', 200) }));
  scoped('POST', '/api/compose/action', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const host = ctx.srv.host;
    const name = String(b.name || '');
    const managed = await compose.isManaged(host, name);
    const script = compose.actionScript({ useSudo: host.useSudo }, name, String(b.action || ''), { managed, service: b.service, removeVolumes: b.removeVolumes === true });
    await host.connect();
    const id = require('crypto').randomUUID();
    deploy.runner.run({ id, host, script, timeout: 30 * 60 * 1000 }).catch(() => {});
    note(ctx, 'compose_' + b.action, `${name}${b.service ? ' / ' + b.service : ''}${b.removeVolumes === true ? ' (with volumes)' : ''}`);
    return { id };
  });

  // --- pinned files and folders (per server; real paths, grouped) ---
  scoped('GET', '/api/files/pins', 'admin', async (ctx) => ({ groups: ((store.data.filePins || {})[ctx.srv.id] || { groups: [] }).groups }));
  scoped('PUT', '/api/files/pins', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    let groups;
    try { groups = pins.pinsValidate(b.groups); } catch (e) { throw httpError(400, e.message); }
    if (!store.data.filePins) store.data.filePins = {};
    store.data.filePins[ctx.srv.id] = { groups };
    store.save();
    note(ctx, 'files_pins', `${pins.pinsCount(groups)} pinned in ${groups.length} group(s)`);
    return { groups };
  });

  // --- files (admin only) ---
  scoped('GET', '/api/files/list', 'admin', async (ctx) => ctx.srv.files.list(q(ctx, 'path', '/')));
  scoped('GET', '/api/files/read', 'admin', async (ctx) => ctx.srv.files.read(q(ctx, 'path')));
  scoped('PUT', '/api/files/write', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 8 * 1024 * 1024);
    const r = await ctx.srv.files.write(b.path, b.content);
    note(ctx, 'file_write', b.path);
    return r;
  });
  scoped('POST', '/api/files/mkdir', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ctx.srv.files.mkdir(b.path);
    note(ctx, 'file_mkdir', b.path);
    return r;
  });
  scoped('POST', '/api/files/rename', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ctx.srv.files.rename(b.from, b.to);
    note(ctx, 'file_rename', `${b.from} -> ${b.to}`);
    return r;
  });
  scoped('POST', '/api/files/delete', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ctx.srv.files.remove(b.path);
    note(ctx, 'file_delete', b.path);
    return r;
  });
  scoped('POST', '/api/files/chmod', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ctx.srv.files.chmod(b.path, b.mode);
    note(ctx, 'file_chmod', `${b.path} ${b.mode}`);
    return r;
  });
  scoped('POST', '/api/files/upload', 'admin', async (ctx) => {
    const r = await ctx.srv.files.upload(q(ctx, 'path', '/'), q(ctx, 'name'), ctx.req, config.maxUploadBytes);
    note(ctx, 'file_upload', `${q(ctx, 'path', '/')}/${q(ctx, 'name')}`);
    return r;
  });
  scoped('GET', '/api/files/download', 'admin', async (ctx) => {
    const d = await ctx.srv.files.downloadStream(q(ctx, 'path'));
    note(ctx, 'file_download', q(ctx, 'path'));
    ctx.res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': d.size,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(d.name)}`,
    });
    d.stream.on('error', () => ctx.res.destroy());
    d.stream.pipe(ctx.res);
    return undefined;
  });

  // --- logs (admin only; may contain secrets) ---
  scoped('GET', '/api/logs/sources', 'admin', async (ctx) => ctx.srv.logs.sources());
  scoped('GET', '/api/logs/file', 'admin', async (ctx) => ctx.srv.logs.file(q(ctx, 'path'), q(ctx, 'lines', 300), q(ctx, 'q')));
  scoped('GET', '/api/logs/journal', 'admin', async (ctx) => ctx.srv.logs.journal({
    unit: q(ctx, 'unit'), lines: q(ctx, 'lines', 300), priority: q(ctx, 'priority'), q: q(ctx, 'q'), since: q(ctx, 'since'),
  }));

  // --- cron ---
  scoped('GET', '/api/cron', 'admin', async (ctx) => ops.readCrontab(ctx.srv.host));
  scoped('PUT', '/api/cron', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await ops.writeCrontab(ctx.srv.host, b.content);
    note(ctx, 'crontab_write');
    return r;
  });

  // --- terminal ---
  scoped('POST', '/api/exec', 'admin', async (ctx) => {
    if (!config.enableExec) throw httpError(403, 'Command execution is disabled (PANEL_ENABLE_EXEC=false)');
    const b = await readJson(ctx.req);
    if (typeof b.command !== 'string' || !b.command.trim() || b.command.length > 10000) throw httpError(400, 'Invalid command');
    // an absolute folder (where the previous command ended): the Terminal remembers `cd`. A shell is a shell: it is not confined to the file manager root.
    const cwd = typeof b.cwd === 'string' && /^\/[^\0\r\n]{0,500}$/.test(b.cwd) ? b.cwd : undefined;
    note(ctx, 'exec', `${cwd ? `[${cwd}] ` : ''}${b.command.slice(0, 500)}`);
    return ctx.srv.host.runShell(b.command, { timeoutMs: b.timeoutMs, cwd, trackCwd: true });
  });


  // --- Claude Code content generation (runs on the server, so it is off wherever the Terminal is) ---
  const claudeAllowed = () => { if (!config.enableExec) throw httpError(403, 'Command execution is disabled (PANEL_ENABLE_EXEC=false)'); };
  scoped('GET', '/api/claude/status', 'admin', async (ctx) => { claudeAllowed(); return claude.status(ctx.srv.host); });
  scoped('GET', '/api/claude/content', 'admin', async (ctx) => ({ items: claude.list(ctx.srv.id) }));
  scoped('POST', '/api/claude/install', 'admin', async (ctx) => {
    claudeAllowed();
    const r = await claude.install(ctx.srv.id);
    note(ctx, 'claude_install');
    return r;
  });
  scoped('POST', '/api/claude/generate', 'admin', async (ctx) => {
    claudeAllowed();
    const r = await claude.generate(ctx.srv.id, await readJson(ctx.req), ctx.user.username);
    note(ctx, 'claude_generate', r.db ? `${r.title} -> ${r.db.engine} ${r.db.database}` : r.title);
    return r;
  });
  scoped('POST', '/api/claude/save-db', 'admin', async (ctx) => {
    claudeAllowed();
    const b = await readJson(ctx.req);
    const r = await claude.saveToDb(ctx.srv.id, String(b.id || ''), b.db);
    note(ctx, 'claude_save_db', `${r.title} -> ${r.db.engine} ${r.db.database}`);
    return r;
  });
  scoped('POST', '/api/claude/delete', 'admin', async (ctx) => {
    claudeAllowed();
    const b = await readJson(ctx.req);
    await claude.remove(ctx.srv.id, String(b.id || ''));
    note(ctx, 'claude_delete');
    return { ok: true };
  });
  // the queue for a backend
  const workerJob = async (ctx, script, what) => {
    await ctx.srv.host.connect();
    const id = require('crypto').randomUUID();
    deploy.runner.run({ id, host: ctx.srv.host, script, timeout: 5 * 60 * 1000 }).catch(() => {});
    note(ctx, what, '');
    return { id };
  };
  scoped('GET', '/api/claude/worker', 'admin', async (ctx) => { claudeAllowed(); return claudeWorker.status(ctx.srv.host, databases); });
  scoped('POST', '/api/claude/worker/install', 'admin', async (ctx) => {
    claudeAllowed();
    const b = await readJson(ctx.req);
    return workerJob(ctx, claudeWorker.installScript(ctx.srv.host, b), 'claude_worker_install');
  });
  scoped('POST', '/api/claude/worker/remove', 'admin', async (ctx) => { claudeAllowed(); return workerJob(ctx, claudeWorker.removeScript(ctx.srv.host), 'claude_worker_remove'); });
  scoped('POST', '/api/claude/worker/job', 'admin', async (ctx) => {
    claudeAllowed();
    const b = await readJson(ctx.req);
    await claudeWorker.addJob(ctx.srv.host, databases, b.prompt, b.skill);
    note(ctx, 'claude_worker_job');
    return { ok: true };
  });
  // HTTP API for other apps, in front of the worker's queue
  scoped('GET', '/api/claude/apps', 'admin', async (ctx) => { claudeAllowed(); return claudeApi.status(ctx.srv.host); });
  scoped('POST', '/api/claude/apps/install', 'admin', async (ctx) => { claudeAllowed(); const b = await readJson(ctx.req); return workerJob(ctx, claudeApi.installScript(ctx.srv.host, b), 'claude_api_install'); });
  scoped('POST', '/api/claude/apps/remove', 'admin', async (ctx) => { claudeAllowed(); return workerJob(ctx, claudeApi.removeScript(ctx.srv.host), 'claude_api_remove'); });
  scoped('POST', '/api/claude/apps/add', 'admin', async (ctx) => {
    claudeAllowed();
    const r = await claudeApi.addApp(ctx.srv.host, await readJson(ctx.req));
    note(ctx, 'claude_api_token', `${r.name} (${r.limit}/day)`);
    return r;
  });
  scoped('POST', '/api/claude/apps/revoke', 'admin', async (ctx) => {
    claudeAllowed();
    const name = String((await readJson(ctx.req)).name || '');
    await claudeApi.revokeApp(ctx.srv.host, name);
    note(ctx, 'claude_api_revoke', name);
    return { ok: true };
  });
  // skills: instructions an admin approves, and notes Claude keeps by itself for apps with learning on
  scoped('GET', '/api/claude/skills', 'admin', async (ctx) => { claudeAllowed(); return claudeSkills.list(ctx.srv.host, databases); });
  scoped('POST', '/api/claude/skills/draft', 'admin', async (ctx) => { claudeAllowed(); return { instructions: await claude.draft(ctx.srv.id, claudeSkills.draftPrompt(await readJson(ctx.req))) }; });
  scoped('POST', '/api/claude/skills/save', 'admin', async (ctx) => {
    claudeAllowed();
    const name = await claudeSkills.save(ctx.srv.host, databases, await readJson(ctx.req), ctx.user.username);
    note(ctx, 'claude_skill_save', name);
    return { ok: true };
  });
  scoped('POST', '/api/claude/skills/learn', 'admin', async (ctx) => {
    claudeAllowed();
    const name = await claudeSkills.learn(ctx.srv.host, databases, (await readJson(ctx.req)).app, ctx.user.username);
    note(ctx, 'claude_skill_learn', name);
    return { ok: true };
  });
  scoped('POST', '/api/claude/skills/delete', 'admin', async (ctx) => {
    claudeAllowed();
    const name = await claudeSkills.remove(ctx.srv.host, databases, (await readJson(ctx.req)).name);
    note(ctx, 'claude_skill_delete', name);
    return { ok: true };
  });
  scoped('POST', '/api/claude/signout', 'admin', async (ctx) => {
    claudeAllowed();
    await claude.signOut(ctx.srv.host);
    note(ctx, 'claude_signout');
    return { ok: true };
  });

  // --- deploy: server readiness, apps, releases, history ---
  const inServer = (ctx, rec) => { if (rec.serverId !== ctx.srv.id) throw httpError(404, 'Unknown app on this server'); return rec; };
  const appOf = (ctx, id) => inServer(ctx, deploy.find(id));
  const isAdmin = (ctx) => ctx.user.role === 'admin';

  scoped('GET', '/api/provision/status', 'user', async (ctx) => deploy.toolsStatus(ctx.srv.host));
  scoped('POST', '/api/provision/install', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await deploy.install(ctx.srv.id, b.tools, ctx.user.username, { replacePhp: b.replacePhp === true });
    note(ctx, 'provision_install', (b.tools || []).join(' '));
    return r;
  });
  route('GET', '/api/jobs/log', 'admin', async (ctx) => {
    const id = q(ctx, 'id');
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw httpError(400, 'Invalid job id');
    const r = deploy.runner.read(id, Number(q(ctx, 'offset', 0)) || 0);
    const rd = laravel.redeployRecord(id); // a Laravel re-deploy: give the viewer its result and hint (for example "needs PHP 8.4")
    if (rd) r.deploy = { status: rd.status === 'ok' ? 'success' : rd.status, hint: rd.hint || '' };
    const install = claude.installs.get(id);
    if (install) r.deploy = { status: install, hint: '' };
    return r;
  });

  route('GET', '/api/presets', 'user', async () => ({ presets: require('./lib/presets').publicPresets() }));
  scoped('POST', '/api/apps/detect', 'admin', async (ctx) => deploy.detect(ctx.srv.id, await readJson(ctx.req)));
  scoped('GET', '/api/apps', 'user', async (ctx) => ({ apps: deploy.list(ctx.srv.id, { admin: isAdmin(ctx) }), defaults: { baseDir: config.appsBaseDir } }));
  scoped('GET', '/api/apps/discover', 'admin', async (ctx) => ({ found: (await deploy.discover(ctx.srv.id)).filter((x) => !x.known) }));
  scoped('POST', '/api/apps/sync', 'admin', async (ctx) => {
    const r = await deploy.sync(ctx.srv.id, ctx.user.username);
    if (r.restored.length) note(ctx, 'app_restore', `${r.restored.map((x) => x.name).join(', ')} (automatic)`);
    return r;
  });
  scoped('POST', '/api/apps/restore', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await deploy.restore(ctx.srv.id, Array.isArray(b.items) ? b.items.slice(0, 50).map((i) => ({ name: String(i.name || ''), baseDir: String(i.baseDir || ''), repoUrl: String(i.repoUrl || ''), branch: String(i.branch || '') })) : [], ctx.user.username);
    note(ctx, 'app_restore', r.restored.map((x) => x.name).join(', ') || 'none');
    return r;
  });
  scoped('POST', '/api/apps', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    const app = deploy.create(ctx.srv.id, b, ctx.user.username);
    if (b.env && typeof b.env === 'object') deploy.setEnv(app.id, b.env);
    note(ctx, 'app_create', `${app.name} (${app.repoUrl}@${app.branch})`);
    return { app: deploy.publicApp(app, { admin: true }) };
  });
  scoped('GET', '/api/apps/detail', 'user', async (ctx) => {
    const app = appOf(ctx, q(ctx, 'id'));
    const [status, releases] = await Promise.all([deploy.status(app).catch((e) => ({ active: 'unknown', error: e.message })), deploy.releases(app).catch(() => [])]);
    const webhookUrl = isAdmin(ctx) && app.webhookEnabled ? `${config.publicUrl || `${ctx.req.headers['x-forwarded-proto'] || 'http'}://${ctx.req.headers.host}`}/api/hooks/${app.id}/${deploy.publicApp(app, { admin: true }).webhookToken}` : null;
    return { app: deploy.publicApp(app, { admin: isAdmin(ctx) }), status, releases, deploys: deploy.deploys(app.id, 30), webhookUrl, sites: domains.sites.filter((x) => x.serverId === ctx.srv.id && x.upstream.type === 'app' && x.upstream.appId === app.id).map((x) => ({ id: x.id, domain: x.domain, https: !!x.tls })) };
  });
  scoped('PUT', '/api/apps', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    appOf(ctx, b.id);
    const before = appOf(ctx, b.id); const shape = (a) => JSON.stringify({ f: a.framework || 'node', s: require('./lib/presets').resolve(a).spa, o: require('./lib/presets').resolve(a).outputDir });
    const was = shape(before);
    const app = deploy.update(b.id, b);
    deploy.writeManifest(app);
    note(ctx, 'app_update', app.name);
    // the nginx configuration depends on the framework: regenerate the domains of this app when it changed
    const sitesUpdated = []; const siteWarnings = [];
    if (shape(app) !== was) {
      for (const site of domains.sites.filter((x) => x.serverId === app.serverId && x.upstream.type === 'app' && x.upstream.appId === app.id && !x.rawConfig)) {
        try { await domains.apply(site); sitesUpdated.push(site.domain); note(ctx, 'site_apply', `${site.domain} regenerated for the new framework`); }
        catch (e) { siteWarnings.push(`${site.domain}: ${e.message}`); }
      }
    }
    return { app: deploy.publicApp(app, { admin: true }), sitesUpdated, siteWarnings };
  });
  scoped('DELETE', '/api/apps', 'admin', async (ctx) => {
    const app = appOf(ctx, q(ctx, 'id'));
    await deploy.remove(app.id, { deleteFiles: q(ctx, 'deleteFiles') === '1' });
    note(ctx, 'app_delete', `${app.name}${q(ctx, 'deleteFiles') === '1' ? ' (files deleted)' : ''}`);
    return { ok: true };
  });
  scoped('PUT', '/api/apps/env', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 512 * 1024);
    appOf(ctx, b.id);
    const names = deploy.setEnv(b.id, b.vars);
    note(ctx, 'app_env', `${deploy.find(b.id).name}: ${Object.keys(b.vars).filter((k) => b.vars[k] !== null).length} set, ${Object.keys(b.vars).filter((k) => b.vars[k] === null).length} removed`);
    return { names };
  });
  scoped('GET', '/api/apps/env', 'admin', async (ctx) => {
    const app = appOf(ctx, q(ctx, 'id'));
    note(ctx, 'env_view', `${app.name} (values revealed)`);
    return { vars: deploy.envOf(app) };
  });
  scoped('POST', '/api/apps/env/save', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 512 * 1024);
    const app = appOf(ctx, b.id);
    const names = deploy.replaceEnv(app.id, b.vars);
    note(ctx, 'env_save', `${app.name}: ${names.length} variables`);
    return { names };
  });
  scoped('POST', '/api/apps/env/apply', 'admin', async (ctx) => {
    const app = appOf(ctx, (await readJson(ctx.req)).id);
    note(ctx, 'env_apply', app.name);
    return deploy.applyEnv(app.id);
  });
  scoped('POST', '/api/apps/webhook', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const app = appOf(ctx, b.id);
    deploy.rotateWebhook(app.id, b.enabled !== false);
    note(ctx, b.enabled === false ? 'webhook_disable' : 'webhook_rotate', app.name);
    return { ok: true };
  });
  scoped('POST', '/api/apps/deploy', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const app = appOf(ctx, b.id);
    const rec = await deploy.deploy(app.id, { trigger: 'manual', user: ctx.user.username, ref: b.ref || undefined });
    note(ctx, 'deploy', `${app.name} @ ${rec.ref}`);
    return { deploy: rec };
  });
  scoped('POST', '/api/apps/rollback', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const app = appOf(ctx, b.id);
    const rec = await deploy.rollback(app.id, b.release, { user: ctx.user.username });
    note(ctx, 'rollback', `${app.name} -> ${b.release}`);
    return { deploy: rec };
  });
  scoped('POST', '/api/apps/service', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const app = appOf(ctx, b.id);
    const r = await deploy.service(app, b.action);
    note(ctx, 'app_' + b.action, app.name);
    return r;
  });
  scoped('GET', '/api/apps/logs', 'admin', async (ctx) => deploy.serviceLogs(appOf(ctx, q(ctx, 'id')), q(ctx, 'lines', 200)));
  scoped('GET', '/api/deploys/log', 'admin', async (ctx) => {
    const rec = deploy.findDeploy(q(ctx, 'id'));
    if (rec.serverId !== ctx.srv.id) throw httpError(404, 'Unknown deploy on this server');
    return { ...deploy.log(rec.id, Number(q(ctx, 'offset', 0)) || 0), deploy: rec };
  });

  // --- domains: nginx sites, certificates, DNS / HTTP checks ---
  const siteOf = (ctx, id) => { const s = domains.find(id); if (s.serverId !== ctx.srv.id) throw httpError(404, 'Unknown domain on this server'); return s; };
  scoped('GET', '/api/nginx/status', 'user', async (ctx) => domains.nginxStatus(ctx.srv.id));
  scoped('POST', '/api/nginx/reload', 'admin', async (ctx) => {
    const t = await domains.nginxTest(ctx.srv.host);
    if (!t.ok) throw httpError(400, `nginx configuration is invalid; not reloading:\n${t.output}`);
    await domains.reload(ctx.srv.host);
    note(ctx, 'nginx_reload');
    return { ok: true, output: t.output };
  });
  scoped('GET', '/api/nginx/files', 'admin', async (ctx) => ({ files: await domains.listFiles(ctx.srv.id), confDir: config.nginxConfDir }));
  scoped('GET', '/api/nginx/file', 'admin', async (ctx) => domains.readConfFile(ctx.srv.id, q(ctx, 'name')));
  scoped('PUT', '/api/nginx/file', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 1024 * 1024);
    const r = await domains.saveConfFile(ctx.srv.id, b.name, b.content);
    note(ctx, 'nginx_file_save', `${b.name} (${String(b.content).length} bytes${r.created ? ', new file' : ''})`);
    return r;
  });
  scoped('DELETE', '/api/nginx/file', 'admin', async (ctx) => {
    const r = await domains.deleteConfFile(ctx.srv.id, q(ctx, 'name'));
    note(ctx, 'nginx_file_delete', q(ctx, 'name'));
    return r;
  });
  scoped('GET', '/api/nginx/discover', 'admin', async (ctx) => ({ sites: await domains.discover(ctx.srv.id) }));
  scoped('POST', '/api/sites/adopt', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const site = await domains.adopt(ctx.srv.id, b.file, ctx.user.username);
    note(ctx, 'site_adopt', `${site.domain} (${site.confFile})`);
    return { site: domains.publicSite(site) };
  });
  scoped('GET', '/api/sites', 'user', async (ctx) => ({ sites: domains.list(ctx.srv.id, isAdmin(ctx)) }));
  scoped('POST', '/api/sites/inspect-folder', 'admin', async (ctx) => domains.inspectFolder(ctx.srv.id, (await readJson(ctx.req)).path));
  scoped('POST', '/api/sites', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    const site = await domains.create(ctx.srv.id, b, ctx.user.username);
    note(ctx, 'site_create', site.domain);
    return { site: domains.publicSite(site), warnings: await domains.accessWarnings(site).catch(() => []) };
  });
  scoped('PUT', '/api/sites', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    siteOf(ctx, b.id);
    const site = await domains.update(b.id, b);
    note(ctx, 'site_update', site.domain);
    return { site: domains.publicSite(site), warnings: await domains.accessWarnings(site).catch(() => []) };
  });
  scoped('DELETE', '/api/sites', 'admin', async (ctx) => {
    const site = siteOf(ctx, q(ctx, 'id'));
    await domains.remove(site.id, { removeCert: q(ctx, 'removeCert') === '1', keepFile: q(ctx, 'deleteFile') === '1' ? false : undefined });
    note(ctx, 'site_delete', site.domain);
    return { ok: true };
  });
  scoped('GET', '/api/sites/detail', 'user', async (ctx) => {
    const site = siteOf(ctx, q(ctx, 'id'));
    return { site: domains.publicSite(site, isAdmin(ctx)), status: await domains.status(site).catch((e) => ({ error: e.message })) };
  });
  scoped('GET', '/api/sites/diagnose', 'admin', async (ctx) => domains.diagnose(siteOf(ctx, q(ctx, 'id'))));
  scoped('POST', '/api/sites/fix-fpm-socket', 'admin', async (ctx) => {
    const r = await domains.fixFpmSocketFor(ctx.srv.id);
    note(ctx, 'php_fpm_socket_fix', 'listen.owner/group/mode set for the web server user');
    return r;
  });
  scoped('GET', '/api/sites/config', 'admin', async (ctx) => ({ config: await domains.preview(siteOf(ctx, q(ctx, 'id'))) }));
  scoped('POST', '/api/sites/apply', 'admin', async (ctx) => {
    const site = siteOf(ctx, (await readJson(ctx.req)).id);
    const r = await domains.apply(site);
    note(ctx, 'site_apply', site.domain);
    return r;
  });
  scoped('POST', '/api/sites/cert/issue', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const site = siteOf(ctx, b.id);
    note(ctx, 'cert_issue', `${site.domain}${b.staging ? ' (staging)' : ''}`);
    return domains.issue(site.id, { email: b.email, staging: !!b.staging });
  });
  scoped('POST', '/api/sites/cert/renew', 'admin', async (ctx) => {
    const site = siteOf(ctx, (await readJson(ctx.req)).id);
    note(ctx, 'cert_renew', site.domain);
    return domains.renew(site.id);
  });
  scoped('POST', '/api/sites/cert/remove', 'admin', async (ctx) => {
    const site = siteOf(ctx, (await readJson(ctx.req)).id);
    await domains.removeCert(site.id);
    note(ctx, 'cert_remove', site.domain);
    return { ok: true };
  });
  // --- domain control: DNS accounts, records, subdomain → app, mail forwarding, health ---
  const dnsQ = (ctx) => [q(ctx, 'account'), q(ctx, 'zone')];
  route('GET', '/api/dns/accounts', 'admin', async () => ({ accounts: dnsm.list(), providers: [{ id: 'cloudflare', label: 'Cloudflare' }] }));
  route('POST', '/api/dns/accounts', 'admin', async (ctx) => {
    const r = await dnsm.add(await readJson(ctx.req), ctx.user.username);
    note(ctx, 'dns_account_add', `${r.account.label}: ${r.account.name}`);
    return r;
  });
  route('DELETE', '/api/dns/accounts', 'admin', async (ctx) => { const a = dnsm.remove(q(ctx, 'id')); note(ctx, 'dns_account_remove', a.name); return { ok: true }; });
  route('GET', '/api/dns/zones', 'admin', async () => ({ accounts: await dnsm.zones() }));
  route('GET', '/api/dns/records', 'admin', async (ctx) => dnsm.records(...dnsQ(ctx)));
  route('POST', '/api/dns/records', 'admin', async (ctx) => {
    const b = await readJson(ctx.req); const r = await dnsm.saveRecord(b.account, b.zone, b.record || {});
    note(ctx, 'dns_record_create', `${r.type} ${r.name}`);
    return { record: r };
  });
  route('PUT', '/api/dns/records', 'admin', async (ctx) => {
    const b = await readJson(ctx.req); const r = await dnsm.saveRecord(b.account, b.zone, b.record || {}, String(b.id || ''));
    note(ctx, 'dns_record_update', `${r.type} ${r.name}`);
    return { record: r };
  });
  route('DELETE', '/api/dns/records', 'admin', async (ctx) => {
    const [account, zone] = dnsQ(ctx); await dnsm.deleteRecord(account, zone, q(ctx, 'id'));
    note(ctx, 'dns_record_delete', `${q(ctx, 'label') || q(ctx, 'id')}`);
    return { ok: true };
  });
  scoped('POST', '/api/dns/subdomain', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 64 * 1024);
    const r = await dnsm.assign({ ...b, accountId: b.account, zoneId: b.zone, serverId: ctx.srv.id }, ctx.user.username);
    note(ctx, 'dns_subdomain', `${r.fqdn} → ${r.site.upstream.type}`);
    return { fqdn: r.fqdn, record: r.record, recordKept: r.recordKept, replaced: r.replaced, site: domains.publicSite(r.site) };
  });
  scoped('GET', '/api/dns/subdomains', 'admin', async (ctx) => dnsm.subdomains(ctx.srv.id, ...dnsQ(ctx)));
  scoped('GET', '/api/dns/health', 'admin', async (ctx) => {
    const domain = q(ctx, 'domain').trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(domain)) throw httpError(400, 'Enter a domain name');
    let zoneNameServers = []; let mailEnabled = false;
    const [account, zone] = dnsQ(ctx);
    if (account && zone) {
      const p = dnsm.provider(account);
      zoneNameServers = ((await p.zones().catch(() => [])).find((z) => z.id === zone) || {}).nameServers || [];
      mailEnabled = !!(p.mail && (await p.mail.status(zone).catch(() => ({}))).enabled);
    }
    return dnsm.health(domain, { serverIps: await domains.serverIps(ctx.srv.id), zoneNameServers, mailEnabled });
  });
  // Cloudflare Pages: ?account=<panel DNS account>&cf=<Cloudflare account id>&project=<name>
  const pagesOn = () => { if (config.cloudflarePages === false) throw httpError(404, 'Not found'); };
  const pg = (ctx) => ({ pages: (pagesOn(), dnsm.pages(q(ctx, 'account'))), cf: q(ctx, 'cf'), project: q(ctx, 'project') });
  route('GET', '/api/pages/accounts', 'admin', async () => { pagesOn(); return { accounts: await dnsm.pagesAccounts() }; });
  route('GET', '/api/pages/projects', 'admin', async (ctx) => { const { pages, cf } = pg(ctx); return { projects: await pages.projects(cf) }; });
  route('POST', '/api/pages/projects', 'admin', async (ctx) => {
    const b = await readJson(ctx.req); const r = await (pagesOn(), dnsm.pages(b.account)).createProject(b.cf, b);
    note(ctx, 'pages_project_create', r.name); return r;
  });
  route('DELETE', '/api/pages/projects', 'admin', async (ctx) => {
    const { pages, cf, project } = pg(ctx);
    if (q(ctx, 'confirm') !== project) throw httpError(400, 'Type the project name to confirm');
    await pages.deleteProject(cf, project); note(ctx, 'pages_project_delete', project); return { ok: true };
  });
  route('GET', '/api/pages/deployments', 'admin', async (ctx) => { const { pages, cf, project } = pg(ctx); return { deployments: await pages.deployments(cf, project) }; });
  route('POST', '/api/pages/deploy', 'admin', async (ctx) => {
    const b = await readJson(ctx.req); const r = await (pagesOn(), dnsm.pages(b.account)).deploy(b.cf, b.project, b.branch);
    note(ctx, 'pages_deploy', `${b.project}${b.branch ? ' @ ' + b.branch : ''}`); return r;
  });
  route('POST', '/api/pages/retry', 'admin', async (ctx) => { const b = await readJson(ctx.req); const r = await (pagesOn(), dnsm.pages(b.account)).retry(b.cf, b.project, b.id); note(ctx, 'pages_retry', b.project); return r; });
  route('POST', '/api/pages/rollback', 'admin', async (ctx) => { const b = await readJson(ctx.req); const r = await (pagesOn(), dnsm.pages(b.account)).rollback(b.cf, b.project, b.id); note(ctx, 'pages_rollback', b.project); return r; });
  route('DELETE', '/api/pages/deployments', 'admin', async (ctx) => { const { pages, cf, project } = pg(ctx); await pages.deleteDeployment(cf, project, q(ctx, 'id')); note(ctx, 'pages_deployment_delete', project); return { ok: true }; });
  // Direct upload: files are staged one request each in a temporary folder, then published in one go.
  const stages = new Map(); // id -> { dir, bytes, files, owner, at }
  const dropStage = (id) => { const s = stages.get(id); if (s) { stages.delete(id); fs.rm(s.dir, { recursive: true, force: true }, () => {}); } };
  const sweepStages = setInterval(() => { for (const [id, s] of stages) if (Date.now() - s.at > 3600 * 1000) dropStage(id); }, 600000); sweepStages.unref();
  const stageOf = (ctx, id) => { const s = stages.get(String(id || '')); if (!s || s.owner !== ctx.user.username) throw httpError(404, 'Upload not found (it may have expired). Start again.'); s.at = Date.now(); return s; };
  route('POST', '/api/pages/upload/start', 'admin', async (ctx) => {
    pagesOn();
    if (stages.size >= 5) throw httpError(429, 'Too many uploads are in progress. Try again in a moment.');
    const id = require('crypto').randomBytes(12).toString('hex');
    stages.set(id, { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'panel-pages-')), bytes: 0, files: 0, owner: ctx.user.username, at: Date.now() });
    return { id };
  });
  route('POST', '/api/pages/upload/file', 'admin', async (ctx) => {
    pagesOn();
    const s = stageOf(ctx, q(ctx, 'id'));
    const rel = path.posix.normalize(String(q(ctx, 'path') || '').replace(/\\/g, '/')).replace(/^\/+/, '');
    if (!rel || rel === '.' || rel.startsWith('../') || rel.includes('\0') || rel.length > 400) throw httpError(400, 'Invalid file path');
    if (s.files >= 20000) throw httpError(400, 'Too many files (Cloudflare Pages allows 20,000)');
    const dest = path.join(s.dir, rel);
    if (!dest.startsWith(s.dir + path.sep)) throw httpError(400, 'Invalid file path');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    let size = 0; const limit = 25 * 1024 * 1024;
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(dest);
      ctx.req.on('data', (c) => { size += c.length; if (size > limit || s.bytes + size > config.maxUploadBytes) { reject(httpError(413, size > limit ? `${rel} is larger than 25 MiB (a Cloudflare Pages limit)` : 'The site is larger than the panel upload limit (PANEL_MAX_UPLOAD_MB)')); out.destroy(); ctx.req.unpipe(out); } });
      ctx.req.pipe(out); out.on('finish', resolve); out.on('error', reject); ctx.req.on('error', reject);
    }).catch((e) => { fs.rmSync(dest, { force: true }); throw e; });
    s.bytes += size; s.files += 1;
    return { ok: true, files: s.files, bytes: s.bytes };
  });
  route('POST', '/api/pages/upload/publish', 'admin', async (ctx) => {
    pagesOn();
    const b = await readJson(ctx.req); const s = stageOf(ctx, b.id);
    try {
      const r = await dnsm.pages(b.account).uploadDeployment(b.cf, b.project, s.dir, b.branch);
      note(ctx, 'pages_upload', `${b.project}: ${r.files} file(s), ${r.uploaded} new`); return r;
    } finally { dropStage(String(b.id)); }
  });
  route('DELETE', '/api/pages/upload', 'admin', async (ctx) => { stageOf(ctx, q(ctx, 'id')); dropStage(q(ctx, 'id')); return { ok: true }; });
  route('GET', '/api/pages/domains', 'admin', async (ctx) => { const { pages, cf, project } = pg(ctx); return { domains: await pages.domains(cf, project) }; });
  route('POST', '/api/pages/domains', 'admin', async (ctx) => { const b = await readJson(ctx.req); const r = await (pagesOn(), dnsm.pages(b.account)).addDomain(b.cf, b.project, b.domain); note(ctx, 'pages_domain_add', `${b.project}: ${r.name}`); return r; });
  route('DELETE', '/api/pages/domains', 'admin', async (ctx) => { const { pages, cf, project } = pg(ctx); await pages.deleteDomain(cf, project, q(ctx, 'domain')); note(ctx, 'pages_domain_remove', `${project}: ${q(ctx, 'domain')}`); return { ok: true }; });
  route('GET', '/api/mail', 'admin', async (ctx) => dnsm.mailState(...dnsQ(ctx)));
  route('POST', '/api/mail/enable', 'admin', async (ctx) => { const b = await readJson(ctx.req); const r = await dnsm.enableMail(b.account, b.zone); note(ctx, 'mail_enable', b.zone); return r; });
  route('POST', '/api/mail/rules', 'admin', async (ctx) => {
    const b = await readJson(ctx.req); const r = await dnsm.saveRule(b.account, b.zone, b.rule || {}, b.id ? String(b.id) : undefined);
    if (r.rule) note(ctx, 'mail_rule', `${r.rule.catchAll ? '*' : r.rule.address} → ${r.rule.to}`);
    else note(ctx, 'mail_destination', `confirmation asked for ${r.address}`);
    return r;
  });
  route('DELETE', '/api/mail/rules', 'admin', async (ctx) => { const [a, z] = dnsQ(ctx); await dnsm.deleteRule(a, z, q(ctx, 'id')); note(ctx, 'mail_rule_delete', q(ctx, 'label') || q(ctx, 'id')); return { ok: true }; });
  route('PUT', '/api/mail/catchall', 'admin', async (ctx) => { const b = await readJson(ctx.req); const r = await dnsm.dropCatchAll(b.account, b.zone, b.enabled !== false); note(ctx, 'mail_catchall', b.enabled === false ? 'off' : 'reject'); return { rule: r }; });
  route('POST', '/api/mail/resend', 'admin', async (ctx) => { const b = await readJson(ctx.req); await dnsm.resendAddress(b.account, b.zone, b.email); note(ctx, 'mail_destination', `confirmation re-sent to ${b.email}`); return { ok: true }; });

  scoped('GET', '/api/sites/dns', 'user', async (ctx) => domains.dns(siteOf(ctx, q(ctx, 'id'))));
  scoped('GET', '/api/sites/http', 'user', async (ctx) => domains.http(siteOf(ctx, q(ctx, 'id'))));
  scoped('GET', '/api/sites/logs', 'admin', async (ctx) => domains.logs(siteOf(ctx, q(ctx, 'id')), q(ctx, 'kind', 'access'), q(ctx, 'lines', 200)));

  // --- Laravel (PHP) apps: adopt existing installs, artisan, logs, .env ---
  const lvOf = (ctx, id) => { const a = laravel.find(id); if (a.serverId !== ctx.srv.id) throw httpError(404, 'Unknown Laravel app on this server'); return a; };
  const lvSites = (ctx, app) => {
    const pub = `${app.path}/public`; const isPub = (r) => String(r || '').replace(/\/+$/, '') === pub;
    const out = [];
    for (const x of domains.sites.filter((y) => y.serverId === ctx.srv.id)) {
      const viaRoute = (x.routes || []).find((r) => r.upstream.type === 'php' && isPub(r.upstream.root));
      if ((x.rawConfig && isPub(summarizeFile(x.rawConfig).root)) || (!x.rawConfig && x.upstream.type === 'php' && isPub(x.upstream.root)) || viaRoute) out.push({ id: x.id, domain: x.domain, https: !!x.tls, path: viaRoute ? viaRoute.path : '' });
    }
    return out;
  };
  scoped('GET', '/api/laravel', 'user', async (ctx) => ({ apps: laravel.list(ctx.srv.id).map((a) => ({ ...a, sites: lvSites(ctx, a) })) }));
  scoped('POST', '/api/laravel/inspect', 'admin', async (ctx) => ({ info: await laravel.inspect(ctx.srv.host, String((await readJson(ctx.req)).path || '')) }));
  scoped('POST', '/api/laravel', 'admin', async (ctx) => {
    const r = await laravel.adopt(ctx.srv.id, await readJson(ctx.req), ctx.user.username);
    note(ctx, 'laravel_adopt', `${r.app.name} (${r.app.path})`);
    return r;
  });
  scoped('GET', '/api/laravel/detail', 'user', async (ctx) => {
    const app = lvOf(ctx, q(ctx, 'id'));
    return { app, info: await laravel.detail(app, { fresh: q(ctx, 'fresh') === '1' }), sites: lvSites(ctx, app), artisan: Object.fromEntries(Object.entries(require('./lib/laravel').ARTISAN).map(([k, v]) => [k, v.label || k])) };
  });
  scoped('DELETE', '/api/laravel', 'admin', async (ctx) => {
    const app = lvOf(ctx, q(ctx, 'id'));
    laravel.remove(app.id);
    note(ctx, 'laravel_forget', `${app.name} (server files untouched)`);
    return { ok: true };
  });
  scoped('POST', '/api/laravel/artisan', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const app = lvOf(ctx, b.id);
    note(ctx, 'artisan', `${app.name}: ${b.command}`);
    return laravel.artisan(app, String(b.command || ''));
  });
  scoped('POST', '/api/laravel/redeploy/preview', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    try { return await laravel.redeployPreview(lvOf(ctx, b.id), b.ref); } catch (e) { throw e.status ? e : httpError(400, e.message); }
  });
  scoped('POST', '/api/laravel/redeploy', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const app = lvOf(ctx, b.id);
    const sites = lvSites(ctx, app);
    const r = await laravel.redeploy(app, { ...b, healthHost: (sites[0] && sites[0].domain) || '', healthPath: (sites[0] && sites[0].path) || '' }, ctx.user.username);
    note(ctx, b.rollback ? 'laravel_rollback' : 'laravel_redeploy', `${app.name} -> ${r.record.ref}${b.migrate ? ' +migrate' : ''}${b.npm ? ' +npm' : ''}${b.discard ? ' (discarding server changes)' : ''}`);
    return { id: r.id };
  });
  scoped('POST', '/api/laravel/fpm', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const app = lvOf(ctx, b.id);
    note(ctx, 'phpfpm_' + b.action, app.fpmUnit);
    return laravel.fpm(app, b.action);
  });
  scoped('GET', '/api/laravel/logfiles', 'admin', async (ctx) => ({ files: await laravel.logFiles(lvOf(ctx, q(ctx, 'id'))) }));
  scoped('GET', '/api/laravel/logs', 'admin', async (ctx) => laravel.logs(lvOf(ctx, q(ctx, 'id')), q(ctx, 'file'), q(ctx, 'lines', 300), q(ctx, 'q')));
  scoped('GET', '/api/laravel/env', 'admin', async (ctx) => {
    const app = lvOf(ctx, q(ctx, 'id'));
    note(ctx, 'env_view', `${app.name} .env (values revealed)`);
    return laravel.readEnv(app);
  });
  scoped('PUT', '/api/laravel/env', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 512 * 1024);
    const app = lvOf(ctx, b.id);
    const r = await laravel.writeEnv(app, b.content, { apply: !!b.apply, force: !!b.force });
    note(ctx, 'env_save', `${app.name} .env (${String(b.content).length} bytes${b.apply ? ', applied' : ''}${b.force ? ', APP_KEY override' : ''})`);
    return r;
  });

  // --- databases (MariaDB / MySQL / PostgreSQL), admin only ---
  scoped('GET', '/api/db/status', 'admin', async (ctx) => databases.status(ctx.srv.id));
  scoped('GET', '/api/db/overview', 'admin', async (ctx) => databases.overview(ctx.srv.id, q(ctx, 'engine')));
  scoped('POST', '/api/db/databases', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await databases.createDatabase(ctx.srv.id, b);
    note(ctx, 'db_create', `${b.engine}: ${r.name}${r.user ? ` (+ user ${r.user})` : ''}`);
    return r;
  });
  scoped('DELETE', '/api/db/databases', 'admin', async (ctx) => {
    const r = await databases.dropDatabase(ctx.srv.id, { engine: q(ctx, 'engine'), name: q(ctx, 'name'), confirm: q(ctx, 'confirm') });
    note(ctx, 'db_drop', `${q(ctx, 'engine')}: ${q(ctx, 'name')}`);
    return r;
  });
  scoped('POST', '/api/db/users', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await databases.createUser(ctx.srv.id, b);
    note(ctx, 'db_user_create', `${b.engine}: ${r.name}${b.database ? ` on ${b.database}` : ''}`);
    return r;
  });
  scoped('POST', '/api/db/users/password', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await databases.resetPassword(ctx.srv.id, b);
    note(ctx, 'db_user_password', `${b.engine}: ${r.name}`);
    return r;
  });
  scoped('POST', '/api/db/grant', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await databases.grant(ctx.srv.id, b);
    note(ctx, 'db_' + b.action, `${b.engine}: ${b.user} on ${b.database}`);
    return r;
  });
  scoped('DELETE', '/api/db/users', 'admin', async (ctx) => {
    const r = await databases.dropUser(ctx.srv.id, { engine: q(ctx, 'engine'), name: q(ctx, 'name'), confirm: q(ctx, 'confirm') });
    note(ctx, 'db_user_drop', `${q(ctx, 'engine')}: ${q(ctx, 'name')}`);
    return r;
  });
  scoped('POST', '/api/db/export', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await databases.exportDatabase(ctx.srv.id, b);
    note(ctx, 'db_export', `${b.engine}: ${b.name} (${r.bytes} bytes)`);
    return r;
  });
  scoped('GET', '/api/db/download', 'admin', async (ctx) => {
    const d = await databases.exportStream(ctx.srv.id, q(ctx, 'file'));
    note(ctx, 'db_download', d.name);
    ctx.res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': d.size, 'Content-Disposition': `attachment; filename="${d.name}"` });
    d.stream.on('error', () => ctx.res.destroy());
    d.stream.pipe(ctx.res);
    return undefined;
  });
  scoped('POST', '/api/db/import', 'admin', async (ctx) => {
    const r = await databases.importDatabase(ctx.srv.id, { engine: q(ctx, 'engine'), name: q(ctx, 'name'), confirm: q(ctx, 'confirm'), filename: q(ctx, 'filename'), req: ctx.req, limit: config.maxUploadBytes });
    note(ctx, 'db_import', `${q(ctx, 'engine')}: ${q(ctx, 'name')} <- ${q(ctx, 'filename')}${r.safetyDump ? ` (previous contents saved as ${r.safetyDump})` : ''}`);
    return r;
  });
  // write the connection settings into an app's environment so nobody has to copy a password around
  scoped('POST', '/api/db/use-in-app', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    if (!['mysql', 'postgres'].includes(b.engine)) throw httpError(400, 'engine must be mysql or postgres');
    const vars = DatabaseManager.connectionEnv(b.engine, { database: String(b.database || ''), user: String(b.user || ''), password: String(b.password || '') });
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(vars.DB_DATABASE) || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(vars.DB_USERNAME) || !vars.DB_PASSWORD) throw httpError(400, 'database, user and password are required');
    if (b.target && b.target.type === 'laravel') {
      const app = lvOf(ctx, b.target.id);
      const cur = (await laravel.readEnv(app)).content;
      const r = await laravel.writeEnv(app, mergeEnvText(cur, vars), { apply: !!b.apply });
      note(ctx, 'db_use_in_app', `${b.engine}:${vars.DB_DATABASE} -> ${app.name} .env`);
      return { ok: true, target: app.name, applied: r.applied };
    }
    const app = appOf(ctx, b.target && b.target.id);
    deploy.setEnv(app.id, vars);
    note(ctx, 'db_use_in_app', `${b.engine}:${vars.DB_DATABASE} -> ${app.name}`);
    return { ok: true, target: app.name, redeploy: true };
  });

  // --- backups (scheduled by systemd timers on the server itself), admin only ---
  const jobOf = (ctx, id) => { const j = backups.find(id); if (j.serverId !== ctx.srv.id) throw httpError(404, 'Unknown backup job on this server'); return j; };
  scoped('GET', '/api/backups', 'admin', async (ctx) => {
    const jobs = await Promise.all(backups.forServer(ctx.srv.id).map(async (j) => ({ ...backups.publicJob(j), timer: await backups.timerState(j).catch(() => ({ scheduled: j.schedule.kind !== 'manual', active: false })), last: await backups.runs(j.id).then((r) => r[0] || null).catch(() => null) })));
    return { jobs, s3: await backups.s3Check(ctx.srv.id).catch(() => ({ installed: false })), defaults: { root: config.backupRoot }, disk: await backups.diskInfo(ctx.srv.id).catch(() => null) };
  });
  scoped('POST', '/api/backups', 'admin', async (ctx) => {
    const j = await backups.create(ctx.srv.id, await readJson(ctx.req), ctx.user.username);
    note(ctx, 'backup_create', j.name);
    return { job: backups.publicJob(j) };
  });
  scoped('POST', '/api/backups/update', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    jobOf(ctx, b.id);
    const j = await backups.update(b.id, b);
    note(ctx, 'backup_update', j.name);
    return { job: backups.publicJob(j) };
  });
  scoped('DELETE', '/api/backups', 'admin', async (ctx) => {
    const j = jobOf(ctx, q(ctx, 'id'));
    await backups.remove(j.id, { deleteFiles: q(ctx, 'deleteFiles') === '1' });
    note(ctx, 'backup_delete', `${j.name}${q(ctx, 'deleteFiles') === '1' ? ' (and its backup files)' : ''}`);
    return { ok: true };
  });
  scoped('POST', '/api/backups/run', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const j = jobOf(ctx, b.id);
    const r = await backups.run(j.id, ctx.user.username);
    note(ctx, 'backup_run', j.name);
    return r;
  });
  scoped('GET', '/api/backups/runs', 'admin', async (ctx) => ({ runs: await backups.runs(jobOf(ctx, q(ctx, 'id')).id) }));
  scoped('POST', '/api/backups/verify', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const j = jobOf(ctx, String(b.id || ''));
    const r = await backups.verify(j.id, String(b.run || ''), String(b.file || ''));
    note(ctx, 'backup_verify', `${j.name} ${b.run} ${b.file}: ${r.ok ? 'ok' : 'DAMAGED'}`);
    return r;
  });
  scoped('GET', '/api/backups/download', 'admin', async (ctx) => {
    const j = jobOf(ctx, q(ctx, 'id'));
    const d = await backups.download(j.id, q(ctx, 'run'), q(ctx, 'file'));
    note(ctx, 'backup_download', d.name);
    ctx.res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': d.size, 'Content-Disposition': `attachment; filename="${d.name}"` });
    d.stream.on('error', () => ctx.res.destroy());
    d.stream.pipe(ctx.res);
    return undefined;
  });
  scoped('DELETE', '/api/backups/runs', 'admin', async (ctx) => {
    const j = jobOf(ctx, q(ctx, 'id'));
    await backups.removeRun(j.id, q(ctx, 'run'));
    note(ctx, 'backup_run_delete', `${j.name} ${q(ctx, 'run')}`);
    return { ok: true };
  });
  scoped('POST', '/api/backups/restore', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const j = jobOf(ctx, b.id);
    const r = await backups.restore(j.id, b);
    note(ctx, 'backup_restore', `${j.name} ${b.run} ${b.file}${b.inPlace ? ' (in place)' : ''}`);
    return r;
  });

  // --- restart the whole server (admin, name must be typed) ---
  scoped('POST', '/api/server/reboot', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const name = ctx.srv.host.name;
    if (String(b.confirm || '') !== name) throw httpError(400, `Type the server name (${name}) to confirm the reboot`);
    const r = await power.reboot(ctx.srv.host);
    note(ctx, 'server_reboot', name);
    return r;
  });

  // --- SSH server configuration + authorised keys, admin only ---
  scoped('GET', '/api/ssh/config', 'admin', async (ctx) => sshconfig.overview(ctx.srv.id));
  scoped('POST', '/api/ssh/settings', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await sshconfig.applySettings(ctx.srv.id, b);
    note(ctx, 'ssh_settings', `${Object.keys(b.set || {}).map((k) => `${k}=${b.set[k]}`).join(' ')}${(b.unset || []).length ? ` unset ${(b.unset || []).join(',')}` : ''}`);
    return r;
  });
  scoped('GET', '/api/ssh/file', 'admin', async (ctx) => sshconfig.readFile(ctx.srv.id, q(ctx, 'name')));
  scoped('PUT', '/api/ssh/file', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 256 * 1024);
    const r = await sshconfig.writeFile(ctx.srv.id, b.name, b.content);
    note(ctx, 'ssh_file_save', b.name);
    return r;
  });
  scoped('DELETE', '/api/ssh/file', 'admin', async (ctx) => {
    const r = await sshconfig.deleteFile(ctx.srv.id, q(ctx, 'name'));
    note(ctx, 'ssh_file_delete', q(ctx, 'name'));
    return r;
  });
  scoped('GET', '/api/ssh/keys', 'admin', async (ctx) => sshconfig.keys(ctx.srv.id));
  scoped('POST', '/api/ssh/keys', 'admin', async (ctx) => {
    const r = await sshconfig.addKey(ctx.srv.id, (await readJson(ctx.req)).key);
    note(ctx, 'ssh_key_add', r.fingerprint);
    return r;
  });
  scoped('DELETE', '/api/ssh/keys', 'admin', async (ctx) => {
    const r = await sshconfig.removeKey(ctx.srv.id, q(ctx, 'fingerprint'));
    note(ctx, 'ssh_key_remove', q(ctx, 'fingerprint'));
    return r;
  });

  // --- server security tools, admin only ---
  scoped('GET', '/api/security', 'admin', async (ctx) => security.status(ctx.srv.id));
  scoped('POST', '/api/security/ssh', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await security.setSsh(ctx.srv.id, b);
    note(ctx, 'security_ssh', `root=${b.permitRootLogin || 'keep'} password=${b.passwordAuth || 'keep'}`);
    return r;
  });
  scoped('POST', '/api/security/firewall', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await security.firewall(ctx.srv.id, String(b.action), b);
    note(ctx, 'security_firewall', `${b.action}${b.port ? ` ${b.port}/${b.proto || 'tcp'}` : ''}${b.service ? ` ${b.service}` : ''}`);
    return r;
  });
  scoped('POST', '/api/security/fail2ban', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await security.fail2ban(ctx.srv.id, String(b.action), b);
    note(ctx, 'security_fail2ban', `${b.action}${b.ip ? ` ${b.ip}` : ''}`);
    return r;
  });
  scoped('POST', '/api/security/auto-updates', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await security.autoUpdates(ctx.srv.id, String(b.action), b);
    note(ctx, 'security_auto_updates', String(b.action));
    return r;
  });

  // --- MySQL / MariaDB over TCP (WAMP, XAMPP, or a server through an SSH tunnel), admin only ---
  const my = (ctx) => { const id = q(ctx, 'id'); mysqlp.find(id); return id; };
  const myNote = (ctx, action, detail) => note(ctx, action, `${(() => { try { return mysqlp.find(q(ctx, 'id')).name; } catch { return '?'; } })()}${detail ? `: ${detail}` : ''}`);
  route('GET', '/api/mysql/connections', 'admin', async () => ({ connections: mysqlp.list() }));
  route('POST', '/api/mysql/connections', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const c = mysqlp.create(b, ctx.user.username);
    note(ctx, 'mysql_connection_add', `${c.name} (${c.user}@${c.host}:${c.port}${c.via ? ' via SSH' : ''})`);
    return { connection: mysqlp.publicConn(c) };
  });
  route('PUT', '/api/mysql/connections', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    mysqlp.find(b.id);
    const c = mysqlp.update(b.id, b);
    note(ctx, 'mysql_connection_edit', c.name);
    return { connection: mysqlp.publicConn(c) };
  });
  route('DELETE', '/api/mysql/connections', 'admin', async (ctx) => {
    const c = mysqlp.find(q(ctx, 'id'));
    mysqlp.remove(c.id);
    note(ctx, 'mysql_connection_remove', c.name);
    return { ok: true };
  });
  route('POST', '/api/mysql/test', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const r = await mysqlp.test(b);
    note(ctx, 'mysql_test', `${b.host || '127.0.0.1'}:${b.port || 3306} as ${b.user || 'root'}`);
    return r;
  });
  route('GET', '/api/mysql/detect-local', 'admin', async () => ({ found: await mysqlp.detectLocal() }));
  route('GET', '/api/mysql/info', 'admin', async (ctx) => mysqlp.info(my(ctx)));
  route('GET', '/api/mysql/variables', 'admin', async (ctx) => ({ variables: await mysqlp.variables(my(ctx), q(ctx, 'like', '%')) }));
  route('GET', '/api/mysql/processes', 'admin', async (ctx) => ({ processes: await mysqlp.processes(my(ctx)) }));
  route('POST', '/api/mysql/kill', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); await mysqlp.kill(b.id, b.pid); note(ctx, 'mysql_kill', `${mysqlp.find(b.id).name}: process ${b.pid}`); return { ok: true }; });
  route('GET', '/api/mysql/databases', 'admin', async (ctx) => ({ databases: await mysqlp.databases(my(ctx)) }));
  route('GET', '/api/mysql/charsets', 'admin', async (ctx) => ({ collations: await mysqlp.charsets(my(ctx)) }));
  route('POST', '/api/mysql/databases', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); await mysqlp.createDatabase(b.id, b); note(ctx, 'mysql_db_create', `${mysqlp.find(b.id).name}: ${b.name}`); return { ok: true }; });
  route('DELETE', '/api/mysql/databases', 'admin', async (ctx) => { await mysqlp.dropDatabase(my(ctx), { name: q(ctx, 'name'), confirm: q(ctx, 'confirm') }); myNote(ctx, 'mysql_db_drop', q(ctx, 'name')); return { ok: true }; });
  route('GET', '/api/mysql/tables', 'admin', async (ctx) => ({ tables: await mysqlp.tables(my(ctx), q(ctx, 'db')) }));
  route('GET', '/api/mysql/structure', 'admin', async (ctx) => mysqlp.structure(my(ctx), q(ctx, 'db'), q(ctx, 'table')));
  route('POST', '/api/mysql/table-action', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); const r = await mysqlp.tableAction(b.id, b.db, b.table, b); note(ctx, 'mysql_table_action', `${mysqlp.find(b.id).name}: ${b.action} ${b.db}.${b.table}`); return r; });
  route('POST', '/api/mysql/browse', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); return mysqlp.browse(b.id, b.db, b.table, b); });
  route('POST', '/api/mysql/row', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); const r = await mysqlp.insertRow(b.id, b.db, b.table, b.values); note(ctx, 'mysql_row_insert', `${mysqlp.find(b.id).name}: ${b.db}.${b.table}`); return r; });
  route('PUT', '/api/mysql/row', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); const r = await mysqlp.updateRow(b.id, b.db, b.table, b.key, b.values); note(ctx, 'mysql_row_update', `${mysqlp.find(b.id).name}: ${b.db}.${b.table}`); return r; });
  route('POST', '/api/mysql/row/delete', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); const r = await mysqlp.deleteRow(b.id, b.db, b.table, b.key); note(ctx, 'mysql_row_delete', `${mysqlp.find(b.id).name}: ${b.db}.${b.table}`); return r; });
  route('POST', '/api/mysql/console', 'admin', async (ctx) => {
    const b = await readJson(ctx.req, 4 * 1024 * 1024);
    mysqlp.find(b.id);
    const r = await mysqlp.console(b.id, b);
    note(ctx, 'mysql_sql', `${mysqlp.find(b.id).name}${b.db ? `/${b.db}` : ''}: ${r.results.length} statement(s) [${[...new Set(r.results.map((x) => (x.sql.match(/^\s*(\w+)/) || [])[1]?.toUpperCase()))].join(',')}]${r.stoppedAt ? ' stopped on error' : ''}`);
    return r;
  });
  route('GET', '/api/mysql/export', 'admin', async (ctx) => {
    const id = my(ctx); const db = q(ctx, 'db');
    const gz = q(ctx, 'gzip') !== '0';
    const tables = q(ctx, 'tables') ? q(ctx, 'tables').split(',') : undefined;
    mysqlp.dbName(db);
    const name = `${db}-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.sql${gz ? '.gz' : ''}`;
    // build the first chunk before sending headers, so a connection error is a normal error response
    ctx.res.writeHead(200, { 'Content-Type': gz ? 'application/gzip' : 'application/sql; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
    const out = gz ? zlib.createGzip() : null; if (out) out.pipe(ctx.res);
    const write = (str) => new Promise((resolve) => { const t = out || ctx.res; if (t.write(str)) resolve(); else t.once('drain', resolve); });
    try { await mysqlp.exportSql(id, db, { tables, structure: q(ctx, 'structure') !== '0', data: q(ctx, 'data') !== '0' }, write); }
    catch (e) { await write(`\n-- EXPORT FAILED: ${String(e.message).replace(/\n/g, ' ')}\n`); }
    if (out) out.end(); else ctx.res.end();
    myNote(ctx, 'mysql_export', db);
    return undefined;
  });
  route('POST', '/api/mysql/import', 'admin', async (ctx) => {
    const id = my(ctx); const db = q(ctx, 'db');
    const fname = q(ctx, 'filename');
    if (!/\.sql(\.gz)?$/i.test(fname)) throw httpError(400, 'Upload a .sql or .sql.gz file');
    let body = await readBody(ctx.req, config.maxUploadBytes);
    if (/\.gz$/i.test(fname)) { try { body = zlib.gunzipSync(body, { maxOutputLength: 1024 * 1024 * 1024 }); } catch { throw httpError(400, 'That file is not valid gzip'); } }
    const r = await mysqlp.importSql(id, db, body.toString('utf8'), { confirm: q(ctx, 'confirm'), safety: q(ctx, 'safety') !== '0' });
    myNote(ctx, 'mysql_import', `${db} <- ${fname} (${r.statements} statements)`);
    return r;
  });
  route('GET', '/api/mysql/users', 'admin', async (ctx) => ({ users: await mysqlp.users(my(ctx)) }));
  route('GET', '/api/mysql/grants', 'admin', async (ctx) => ({ grants: await mysqlp.grants(my(ctx), q(ctx, 'user'), q(ctx, 'host')) }));
  route('POST', '/api/mysql/users', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); await mysqlp.createUser(b.id, b); note(ctx, 'mysql_user_create', `${mysqlp.find(b.id).name}: ${b.user}@${b.host || '%'}`); return { ok: true }; });
  route('POST', '/api/mysql/users/password', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); await mysqlp.setPassword(b.id, b); note(ctx, 'mysql_user_password', `${mysqlp.find(b.id).name}: ${b.user}@${b.host || '%'}`); return { ok: true }; });
  route('POST', '/api/mysql/users/delete', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); await mysqlp.dropUser(b.id, b); note(ctx, 'mysql_user_drop', `${mysqlp.find(b.id).name}: ${b.user}@${b.host}`); return { ok: true }; });
  route('POST', '/api/mysql/grant', 'admin', async (ctx) => { const b = await readJson(ctx.req); mysqlp.find(b.id); await mysqlp.grant(b.id, b); note(ctx, b.revoke ? 'mysql_revoke' : 'mysql_grant', `${mysqlp.find(b.id).name}: ${b.user}@${b.host || '%'} on ${b.database || '*'}`); return { ok: true }; });

  // --- users & audit ---
  route('GET', '/api/users', 'admin', async () => ({ users: auth.users.map((u) => auth.publicUser(u)) }));
  route('POST', '/api/users', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    const u = auth.createUser(b.username, b.password, b.role || 'viewer');
    note(ctx, 'user_create', `${u.username} (${u.role})`);
    return { user: auth.publicUser(u) };
  });
  route('POST', '/api/users/password', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    auth.setPassword(String(b.id), b.password);
    note(ctx, 'user_password_reset', b.id);
    return { ok: true };
  });
  route('POST', '/api/users/role', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    if (b.id === ctx.user.id) throw httpError(400, 'You cannot change your own role (another admin can)');
    const u = auth.setRole(String(b.id), String(b.role));
    note(ctx, 'user_role', `${u.username} -> ${u.role}`);
    return { user: auth.publicUser(u) };
  });
  route('POST', '/api/users/signout', 'admin', async (ctx) => {
    const b = await readJson(ctx.req);
    if (b.id === ctx.user.id) throw httpError(400, 'Use “Sign out” in the menu for your own account');
    const u = auth.users.find((x) => x.id === b.id);
    if (!u) throw httpError(404, 'Unknown user');
    auth.revokeSessions(u.id); authStore.save();
    note(ctx, 'user_signout', u.username);
    return { ok: true };
  });
  route('DELETE', '/api/users', 'admin', async (ctx) => {
    const id = q(ctx, 'id');
    if (id === ctx.user.id) throw httpError(400, 'You cannot delete your own account');
    auth.removeUser(id);
    note(ctx, 'user_delete', id);
    return { ok: true };
  });
  route('GET', '/api/audit', 'admin', async (ctx) => ({ entries: audit.tail(Math.min(1000, Number(q(ctx, 'limit', 200)) || 200)) }));

  // ---- request pipeline ----
  function handle(req, res) {
    const t = tenantOf(parseCookies(req.headers.cookie)[COOKIE]);
    if (t) t.lastUsed = Date.now();
    return als.run(t || base, () => handleInner(req, res));
  }
  async function handleInner(req, res) {
    applyHeaders(res);
    const url = new URL(req.url, 'http://panel.local');
    const ip = req.socket.remoteAddress || 'unknown';
    const token = parseCookies(req.headers.cookie)[COOKIE];
    const ctx = { req, res, url, ip, token, user: auth.userFromToken(token), srv: null, setCookie: null, clearCookie: false };

    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
      if (!serveStatic(config.publicDir, url.pathname, res)) sendJson(res, 404, { error: 'Not found' });
      return undefined;
    }

    try {
      // Deploy webhooks authenticate by secret URL token or GitHub HMAC signature (no cookie, so no CSRF header).
      if (req.method === 'POST' && url.pathname.startsWith('/api/hooks/')) {
        const [appId, token] = url.pathname.slice('/api/hooks/'.length).split('/');
        const raw = await readBody(req, 1024 * 1024);
        // the hook belongs to whichever browser's state holds that app
        const owner = [base, ...tenants.values()].find((x) => x.store.data.apps.some((a) => a.id === appId));
        const h = await als.run(owner || base, () => deploy.webhook(appId, token, req.headers, raw, ip));
        (owner || base).audit.write({ user: 'webhook', ip, action: 'webhook', detail: `${appId}: ${JSON.stringify(h.body).slice(0, 200)}` });
        return sendJson(res, h.status, h.body);
      }
      const r = routes.find((x) => x.method === req.method && x.p === url.pathname);
      if (!r) throw httpError(routes.some((x) => x.p === url.pathname) ? 405 : 404, 'No such API endpoint');

      // CSRF: state-changing requests must be same-origin and carry our header.
      if (req.method !== 'GET') {
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw httpError(403, 'Cross-origin request blocked');
        if (req.headers['x-panel-request'] !== '1') throw httpError(403, 'Missing X-Panel-Request header');
      }
      if (config.loginless && /^\/api\/(users|account|login|setup)/.test(url.pathname)) throw httpError(404, 'There are no accounts: this panel is protected by your browser passphrase');
      if (r.perm !== 'public' && !ctx.user) throw httpError(401, 'Authentication required');
      if (r.perm === 'admin' && ctx.user.role !== 'admin') throw httpError(403, 'Administrator access required');
      if (config.stateless && ctx.token) {
        // every change needs the browser's state to be loaded first, or it would vanish on the next restart
        if (req.method !== 'GET' && r.perm !== 'public' && !/^\/api\/(state|logout|servers\/private\/lock)/.test(url.pathname) && !hasState(ctx.token)) throw Object.assign(httpError(409, 'Unlock your browser vault first (the panel keeps nothing on disk)'), { reason: 'state-not-loaded' });
      }
      if (r.scoped) ctx.srv = servers.entry(url.searchParams.get('server'), ctx.token ? sha(ctx.token) : '');

      const result = await r.handler(ctx);
      if (res.headersSent) return undefined; // streamed (download)

      if (config.stateless) { res.setHeader('X-Panel-Rev', String((tenantOf(ctx.token) || base).store.rev)); if (ctx.token) res.setHeader('X-Panel-State', hasState(ctx.token) ? 'mine' : 'none'); }
      const flags = `HttpOnly; SameSite=Strict; Path=/${config.secureCookies ? '; Secure' : ''}`;
      if (ctx.setCookie) res.setHeader('Set-Cookie', `${COOKIE}=${ctx.setCookie}; Max-Age=${config.sessionHours * 3600}; ${flags}`);
      if (ctx.clearCookie) res.setHeader('Set-Cookie', `${COOKIE}=; Max-Age=0; ${flags}`);
      return sendJson(res, 200, result ?? { ok: true });
    } catch (err) {
      const status = err.status || (err.code === 'ENOENT' ? 404 : err.code === 'EACCES' || err.code === 'EPERM' ? 403 : err.code === 'EEXIST' ? 409 : 500);
      if (status === 500) console.error('[panel] internal error:', err);
      if (res.headersSent) { res.destroy(); return undefined; }
      const msg = status === 500 ? 'Internal server error' : err.code === 'ENOENT' ? 'Not found' : err.code === 'EEXIST' ? 'Already exists' : err.code === 'EACCES' ? 'Permission denied' : err.message;
      return sendJson(res, status, err.reason ? { error: msg, reason: err.reason } : { error: msg });
    }
  }

  const server = http.createServer((req, res) => { handle(req, res); });
  server.requestTimeout = 0; // allow long uploads; body size is limited separately
  return { server, config, auth, store, audit, servers, vault, deploy, domains, dnsm, laravel, databases, mysql: mysqlp, security, backups, tenants, closeAll: closeEverything };
}

function main() {
  {
    const cfg = loadConfig();
    const stateless = !/^(0|false|no|off)$/i.test(process.env.PANEL_STATELESS || '');
    const loopback = ['127.0.0.1', 'localhost', '::1'].includes(cfg.host);
    if (stateless && !cfg.adminUser && !loopback && !/^(1|true|yes|on)$/i.test(process.env.PANEL_ALLOW_OPEN || '')) {
      console.error(`Refusing to listen on ${cfg.host} without a login: anyone who can reach this port could use the panel to connect to your servers.
Either keep PANEL_HOST=127.0.0.1 (and put an authenticating HTTPS reverse proxy in front), set PANEL_ADMIN_USER and PANEL_ADMIN_PASSWORD to require a login,
or set PANEL_ALLOW_OPEN=true if the network already restricts who can reach it.`);
      process.exit(1);
    }
  }
  // the command-line panel is stateless unless PANEL_STATELESS=false
  const app = createApp({ stateless: !/^(0|false|no|off)$/i.test(process.env.PANEL_STATELESS || '') });
  app.main = true;
  app.server.listen(app.config.port, app.config.host, () => {
    const { host, port } = app.config;
    console.log(`Server Panel listening on http://${host}:${port}`);
    console.log(`Managing ${app.servers.records.length} remote server(s)${app.config.enableLocal ? ' + this host' : ''}; ${app.config.stateless ? 'stateless: configuration is kept in your browser, nothing is written to disk' : `secrets encrypted with ${app.vault.source === 'env' ? 'PANEL_SECRET' : 'data/master.key'}`}`);
    if (app.config.stateless && !app.config.adminUser) console.log('Tip: set PANEL_ADMIN_USER and PANEL_ADMIN_PASSWORD (10+ characters). Without them the admin account only exists until the panel restarts, because nothing is written to disk.');
    if (app.auth.needsSetup()) {
      console.log('\nFirst run: open the panel and create the admin account.');
      if (app.config.setupToken) console.log('Setup token: the value of PANEL_SETUP_TOKEN\n');
      else console.log(`Setup token: ${app.auth.ensureSetupToken()}\n`);
      if (app.config.setupTokenInvalid) console.warn('PANEL_SETUP_TOKEN is ignored: use 10 to 128 letters, digits and . _ ~ -');
    }
    if (host !== '127.0.0.1' && host !== 'localhost' && !app.config.secureCookies) {
      console.warn('WARNING: panel is network-exposed without HTTPS cookies. Put it behind a TLS reverse proxy and set PANEL_SECURE_COOKIES=true.');
    }
  });
  const shutdown = () => { app.closeAll(); app.server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return app;
}

if (require.main === module) main();

module.exports = { createApp, main, mergeEnvText };
