'use strict';
const { httpError } = require('./auth');

/**
 * Stateless mode: the panel keeps its configuration (servers, apps, domains, DNS accounts, backup jobs, registries, pins, settings)
 * only in memory. The browser keeps the encrypted copy and hands it over after the passphrase is entered. One signed-in session
 * owns the loaded state at a time; it is wiped when that session locks, signs out, expires or sits idle.
 * Login accounts and sessions are not part of the state (they stay in memory too and are never exported).
 */
const KEEP = new Set(['users', 'sessions']);

class StateHolder {
  constructor({ store, vault, reset, idleMs }) {
    this.store = store; this.vault = vault; this.reset = reset || (() => {}); this.idleMs = idleMs;
    this.owner = null; this.lastUsed = 0;
  }

  get loaded() { return !!this.owner; }
  isOwner(owner) { return !!owner && owner === this.owner; }
  touch(owner) { if (this.isOwner(owner)) this.lastUsed = Date.now(); }

  snapshot() {
    const out = {};
    for (const [k, v] of Object.entries(this.store.data)) if (!KEEP.has(k)) out[k] = v;
    return out;
  }

  /** Forget everything that is not a login account or session. */
  clear() {
    this.reset();
    for (const k of Object.keys(this.store.data)) if (!KEEP.has(k)) delete this.store.data[k];
    for (const [k, v] of Object.entries(this.store.defaults)) if (!KEEP.has(k)) this.store.data[k] = structuredClone(v);
    this.owner = null;
    this.store.rev += 1;
  }

  claim(owner, data, key, alive) {
    // the same browser coming back with a new session (cookie lost or expired) proves it holds this very state by presenting its key
    const sameState = !!key && this.owner && key === this.vault.exportKey();
    if (this.owner && this.owner !== owner && alive(this.owner) && !sameState) throw httpError(409, 'Another signed-in browser is using this panel. Ask them to lock or sign out first.');
    if (data !== null && data !== undefined && (typeof data !== 'object' || Array.isArray(data))) throw httpError(400, 'Invalid state');
    if (sameState && this.owner !== owner) { this.owner = owner; this.lastUsed = Date.now(); this.store.rev += 1; return; } // keep what is loaded, just hand it over
    this.clear();
    for (const [k, v] of Object.entries(data || {})) if (!KEEP.has(k) && k in this.store.defaults) this.store.data[k] = v;
    if (key) this.vault.setKey(key);
    this.owner = owner; this.lastUsed = Date.now();
    this.store.rev += 1;
  }

  release(owner) { if (this.isOwner(owner)) this.clear(); }

  sweep(alive) {
    if (this.owner && (!alive(this.owner) || Date.now() - this.lastUsed > this.idleMs)) this.clear();
  }
}

module.exports = { StateHolder };
