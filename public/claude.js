'use strict';
// Claude Code on the selected server. The panel never handles the Claude sign-in: see server/lib/claude.js.

function claudeSignInCommand(sv) {
  if (sv.kind === 'local') return 'claude auth login';
  return `ssh -t -i YOUR-KEY.pem${sv.port && sv.port !== 22 ? ` -p ${sv.port}` : ''} ${sv.username}@${sv.host} '~/.local/bin/claude auth login'`;
}

function pageClaude() {
  const sv = currentServer() || {};
  if (!state.features.exec) return h('div', {}, pageHeader('Claude', 'Write content with Claude'), h('div', { class: 'alert warn' }, 'Command execution is turned off on this panel (PANEL_ENABLE_EXEC=false), so Claude cannot be run here.'));
  const setup = h('div', { class: 'card', style: { marginBottom: '14px' } });
  const history = h('div', {});
  const copy = async (text) => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select the text and copy it', true); } };

  const title = h('input', { maxLength: 80, placeholder: 'For example: Summer sale description (optional)' });
  const prompt = h('textarea', { rows: 6, placeholder: 'Describe the content you want.' });
  const dbPick = h('select', { onchange: () => { try { localStorage.setItem(`panel-claude-db-${sv.id}`, dbPick.value); } catch { /* ignore */ } loadContent(); } }, h('option', { value: '' }, 'Do not save to a database'));
  const dbNote = h('div', { class: 'muted', style: { fontSize: '12px' } }, 'Looking for databases on this server…');
  const chosenDb = () => { const i = dbPick.value.indexOf(':'); return i < 0 ? null : { engine: dbPick.value.slice(0, i), database: dbPick.value.slice(i + 1) }; };
  async function loadDatabases() {
    try {
      const { engines } = await api('/api/db/status');
      for (const e of engines.filter((x) => x.running)) {
        const o = await api(`/api/db/overview?engine=${e.engine}`);
        dbPick.append(...o.databases.filter((d) => !d.system).map((d) => h('option', { value: `${e.engine}:${d.name}` }, `${d.name} (${e.label})`)));
      }
      let saved = ''; try { saved = localStorage.getItem(`panel-claude-db-${sv.id}`) || ''; } catch { /* ignore */ }
      if ([...dbPick.options].some((o) => o.value === saved)) dbPick.value = saved;
      dbNote.textContent = dbPick.options.length > 1 ? 'Each result is added as a row in the claude_content table (created if it is missing).' : 'No database of your own on this server yet. Create one on the Databases page.';
    } catch (e) { dbNote.textContent = `Could not list databases: ${e.message}`; }
    loadContent();
  }
  const notReady = h('div', { class: 'notice hidden', style: { marginBottom: '10px' } }, 'Claude is not installed or signed in on this server yet: see the Setup tab.');
  const genBtn = h('button', { class: 'primary', disabled: true, cmd: 'claude -p --tools ""   # with your prompt; saved to ~/claude-content/', onclick: async () => {
    try {
      await api('/api/claude/generate', { method: 'POST', body: { title: title.value, prompt: prompt.value, db: chosenDb() } });
      loadContent();
    } catch (e) { fail(e); }
  } }, 'Generate and save');

  const view = (item) => modal(item.title, h('div', {},
    h('div', { class: 'muted', style: { marginBottom: '8px' } }, item.status === 'success' ? `Saved on the server: ${item.path}` : 'Not saved'),
    h('pre', { class: 'out', style: { whiteSpace: 'pre-wrap' } }, item.content),
    h('details', {}, h('summary', {}, 'Prompt'), h('pre', { class: 'out', style: { whiteSpace: 'pre-wrap' } }, item.prompt))),
  { wide: true, actions: [{ label: 'Copy', onclick: () => copy(item.content) }, { label: 'Close', onclick: (c) => c() }] });

  async function loadSetup() {
    setup.replaceChildren(h('h2', {}, 'Setup'), h('div', { class: 'muted' }, 'Checking…'));
    let st;
    try { st = await api('/api/claude/status'); } catch (e) { setup.replaceChildren(h('h2', {}, 'Setup'), h('div', { class: 'notice' }, e.message)); return; }
    genBtn.disabled = !(st.installed && st.signedIn);
    notReady.classList.toggle('hidden', st.installed && st.signedIn);
    const command = claudeSignInCommand(sv);
    setup.replaceChildren(...[
      h('h2', {}, 'Setup', h('button', { class: 'sm', cmd: 'claude --version; claude auth status', onclick: loadSetup }, 'Check again')),
      st.memoryMb && st.memoryMb < 3600 ? h('div', { class: 'alert warn', style: { marginBottom: '10px' } }, `This server has ${fmtMb(st.memoryMb)} of memory. Claude Code asks for 4 GB or more, so it may be slow or be stopped by the system.`) : null,
      h('p', {}, h('span', { class: 'badge ' + (st.installed ? 'ok' : 'bad') }, st.installed ? 'installed' : 'not installed'), ' ', st.installed ? st.version : `Claude Code for the user ${st.user}`),
      st.installed ? null : h('button', { class: 'primary', cmd: 'curl -fsSL https://claude.ai/install.sh | bash', onclick: async () => { try { const job = await api('/api/claude/install', { method: 'POST', body: {} }); logModal('Installing Claude Code', { url: `/api/jobs/log?id=${job.id}`, onDone: loadSetup }); } catch (e) { fail(e); } } }, 'Install Claude Code'),
      st.installed ? h('p', {}, h('span', { class: 'badge ' + (st.signedIn ? 'ok' : 'warn') }, st.signedIn ? 'signed in' : 'not signed in'), ' ', st.signedIn ? `as server user ${st.user}${st.plan ? ` · ${st.plan} plan` : ''}${st.authMethod ? ` · ${st.authMethod}` : ''}` : '') : null,
      st.installed && !st.signedIn ? h('div', {},
        h('p', {}, 'Sign in once, from a terminal on your own computer. Open the link it prints, approve with your Claude Pro or Max account, paste the code back, then press Check again.'),
        h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, h('code', { class: 'mono', style: { overflowWrap: 'anywhere', flex: '1 1 auto' } }, command),
          h('button', { class: 'sm', onclick: async () => { try { await navigator.clipboard.writeText(command); toast('Copied'); } catch { toast('Select the text and copy it', true); } } }, 'Copy')),
        h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'The sign-in stays on the server, with Claude Code. The panel never sees your Claude password or token.')) : null,
      st.signedIn ? h('div', {},
        h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Every panel admin who generates content here uses this Claude account. A Pro or Max plan is for its owner, so do not share it with other people.'),
        h('button', { class: 'sm danger', cmd: 'claude auth logout', onclick: async () => {
          if (!(await confirmDialog('Sign out of Claude on this server?', 'Nothing can be generated until someone signs in again.', 'Sign out'))) return;
          try { await api('/api/claude/signout', { method: 'POST', body: {} }); loadSetup(); } catch (e) { fail(e); }
        } }, 'Sign out')) : null,
    ].filter(Boolean));
  }

  let timer = null;
  onLeave(() => clearTimeout(timer));
  async function loadContent() {
    clearTimeout(timer);
    let r;
    try { r = await api('/api/claude/content'); } catch (e) { history.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
    history.replaceChildren(...(r.items.length ? r.items.map((item) => itemCard({
      title: item.title,
      badge: h('span', { class: 'badge ' + (item.status === 'success' ? 'ok' : item.status === 'failed' ? 'bad' : 'warn') }, item.status === 'success' ? 'saved' : item.status === 'failed' ? 'failed' : 'writing…'),
      sub: item.status === 'success' ? item.path : item.status === 'failed' ? item.content.slice(0, 160) : '',
      meta: [['By', item.user], ['When', new Date(item.createdAt).toLocaleString()], item.db && item.status === 'success' ? ['Database', item.dbSaved ? `saved in ${item.db.database}.claude_content` : `not saved: ${item.dbError}`] : null],
      actions: item.status === 'running' ? [] : [
        h('button', { class: 'sm', onclick: () => view(item) }, 'View'),
        h('button', { class: 'sm', onclick: () => { title.value = item.title; prompt.value = item.prompt; prompt.focus(); } }, 'Use prompt'),
        item.status === 'success' && !item.dbSaved && chosenDb() ? h('button', { class: 'sm', onclick: async () => {
          try { await api('/api/claude/save-db', { method: 'POST', body: { id: item.id, db: chosenDb() } }); toast('Saved to the database'); } catch (e) { fail(e); }
          loadContent();
        } }, 'Save to database') : null,
        h('button', { class: 'sm danger', onclick: async () => {
          if (!(await confirmDialog('Delete this content?', `Removes it from the panel and deletes its file on the server.${item.dbSaved ? ' The database row is kept.' : ''}`, 'Delete'))) return;
          try { await api('/api/claude/delete', { method: 'POST', body: { id: item.id } }); loadContent(); } catch (e) { fail(e); }
        } }, 'Delete'),
      ],
    })) : [h('div', { class: 'muted' }, 'Nothing generated yet.')]));
    if (r.items.some((x) => x.status === 'running')) timer = setTimeout(loadContent, 2000);
  }

  loadSetup(); loadContent(); loadDatabases();
  const skills = claudeSkillsCard();
  const write = h('div', {},
    h('div', { class: 'card', style: { marginBottom: '14px' } }, h('h2', {}, 'New content'),
      notReady,
      h('div', { class: 'field' }, h('label', {}, 'Name'), title),
      h('div', { class: 'field' }, h('label', {}, 'Prompt'), prompt),
      h('div', { class: 'field' }, h('label', {}, 'Also save to database'), dbPick, dbNote),
      h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Claude only writes text here: it cannot read, change or run anything on the server. Each result is saved in ~/claude-content/ and in the panel.'),
      genBtn),
    h('h2', {}, 'Saved content'), history);
  const TABS = [['setup', 'Setup', setup], ['write', 'Write', write], ['worker', 'Worker', claudeWorkerCard(sv)], ['api', 'Apps & API', claudeApiCard()], ['skills', 'Skills', skills]];
  let tab = 'setup';
  try { const t = localStorage.getItem('panel-claude-tab'); if (TABS.some(([id]) => id === t)) tab = t; } catch { /* ignore */ }
  const tabBtns = {};
  const bar = h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => (tabBtns[id] = h('button', { role: 'tab', onclick: () => {
    tab = id; try { localStorage.setItem('panel-claude-tab', id); } catch { /* ignore */ }
    applyTab();
    if (id === 'skills') skills.refresh(); // apps may have been added on their tab since it loaded
  } }, label))));
  // every tab stays in the page, so what was typed in one is still there after visiting another
  function applyTab() {
    for (const [id, , box] of TABS) { box.classList.toggle('hidden', id !== tab); tabBtns[id].classList.toggle('active', id === tab); tabBtns[id].setAttribute('aria-selected', String(id === tab)); }
  }
  applyTab();
  return h('div', {}, pageHeader('Claude', `Write content with Claude on ${sv.name || 'this server'}`), bar, TABS.map(([, , box]) => box));
}
