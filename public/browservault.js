'use strict';
/**
 * Browser-only server vault.
 *
 * Servers marked "only in this browser" are kept in localStorage, encrypted with a passphrase (PBKDF2-SHA256 -> AES-256-GCM).
 * The passphrase itself is never stored: after unlocking, only the derived (non-extractable) key is kept in memory.
 * The panel never writes these servers to disk; it receives them over the session only while unlocked.
 *
 * The crypto functions are pure (they take/return plain values) so they can be unit-tested in node.
 */
const BV_KEY = 'panel.servers.v1';
const BV_ITER = 310000;
const BV_MIN_PASSPHRASE = 8;

const bvB64 = {
  enc(buf) { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); },
  dec(str) { const s = atob(str); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; },
};

async function bvDeriveKey(passphrase, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Encrypt the vault content ({ servers: [], secrets: {} }) with an already derived key. Fresh IV every time. */
async function bvSeal(data, key, salt, iter) {
  const payload = Array.isArray(data) ? { servers: data, secrets: {}, state: null } : { servers: data.servers || [], secrets: data.secrets || {}, state: data.state || null };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(payload)));
  return { v: 1, kdf: 'PBKDF2-SHA256', iter, salt: bvB64.enc(salt), iv: bvB64.enc(iv), ct: bvB64.enc(ct), count: payload.servers.length, scount: Object.keys(payload.secrets).length, st: payload.state ? 1 : 0 };
}

/** Decrypt a blob. Returns { servers, key, salt } or throws Error('Wrong passphrase'). */
async function bvOpen(blob, passphrase) {
  if (!blob || blob.v !== 1 || !blob.salt || !blob.iv || !blob.ct) throw new Error('Unsupported or damaged vault');
  const salt = bvB64.dec(blob.salt);
  const key = await bvDeriveKey(passphrase, salt, Number(blob.iter) || BV_ITER);
  let plain;
  try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bvB64.dec(blob.iv) }, key, bvB64.dec(blob.ct)); } catch { throw new Error('Wrong passphrase'); }
  const data = JSON.parse(new TextDecoder().decode(plain));
  // the first version stored just the array of servers
  const servers = Array.isArray(data) ? data : data.servers || [];
  return { servers, secrets: Array.isArray(data) ? {} : data.secrets || {}, state: Array.isArray(data) ? null : data.state || null, key, salt };
}

// ---- storage (every access guarded: localStorage can be blocked, full or cleared) ----
function bvRead() { try { const t = localStorage.getItem(BV_KEY); return t ? JSON.parse(t) : null; } catch { return null; } }
function bvWrite(blob) { try { localStorage.setItem(BV_KEY, JSON.stringify(blob)); return true; } catch { return false; } }
function bvStorageOk() { if (typeof crypto === 'undefined' || !crypto.subtle || !crypto.randomUUID) return false; try { localStorage.setItem('panel.probe', '1'); localStorage.removeItem('panel.probe'); return true; } catch { return false; } }

// ---- session state ----
const BrowserVault = {
  _servers: null, _secrets: null, _state: null, _key: null, _salt: null, _iter: BV_ITER,
  storageOk: bvStorageOk,
  exists() { return !!bvRead(); },
  count() { const b = bvRead(); return b ? Number(b.count) || 0 : 0; },
  secretCount() { const b = bvRead(); return b ? Number(b.scount) || 0 : 0; },
  /** Is there anything stored at all (servers or secrets)? */
  hasData() { return this.count() > 0 || this.secretCount() > 0; },
  hasState() { const b = bvRead(); return !!(b && b.st); },
  unlocked() { return !!this._key; },
  list() { return this._servers ? this._servers.map((s) => ({ ...s })) : []; },
  get(id) { return (this._servers || []).find((s) => s.id === id) || null; },

  async create(passphrase) {
    if (String(passphrase || '').length < BV_MIN_PASSPHRASE) throw new Error(`Use a passphrase of at least ${BV_MIN_PASSPHRASE} characters`);
    if (!bvStorageOk()) throw new Error('Keeping servers in the browser needs local storage and a secure page (HTTPS or localhost)');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    this._key = await bvDeriveKey(passphrase, salt, BV_ITER);
    this._salt = salt; this._iter = BV_ITER; this._servers = []; this._secrets = {}; this._state = null;
    await this._save();
  },
  async unlock(passphrase) {
    const blob = bvRead();
    if (!blob) throw new Error('Nothing is stored in this browser');
    const r = await bvOpen(blob, passphrase);
    this._servers = r.servers; this._secrets = r.secrets; this._state = r.state; this._key = r.key; this._salt = r.salt; this._iter = Number(blob.iter) || BV_ITER;
    return this.list();
  },
  lock() { this._servers = null; this._secrets = null; this._state = null; this._key = null; this._salt = null; },
  /** Stateless mode: the panel's whole configuration { data, key, rev } as one encrypted blob. */
  getState() { return this._state ? structuredClone(this._state) : null; },
  async setState(st) {
    if (!this._key) throw new Error('Vault is locked');
    this._state = st;
    await this._save();
  },
  secrets() { return { ...(this._secrets || {}) }; },
  async putSecret(id, value) {
    if (!this._key) throw new Error('Vault is locked');
    this._secrets[id] = String(value);
    await this._save();
  },
  async removeSecrets(ids) {
    if (!this._key) throw new Error('Vault is locked');
    let changed = false;
    for (const id of ids) if (id in this._secrets) { delete this._secrets[id]; changed = true; }
    if (changed) await this._save();
  },
  async put(rec) {
    if (!this._key) throw new Error('Vault is locked');
    const i = this._servers.findIndex((s) => s.id === rec.id);
    if (i >= 0) this._servers[i] = rec; else this._servers.push(rec);
    await this._save();
  },
  async remove(id) {
    if (!this._key) throw new Error('Vault is locked');
    this._servers = this._servers.filter((s) => s.id !== id);
    await this._save();
  },
  async changePassphrase(oldPass, newPass) {
    if (String(newPass || '').length < BV_MIN_PASSPHRASE) throw new Error(`Use a passphrase of at least ${BV_MIN_PASSPHRASE} characters`);
    const blob = bvRead();
    if (blob) await bvOpen(blob, oldPass); // proves the old one
    const salt = crypto.getRandomValues(new Uint8Array(16));
    this._key = await bvDeriveKey(newPass, salt, BV_ITER);
    this._salt = salt; this._iter = BV_ITER;
    await this._save();
  },
  forget() { this.lock(); try { localStorage.removeItem(BV_KEY); } catch { /* nothing to do */ } },
  async _save() {
    const blob = await bvSeal({ servers: this._servers, secrets: this._secrets, state: this._state }, this._key, this._salt, this._iter);
    if (!bvWrite(blob)) throw new Error('Could not save to this browser (storage full or blocked)');
  },
};

if (typeof module !== 'undefined') module.exports = { BV_KEY, BV_ITER, BV_MIN_PASSPHRASE, bvDeriveKey, bvSeal, bvOpen, BrowserVault };
