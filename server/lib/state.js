'use strict';

/**
 * Stateless mode: the panel keeps a browser's configuration (servers, apps, domains, DNS accounts, backup jobs, registries, pins,
 * settings) only in memory, in a tenant of its own per signed-in browser session. The browser keeps the encrypted copy and hands it
 * over after the passphrase is entered. The tenant is wiped when that session locks, signs out, expires or sits idle.
 * Login accounts and sessions are shared, live outside every tenant and are never exported.
 */
function snapshot(store) {
  const out = {};
  for (const [k, v] of Object.entries(store.data)) if (k !== 'users' && k !== 'sessions') out[k] = v;
  return out;
}

module.exports = { snapshot };
