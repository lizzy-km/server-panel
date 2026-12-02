'use strict';
/* DNS & Email: DNS records, "subdomain → app" and mail forwarding for the domains of a DNS provider account (Cloudflare), plus a health check. */

const DNS_TTLS = [[1, 'Automatic'], [60, '1 minute'], [300, '5 minutes'], [3600, '1 hour'], [86400, '1 day']];
const DNS_HINTS = { A: '203.0.113.10', AAAA: '2001:db8::1', CNAME: 'target.example.com', TXT: 'v=spf1 include:_spf.example.com ~all', MX: 'mail.example.com', NS: 'ns1.example.com', SRV: 'target', CAA: '0 issue "letsencrypt.org"' };
const dnsField = (label, el, hint) => h('div', { class: 'field' }, h('label', {}, label), el, hint ? h('div', { class: 'muted', style: { fontSize: '12px' } }, hint) : null);
const dnsRel = (name, zone) => (name === zone ? '@' : name.endsWith('.' + zone) ? name.slice(0, -zone.length - 1) : name);

function dnsConnectDialog(done) {
  const token = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Paste the API token', 'aria-label': 'Cloudflare API token' });
  const name = h('input', { placeholder: 'Cloudflare', 'aria-label': 'Account name' });
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  const go = h('button', { class: 'primary', cmd: 'panel: checks the token with Cloudflare, then keeps it encrypted in the panel' }, 'Connect');
  const close = modal('Connect Cloudflare', h('div', {}, err,
    h('ol', { class: 'muted', style: { fontSize: '13px', paddingLeft: '18px', margin: '0 0 12px' } },
      h('li', {}, 'Open ', h('a', { href: 'https://dash.cloudflare.com/profile/api-tokens', target: '_blank', rel: 'noopener noreferrer' }, 'Cloudflare → My Profile → API Tokens ↗'), ' and press Create Token.'),
      h('li', {}, 'Use the “Edit zone DNS” template, choose the domains, and add the permissions ', h('b', {}, 'Zone · Email Routing Rules · Edit'), ' and ', h('b', {}, 'Account · Email Routing Addresses · Edit'), ' if you want mail forwarding.'),
      h('li', {}, 'Copy the token (shown once) and paste it below.')),
    dnsField('API token', token, 'Kept encrypted in the panel, never shown again. Only DNS records and Email Routing are touched.'), dnsField('Name (optional)', name),
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)), { wide: false });
  go.onclick = act(go, async () => {
    err.classList.add('hidden');
    try { const r = await api('/api/dns/accounts', { method: 'POST', body: { provider: 'cloudflare', token: token.value, name: name.value } }); close(); toast(`Connected: ${r.zones} domain${r.zones === 1 ? '' : 's'} found`); done(); }
    catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
}

function dnsAccountsDialog(accounts, done) {
  const list = h('div', {}, accounts.map((a) => h('div', { class: 'row', style: { justifyContent: 'space-between', margin: '6px 0' } }, h('span', {}, h('b', {}, a.name), h('span', { class: 'muted' }, `  ${a.label}`)),
    h('button', { class: 'sm danger', cmd: 'panel: forgets this token (nothing changes at Cloudflare)', onclick: async () => { if (!(await confirmDialog('Disconnect account', `Forget the token for “${a.name}”? Your DNS records at ${a.label} stay as they are.`, 'Disconnect'))) return; try { await api(`/api/dns/accounts?id=${encodeURIComponent(a.id)}`, { method: 'DELETE' }); close(); toast('Disconnected'); done(); } catch (e) { fail(e); } } }, 'Disconnect'))));
  const close = modal('DNS accounts', h('div', {}, list, h('div', { class: 'actions' }, h('button', { onclick: () => { close(); dnsConnectDialog(done); } }, 'Connect another'), h('button', { class: 'primary', onclick: () => close() }, 'Done'))));
}

function dnsRecordDialog(sel, zoneName, rec, done) {
  const r = rec || { type: 'A', name: '', content: '', ttl: 1, proxied: false, priority: 10 };
  const f = {
    type: h('select', {}, ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA'].map((t) => h('option', { value: t, selected: t === r.type }, t))),
    name: h('input', { value: rec ? dnsRel(r.name, zoneName) : '', placeholder: '@ for the bare domain, or e.g. shop' }),
    content: h('input', { value: r.content || '', placeholder: DNS_HINTS[r.type] }),
    priority: h('input', { type: 'number', min: 0, max: 65535, value: r.priority ?? 10 }),
    ttl: h('select', {}, DNS_TTLS.map(([v, l]) => h('option', { value: v, selected: v === (r.ttl || 1) }, l))),
    proxied: h('input', { type: 'checkbox', checked: !!r.proxied }),
  };
  const extra = h('div', {});
  const sync = () => {
    f.content.placeholder = DNS_HINTS[f.type.value];
    extra.replaceChildren(f.type.value === 'MX' ? dnsField('Priority', f.priority, 'Lower numbers are tried first.') : null,
      ['A', 'AAAA', 'CNAME'].includes(f.type.value) ? h('label', { class: 'row' }, f.proxied, 'Proxy through Cloudflare (hides the server’s IP, adds caching). Leave off for mail servers and when this server issues its own certificate.') : null);
  };
  f.type.addEventListener('change', sync); sync();
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  const save = h('button', { class: 'primary', cmd: 'panel: sends the record to your DNS provider' }, rec ? 'Save record' : 'Add record');
  const close = modal(rec ? `Edit ${r.type} record` : 'Add DNS record', h('div', {}, err,
    h('div', { class: 'grid2' }, dnsField('Type', f.type), dnsField('Name', f.name, `Under ${zoneName}`)), dnsField('Value', f.content), h('div', { class: 'grid2' }, dnsField('TTL', f.ttl), h('div', {})), extra,
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), save)));
  save.onclick = act(save, async () => {
    err.classList.add('hidden');
    try {
      const record = { type: f.type.value, name: f.name.value, content: f.content.value, ttl: Number(f.ttl.value), proxied: f.proxied.checked, priority: f.priority.value };
      await api('/api/dns/records', { method: rec ? 'PUT' : 'POST', body: { account: sel.account, zone: sel.zone, id: rec && rec.id, record } });
      close(); toast(rec ? 'Record saved' : 'Record added'); done();
    } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
}

function dnsRecordsTab(sel) {
  const box = h('div', {});
  const search = h('input', { class: 'grow', placeholder: 'Filter records…', 'aria-label': 'Filter records', oninput: () => draw() });
  let data = null;
  const draw = () => {
    if (!data) return;
    const q = search.value.trim().toLowerCase();
    const rows = data.records.map((r) => ({ ...r, rel: dnsRel(r.name, data.zone) })).filter((r) => !q || `${r.type} ${r.rel} ${r.content}`.toLowerCase().includes(q));
    box.replaceChildren(h('div', { class: 'toolbar' }, search, h('button', { class: 'primary', cmd: 'panel: opens the form; nothing is sent until you press Add record', onclick: () => dnsRecordDialog(sel, data.zone, null, load) }, 'Add record')),
      rows.length ? dataTable({
        columns: [
          { key: 'type', label: 'Type', render: (r) => h('span', { class: 'badge' }, r.type) },
          { key: 'rel', label: 'Name', phone: 'title', render: (r) => h('span', { style: { fontWeight: 600 } }, r.rel) },
          { key: 'content', label: 'Value', wrap: true, render: (r) => h('span', { class: 'mono', style: { wordBreak: 'break-all' } }, r.type === 'MX' ? `${r.priority} ${r.content}` : r.content) },
          { key: 'ttl', label: 'TTL', phone: 'hide', render: (r) => (r.ttl === 1 ? 'auto' : `${r.ttl}s`) },
          { key: 'proxied', label: 'Proxy', phone: 'hide', render: (r) => (['A', 'AAAA', 'CNAME'].includes(r.type) ? (r.proxied ? h('span', { class: 'badge warn' }, 'proxied') : h('span', { class: 'muted' }, 'DNS only')) : '') },
        ], rows,
        rowActions: (r) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } }, h('button', { class: 'sm', onclick: () => dnsRecordDialog(sel, data.zone, r, load) }, 'Edit'),
          h('button', { class: 'sm danger', cmd: 'panel: deletes this record at your DNS provider', onclick: async () => { if (!(await confirmDialog('Delete record', `Delete the ${r.type} record “${r.rel}” (${r.content})? Anything using this name stops resolving.`, 'Delete'))) return; try { await api(`/api/dns/records?account=${encodeURIComponent(sel.account)}&zone=${encodeURIComponent(sel.zone)}&id=${encodeURIComponent(r.id)}&label=${encodeURIComponent(r.type + ' ' + r.name)}`, { method: 'DELETE' }); toast('Record deleted'); load(); } catch (e) { fail(e); } } }, 'Delete')),
      }) : h('div', { class: 'empty' }, data.records.length ? 'No record matches' : 'No DNS records yet. Add one, or use “Subdomain → app” to point a name at this server in one step.'));
  };
  const load = () => api(`/api/dns/records?account=${encodeURIComponent(sel.account)}&zone=${encodeURIComponent(sel.zone)}`).then((d) => { data = d; draw(); }).catch((e) => box.replaceChildren(h('div', { class: 'alert crit' }, e.message)));
  load();
  return h('div', { class: 'card' }, h('h2', {}, 'DNS records'), box);
}

