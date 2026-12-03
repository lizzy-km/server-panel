'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * Encrypts stored secrets (SSH private keys, passphrases) with AES-256-GCM.
 *
 * The master key comes from PANEL_SECRET (kept off disk — recommended) or, if unset, from
 * <dataDir>/master.key (generated on first use, mode 0600). The file variant protects against
 * leaking panel.json alone (backups, accidental copies); it does NOT protect against someone who
 * can read the whole data directory.
 */
class Vault {
  constructor(dataDir, secret, { memory = false } = {}) {
    this.held = new Map();
    if (memory) {
      // stateless panel: the key lives in memory and travels with the browser's encrypted state, never to disk
      this.key = crypto.randomBytes(32);
      this.source = 'browser';
    } else if (secret) {
      this.key = crypto.scryptSync(String(secret), 'server-panel-vault-v1', 32);
      this.source = 'env';
    } else {
      const file = path.join(dataDir, 'master.key');
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      try {
        this.key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
        if (this.key.length !== 32) throw new Error('bad key length');
      } catch (e) {
        if (e.code && e.code !== 'ENOENT') throw e;
        this.key = crypto.randomBytes(32);
        fs.writeFileSync(file, this.key.toString('hex') + '\n', { mode: 0o600 });
      }
      this.source = 'file';
    }
  }

  exportKey() { return this.key.toString('hex'); }
  setKey(hex) {
    const k = Buffer.from(String(hex || ''), 'hex');
    if (k.length !== 32) throw Object.assign(new Error('Invalid state key'), { status: 400 });
    this.key = k;
  }

  // ---- browser-held secrets ----
  // A secret the user chose to keep only in their browser is stored on the panel as a reference ("bv:<uuid>").
  // The value lives in memory only, supplied by the browser while its vault is unlocked, and is dropped when
  // the owning login session ends, the vault is locked, or it has not been used for a while.
  static isRef(v) { return typeof v === 'string' && /^bv:[0-9a-f-]{36}$/.test(v); }

  hold(owner, id, value) {
    if (!Vault.isRef(id)) throw Object.assign(new Error('Invalid secret id'), { status: 400 });
    const v = String(value ?? '');
    if (!v || v.length > 64 * 1024) throw Object.assign(new Error('Invalid secret'), { status: 400 });
    this.held.set(id, { value: v, owner, lastUsed: Date.now() });
  }
  release(owner, id) { const h = this.held.get(id); if (h && h.owner === owner) this.held.delete(id); }
  dropOwner(owner) { for (const [id, h] of this.held) if (h.owner === owner) this.held.delete(id); }
  sweepHeld(alive, idleMs) { const now = Date.now(); for (const [id, h] of this.held) if (!alive(h.owner) || now - h.lastUsed > idleMs) this.held.delete(id); }

  /** The plain value of a user-supplied secret: references are looked up, anything else is returned unchanged. */
  reveal(v) {
    if (!Vault.isRef(v)) return v;
    const h = this.held.get(v);
    if (!h) throw Object.assign(new Error('This secret is kept in your browser vault and is locked. Unlock it with your passphrase (Servers page) and try again.'), { status: 409, reason: 'vault-locked' });
    h.lastUsed = Date.now();
    return h.value;
  }
  /** What to store for a user-supplied secret: a browser-held reference as it is, anything else encrypted. */
  seal(v) { if (Vault.isRef(v)) { this.reveal(v); return v; } return this.encrypt(v); }

  encrypt(plain) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
    return 'v1.' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }

  decrypt(blob) {
    if (Vault.isRef(blob)) return this.reveal(blob);
    if (typeof blob !== 'string' || !blob.startsWith('v1.')) throw new Error('Unrecognised secret format');
    const raw = Buffer.from(blob.slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    try {
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch {
      throw new Error('Could not decrypt stored secret (wrong PANEL_SECRET or master.key?)');
    }
  }
}

module.exports = { Vault };
