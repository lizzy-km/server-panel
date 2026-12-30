'use strict';
// Skills card on the Claude page: see server/lib/claudeskills.js.

/** Name and instructions from an uploaded SKILL.md or text file. The header between the "---" lines is not part of the instructions. */
function parseSkillFile(fileName, content) {
  const text = String(content).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const head = /^---\n([\s\S]*?)\n---[ \t]*(\n|$)/.exec(text);
  const named = head && /^name:[ \t]*["']?([^"'\n]+)/m.exec(head[1]);
  const fallback = /^skill\.md$/i.test(fileName) ? '' : fileName.replace(/\.[^.]*$/, '');
  const name = (named ? named[1] : fallback).trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^(-|auto-)+/, '').slice(0, 40).replace(/-+$/, '');
  return { name, instructions: (head ? text.slice(head[0].length) : text).trim() };
}

function claudeSkillsCard() {
  const box = h('div', { class: 'card', style: { marginBottom: '14px' } });
  const body = h('div', {});
  const name = h('input', { placeholder: 'Skill name, for example: product-description' });
  const wanted = h('textarea', { rows: 4, placeholder: 'What should it do? Paste examples you like, or corrections.' });
  const instructions = h('textarea', { rows: 9, placeholder: 'The instructions. Draft them with Claude or write them yourself, and read them before you approve.' });
  const who = h('div', { class: 'row', style: { gap: '12px', flexWrap: 'wrap' } });
  const learner = h('select', { 'aria-label': 'App' });
  let chosen = [];

  const drawApps = (apps) => {
    who.replaceChildren(...['*', ...apps].map((a) => h('label', { class: 'row', style: { gap: '5px' } }, h('input', { type: 'checkbox', value: a, checked: chosen.includes(a) }), a === '*' ? 'All apps' : a)));
    learner.replaceChildren(...apps.map((a) => h('option', { value: a }, a)));
  };
  const checked = () => [...who.querySelectorAll('input:checked')].map((i) => i.value);
  const post = (url, payload) => api(url, { method: 'POST', body: payload });

  const draft = h('button', { onclick: async () => {
    draft.disabled = true; draft.textContent = 'Claude is writing…';
    try { instructions.value = (await post('/api/claude/skills/draft', { wanted: wanted.value, current: instructions.value })).instructions; } catch (e) { fail(e); }
    draft.disabled = false; draft.textContent = 'Draft with Claude';
  } }, 'Draft with Claude');
  const approve = h('button', { class: 'primary', onclick: async () => {
    try { await post('/api/claude/skills/save', { name: name.value, instructions: instructions.value, apps: checked() }); toast('Saved'); name.value = wanted.value = instructions.value = ''; chosen = []; load(); } catch (e) { fail(e); }
  } }, 'Approve and save');

  const file = h('input', { type: 'file', accept: '.md,.markdown,.txt', class: 'hidden', 'aria-label': 'Skill file', onchange: async () => {
    const [f] = file.files;
    file.value = ''; // so that the same file can be chosen again
    if (!f) return;
    if (f.size > 100 * 1024) return toast('That file is too large for a skill', true);
    const content = await f.text();
    if (content.includes('\0')) return toast('That is not a text file: choose the SKILL.md inside the skill', true);
    const k = parseSkillFile(f.name, content);
    name.value = k.name; instructions.value = k.instructions; wanted.value = '';
    chosen = [];
    for (const i of who.querySelectorAll('input')) i.checked = false;
    if (k.instructions.length > 8000) toast(`Shorten the instructions: ${k.instructions.length} characters, the limit is 8,000`, true);
    else toast('Read it, choose the apps, then click “Approve and save”');
  } });

  function edit(s) {
    name.value = s.name; instructions.value = s.instructions; chosen = s.apps;
    for (const i of who.querySelectorAll('input')) i.checked = chosen.includes(i.value);
    name.scrollIntoView({ block: 'center' });
  }

  async function test(s) {
    const prompt = await promptDialog(`Test ${s.name}`, 'A request to try the skill with');
    if (!prompt) return;
    try { await post('/api/claude/worker/job', { prompt, skill: s.name }); toast('Added. See the job list under the worker.'); } catch (e) { fail(e); }
  }

  async function load() {
    body.replaceChildren(h('div', { class: 'muted' }, 'Checking…'));
    let s; let apps = [];
    try { s = await api('/api/claude/skills'); } catch (e) { body.replaceChildren(h('div', { class: 'notice' }, e.message), h('button', { class: 'sm', onclick: load }, 'Check again')); return; }
    try { apps = (await api('/api/claude/apps')).apps.map((a) => a.name); } catch { /* no API yet: skills still work from the database */ }
    drawApps(apps);
    body.replaceChildren(...[
      h('div', { style: { marginBottom: '10px' } }, file, h('button', { type: 'button', onclick: () => file.click() }, 'Upload skill file'),
        h('span', { class: 'muted', style: { marginLeft: '8px', fontSize: '12px' } }, 'SKILL.md or a text file. It fills in the form below; nothing is saved until you approve.')),
      h('div', { class: 'field' }, h('label', {}, 'Name'), name),
      h('div', { class: 'field' }, h('label', {}, 'What you want'), wanted),
      draft,
      h('div', { class: 'field', style: { marginTop: '10px' } }, h('label', {}, 'Instructions'), instructions),
      h('div', { class: 'field' }, h('label', {}, 'Apps that may use it'), who),
      approve,
      h('h3', { style: { marginTop: '16px' } }, 'Self-learning'),
      h('p', { class: 'muted' }, 'Claude rewrites an app’s notes by itself after its requests, with no approval, and uses them for that app only. It costs a second Claude call per request, and a bad request can distort that app’s answers until you edit or delete the notes.'),
      apps.length ? h('div', { class: 'row', style: { gap: '8px', marginBottom: '10px' } }, learner, h('button', { onclick: async () => { try { await post('/api/claude/skills/learn', { app: learner.value }); load(); } catch (e) { fail(e); } } }, 'Turn learning on'))
        : h('p', { class: 'muted' }, 'Create an app token above first.'),
      h('h3', { style: { margin: '16px 0 8px' } }, 'Saved skills and notes'),
      s.skills.length ? null : h('p', { class: 'muted' }, 'None yet.'),
      ...s.skills.map((k) => itemCard({
        title: k.name, sub: k.auto ? `Learned by Claude for ${k.apps[0]} · ${k.instructions ? `changed ${k.updatedAt}` : 'nothing learned yet'}` : `Approved · ${k.apps.includes('*') ? 'all apps' : k.apps.join(', ') || 'no app (database jobs only)'}`,
        actions: [
          h('button', { class: 'sm', onclick: () => edit(k) }, k.auto ? 'Read / edit' : 'Edit'),
          k.auto ? null : h('button', { class: 'sm', onclick: () => test(k) }, 'Test'),
          h('button', { class: 'sm danger', onclick: async () => {
            if (!(await confirmDialog(k.auto ? `Turn learning off for ${k.apps[0]}?` : `Delete ${k.name}?`, k.auto ? 'Its learned notes are deleted.' : 'Requests that name it will fail.', 'Delete'))) return;
            try { await post('/api/claude/skills/delete', { name: k.name }); load(); } catch (e) { fail(e); }
          } }, k.auto ? 'Turn off' : 'Delete'),
        ].filter(Boolean),
      })),
    ].filter(Boolean));
  }

  box.append(h('h2', {}, 'Skills'), h('p', { class: 'muted' }, 'Instructions Claude reads along with a request. Apps send "skill": "name". Needs the worker with its database on this server.'), body);
  load();
  return box;
}

if (typeof module !== 'undefined') module.exports = { parseSkillFile };