function dnsSubdomainTab(sel, zoneName) {
  const sub = h('input', { placeholder: 'shop', 'aria-label': 'Subdomain', autocapitalize: 'off' });
  const ip = h('input', { placeholder: 'detected automatically', 'aria-label': 'Server IP address' });
  const proxied = h('input', { type: 'checkbox' });
  const host = h('div', {});
  const result = h('div', {});
  const fqdn = () => (sub.value.trim() ? `${sub.value.trim().toLowerCase()}.${zoneName}` : zoneName);
  const preview = h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '4px 0 10px' } });
  const showPreview = () => { preview.textContent = `${fqdn()} → this server`; };
  sub.addEventListener('input', showPreview); showPreview();
  let up = null;
  api('/api/apps').then((a) => { up = upstreamFields({ type: a.apps.length ? 'app' : 'url' }, a.apps); host.replaceChildren(dnsField('Send traffic to', up.f.type), up.target); }).catch((e) => host.replaceChildren(h('div', { class: 'alert crit' }, e.message)));
  const err = h('div', { class: 'alert crit hidden', role: 'alert', style: { whiteSpace: 'pre-wrap' } });
  const go = h('button', { class: 'primary', cmd: 'panel: creates the DNS record (A → this server), then the nginx site and reloads nginx' }, 'Create subdomain');
  const run = async (replace) => {
    const r = await api('/api/dns/subdomain', { method: 'POST', body: { account: sel.account, zone: sel.zone, sub: sub.value, upstream: up.read(), ip: ip.value.trim() || undefined, proxied: proxied.checked, replace } });
    toast(`${r.fqdn} is set up`);
    result.replaceChildren(h('div', { class: 'card', style: { marginTop: '12px' } }, h('h3', {}, `${r.fqdn} is ready`),
      h('p', {}, r.recordKept ? 'The DNS record already pointed here, so it was kept. ' : r.replaced ? 'The old record was replaced. ' : 'A DNS record now points the name at this server. ', 'nginx serves it on port 80.'),
      h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '10px' } }, 'DNS can take a few minutes to spread. Then get a free HTTPS certificate from the domain’s page.'),
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => { location.hash = `#/domains/${r.site.id}`; } }, 'Open domain & get HTTPS'), h('a', { class: 'btn', style: { textDecoration: 'none' }, href: `http://${r.fqdn}`, target: '_blank', rel: 'noopener noreferrer' }, 'Visit ↗'))));
    sub.value = ''; showPreview();
  };
  go.onclick = act(go, async () => {
    err.classList.add('hidden'); result.replaceChildren();
    try { await run(false); }
    catch (e) {
      if (e.reason === 'record_exists') { if (await confirmDialog('Replace existing record', `${e.message}`, 'Replace and continue')) { try { await run(true); } catch (e2) { err.textContent = e2.message; err.classList.remove('hidden'); } } }
      else { err.textContent = e.message; err.classList.remove('hidden'); }
    }
  });
  return h('div', { class: 'card' }, h('h2', {}, 'Subdomain → app'),
    h('p', { class: 'muted', style: { fontSize: '13px' } }, `Pick a name under ${zoneName} and what should answer there. The panel creates the DNS record, the nginx site and reloads nginx; certificate afterwards.`),
    err, dnsField('Subdomain', h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, sub, h('span', { class: 'muted' }, `.${zoneName}`)), 'Leave empty for the bare domain. Use dots for deeper names (api.v2).'), preview, host,
    h('details', { class: 'adv' }, h('summary', {}, 'Advanced'), dnsField('Server IP address', ip, 'Only needed if the panel cannot tell this server’s public IP.'), h('label', { class: 'row' }, proxied, 'Proxy through Cloudflare (orange cloud)')),
    h('div', { class: 'actions' }, go), result);
}

