'use strict';
// HTTP API for other apps: see server/lib/claudeapi.js. Shown on the Claude page.

function claudeApiExamples(base, token) {
  return `curl ${base}/prompts -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '{"prompt":"say hello in five words"}'\n\ncurl ${base}/prompts/1 -H "Authorization: Bearer ${token}"   # use the id from the first answer`;
}

function claudeApiCard() {
  const box = h('div', { class: 'card', style: { marginBottom: '14px' } });
  const body = h('div', {});
  const port = h('input', { type: 'number', value: '8790' });
  const name = h('input', { placeholder: 'App name, for example: mobile-app', style: { flex: '1 1 200px' }, 'aria-label': 'App name' });
  const limit = h('input', { type: 'number', value: '100', style: { width: '110px' }, 'aria-label': 'Prompts per day' });
  const job = async (title, url, payload) => {
    try { const r = await api(url, { method: 'POST', body: payload || {} }); logModal(title, { url: `/api/jobs/log?id=${r.id}`, onDone: load }); } catch (e) { fail(e); }
  };

  async function load() {
    body.replaceChildren(h('div', { class: 'muted' }, 'Checking…'));
    let s;
    try { s = await api('/api/claude/apps'); } catch (e) { body.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
    if (s.port) port.value = String(s.port);
    const local = `http://127.0.0.1:${s.port || port.value}`;
    body.replaceChildren(...[
      s.installed ? h('p', {}, h('span', { class: 'badge ' + (s.active ? 'ok' : 'bad') }, s.active ? 'running' : 'stopped'), ` on ${local} (only this server can reach it until you add a domain)`) : null,
      h('div', { class: 'field' }, h('label', {}, 'Port on the server'), port),
      h('div', { class: 'row', style: { gap: '8px' } },
        h('button', { class: 'primary', cmd: 'install and start panel-claude-api.service', onclick: () => job('Installing the API', '/api/claude/apps/install', { port: Number(port.value) }) }, s.installed ? 'Update API' : 'Install API'),
        s.installed ? h('a', { class: 'btn', href: '#/domains' }, 'Add a domain with HTTPS') : null,
        s.installed ? h('button', { class: 'danger', onclick: async () => { if (await confirmDialog('Remove the API?', 'Other apps can no longer send prompts, and all their tokens are deleted.', 'Remove')) job('Removing the API', '/api/claude/apps/remove'); } }, 'Remove API') : null),
      s.installed ? h('p', { class: 'muted', style: { fontSize: '12.5px', marginTop: '10px' } }, `For other servers to reach it: Domains → Add domain → reverse proxy to ${local}, then issue its certificate.`) : null,
      s.installed ? h('h3', {}, 'Apps allowed to send prompts') : null,
      s.installed ? h('div', { class: 'row', style: { gap: '8px', marginBottom: '10px' } }, name, h('label', {}, 'per day'), limit, h('button', { onclick: async () => {
        if (s.apps.some((a) => a.name === name.value) && !(await confirmDialog('Give this app a new token?', 'Its old token stops working at once.', 'New token'))) return;
        try {
          const app = await api('/api/claude/apps/add', { method: 'POST', body: { name: name.value, limit: Number(limit.value) } });
          name.value = '';
          modal(`Token for ${app.name}`, h('div', {}, h('p', {}, h('b', {}, 'Copy it now: it is not shown again.'), ' Keep it on the app’s server, never in a browser or mobile app.'),
            workerCopyBlock(app.token), h('p', {}, 'Try it (replace the address with your domain when you call from another server):'), workerCopyBlock(claudeApiExamples(local, app.token))), { wide: true, actions: [{ label: 'Done', onclick: (c) => c() }] });
          load();
        } catch (e) { fail(e); }
      } }, 'Create token')) : null,
      ...s.apps.map((a) => itemCard({ title: a.name, sub: `Up to ${a.limit} prompts a day`, actions: [h('button', { class: 'sm danger', onclick: async () => {
        if (!(await confirmDialog(`Revoke ${a.name}?`, 'Its token stops working at once.', 'Revoke'))) return;
        try { await api('/api/claude/apps/revoke', { method: 'POST', body: { name: a.name } }); load(); } catch (e) { fail(e); }
      } }, 'Revoke')] })),
    ].filter(Boolean));
  }

  box.append(h('h2', {}, 'API for other apps'), h('p', { class: 'muted' }, 'Other apps send prompts over HTTP with their own token. Needs the worker (Worker tab), with its database on this server. Use an API key for the worker before anyone but you connects.'), body);
  load();
  return box;
}
