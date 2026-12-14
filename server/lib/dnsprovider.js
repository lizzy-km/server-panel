'use strict';
/**
 * DNS / mail-forwarding providers.
 *
 * A provider is an object with the same small surface, so another one (a self-hosted PowerDNS, Postfix aliases …) can be added
 * without touching the panel:
 *   verify()                       -> { ok, detail }
 *   zones()                        -> [{ id, name, status, accountId, zoneName?, nameServers? }]
 *   records(zoneId)                -> [{ id, type, name, content, ttl, proxied, priority, comment }]
 *   createRecord(zoneId, rec) / updateRecord(zoneId, id, rec) / deleteRecord(zoneId, id)
 *   mail (optional)                -> { status, enable, rules, saveRule, deleteRule, catchAll, saveCatchAll, addresses, addAddress, deleteAddress }
 *
 * Only Cloudflare is implemented here. It talks to https://api.cloudflare.com/client/v4 with a scoped API token
 * (Zone → DNS → Edit, Zone → Zone → Read, Zone → Email Routing Rules → Edit, Account → Email Routing Addresses → Edit).
 * The token is never returned by any call and never appears in an error message.
 */
const { httpError } = require('./auth');

const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA'];
const LABEL_RE = /^(\*|[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)(\.(\*|[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?))*$/i;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Record fields from a form, checked per type. `zone` is the zone's domain (example.com); a bare name or "@" is made absolute. */
function cleanRecord(input, zone) {
  const type = String(input.type || '').toUpperCase();
  if (!RECORD_TYPES.includes(type)) throw httpError(400, `Record type must be one of ${RECORD_TYPES.join(', ')}`);
  let name = String(input.name || '').trim().toLowerCase().replace(/\.$/, '');
  if (!name || name === '@') name = zone;
  else if (name !== zone && !name.endsWith('.' + zone)) name = `${name}.${zone}`;
  const rel = name === zone ? '' : name.slice(0, -zone.length - 1);
  if (rel && !LABEL_RE.test(rel)) throw httpError(400, 'Invalid record name (letters, numbers and hyphens, dot separated)');
  if (name.length > 253) throw httpError(400, 'Record name is too long');
  let content = String(input.content ?? '').trim();
  if (!content) throw httpError(400, 'Enter the record value');
  if (content.length > 2048 || /[\r\n\0]/.test(content)) throw httpError(400, 'Invalid record value');
  if (type === 'A' && !IPV4_RE.test(content)) throw httpError(400, 'An A record needs an IPv4 address, e.g. 203.0.113.10');
  if (type === 'AAAA' && !/^[0-9a-f:]+$/i.test(content)) throw httpError(400, 'An AAAA record needs an IPv6 address');
  if (type === 'CNAME' || type === 'MX' || type === 'NS') {
    content = content.toLowerCase().replace(/\.$/, '');
    if (!LABEL_RE.test(content)) throw httpError(400, `A ${type} record needs a host name, e.g. target.example.com`);
  }
  if (type === 'CNAME' && name === zone) throw httpError(400, 'The bare domain cannot be a CNAME; use an A record');
  const rec = { type, name, content };
  const ttl = Number(input.ttl);
  rec.ttl = !input.ttl || ttl === 1 ? 1 : ttl; // 1 = automatic
  if (rec.ttl !== 1 && (!Number.isInteger(rec.ttl) || rec.ttl < 60 || rec.ttl > 86400)) throw httpError(400, 'TTL is automatic or 60 to 86400 seconds');
  if (type === 'MX') {
    const p = input.priority === undefined || input.priority === '' ? 10 : Number(input.priority);
    if (!Number.isInteger(p) || p < 0 || p > 65535) throw httpError(400, 'MX priority is a whole number from 0 to 65535');
    rec.priority = p;
  }
  if (['A', 'AAAA', 'CNAME'].includes(type)) rec.proxied = !!input.proxied;
  if (input.comment) rec.comment = String(input.comment).slice(0, 100);
  return rec;
}

/** A forward rule from a form: `address` is the local part ("info"), a full address, or "*" for a catch-all. */
function cleanRule(input, zone) {
  const dests = (Array.isArray(input.to) ? input.to : String(input.to || '').split(/[\s,;]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  if (!dests.length) throw httpError(400, 'Enter the address mail should be forwarded to');
  if (dests.length > 1) throw httpError(400, 'Forward to one address per rule (create another rule for more)');
  if (!EMAIL_RE.test(dests[0])) throw httpError(400, `“${dests[0]}” is not a valid email address`);
  let address = String(input.address || '').trim().toLowerCase();
  if (address === '*' || address === '') return { catchAll: true, to: dests[0], enabled: input.enabled !== false, name: 'Catch-all' };
  if (!address.includes('@')) address = `${address}@${zone}`;
  if (!EMAIL_RE.test(address)) throw httpError(400, `“${address}” is not a valid address`);
  if (!address.endsWith('@' + zone)) throw httpError(400, `The address must be at ${zone}`);
  return { catchAll: false, address, to: dests[0], enabled: input.enabled !== false, name: String(input.name || `Forward ${address}`).slice(0, 60) };
}

class CloudflareProvider {
  /** @param {string} token  @param {{fetch?: Function, base?: string}} opts  (fetch/base are test seams) */
  constructor(token, opts = {}) {
    this.token = token;
    this.fetch = opts.fetch || globalThis.fetch;
    this.base = (opts.base || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');
    this.accounts = new Map(); // zone id -> account id, filled by zones()
    this.mail = new CloudflareMail(this);
    this.pages = new CloudflarePages(this);
  }

  async call(method, p, body, { raw = false, token, timeout = 20000 } = {}) {
    let res;
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    try {
      res = await this.fetch(this.base + p, {
        method, headers: { authorization: `Bearer ${token || this.token}`, ...(isForm ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : isForm ? body : JSON.stringify(body), signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      throw httpError(502, `Could not reach Cloudflare (${e.cause && e.cause.code ? e.cause.code : e.name === 'TimeoutError' ? 'timed out' : 'network error'})`);
    }
    let j = null;
    try { j = await res.json(); } catch { /* not json */ }
    if (!res.ok || !j || j.success === false) {
      const err = j && j.errors && j.errors[0];
      const msg = err ? `${err.message}${err.code ? ` (code ${err.code})` : ''}` : `HTTP ${res.status}`;
      if (res.status === 401) throw httpError(400, 'Cloudflare rejected the API token. Create a new one and connect again.');
      if (res.status === 403) {
        const path = p.split('?')[0].replace(/\/(zones|accounts)\/[^/]+/, '/$1/<id>');
        // say which permission THIS call needs: the generic "Zone / DNS" advice is wrong for Email Routing
        const need = /\/accounts\/<id>\/email\/routing\/addresses/.test(path) ? '“Account · Email Routing Addresses · Edit” (resource: this account)'
          : /\/pages\//.test(path) ? '“Account · Cloudflare Pages · Edit” (resource: this account)'
          : /\/email\/routing/.test(path) ? '“Zone · Email Routing Rules · Edit” for the domain (or all zones)'
          : /\/dns_records/.test(path) && method !== 'GET' ? '“Zone · DNS · Edit” for the domain (or all zones)'
          : '“Zone · Zone · Read” and “Zone · DNS · Edit” for the domain (or all zones)';
        throw httpError(403, `The token does not have permission for this: ${msg} on ${method} ${path}. Edit the token in Cloudflare and add ${need}.`);
      }
      throw httpError(res.status >= 500 ? 502 : 400, `Cloudflare: ${msg}`);
    }
    return raw ? j : j.result;
  }

  /** Follows Cloudflare's pagination. Pages endpoints reject large `per_page` values (code 8000024), so they pass a small one (or 0 for none). */
  async list(p, { perPage = 100, maxPages = 20 } = {}) {
    const out = [];
    for (let page = 1; page <= maxPages; page++) {
      const q = perPage ? `per_page=${perPage}&page=${page}` : `page=${page}`;
      const j = await this.call('GET', `${p}${p.includes('?') ? '&' : '?'}${q}`, undefined, { raw: true });
      out.push(...(j.result || []));
      const info = j.result_info;
      if (!info || page >= (info.total_pages || 1)) break;
    }
    return out;
  }

  async verify() {
    let r;
    try { r = await this.call('GET', '/user/tokens/verify'); } catch (e) {
      // Account-owned tokens (Manage Account > Account API Tokens) are not user tokens: /user/tokens/verify answers them with an
      // authentication error (403, code 10000) however many permissions they have. That says nothing about the token, so the real
      // test is the one that follows: listing the zones with it.
      if (e.status === 403) return { ok: true, detail: 'Could not check the token on its own (it may be an account-owned token); the domain list decides' };
      throw e;
    }
    if (r.status !== 'active') throw httpError(400, `The token is ${r.status}`);
    return { ok: true, detail: 'Token is active' };
  }

  async zones() {
    const list = await this.list('/zones');
    for (const z of list) this.accounts.set(z.id, z.account && z.account.id);
    return list.map((z) => ({ id: z.id, name: z.name, status: z.status, accountId: z.account && z.account.id, nameServers: z.name_servers || [] }));
  }

  async zoneName(zoneId) {
    const z = await this.call('GET', `/zones/${encodeURIComponent(zoneId)}`);
    this.accounts.set(zoneId, z.account && z.account.id);
    return z.name;
  }

  async accountOf(zoneId) {
    if (!this.accounts.has(zoneId)) await this.zoneName(zoneId);
    return this.accounts.get(zoneId);
  }

  static record(r) {
    return { id: r.id, type: r.type, name: r.name, content: r.content, ttl: r.ttl, proxied: !!r.proxied, priority: r.priority, comment: r.comment || '' };
  }

  async records(zoneId) { return (await this.list(`/zones/${encodeURIComponent(zoneId)}/dns_records`)).map(CloudflareProvider.record); }
  async createRecord(zoneId, rec) { return CloudflareProvider.record(await this.call('POST', `/zones/${encodeURIComponent(zoneId)}/dns_records`, rec)); }
  async updateRecord(zoneId, id, rec) { return CloudflareProvider.record(await this.call('PUT', `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(id)}`, rec)); }
  async deleteRecord(zoneId, id) { await this.call('DELETE', `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(id)}`); }
}

/** Cloudflare Email Routing: rules forward mail for an address (or everything else) to a verified destination. */
class CloudflareMail {
  constructor(p) { this.p = p; }
  zp(zoneId) { return `/zones/${encodeURIComponent(zoneId)}/email/routing`; }

  async status(zoneId) {
    const r = await this.p.call('GET', this.zp(zoneId));
    return { enabled: !!r.enabled, status: r.status || (r.enabled ? 'ready' : 'disabled'), name: r.name };
  }
  /** Turns Email Routing on and lets Cloudflare add the MX + SPF records. */
  async enable(zoneId) { await this.p.call('POST', `${this.zp(zoneId)}/dns`, {}); return this.status(zoneId); }

  static rule(r) {
    const m = (r.matchers || [])[0] || {};
    const a = (r.actions || [])[0] || {};
    return { id: r.id || r.tag, name: r.name || '', enabled: r.enabled !== false, catchAll: m.type === 'all', address: m.type === 'literal' ? m.value : '', to: (a.value || [])[0] || '', action: a.type || 'forward' };
  }
  async rules(zoneId) { return (await this.p.list(`${this.zp(zoneId)}/rules`)).map(CloudflareMail.rule); }
  static body(rule) {
    return {
      name: rule.name, enabled: rule.enabled !== false,
      matchers: rule.catchAll ? [{ type: 'all' }] : [{ type: 'literal', field: 'to', value: rule.address }],
      actions: [{ type: 'forward', value: [rule.to] }],
    };
  }
  async saveRule(zoneId, rule, id) {
    const r = id ? await this.p.call('PUT', `${this.zp(zoneId)}/rules/${encodeURIComponent(id)}`, CloudflareMail.body(rule))
      : await this.p.call('POST', `${this.zp(zoneId)}/rules`, CloudflareMail.body(rule));
    return CloudflareMail.rule(r);
  }
  async deleteRule(zoneId, id) { await this.p.call('DELETE', `${this.zp(zoneId)}/rules/${encodeURIComponent(id)}`); }

  async catchAll(zoneId) { return CloudflareMail.rule(await this.p.call('GET', `${this.zp(zoneId)}/rules/catch_all`)); }
  async saveCatchAll(zoneId, rule) {
    const body = rule.drop
      ? { name: 'Catch-all', enabled: rule.enabled !== false, matchers: [{ type: 'all' }], actions: [{ type: 'drop' }] }
      : CloudflareMail.body({ ...rule, catchAll: true, name: 'Catch-all' });
    return CloudflareMail.rule(await this.p.call('PUT', `${this.zp(zoneId)}/rules/catch_all`, body));
  }

  /** Destination addresses belong to the account, not to one domain; each one has to be confirmed from a link Cloudflare emails. */
  async addresses(zoneId) {
    const acc = await this.p.accountOf(zoneId);
    if (!acc) throw httpError(400, 'Could not tell which Cloudflare account this domain belongs to');
    return (await this.p.list(`/accounts/${encodeURIComponent(acc)}/email/routing/addresses`)).map((a) => ({ id: a.id || a.tag, email: a.email, verified: !!a.verified }));
  }
  async addAddress(zoneId, email) {
    const acc = await this.p.accountOf(zoneId);
    const a = await this.p.call('POST', `/accounts/${encodeURIComponent(acc)}/email/routing/addresses`, { email });
    return { id: a.id || a.tag, email: a.email, verified: !!a.verified };
  }
  async deleteAddress(zoneId, id) {
    const acc = await this.p.accountOf(zoneId);
    await this.p.call('DELETE', `/accounts/${encodeURIComponent(acc)}/email/routing/addresses/${encodeURIComponent(id)}`);
  }
}

const nodeFs = require('fs');
const nodePath = require('path');
const MIME = { html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', map: 'application/json', txt: 'text/plain', xml: 'application/xml', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', pdf: 'application/pdf', wasm: 'application/wasm', webmanifest: 'application/manifest+json', md: 'text/markdown', csv: 'text/csv' };
const PAGES_SPECIAL = ['_headers', '_redirects', '_routes.json']; // sent as deployment settings, not as site files
const MAX_FILE = 25 * 1024 * 1024; const MAX_FILES = 20000;

function listFiles(dir, rel = '') {
  const out = [];
  for (const e of nodeFs.readdirSync(nodePath.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r)); else if (e.isFile()) out.push(r);
  }
  return out;
}
/** What wrangler does: blake3(base64(content) + extension), first 32 hex characters. */
function pagesHash(buf, name) {
  const { blake3 } = require('@noble/hashes/blake3');
  const ext = nodePath.extname(name).slice(1);
  return Buffer.from(blake3(new TextEncoder().encode(buf.toString('base64') + ext))).toString('hex').slice(0, 32);
}

const PAGE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,56}[a-z0-9]$|^[a-z0-9]$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,99}$/;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Cloudflare Pages (account level): projects, deployments and custom domains. Needs the token permission "Account · Cloudflare Pages · Edit". */
class CloudflarePages {
  constructor(p) { this.p = p; }
  base(acc) { if (!ID_RE.test(String(acc || ''))) throw httpError(400, 'Unknown Cloudflare account'); return `/accounts/${acc}/pages/projects`; }
  name(n) { const s = String(n || ''); if (!PAGE_NAME_RE.test(s)) throw httpError(400, 'Invalid project name'); return s; }
  id(i) { const s = String(i || ''); if (!ID_RE.test(s)) throw httpError(400, 'Invalid id'); return s; }

  /** Cloudflare accounts this token reaches: taken from the token's zones, plus GET /accounts when it is allowed. */
  async accountsList() {
    const out = new Map();
    try { for (const z of await this.p.zones()) if (z.accountId && !out.has(z.accountId)) out.set(z.accountId, null); } catch { /* none */ }
    try { for (const a of await this.p.list('/accounts', { perPage: 50 })) out.set(a.id, a.name); } catch { /* needs Account Settings: Read; optional */ }
    return [...out].map(([id, name]) => ({ id, name: name || id }));
  }
  static project(x) {
    const src = x.source && x.source.config;
    return { name: x.name, subdomain: x.subdomain, domains: x.domains || [], productionBranch: x.production_branch || (src && src.production_branch) || '', git: src ? `${src.owner}/${src.repo_name}` : '', created: x.created_on,
      latest: x.latest_deployment ? CloudflarePages.deployment(x.latest_deployment) : null };
  }
  static deployment(d) {
    const st = d.latest_stage || {};
    return { id: d.id, env: d.environment, url: d.url, branch: d.deployment_trigger && d.deployment_trigger.metadata && d.deployment_trigger.metadata.branch || '',
      commit: d.deployment_trigger && d.deployment_trigger.metadata && (d.deployment_trigger.metadata.commit_hash || '').slice(0, 8) || '', message: d.deployment_trigger && d.deployment_trigger.metadata && d.deployment_trigger.metadata.commit_message || '',
      stage: st.name || '', status: st.status || '', created: d.created_on };
  }
  async projects(acc) { return (await this.p.list(this.base(acc), { perPage: 10, maxPages: 50 })).map(CloudflarePages.project); }
  async project(acc, name) { return CloudflarePages.project(await this.p.call('GET', `${this.base(acc)}/${this.name(name)}`)); }
  /**
   * Create a project. With `git` ({provider, owner, repo, buildCommand, outputDir, rootDir}) Cloudflare builds it from that repository
   * on every push; this needs Cloudflare's GitHub / GitLab app to be authorised for the account once, in the Cloudflare dashboard.
   */
  async createProject(acc, { name, productionBranch, git }) {
    const branch = String(productionBranch || 'main').trim();
    if (!BRANCH_RE.test(branch)) throw httpError(400, 'Invalid branch name');
    const body = { name: this.name(name), production_branch: branch };
    if (git && (git.owner || git.repo)) {
      const provider = String(git.provider || 'github');
      if (!['github', 'gitlab'].includes(provider)) throw httpError(400, 'The Git provider must be GitHub or GitLab');
      const owner = String(git.owner || '').trim(); const repo = String(git.repo || '').trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) throw httpError(400, 'Enter the repository as owner and name, like my-org and my-site');
      const line = (v, what, max = 300) => { const s = String(v || '').trim(); if (s.length > max || /[\r\n\0]/.test(s)) throw httpError(400, `Invalid ${what}`); return s; };
      const dir = (v, what) => { const s = line(v, what, 200).replace(/^\/+|\/+$/g, ''); if (s.split('/').includes('..')) throw httpError(400, `Invalid ${what}`); return s; };
      body.source = { type: provider, config: { owner, repo_name: repo, production_branch: branch, pr_comments_enabled: true, deployments_enabled: true, production_deployments_enabled: true, preview_deployment_setting: 'all' } };
      body.build_config = { build_command: line(git.buildCommand, 'build command'), destination_dir: dir(git.outputDir, 'output folder'), root_dir: dir(git.rootDir, 'root folder') };
    }
    return CloudflarePages.project(await this.p.call('POST', this.base(acc), body));
  }
  async deleteProject(acc, name) { await this.p.call('DELETE', `${this.base(acc)}/${this.name(name)}`); }
  async deployments(acc, name) { return (await this.p.list(`${this.base(acc)}/${this.name(name)}/deployments`, { perPage: 10, maxPages: 10 })).map(CloudflarePages.deployment); }
  /** A new build of a project that is connected to a Git repository (branch optional). */
  async deploy(acc, name, branch) {
    const b = branch ? String(branch).trim() : '';
    if (b && !BRANCH_RE.test(b)) throw httpError(400, 'Invalid branch name');
    return CloudflarePages.deployment(await this.p.call('POST', `${this.base(acc)}/${this.name(name)}/deployments`, b ? { branch: b } : {}));
  }
  async retry(acc, name, id) { return CloudflarePages.deployment(await this.p.call('POST', `${this.base(acc)}/${this.name(name)}/deployments/${this.id(id)}/retry`, {})); }
  async rollback(acc, name, id) { return CloudflarePages.deployment(await this.p.call('POST', `${this.base(acc)}/${this.name(name)}/deployments/${this.id(id)}/rollback`, {})); }
  async deleteDeployment(acc, name, id) { await this.p.call('DELETE', `${this.base(acc)}/${this.name(name)}/deployments/${this.id(id)}?force=true`); }
  /**
   * Direct upload of a folder: hash every file, upload the ones Cloudflare does not have yet, then create the deployment.
   * `dir` holds the site; _headers, _redirects and _routes.json are sent as settings. Cloudflare's own upload steps (as wrangler does them).
   */
  async uploadDeployment(acc, name, dir, branch, { onProgress } = {}) {
    const proj = this.name(name);
    const b = branch ? String(branch).trim() : '';
    if (b && !BRANCH_RE.test(b)) throw httpError(400, 'Invalid branch name');
    const all = listFiles(dir);
    if (!all.length) throw httpError(400, 'No files to upload');
    if (all.length > MAX_FILES) throw httpError(400, `Too many files (${all.length}; Cloudflare Pages allows ${MAX_FILES})`);
    if (all.includes('_worker.js') || all.some((f) => f.startsWith('_worker.js/'))) throw httpError(400, '_worker.js (Pages Functions) cannot be uploaded from the panel. Use wrangler for sites with a worker.');
    const files = all.filter((f) => !PAGES_SPECIAL.includes(f));
    if (!files.length) throw httpError(400, 'Only settings files were found (_headers, _redirects). Add the site files too.');
    const entries = files.map((f) => {
      const buf = nodeFs.readFileSync(nodePath.join(dir, f));
      if (buf.length > MAX_FILE) throw httpError(400, `${f} is larger than 25 MiB (a Cloudflare Pages limit)`);
      const ext = nodePath.extname(f).slice(1).toLowerCase();
      return { path: '/' + f, hash: pagesHash(buf, f), buf, type: MIME[ext] || 'application/octet-stream' };
    });
    const { jwt } = await this.p.call('GET', `${this.base(acc)}/${proj}/upload-token`);
    const authed = (method, p, body) => this.p.call(method, p, body, { token: jwt, timeout: 120000 });
    const unique = [...new Map(entries.map((e) => [e.hash, e])).values()];
    const missing = new Set(await authed('POST', '/pages/assets/check-missing', { hashes: unique.map((e) => e.hash) }));
    const todo = unique.filter((e) => missing.has(e.hash));
    let batch = []; let size = 0; let done = 0;
    const flush = async () => { if (batch.length) { await authed('POST', '/pages/assets/upload', batch); done += batch.length; if (onProgress) onProgress(done, todo.length); batch = []; size = 0; } };
    for (const e of todo) {
      batch.push({ key: e.hash, value: e.buf.toString('base64'), metadata: { contentType: e.type }, base64: true });
      size += e.buf.length;
      if (size > 20 * 1024 * 1024 || batch.length >= 1000) await flush();
    }
    await flush();
    await authed('POST', '/pages/assets/upsert-hashes', { hashes: unique.map((e) => e.hash) });
    const form = new FormData();
    form.append('manifest', JSON.stringify(Object.fromEntries(entries.map((e) => [e.path, e.hash]))));
    if (b) form.append('branch', b);
    for (const s of PAGES_SPECIAL) if (all.includes(s)) form.append(s, new Blob([nodeFs.readFileSync(nodePath.join(dir, s))]), s);
    const d = CloudflarePages.deployment(await this.p.call('POST', `${this.base(acc)}/${proj}/deployments`, form, { timeout: 120000 }));
    return { ...d, files: entries.length, uploaded: todo.length };
  }
  async domains(acc, name) { return (await this.p.list(`${this.base(acc)}/${this.name(name)}/domains`, { perPage: 0, maxPages: 1 })).map((d) => ({ name: d.name, status: d.status, error: (d.validation_data && d.validation_data.error_message) || (d.verification_data && d.verification_data.error_message) || '' })); }
  async addDomain(acc, name, domain) {
    const d = String(domain || '').trim().toLowerCase().replace(/\.$/, '');
    if (!DOMAIN_RE.test(d)) throw httpError(400, 'Enter a domain name like www.example.com');
    const r = await this.p.call('POST', `${this.base(acc)}/${this.name(name)}/domains`, { name: d });
    return { name: r.name, status: r.status };
  }
  async deleteDomain(acc, name, domain) {
    const d = String(domain || '').trim().toLowerCase();
    if (!DOMAIN_RE.test(d)) throw httpError(400, 'Invalid domain');
    await this.p.call('DELETE', `${this.base(acc)}/${this.name(name)}/domains/${encodeURIComponent(d)}`);
  }
}

const PROVIDERS = {
  cloudflare: { id: 'cloudflare', label: 'Cloudflare', create: (token, opts) => new CloudflareProvider(token, opts) },
};

module.exports = { CloudflareProvider, CloudflarePages, PROVIDERS, cleanRecord, cleanRule, RECORD_TYPES, EMAIL_RE, IPV4_RE };