function dnsEmailTab(sel, zoneName) {
  const box = h('div', {});
  const note = h('div', {});
  let state = null; const draft = { local: '', to: '' }; // kept across redraws so “confirm, then add again” does not lose what was typed
  const load = () => api(`/api/mail?account=${encodeURIComponent(sel.account)}&zone=${encodeURIComponent(sel.zone)}`).then((s) => { state = s; draw(); }).catch((e) => box.replaceChildren(h('div', { class: 'alert crit' }, e.message)));
  const post = async (path, body) => api(path, { method: 'POST', body: { account: sel.account, zone: sel.zone, ...body } });
  const addRule = async (address, to, id, enabled) => {
    const r = await post('/api/mail/rules', { id, rule: { address, to, enabled } });
    if (r.needsVerification) {
      note.replaceChildren(h('div', { class: 'alert warn' }, r.sent ? `Cloudflare is emailing a confirmation link to ${r.address}. Open that email, click the link, then add the rule again.` : `${r.address} has not been confirmed yet. Open the confirmation email from Cloudflare (or resend it below), then add the rule again.`));
      load(); return false;
    }
    note.replaceChildren(); toast('Rule saved'); load(); return true;
  };
  const draw = () => {
    if (!state.status.enabled) {
      box.replaceChildren(h('div', { class: 'empty' }, h('p', {}, `Email Routing is off for ${zoneName}.`), h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Turning it on adds Cloudflare’s MX and SPF records. Existing mail records for this domain should be removed first, or mail that is delivered elsewhere today will stop.'),
        h('button', { class: 'primary', cmd: 'panel: asks Cloudflare to enable Email Routing and add the MX, SPF and DKIM records', onclick: async (ev) => { ev.target.disabled = true; try { await post('/api/mail/enable', {}); toast('Email Routing is on'); load(); } catch (e) { fail(e); ev.target.disabled = false; } } }, 'Turn on email forwarding')));
      return;
    }
    const local = h('input', { placeholder: 'info', value: draft.local, oninput: () => { draft.local = local.value; }, 'aria-label': 'Address before the @', style: { maxWidth: '160px' } });
    const to = h('input', { placeholder: 'you@gmail.com', value: draft.to, oninput: () => { draft.to = to.value; }, 'aria-label': 'Forward to', type: 'email' });
    const add = h('button', { class: 'primary' }, 'Add rule');
    add.onclick = act(add, async () => { if (await addRule(local.value.trim() || '*', to.value.trim())) { draft.local = ''; draft.to = ''; load(); } });
    const ca = state.catchAll;
    box.replaceChildren(
      h('div', { class: 'strip' }, h('span', { class: 'label' }, 'Email Routing on'), h('span', { class: 'muted' }, `${state.rules.length} rule${state.rules.length === 1 ? '' : 's'}${ca && ca.enabled ? ` · catch-all ${ca.action === 'drop' ? 'rejects' : '→ ' + ca.to}` : ''}`),
        h('button', { class: 'sm', style: { marginLeft: 'auto' }, cmd: 'panel: asks Cloudflare to (re)create its MX, SPF and DKIM records for this domain', onclick: async (ev) => { ev.target.disabled = true; try { await post('/api/mail/enable', {}); toast('Mail records checked and repaired'); } catch (e) { fail(e); } ev.target.disabled = false; } }, 'Repair DNS records')),
      note,
      h('div', { class: 'row', style: { alignItems: 'center', margin: '12px 0' } }, local, h('span', {}, `@${zoneName}  →`), to, add),
      state.rules.length ? dataTable({
        columns: [
          { key: 'address', label: 'Address', phone: 'title', render: (r) => h('b', {}, r.address) },
          { key: 'to', label: 'Forwards to' },
          { key: 'enabled', label: 'State', phone: 'hide', render: (r) => (r.enabled ? h('span', { class: 'badge ok' }, 'on') : h('span', { class: 'badge' }, 'paused')) },
        ], rows: state.rules,
        rowActions: (r) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
          h('button', { class: 'sm', onclick: async () => { try { await addRule(r.address, r.to, r.id, !r.enabled); } catch (e) { fail(e); } } }, r.enabled ? 'Pause' : 'Resume'),
          h('button', { class: 'sm danger', cmd: 'panel: deletes this forwarding rule at Cloudflare', onclick: async () => { if (!(await confirmDialog('Delete rule', `Stop forwarding ${r.address} to ${r.to}? Mail to it will be rejected or caught by the catch-all.`, 'Delete'))) return; try { await api(`/api/mail/rules?account=${encodeURIComponent(sel.account)}&zone=${encodeURIComponent(sel.zone)}&id=${encodeURIComponent(r.id)}&label=${encodeURIComponent(r.address)}`, { method: 'DELETE' }); toast('Rule deleted'); load(); } catch (e) { fail(e); } } }, 'Delete')),
      }) : h('div', { class: 'empty' }, 'No forwarding rules yet. Add one above, e.g. info → you@gmail.com.'),
      h('h3', { style: { marginTop: '18px' } }, 'Everything else (catch-all)'),
      h('div', { class: 'row', style: { alignItems: 'center' } },
        h('span', { class: 'muted' }, ca && ca.enabled ? (ca.action === 'drop' ? 'Mail to unknown addresses is rejected.' : `Mail to unknown addresses is forwarded to ${ca.to}.`) : 'Catch-all is off: unknown addresses are rejected.'),
        h('button', { class: 'sm', onclick: async () => { const dest = to.value.trim(); if (!dest) return toast('Type the destination address above first', true); try { await addRule('*', dest); } catch (e) { fail(e); } } }, 'Forward everything else to the address above'),
        ca && ca.enabled && ca.action !== 'drop' ? h('button', { class: 'sm', onclick: async () => { try { await api('/api/mail/catchall', { method: 'PUT', body: { account: sel.account, zone: sel.zone, enabled: true } }); toast('Catch-all now rejects'); load(); } catch (e) { fail(e); } } }, 'Reject instead') : null),
      h('h3', { style: { marginTop: '18px' } }, 'Destination addresses'),
      state.addressesError ? h('div', { class: 'alert warn' }, `Could not list destinations: ${state.addressesError}`) : null,
      state.addresses.length ? h('div', { class: 'items' }, state.addresses.map((a) => h('div', { class: 'item' }, h('span', {}, a.email), a.verified ? h('span', { class: 'badge ok' }, 'confirmed') : h('span', { class: 'badge warn' }, 'waiting for confirmation'),
        a.verified ? null : h('button', { class: 'sm', onclick: async () => { try { await post('/api/mail/resend', { email: a.email }); toast('Confirmation email sent again'); load(); } catch (e) { fail(e); } } }, 'Resend')))) : h('div', { class: 'muted' }, 'None yet. Each address must be confirmed once from a link Cloudflare emails to it.'));
  };
  load();
  return h('div', { class: 'card' }, h('h2', {}, 'Email forwarding'), h('p', { class: 'muted', style: { fontSize: '13px' } }, `Receive mail for addresses at ${zoneName} in the mailbox you already use. This forwards only; it does not send mail.`), box);
}

