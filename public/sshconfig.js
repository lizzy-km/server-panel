'use strict';
/* SSH: the SSH server's settings as a form, the raw config files, and the authorised keys. Every change is checked by sshd, tested with a brand-new connection, and undone by the server if that test fails. */

function pageSshConfig() {
  const root = h('div', {});
  const content = h('div', {});
  let tabId = 'settings';
  const select = (id) => { tabId = id; draw(); };
  const tabBar = () => h('div', { class: 'tabs', role: 'tablist' }, [['settings', 'Settings'], ['files', 'Config files'], ['keys', 'Authorised keys']].map(([id, label]) => h('button', { role: 'tab', class: id === tabId ? 'active' : '', onclick: () => select(id) }, label)));
  root.append(pageHeader('SSH', `The SSH server on ${(currentServer() || {}).name || 'this server'}`), h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 6px' } }, 'Safe by design: each change is checked by sshd, then the panel opens a brand-new connection to prove it still works. If that fails, the server puts the old file back by itself. The SSH port cannot be changed from here.'), h('div', { id: 'ssh-tabs' }), content);
  function draw() { root.querySelector('#ssh-tabs').replaceChildren(tabBar()); content.replaceChildren(h('div', { class: 'muted' }, 'Loading…')); ({ settings: settingsTab, files: filesTab, keys: keysTab })[tabId]().catch(fail); }

  // ------------------------------------------------------------ settings
  async function settingsTab() {
    const ov = await api('/api/ssh/config');
    if (!ov.readable) return content.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'alert warn' }, 'The SSH settings could not be read. The SSH user needs passwordless sudo, and the OpenSSH server must be installed.')));
    const controls = {}; const initial = {};
    const groups = [...new Set(ov.settings.map((s) => s.group))];
    const make = (s) => {
      const cur = ov.managed[s.key] !== undefined ? ov.managed[s.key] : (ov.effective[s.key] || '');
      initial[s.key] = cur;
      let el;
      if (s.type === 'enum') el = h('select', {}, ...(cur ? [] : [h('option', { value: '', selected: true }, '(server default)')]), s.values.map((v) => h('option', { value: v, selected: v.toLowerCase() === String(cur).toLowerCase() }, v)));
      else if (s.type === 'int') el = h('input', { type: 'number', min: s.min, max: s.max, value: cur, style: { width: '110px' } });
      else el = h('input', { value: cur === 'none' ? '' : cur, placeholder: s.type === 'list' ? 'empty = no limit' : '' });
      controls[s.key] = el;
      return el;
    };
    const rows = (g) => ov.settings.filter((s) => s.group === g).map((s) => {
      const managed = ov.managed[s.key] !== undefined;
      const reset = managed ? h('button', { class: 'sm', cmd: `remove the ${s.key} line from /etc/ssh/sshd_config.d/00-panel-hardening.conf\nsshd -t; systemctl reload sshd   # the server default applies again`, onclick: () => apply({}, [s.key], `${s.key} back to the server default`) }, 'Use server default') : null;
      return h('div', { class: 'field', style: { marginBottom: '14px' } }, h('label', {}, s.label, ' ', managed ? h('span', { class: 'badge ok' }, 'set by the panel') : null, ' ', s.danger && String(initial[s.key] || ov.effective[s.key]) === s.danger ? h('span', { class: 'badge crit' }, 'unsafe') : null),
        h('div', { class: 'row' }, make(s), reset), s.help ? h('div', { class: 'muted', style: { fontSize: '12px' } }, `${s.help}${ov.effective[s.key] !== undefined ? ` Current: ${ov.effective[s.key]}.` : ''}`) : null);
    });
    async function apply(set, unset, okMsg) {
      try { toast('Applying and testing a new connection…'); await api('/api/ssh/settings', { method: 'POST', body: { set, unset } }); toast(okMsg || 'Applied. A new connection was tested and works.'); draw(); } catch (e) { fail(e); }
    }
    const go = h('button', { class: 'primary', cmd: 'cp the drop-in aside; write /etc/ssh/sshd_config.d/00-panel-hardening.conf (your changed lines only)\nsshd -t   # restored if invalid\nsshd -T   # confirms each value took effect, the port is unchanged, key login is on\nsystemctl reload sshd\n# then a NEW connection is opened; if that fails the server restores the old file by itself' }, 'Apply changes');
    go.onclick = act(go, async () => {
      const set = {}; const unset = [];
      for (const s of ov.settings) {
        const el = controls[s.key]; const v = el.value.trim();
        if (v === String(initial[s.key] === 'none' ? '' : initial[s.key]).trim()) continue;
        if (v === '') { if (ov.managed[s.key] !== undefined) unset.push(s.key); continue; }
        set[s.key] = v;
      }
      if (!Object.keys(set).length && !unset.length) return toast('Nothing changed');
      const lines = [...Object.entries(set).map(([k, v]) => `${k} → ${v}`), ...unset.map((k) => `${k} → server default`)];
      if (!(await confirmDialog('Apply these SSH settings?', lines.join('\n'), 'Apply', false))) return;
      await apply(set, unset);
    });
    // one collapsible section per group (the first is open); sections holding a setting the panel manages say so
    const sections = groups.map((g, i) => {
      const managedHere = ov.settings.filter((x) => x.group === g && ov.managed[x.key] !== undefined).length;
      return h('details', { class: 'sec', open: i === 0 || managedHere > 0 },
        h('summary', {}, h('span', {}, g), managedHere ? h('span', { class: 'badge ok', style: { marginLeft: '8px' } }, `${managedHere} set by the panel`) : null),
        h('div', { class: 'sec-body' }, ...rows(g)));
    });
    const eff = (k) => String(ov.effective[k] || '').toLowerCase();
    const pill = (label, value, level, tip) => h('span', { class: 'badge ' + level, title: tip || '', style: { marginRight: '6px' } }, `${label}: ${value || 'default'}`);
    const posture = h('div', { style: { margin: '0 0 12px' } },
      pill('Root login', eff('permitrootlogin'), eff('permitrootlogin') === 'yes' ? 'bad' : 'ok', 'Logging in as root over SSH. “no” or “prohibit-password” is safer.'),
      pill('Password login', eff('passwordauthentication'), eff('passwordauthentication') === 'no' ? 'ok' : 'warn', 'With password login on, anyone on the internet can keep guessing. Keys only is safer.'),
      pill('Key login', eff('pubkeyauthentication'), eff('pubkeyauthentication') === 'no' ? 'bad' : 'ok', 'The panel itself needs this.'),
      eff('permitemptypasswords') === 'yes' ? pill('Empty passwords', 'allowed', 'bad') : null);
    content.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'muted', style: { marginBottom: '8px' } }, `Port ${ov.port} (read-only) · the panel connects as ${ov.user}`), posture,
      ...sections, h('div', { class: 'sticky-bar' }, go)));
  }

  // ------------------------------------------------------------ files
  async function filesTab() {
    const ov = await api('/api/ssh/config');
    const area = h('textarea', { class: 'editor', rows: 22, spellcheck: false, style: { width: '100%', minHeight: '360px', whiteSpace: 'pre' } });
    const title = h('strong', {}, ''); const err = h('div', { class: 'alert crit hidden', role: 'alert', style: { whiteSpace: 'pre-wrap' } });
    let current = null;
    const open = async (f) => { try { const r = await api(`/api/ssh/file?name=${encodeURIComponent(f.name)}`); current = f; title.textContent = f.path; area.value = r.content; area.disabled = false; err.classList.add('hidden'); save.disabled = false; del.classList.toggle('hidden', !!f.main); } catch (e) { fail(e); } };
    const save = h('button', { class: 'primary', disabled: true, cmd: 'cp <file> .<file>.panel-bak   # backup\ntee <file>   # writes your text\nsshd -t   # restored if invalid\nsshd -T   # the port must be unchanged, key login on, your user allowed\nsystemctl reload sshd\n# then a NEW connection is opened; if that fails the server restores the file by itself' }, 'Save & apply');
    save.onclick = act(save, async () => { err.classList.add('hidden'); try { toast('Checking, applying and testing a new connection…'); await api('/api/ssh/file', { method: 'PUT', body: { name: current.name, content: area.value } }); toast('Saved. A new connection was tested and works.'); await filesTab(); } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); } });
    const del = h('button', { class: 'danger hidden', cmd: 'rm /etc/ssh/sshd_config.d/<file>\nsshd -t; systemctl reload sshd   # with the same new-connection test' }, 'Delete file');
    del.onclick = act(del, async () => { if (!(await confirmDialog('Delete this file?', current.path, 'Delete'))) return; await api(`/api/ssh/file?name=${encodeURIComponent(current.name)}`, { method: 'DELETE' }); toast('Deleted'); await filesTab(); });
    const add = h('button', { class: 'sm', cmd: 'panel: starts a new .conf file in /etc/ssh/sshd_config.d. It is only written when you press Save & apply.' }, '+ New drop-in file');
    add.onclick = async () => { const n = await promptDialog('New file name', 'For example 20-limits.conf (files are read in name order; the first value for a setting wins)', '20-custom.conf'); if (!n) return; const f = { name: `sshd_config.d/${n}`, path: `${ov.files[0].path.replace(/sshd_config$/, '')}sshd_config.d/${n}` }; current = f; title.textContent = f.path; area.value = '# one directive per line, e.g.\n# MaxSessions 5\n'; area.disabled = false; save.disabled = false; del.classList.add('hidden'); };
    area.disabled = true;
    content.replaceChildren(h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h2', {}, 'Files'), ...ov.files.map((f) => h('div', {}, h('button', { class: 'sm', style: { textAlign: 'left', margin: '2px 0', fontWeight: '600' }, cmd: `cat ${f.path}`, onclick: () => open(f) }, f.name), f.managed ? h('span', { class: 'badge ok', style: { marginLeft: '6px' } }, 'panel settings') : null)), h('div', { style: { marginTop: '8px' } }, add),
        h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'OpenSSH uses the FIRST value it finds for each setting, so earlier files win. The panel’s own settings live in 00-panel-hardening.conf, which is read first.')),
      h('div', { class: 'card' }, h('h2', {}, 'Editor ', title), err, area, h('div', { class: 'row', style: { marginTop: '10px', justifyContent: 'space-between' } }, save, del))));
  }

  // ------------------------------------------------------------ keys
  async function keysTab() {
    const r = await api('/api/ssh/keys');
    const key = h('textarea', { rows: 3, placeholder: 'ssh-ed25519 AAAA… you@laptop', style: { width: '100%' }, spellcheck: false });
    const add = h('button', { class: 'primary', cmd: `append the key to ${r.path}   # a backup of the file is kept as authorized_keys.panel-bak\nchmod 600 authorized_keys` }, 'Add key');
    add.onclick = act(add, async () => { await api('/api/ssh/keys', { method: 'POST', body: { key: key.value } }); toast('Key added'); await keysTab(); });
    content.replaceChildren(h('div', { class: 'card' }, h('h2', {}, `Keys that may log in as ${r.user}`), h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px' } }, r.path),
      r.keys.length ? dataTable({
        columns: [{ key: 'type', label: 'Type', phone: 'hide' }, { key: 'comment', label: 'Comment', phone: 'title', render: (k) => h('span', {}, k.comment || '–', k.panel ? h('span', { class: 'badge ok', style: { marginLeft: '6px' } }, 'used by the panel') : null, k.valid === false ? h('span', { class: 'badge crit' }, 'not a valid key line') : null) }, { key: 'fingerprint', label: 'Fingerprint', render: (k) => h('code', { class: 'mono' }, k.fingerprint) }],
        rows: r.keys, empty: '',
        rowActions: (k) => (k.valid === false ? null : h('button', { class: 'sm danger', disabled: k.panel, cmd: `remove this key's line from ${r.path}   # refused for the key the panel uses and for the last key`, onclick: async () => { if (!(await confirmDialog('Remove this key?', `${k.comment || k.fingerprint} will no longer be able to log in.`, 'Remove'))) return; try { await api(`/api/ssh/keys?fingerprint=${encodeURIComponent(k.fingerprint)}`, { method: 'DELETE' }); toast('Key removed'); await keysTab(); } catch (e) { fail(e); } } }, 'Remove')),
      }) : h('div', { class: 'empty' }, 'No keys in this file.')),
      h('div', { class: 'card', style: { marginTop: '14px' } }, h('h2', {}, 'Add a key'), h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Paste a PUBLIC key (the .pub file: one line starting with ssh-ed25519 or ssh-rsa). Never paste a private key.'), key, h('div', { style: { marginTop: '8px' } }, add)));
  }
  draw();
  return root;
}
