'use strict';
// The queue a backend uses: see server/lib/claudeworker.js. Shown on the Claude page.

function claudeWorkerCard(sv) {
  const box = h('div', { class: 'card', style: { marginBottom: '14px' } });
  const body = h('div', {});
  const list = h('div', {});
  let timer = null;
  onLeave(() => clearTimeout(timer));

  const database = h('select', {});
  const signIn = h('select', { onchange: () => showSignIn() }, h('option', { value: 'key' }, 'Anthropic API key: for production'), h('option', { value: 'plan' }, 'Pro or Max sign-in on this server: for your own testing'));
  const keyField = h('div', { class: 'field' });
  const planNote = h('div', { class: 'alert warn', style: { marginBottom: '10px' } }, 'For testing with prompts you send yourself. Switch to an API key before production: answering your app’s users from a Pro or Max plan breaks Anthropic’s terms and can get the account restricted. Jobs count against your plan’s usage limits, and fail when the limit is reached or the sign-in expires. Sign in first (Setup, above).');
  const showSignIn = () => { keyField.classList.toggle('hidden', signIn.value !== 'key'); planNote.classList.toggle('hidden', signIn.value !== 'plan'); };
  const apiKey = h('input', { type: 'password', autocomplete: 'off', placeholder: 'sk-ant-api…' });
  const job = async (title, url, payload) => {
    try { const r = await api(url, { method: 'POST', body: payload || {} }); apiKey.value = ''; logModal(title, { url: `/api/jobs/log?id=${r.id}`, onDone: load }); } catch (e) { fail(e); }
  };
  const testPrompt = h('input', { placeholder: 'Test prompt, for example: say hello in five words', style: { flex: '1 1 240px' }, 'aria-label': 'Test prompt' });

  const showJobs = (s) => {
    list.replaceChildren(...[
      s.error ? h('div', { class: 'notice' }, s.error) : null,
      ...s.jobs.map((j) => itemCard({
        title: `#${j.id} · ${j.prompt.length > 100 ? `${j.prompt.slice(0, 98)}…` : j.prompt}`,
        badge: h('span', { class: 'badge ' + (j.status === 'done' ? 'ok' : j.status === 'failed' ? 'bad' : 'warn') }, j.status),
        sub: j.status === 'failed' ? j.error.slice(0, 200) : '',
        meta: [['Added', j.createdAt]],
        actions: j.result ? [h('button', { class: 'sm', onclick: () => modal(`Job #${j.id}`, h('pre', { class: 'out', style: { whiteSpace: 'pre-wrap' } }, j.result), { wide: true, actions: [{ label: 'Close', onclick: (c) => c() }] }) }, 'View result')] : [],
      })),
    ].filter(Boolean));
  };

  async function refreshJobs() {
    clearTimeout(timer);
    let s;
    try { s = await api('/api/claude/worker'); } catch (e) { list.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
    showJobs(s);
    if (s.active && s.jobs.some((j) => j.status === 'pending' || j.status === 'running')) timer = setTimeout(refreshJobs, 3000);
  }

  async function load() {
    body.replaceChildren(h('div', { class: 'muted' }, 'Checking…'));
    let s; let dbs = [];
    try {
      s = await api('/api/claude/worker');
      const { engines } = await api('/api/db/status');
      if (engines.some((e) => e.engine === 'mysql' && e.running)) dbs = (await api('/api/db/overview?engine=mysql')).databases.filter((d) => !d.system).map((d) => d.name);
    } catch (e) { body.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
    database.replaceChildren(...dbs.map((d) => h('option', { value: d, selected: d === s.database }, d)));
    if (s.auth) signIn.value = s.auth;
    keyField.replaceChildren(h('label', {}, 'Anthropic API key'), apiKey,
      h('div', { class: 'muted', style: { fontSize: '12px' } }, `${s.auth === 'key' ? 'Leave empty to keep the saved key. ' : ''}Kept on the server in a root-only file, not in the panel. Jobs are billed to this key: set a spend limit in the Claude Console.`));
    showSignIn();
    body.replaceChildren(...[
      s.installed ? h('p', {}, h('span', { class: 'badge ' + (s.active ? 'ok' : 'bad') }, s.active ? 'running' : 'stopped'), ` watching ${s.database}.claude_jobs, signed in with ${s.auth === 'plan' ? 'the Pro / Max plan' : 'an API key'}`) : null,
      !dbs.length ? h('div', { class: 'notice' }, 'This needs MariaDB / MySQL running on this server, with a database of your own (Databases page).') : h('div', {},
        h('div', { class: 'field' }, h('label', {}, 'Database your backend uses'), database),
        h('div', { class: 'field' }, h('label', {}, 'Claude signs in with'), signIn),
        keyField, planNote,
        h('div', { class: 'row', style: { gap: '8px' } },
          h('button', { class: 'primary', cmd: 'create claude_jobs; install and start panel-claude-worker.service', onclick: () => {
            if (signIn.value === 'plan') { confirmDialog('Run the worker on your Pro or Max plan?', 'For testing with your own prompts. Do not let your app’s users send prompts through it: switch to an API key for production.', 'This is for testing', false).then((ok) => { if (ok) job('Installing the worker', '/api/claude/worker/install', { database: database.value, auth: 'plan' }); }); return; }
            job('Installing the worker', '/api/claude/worker/install', { database: database.value, auth: 'key', apiKey: apiKey.value });
          } }, s.installed ? 'Update worker' : 'Install worker'),
          s.installed ? h('button', { class: 'danger', cmd: 'systemctl disable --now panel-claude-worker', onclick: async () => {
            if (await confirmDialog('Remove the worker?', 'Your backend’s prompts will stay pending. The claude_jobs table is kept.', 'Remove')) job('Removing the worker', '/api/claude/worker/remove');
          } }, 'Remove worker') : null)),
      s.installed ? h('div', { class: 'row', style: { gap: '8px', margin: '12px 0' } }, testPrompt, h('button', { onclick: async () => {
        try { await api('/api/claude/worker/job', { method: 'POST', body: { prompt: testPrompt.value } }); testPrompt.value = ''; refreshJobs(); } catch (e) { fail(e); }
      } }, 'Add test job'), h('button', { onclick: refreshJobs }, 'Refresh')) : null,
    ].filter(Boolean));
    showJobs(s);
    refreshJobs();
  }

  box.append(h('h2', {}, 'Worker for your backend'), h('p', { class: 'muted' }, 'Your backend inserts a prompt into the claude_jobs table; this service runs it and writes the answer back to the same row.'), body, list);
  load();
  return box;
}