function dnsHealthTab(sel, zoneName) {
  const domain = h('input', { value: zoneName, 'aria-label': 'Domain to check' });
  const out = h('div', { class: 'items' });
  const go = h('button', { class: 'primary' }, 'Check');
  const label = { ok: 'ok', warn: 'check', bad: 'problem', info: 'optional' };
  const run = async () => {
    out.replaceChildren(h('div', { class: 'muted' }, 'Checking…'));
    const d = await api(`/api/dns/health?domain=${encodeURIComponent(domain.value.trim())}&account=${encodeURIComponent(sel.account)}&zone=${encodeURIComponent(sel.zone)}`);
    out.replaceChildren(...d.checks.map((c) => h('div', { class: 'item', style: { alignItems: 'flex-start', flexWrap: 'wrap' } },
      h('span', { class: 'badge ' + (c.status === 'ok' ? 'ok' : c.status === 'bad' ? 'bad' : c.status === 'warn' ? 'warn' : '') }, label[c.status]),
      h('div', { style: { flex: '1 1 220px', minWidth: 0 } }, h('b', {}, c.label), h('div', { class: 'muted', style: { fontSize: '12.5px', overflowWrap: 'anywhere' } }, c.detail)),
      c.fix ? h('button', { class: 'sm', cmd: `panel: adds this ${c.fix.type} record at your DNS provider`, onclick: async (ev) => { ev.target.disabled = true; try { await api('/api/dns/records', { method: 'POST', body: { account: sel.account, zone: sel.zone, record: c.fix } }); toast('Record added; DNS may need a few minutes'); run(); } catch (e) { fail(e); ev.target.disabled = false; } } }, `Add ${c.fix.type} record`) : null)));
  };
  go.onclick = act(go, run);
  run().catch((e) => out.replaceChildren(h('div', { class: 'alert crit' }, e.message)));
  return h('div', { class: 'card' }, h('h2', {}, 'Domain health'), h('div', { class: 'row', style: { marginBottom: '10px' } }, domain, go), out);
}

