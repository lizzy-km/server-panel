'use strict';
/**
 * Docker registry logins.
 *  - Logging in on a server runs `docker login --password-stdin` there: the secret travels on stdin only (never in a command line, log or audit entry).
 *  - Credentials can be saved in the panel (encrypted with the vault, never returned by the API) to log in on several servers.
 *  - What a server is logged in to is read from the docker config of the user the panel runs docker as; only registry + username are extracted, never the stored token.
 */
const crypto = require('crypto');
const { httpError } = require('./auth');
const { shq } = require('./host');

const HUB_KEY = 'https://index.docker.io/v1/';
const HOST_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\d{1,5})?(\/[a-z0-9._-]+){0,4}$/;
const LOGOUT_RE = /^(https?:\/\/)?[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?(:\d{1,5})?(\/[a-zA-Z0-9._\/-]{0,200})?$/;
const USER_RE = /^[A-Za-z0-9._@+\\\/-]{1,256}$/;
const MAX_SECRET = 16 * 1024;

/** '' for Docker Hub, otherwise the cleaned registry host (scheme and trailing slashes removed, lowercase). */
function normalizeRegistry(v) {
  let r = String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!r || r === 'docker.io' || r === 'index.docker.io' || r === 'registry-1.docker.io') return '';
  if (!HOST_RE.test(r)) throw httpError(400, 'Invalid registry address (example: ghcr.io, registry.example.com:5000; leave empty for Docker Hub)');
  return r;
}
function checkLogin(registry, username, secret) {
  const reg = normalizeRegistry(registry);
  const user = String(username || '').trim();
  if (!USER_RE.test(user)) throw httpError(400, 'Invalid username');
  const sec = String(secret || '');
  if (!sec) throw httpError(400, 'Enter the password or access token');
  if (sec.length > MAX_SECRET || sec.includes('\0')) throw httpError(400, 'Invalid password / token');
  return { registry: reg, username: user, secret: sec };
}
const label = (reg) => reg || 'Docker Hub';
const display = (key) => (key === HUB_KEY || /index\.docker\.io/.test(key) ? 'Docker Hub' : key.replace(/^https?:\/\//, '').replace(/\/+$/, ''));

/** Registry + username from a docker config.json; the stored tokens are dropped here. */
function parseConfig(text) {
  let cfg;
  try { cfg = JSON.parse(text); } catch { return { logins: [], credsStore: '' }; }
  const logins = [];
  const credHelpers = cfg.credHelpers || {};
  for (const [key, v] of Object.entries(cfg.auths || {})) {
    let username = '';
    if (v && typeof v.auth === 'string') { const d = Buffer.from(v.auth, 'base64').toString('utf8'); const i = d.indexOf(':'); username = i > 0 ? d.slice(0, i) : ''; }
    const helper = credHelpers[key] || cfg.credsStore || '';
    logins.push({ registry: key, display: display(key), username, storedBy: helper ? `credential helper (${helper})` : 'config.json' });
  }
  for (const [key, helper] of Object.entries(credHelpers)) if (!logins.some((l) => l.registry === key)) logins.push({ registry: key, display: display(key), username: '', storedBy: `credential helper (${helper})` });
  return { logins, credsStore: cfg.credsStore || '' };
}

class RegistryManager {
  constructor({ store, vault }) { this.store = store; this.vault = vault; }
  get saved() { return this.store.data.registries; }

  list() { return this.saved.map((r) => ({ id: r.id, name: r.name, registry: r.registry, display: label(r.registry), username: r.username, created: r.created })); }

  save({ registry, username, secret, name }) {
    const v = checkLogin(registry, username, this.vault.reveal(secret));
    let rec = this.saved.find((r) => r.registry === v.registry && r.username === v.username);
    if (!rec) { rec = { id: crypto.randomUUID(), created: new Date().toISOString() }; this.saved.push(rec); }
    Object.assign(rec, { name: String(name || '').trim().slice(0, 60) || `${label(v.registry)} (${v.username})`, registry: v.registry, username: v.username, secretEnc: this.vault.seal(secret) });
    this.store.save();
    return { id: rec.id };
  }

  remove(id) {
    const i = this.saved.findIndex((r) => r.id === id);
    if (i < 0) throw httpError(404, 'Unknown saved registry');
    this.saved.splice(i, 1); this.store.save();
  }

  find(id) { const r = this.saved.find((x) => x.id === id); if (!r) throw httpError(404, 'Unknown saved registry'); return r; }

  async logins(host) {
    const r = await host.runPriv('bash', ['-c', 'H=$(getent passwd "$(id -un)" | cut -d: -f6); cat "${H:-$HOME}/.docker/config.json" 2>/dev/null || true'], { timeout: 15000 });
    return parseConfig(r.stdout);
  }

  async login(host, { registry, username, secret }) {
    const v = checkLogin(registry, username, this.vault ? this.vault.reveal(secret) : secret);
    const args = ['login', ...(v.registry ? [v.registry] : []), '-u', v.username, '--password-stdin'];
    const r = await host.runPriv('docker', args, { timeout: 60000, stdin: v.secret });
    if (!r.ok) {
      let msg = (r.stderr || r.stdout || 'docker login failed').trim().slice(-500);
      msg = msg.split(v.secret).join('***');
      throw httpError(400, msg);
    }
    return { ok: true, registry: label(v.registry), username: v.username };
  }

  async logout(host, registry) {
    const reg = String(registry || '').trim();
    if (reg !== '' && (!LOGOUT_RE.test(reg) || reg.startsWith('-'))) throw httpError(400, 'Invalid registry');
    const r = await host.runPriv('docker', ['logout', ...(reg && reg !== HUB_KEY ? [reg] : [])], { timeout: 30000 });
    if (!r.ok) throw httpError(400, (r.stderr || 'docker logout failed').trim().slice(-500));
    return { ok: true };
  }

  secretOf(rec) { return this.vault.decrypt(rec.secretEnc); }
}

module.exports = { RegistryManager, normalizeRegistry, parseConfig, checkLogin, HUB_KEY };
