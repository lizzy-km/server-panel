'use strict';
/**
 * Domain control: DNS accounts (a provider API token, kept encrypted in the vault), DNS records, "subdomain → app" in one step,
 * mail forwarding rules and a domain health check. The provider does the work; this class adds the panel's rules on top.
 */
const crypto = require('crypto');
const dns = require('dns');
const { httpError } = require('./auth');
const { PROVIDERS, cleanRecord, cleanRule, EMAIL_RE } = require('./dnsprovider');

const SUB_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const CF_MX = /\.mx\.cloudflare\.net\.?$/i;
const CF_SPF = 'include:_spf.mx.cloudflare.net';

function defaultResolver() { return new dns.promises.Resolver({ timeout: 4000, tries: 2 }); }
const settle = (p) => p.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));

class DnsManager {
  constructor({ store, vault, domains, config }) {
    this.store = store; this.vault = vault; this.domains = domains; this.config = config;
    if (!Array.isArray(store.data.dnsAccounts)) store.data.dnsAccounts = [];
  }

  get accounts() { return this.store.data.dnsAccounts; }
  publicAccount(a) { return { id: a.id, provider: a.provider, label: PROVIDERS[a.provider].label, name: a.name, created: a.created }; }
  list() { return this.accounts.map((a) => this.publicAccount(a)); }

  provider(accountId) {
    const a = this.accounts.find((x) => x.id === accountId);
    if (!a) throw httpError(404, 'Unknown DNS account');
    return PROVIDERS[a.provider].create(this.vault.decrypt(a.token), { fetch: this.config.dnsFetch, base: this.config.dnsApiBase });
  }