function pageDns() {
  const root = h('div', {});
  const head = h('div', {});
  const body = h('div', {});
  root.append(head, body);
  let tabId = 'records';
  async function load() {
    const z = await api("/api/dns/zones");
    const accounts = z.accounts;
    if (!accounts.length) {
      head.replaceChildren(pageHeader('DNS & Email', 'Records, subdomains and mail forwarding for your domains'));
      body.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('p', {}, 'Connect your DNS provider to manage records, assign subdomains and forward mail from here.'),
        h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Cloudflare is supported today. The panel keeps the API token encrypted and only uses it for DNS records and Email Routing.'),
        h('button', { class: 'primary', onclick: () => dnsConnectDialog(load) }, 'Connect Cloudflare'))));
      return;
    }
    const zones = accounts.flatMap((a) => a.zones.map((zz) => ({ account: a.account.id, accountName: a.account.name, id: zz.id, name: zz.name, status: zz.status })));
    let want = ''; try { want = sessionStorage.getItem('dns.zone') || ''; } catch { /* ignore */ }
    const sel = h('select', { 'aria-label': 'Domain' }, zones.map((zz) => h('option', { value: zz.id, selected: zz.id === want }, accounts.length > 1 ? `${zz.name} (${zz.accountName})` : zz.name)));
    const errors = accounts.filter((a) => a.error);
    const draw = () => {
      const zone = zones.find((zz) => zz.id === sel.value);
      try { sessionStorage.setItem('dns.zone', sel.value); } catch { /* ignore */ }
      if (!zone) { body.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'empty' }, 'No domains in this account yet. Add the domain in Cloudflare first.'))); return; }
      const s = { account: zone.account, zone: zone.id };
      const t = tabs([
        { id: 'records', label: 'DNS records', render: () => dnsRecordsTab(s) },
        { id: 'subdomain', label: 'Subdomain → app', render: () => dnsSubdomainTab(s, zone.name) },
        { id: 'email', label: 'Email forwarding', render: () => dnsEmailTab(s, zone.name) },
        { id: 'health', label: 'Health', render: () => dnsHealthTab(s, zone.name) },
      ], tabId, (id) => { tabId = id; });
      body.replaceChildren(zone.status && zone.status !== 'active' ? h('div', { class: 'alert warn' }, `${zone.name} is “${zone.status}” at Cloudflare: change the nameservers at your registrar so records take effect.`) : null, ...errors.map((a) => h('div', { class: 'alert crit' }, `${a.account.name}: ${a.error}`)), t);
    };
    sel.addEventListener('change', draw);
    head.replaceChildren(pageHeader('DNS & Email', 'Records, subdomains and mail forwarding for your domains', sel, h('button', { onclick: () => dnsAccountsDialog(accounts.map((a) => a.account), load) }, 'Accounts')));
    draw();
  }
  load().catch(fail);
  return root;
}