  async add({ provider = 'cloudflare', name, token }, user) {
    const def = PROVIDERS[provider];
    if (!def) throw httpError(400, 'Unknown DNS provider');
    const rawToken = String(token || '').trim();
    const tok = String(this.vault.reveal(rawToken) || '').trim();
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(tok)) throw httpError(400, 'That does not look like an API token. Create one in Cloudflare → My Profile → API Tokens and paste it here.');
    const p = def.create(tok, { fetch: this.config.dnsFetch, base: this.config.dnsApiBase });
    await p.verify();
    const zones = await p.zones();
    const acc = { id: crypto.randomUUID(), provider, name: String(name || '').trim().slice(0, 60) || def.label, token: this.vault.seal(rawToken), created: new Date().toISOString(), createdBy: user };
    this.accounts.push(acc);
    this.store.save();
    return { account: this.publicAccount(acc), zones: zones.length };
  }

  remove(id) {
    const i = this.accounts.findIndex((x) => x.id === id);
    if (i < 0) throw httpError(404, 'Unknown DNS account');
    const [a] = this.accounts.splice(i, 1);
    this.store.save();
    return a;
  }

  /** Every zone of every account; one broken account does not hide the others. */
  async zones() {
    return Promise.all(this.accounts.map(async (a) => {
      try { return { account: this.publicAccount(a), zones: await this.provider(a.id).zones() }; }
      catch (e) { return { account: this.publicAccount(a), zones: [], error: e.message }; }
    }));
  }

  async zone(accountId, zoneId) {
    const p = this.provider(accountId);
    const name = await p.zoneName(zoneId);
    return { p, name };
  }

  // ---------------------------------------------------------------- Cloudflare Pages

  pages(accountId) { return this.provider(accountId).pages; }
  /** Every Cloudflare account behind every connected token, so the Pages page can offer them. */
  async pagesAccounts() {
    return Promise.all(this.accounts.map(async (a) => {
      try { return { account: this.publicAccount(a), cf: await this.pages(a.id).accountsList() }; }
      catch (e) { return { account: this.publicAccount(a), cf: [], error: e.message }; }
    }));
  }

  // ---------------------------------------------------------------- records

  async records(accountId, zoneId) {
    const { p, name } = await this.zone(accountId, zoneId);
    return { zone: name, records: await p.records(zoneId) };
  }
  async saveRecord(accountId, zoneId, input, id) {
    const { p, name } = await this.zone(accountId, zoneId);
    const rec = cleanRecord(input, name);
    return id ? p.updateRecord(zoneId, id, rec) : p.createRecord(zoneId, rec);
  }
  async deleteRecord(accountId, zoneId, id) {
    const { p } = await this.zone(accountId, zoneId);
    await p.deleteRecord(zoneId, id);
  }

  // ---------------------------------------------------------------- subdomain → app

  /**
   * Point `sub.zone` at this server and put an app/site behind it: the DNS record, the nginx site and (afterwards, from the domain's page) the certificate.
   * If the nginx site cannot be created the DNS record created by this call is removed again, so nothing half-done is left.
   */
  async assign({ serverId, accountId, zoneId, sub, upstream, ip, proxied, replace }, user) {
    const { p, name: zone } = await this.zone(accountId, zoneId);
    const label = String(sub || '').trim().toLowerCase().replace(/\.+$/, '');
    if (label && !SUB_RE.test(label)) throw httpError(400, 'The subdomain can only contain letters, numbers, hyphens and dots, e.g. shop or api.v2');
    const fqdn = label && label !== '@' ? `${label}.${zone}` : zone;
    if (this.domains.sites.some((s) => s.serverId === serverId && (s.domain === fqdn || (s.aliases || []).includes(fqdn)))) throw httpError(409, `${fqdn} is already set up on this server. Open it under Domains to change where it points.`);
    const ips = ip ? [String(ip).trim()] : await this.domains.serverIps(serverId);
    if (!ips.length) throw httpError(400, 'This server\'s public IP address is not known. Enter it in the IP address box.');
    const target = ips[0];
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(target)) throw httpError(400, 'The IP address must be an IPv4 address');

    const existing = (await p.records(zoneId)).filter((r) => r.name === fqdn && ['A', 'AAAA', 'CNAME'].includes(r.type));
    let created = null; let kept = null;
    const same = existing.find((r) => r.type === 'A' && r.content === target);
    if (same) kept = same;
    else if (existing.length && !replace) {
      throw Object.assign(httpError(409, `${fqdn} already has a ${existing.map((r) => `${r.type} → ${r.content}`).join(', ')} record. Replace it to point the name at this server.`), { reason: 'record_exists' });
    }
    if (!kept) {
      for (const r of existing) await p.deleteRecord(zoneId, r.id);
      created = await p.createRecord(zoneId, cleanRecord({ type: 'A', name: fqdn, content: target, proxied: !!proxied }, zone));
    }
    let site;
    try {
      site = await this.domains.create(serverId, { domain: fqdn, upstream }, user);
    } catch (e) {
      if (created) await p.deleteRecord(zoneId, created.id).catch(() => {});
      if (created) for (const r of existing) await p.createRecord(zoneId, { type: r.type, name: r.name, content: r.content, ttl: r.ttl || 1, proxied: !!r.proxied }).catch(() => {}); // put back what 'replace' removed
      throw e;
    }
    return { fqdn, record: kept || created, recordKept: !!kept, replaced: !kept ? existing.length : 0, site };
  }

  /** The names of this zone that belong to this server: DNS records pointing here, and nginx sites under the zone that have no record yet. */
  async subdomains(serverId, accountId, zoneId) {
    const { p, name: zone } = await this.zone(accountId, zoneId);
    const [records, ips] = await Promise.all([p.records(zoneId), this.domains.serverIps(serverId).catch(() => [])]);
    const sites = this.domains.sites.filter((x) => x.serverId === serverId);
    const siteOf = (n) => sites.find((x) => x.domain === n || (x.aliases || []).includes(n));
    const inZone = (n) => n === zone || n.endsWith('.' + zone);
    const items = []; const seen = new Set();
    for (const r of records) {
      if (!['A', 'AAAA', 'CNAME'].includes(r.type)) continue;
      const site = siteOf(r.name);
      const here = r.type === 'A' && ips.includes(r.content);
      if (!here && !site) continue;
      seen.add(r.name);
      items.push({ name: r.name, type: r.type, content: r.content, proxied: r.proxied, here, record: r.id, siteId: site ? site.id : null, https: !!(site && site.tls), serves: site ? site.upstream.type : null });
    }
    for (const site of sites) {
      for (const n of [site.domain, ...(site.aliases || [])]) if (inZone(n) && !seen.has(n) && !records.some((r) => r.name === n && ['A', 'AAAA', 'CNAME'].includes(r.type))) { seen.add(n); items.push({ name: n, type: '', content: '', proxied: false, here: false, record: null, siteId: site.id, https: !!site.tls, serves: site.upstream.type, missing: true }); }
    }
    return { zone, serverIps: ips, items: items.sort((a, b) => a.name.localeCompare(b.name)), taken: records.filter((r) => ['A', 'AAAA', 'CNAME'].includes(r.type)).map((r) => ({ name: r.name, type: r.type, content: r.content })) };
  }

  // ---------------------------------------------------------------- mail forwarding

  async mailState(accountId, zoneId) {
    const { p } = await this.zone(accountId, zoneId);
    if (!p.mail) throw httpError(400, 'This provider has no mail forwarding');
    const status = await p.mail.status(zoneId);
    if (!status.enabled) return { status, rules: [], catchAll: null, addresses: [] };
    const [rules, catchAll, addresses] = await Promise.all([p.mail.rules(zoneId), settle(p.mail.catchAll(zoneId)), settle(p.mail.addresses(zoneId))]);
    const okAddr = addresses.ok ? addresses.value : null;
    const withState = (r) => ({ ...r, destinationConfirmed: okAddr ? okAddr.some((a) => a.email.toLowerCase() === String(r.to).toLowerCase() && a.verified) : undefined });
    return { status, rules: rules.filter((r) => !r.catchAll).map(withState), catchAll: catchAll.ok ? catchAll.value : null, addresses: addresses.ok ? addresses.value : [], addressesError: addresses.ok ? undefined : addresses.error.message };
  }
  async enableMail(accountId, zoneId) {
    const { p } = await this.zone(accountId, zoneId);
    return p.mail.enable(zoneId);
  }
  async saveRule(accountId, zoneId, input, id) {
    const { p, name } = await this.zone(accountId, zoneId);
    const rule = cleanRule(input, name);
    // the destination has to be confirmed from a link Cloudflare emails; ask for it instead of failing on the rule
    const addresses = await p.mail.addresses(zoneId);
    const dest = addresses.find((a) => a.email.toLowerCase() === rule.to);
    if (!dest) { await p.mail.addAddress(zoneId, rule.to); return { needsVerification: true, address: rule.to, sent: true }; }
    if (!dest.verified) return { needsVerification: true, address: rule.to, sent: false };
    if (rule.catchAll) return { rule: await p.mail.saveCatchAll(zoneId, rule) };
    return { rule: await p.mail.saveRule(zoneId, rule, id) };
  }
  async dropCatchAll(accountId, zoneId, enabled) {
    const { p } = await this.zone(accountId, zoneId);
    return p.mail.saveCatchAll(zoneId, { drop: true, enabled });
  }
  async deleteRule(accountId, zoneId, id) { const { p } = await this.zone(accountId, zoneId); await p.mail.deleteRule(zoneId, id); }
  async resendAddress(accountId, zoneId, email) {
    if (!EMAIL_RE.test(String(email))) throw httpError(400, 'Invalid email address');
    const { p } = await this.zone(accountId, zoneId);
    const have = (await p.mail.addresses(zoneId)).find((a) => a.email.toLowerCase() === String(email).toLowerCase());
    if (have) { await p.mail.deleteAddress(zoneId, have.id); }
    return p.mail.addAddress(zoneId, String(email).toLowerCase());
  }

  // ---------------------------------------------------------------- health

  /** What the world sees for a domain: nameservers, where it points, mail, SPF, DMARC, CAA — each with a verdict and, where possible, the record that fixes it. */
  async health(domain, { serverIps = [], zoneNameServers = [], mailEnabled = false } = {}) {
    const r = this.config.dnsResolverFactory ? this.config.dnsResolverFactory(null) : defaultResolver();
    const [ns, a, aaaa, mx, txt, dmarc, caa, dkim] = await Promise.all([
      settle(r.resolveNs(domain)), settle(r.resolve4(domain)), settle(r.resolve6(domain)), settle(r.resolveMx(domain)), settle(r.resolveTxt(domain)),
      settle(r.resolveTxt(`_dmarc.${domain}`)), settle(r.resolveCaa(domain)), settle(r.resolveTxt(`cf2024-1._domainkey.${domain}`)),
    ]);
    const joined = (x) => (x.ok ? x.value.map((c) => (Array.isArray(c) ? c.join('') : c)) : []);
    const checks = [];
    const add = (id, label, status, detail, fix) => checks.push({ id, label, status, detail, ...(fix ? { fix } : {}) });

    const nsList = ns.ok ? ns.value.map((x) => x.toLowerCase().replace(/\.$/, '')) : [];
    if (!nsList.length) add('ns', 'Nameservers', 'bad', 'No nameservers answer for this domain. Check the domain is registered and delegated.');
    else if (zoneNameServers.length && !nsList.some((n) => zoneNameServers.map((z) => z.toLowerCase()).includes(n))) add('ns', 'Nameservers', 'bad', `The domain is delegated to ${nsList.join(', ')}, not to ${zoneNameServers.join(', ')}. Records here have no effect until you change the nameservers at your registrar.`);
    else add('ns', 'Nameservers', 'ok', nsList.join(', '));

    const ips = a.ok ? a.value : [];
    if (!ips.length) add('a', 'Web address (A)', serverIps.length ? 'warn' : 'info', 'No A record: visitors cannot reach a website on this name.', serverIps[0] ? { type: 'A', name: domain, content: serverIps[0] } : undefined);
    else if (serverIps.length && !ips.some((ip) => serverIps.includes(ip))) add('a', 'Web address (A)', 'warn', `Points at ${ips.join(', ')}, not at this server (${serverIps.join(', ')}). Fine if it is behind a proxy such as Cloudflare’s orange cloud.`);
    else add('a', 'Web address (A)', 'ok', `${ips.join(', ')}${serverIps.length ? ' — this server' : ''}`);
    if (aaaa.ok && aaaa.value.length) add('aaaa', 'IPv6 (AAAA)', 'warn', `An AAAA record exists (${aaaa.value.join(', ')}). Make sure this server answers over IPv6 or remove it; otherwise some visitors fail.`);

    const mxList = mx.ok ? mx.value.sort((x, y) => x.priority - y.priority) : [];
    if (!mxList.length) add('mx', 'Receiving mail (MX)', mailEnabled ? 'bad' : 'info', mailEnabled ? 'Email Routing is on but no MX record is published. Press “Repair DNS records” on the Email forwarding tab.' : 'No MX record, so this domain cannot receive email.');
    else if (mailEnabled && !mxList.some((m) => CF_MX.test(m.exchange))) add('mx', 'Receiving mail (MX)', 'warn', `MX points at ${mxList.map((m) => m.exchange).join(', ')}, not at Cloudflare Email Routing. Forwarding rules will not receive mail. Press “Repair DNS records” on the Email forwarding tab, after removing the old MX records.`);
    else add('mx', 'Receiving mail (MX)', 'ok', mxList.map((m) => `${m.priority} ${m.exchange}`).join(', '));

    const spf = joined(txt).filter((t) => /^v=spf1\b/i.test(t));
    if (spf.length > 1) add('spf', 'SPF', 'bad', 'More than one SPF record exists. Receivers treat that as a failure; merge them into one.');
    else if (!spf.length) add('spf', 'SPF', mailEnabled ? 'warn' : 'info', 'No SPF record. Mail you send from this domain is more likely to land in spam.', mailEnabled ? { type: 'TXT', name: domain, content: `v=spf1 ${CF_SPF} ~all` } : undefined);
    else if (mailEnabled && !spf[0].includes(CF_SPF)) add('spf', 'SPF', 'warn', `SPF does not include Cloudflare Email Routing (${spf[0]}).`);
    else add('spf', 'SPF', 'ok', spf[0]);

    const dm = joined(dmarc).filter((t) => /^v=DMARC1/i.test(t));
    if (!dm.length) add('dmarc', 'DMARC', 'info', 'No DMARC policy. It tells receivers what to do with mail that fails SPF/DKIM and is expected by large providers.', { type: 'TXT', name: `_dmarc.${domain}`, content: 'v=DMARC1; p=none' });
    else add('dmarc', 'DMARC', 'ok', dm[0]);

    if (mailEnabled) {
      if (joined(dkim).some((t) => /v=DKIM1/i.test(t))) add('dkim', 'DKIM (Email Routing)', 'ok', 'cf2024-1._domainkey is published');
      else add('dkim', 'DKIM (Email Routing)', 'warn', 'The Cloudflare DKIM key (cf2024-1._domainkey) is missing; press “Repair DNS records” on the Email forwarding tab.');
    }

    if (caa.ok && caa.value.length) {
      const issues = caa.value.map((c) => c.issue ?? c.issuewild ?? '').filter(Boolean);
      if (!issues.some((v) => /letsencrypt\.org/.test(v))) add('caa', 'Certificate authorities (CAA)', 'bad', `CAA only allows ${issues.join(', ') || 'other authorities'}, so a Let’s Encrypt certificate cannot be issued here.`);
      else add('caa', 'Certificate authorities (CAA)', 'ok', issues.join(', '));
    }
    const rank = { bad: 3, warn: 2, info: 1, ok: 0 };
    return { domain, checks, worst: checks.reduce((w, c) => (rank[c.status] > rank[w] ? c.status : w), 'ok') };
  }
}

module.exports = { DnsManager, SUB_RE };
