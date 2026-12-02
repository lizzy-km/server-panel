'use strict';
/* Laravel (PHP) apps: adopt an existing install, then manage it (status, artisan, .env, logs). Uses helpers from deploy.js. */

// ---------------------------------------------------------------- adopt dialog
/** The exact command the panel runs for an artisan button. */
function artisanCmd(app, command) {
  const args = command === 'migrate' ? 'migrate --force' : command;
  const inner = `cd ${app.path} && php artisan ${args} --no-interaction`;
  return app.runUser ? `sudo -u ${app.runUser} sh -c '${inner}'` : inner;
}

function adoptLaravelDialog(onAdopted, suggestions = []) {
  const name = h('input', { placeholder: 'q-app', value: 'q-app' });
  const path = h('input', { placeholder: '/var/www/q-app', value: (suggestions[0] && suggestions[0]) || '' });
  const result = h('div', { style: { marginTop: '10px' } });
  const err = h('div', { class: 'alert crit hidden', role: 'alert', style: { whiteSpace: 'pre-wrap' } });
  const detect = h('button', { cmd: 'test -d <folder>; test -f <folder>/artisan; php -v; git -C <folder> log -1; cat <folder>/.env | grep (only APP_ENV, DB_CONNECTION ... names)   # only reads, changes nothing' }, 'Check folder');
  const adopt = h('button', { class: 'primary', disabled: true, cmd: 'panel: remembers this folder. Nothing is moved, rewritten or restarted on the server.' }, 'Add this app');
  const show = (m) => { err.textContent = m || ''; err.classList.toggle('hidden', !m); };
  const field = (label, el, hint) => h('div', { class: 'field' }, h('label', {}, label), el, hint ? h('div', { class: 'muted', style: { fontSize: '12px' } }, hint) : null);

  detect.onclick = act(detect, async () => {
    show(''); adopt.disabled = true; result.replaceChildren();
    try {
      const r = await api('/api/laravel/inspect', { method: 'POST', body: { path: path.value.trim() } });
      result.replaceChildren(factsTable(r.info));
      if (r.info.isLaravel) adopt.disabled = false; else show('That folder exists but has no “artisan” file, so it is not a Laravel app.');
    } catch (e) { show(e.message); }
  });
  adopt.onclick = act(adopt, async () => {
    show('');
    try { const r = await api('/api/laravel', { method: 'POST', body: { name: name.value.trim(), path: path.value.trim() } }); close(); toast(`${r.app.name} added. Nothing on the server was changed.`); onAdopted(r.app); } catch (e) { show(e.message); }
  });
  const close = modal('Add an existing Laravel app', h('div', {}, err,
    h('p', { class: 'muted' }, 'Adds an app that is already running on this server, exactly as it is. The panel only reads it to show its status; nothing is moved, rewritten or restarted.'),
    h('div', { class: 'grid2' }, field('Name in the panel', name), field('Folder on the server', path, 'The folder that contains the artisan file')),
    suggestions.length ? h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Found in your nginx config: ', suggestions.map((p) => h('a', { href: '#', style: { marginRight: '10px' }, onclick: (e) => { e.preventDefault(); path.value = p; } }, p))) : null,
    h('div', { class: 'row', style: { margin: '10px 0' } }, detect), result,
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), adopt)), { wide: true });
}

function factsTable(i) {
  const rows = [
    ['Laravel', i.laravel || (i.isLaravel ? 'unknown version' : '–')], ['PHP', i.php || 'not found'], ['Files owned by', i.owner ? `${i.owner}${i.group ? `:${i.group}` : ''}` : '–'],
    ['Environment', i.env.appEnv ? `${i.env.appEnv}${i.env.debug === 'true' ? ' · DEBUG ON' : ''}` : (i.hasEnv ? 'unreadable' : 'no .env file')], ['Database / queue / cache', [i.env.db, i.env.queue, i.env.cache].map((x) => x || '?').join(' / ')],
    ['Git', i.git ? `${i.git.branch || '?'} @ ${shortSha(i.git.commit)} — ${i.git.subject || ''}${i.git.dirty ? ` (${i.git.dirty} uncommitted changes)` : ''}` : 'not a git checkout'],
    ['PHP-FPM', i.fpmUnit ? `${i.fpmUnit}${i.fpmUser ? ` (runs as ${i.fpmUser})` : ''}` : 'service not found'],
    ['Queue workers', i.workers.length ? i.workers.join(', ') : 'none detected'], ['Scheduler (cron)', i.scheduler.length ? 'found' : 'none detected'],
  ];
  return kv(rows);
}

function laravelWarnings(i, app) {
  const w = [];
  if (i.env.appEnv === 'production' && i.env.debug === 'true') w.push('APP_DEBUG is on in production: visitors can see stack traces and secrets on errors.');
  if (!i.hasEnv) w.push('No .env file found in the app folder.');
  if (!i.hasVendor) w.push('The vendor/ folder is missing: run composer install.');
  if (!i.php) w.push('PHP was not found for the SSH user.');
  if (i.storageMode && /7$/.test(i.storageMode) && i.storageMode === '777') w.push('storage/ is world-writable (777). Prefer owner/group write access for the PHP-FPM user.');
  if (i.fpmUser && i.owner && i.fpmUser !== i.owner && i.group !== i.fpmUser) w.push(`storage/ belongs to ${i.owner}, but PHP-FPM runs as ${i.fpmUser}: it may be unable to write logs and cache.`);
  if (['database', 'redis', 'sqs', 'beanstalkd'].includes(i.env.queue) && !i.workers.length) w.push(`The queue driver is “${i.env.queue}” but no queue worker service was detected: queued jobs may never run.`);
  if (!i.scheduler.length) w.push('No cron entry for “schedule:run” was found: scheduled tasks will not run (ignore if the app uses none).');
  if (i.maintenance) w.push('The app is in MAINTENANCE MODE: visitors see a 503 page.');
  if (i.logsKb > 200000) w.push(`storage/logs is ${(i.logsKb / 1024).toFixed(0)} MB: consider log rotation.`);
  return w;
}

// ---------------------------------------------------------------- list card (used by the Deploy page)
function laravelCard(onChange) {
  const box = h('div', { class: 'card', style: { marginBottom: '14px' } });
  let suggestions = [];
  async function load() {
    const r = await api('/api/laravel');
    if (isAdminUser()) { try { suggestions = (await api('/api/nginx/discover')).sites.map((s) => s.laravelPath).filter(Boolean); } catch { suggestions = []; } }
    const apps = r.apps;
    box.replaceChildren(h('h2', {}, 'Existing PHP / Laravel apps', isAdminUser() ? h('button', { class: 'sm primary', cmd: 'panel: opens the form to add an existing app', onclick: () => adoptLaravelDialog((a) => { location.hash = `#/deploy/laravel/${a.id}`; }, [...new Set(suggestions)]) }, 'Add existing app') : null),
      apps.length ? dataTable({
        columns: [
          { key: 'name', label: 'App', render: (x) => h('a', { href: `#/deploy/laravel/${x.id}` }, x.name) },
          { key: 'path', label: 'Folder', render: (x) => h('span', { class: 'mono' }, x.path) },
          { key: 'sites', label: 'Domains', sortable: false, render: (x) => (x.sites.length ? x.sites.map((s, i) => [i ? ', ' : '', h('a', { href: `#/domains/${s.id}` }, `${s.domain}${s.path || ''}`), s.https ? ' 🔒' : '']) : h('span', { class: 'muted' }, '–')) },
        ],
        rows: apps, empty: '', rowActions: (x) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } }, isAdminUser() ? h('button', { class: 'sm', cmd: 'panel: opens the app and its Re-deploy form (nothing runs until you confirm)', onclick: () => { try { sessionStorage.setItem('laravel.redeploy', x.id); } catch { /* ignore */ } location.hash = `#/deploy/laravel/${x.id}`; } }, 'Re-deploy…') : null, h('button', { class: 'sm', onclick: () => { location.hash = `#/deploy/laravel/${x.id}`; } }, 'Manage')),
      }) : h('div', { class: 'muted' }, isAdminUser() ? 'Already running a Laravel app on this server? Add it here to see its status, run artisan commands, edit its .env and read its logs, without changing anything.' : 'No Laravel apps added yet.'));
    if (onChange) onChange(apps);
  }
  load().catch((e) => box.replaceChildren(h('div', { class: 'notice' }, e.message)));
  return box;
}

// ---------------------------------------------------------------- detail page
function pageLaravelDetail(id) {
  const root = h('div', {});
  const head = h('div', {});
  const content = h('div', {});
  root.append(head, content);
  let data = null; let tabId = 'overview';
  const admin = isAdminUser();

  async function load(rerender = true, fresh = false) {
    data = await api(`/api/laravel/detail?id=${encodeURIComponent(id)}${fresh ? '&fresh=1' : ''}`);
    drawHead();
    if (rerender) drawTabs();
  }

  async function run(command, { confirm: ask } = {}) {
    if (ask && !(await confirmDialog(ask.title, ask.text, ask.label || 'Run', ask.danger !== false))) return null;
    const r = await api('/api/laravel/artisan', { method: 'POST', body: { id, command } });
    await load(false, true);
    return r;
  }

  function drawHead() {
    const { app, info } = data;
    const btn = (label, fn, cls = '', cmd = '') => { const b = h('button', { class: cls, cmd: cmd || undefined }, label); b.onclick = act(b, fn); return b; };
    head.replaceChildren(h('div', { class: 'muted', style: { marginBottom: '6px' } }, h('a', { href: '#/deploy' }, '← All apps')),
      pageHeader(app.name, `${app.path}${data.sites.length ? ' · ' + data.sites.map((s) => `${s.domain}${s.path || ''}`).join(', ') : ''}`,
        h('span', { class: 'badge' }, `Laravel ${info.laravel || '?'}`), h('span', { class: 'badge' }, `PHP ${info.php || '?'}`),
        info.maintenance ? h('span', { class: 'badge warn' }, 'maintenance mode') : h('span', { class: 'badge ok' }, 'live'),
        admin ? btn('Re-deploy', async () => redeployDialog(), 'primary', 'git fetch origin && git merge --ff-only origin/<branch>   # as the owner of .git\ncomposer install --no-dev --optimize-autoloader\nphp artisan migrate --force   # only if you tick it\nphp artisan optimize:clear; queue:restart; systemctl reload php-fpm') : null,
        admin ? btn(info.maintenance ? 'Go live' : 'Maintenance mode', async () => { const r = await run(info.maintenance ? 'up' : 'down', info.maintenance ? {} : { confirm: { title: 'Enable maintenance mode?', text: 'Visitors will see a 503 “be right back” page until you switch it off.', label: 'Enable' } }); if (r) toast(r.ok ? (info.maintenance ? 'App is live' : 'Maintenance mode on') : r.output, !r.ok); drawTabs(); }, info.maintenance ? 'primary' : '', artisanCmd(app, info.maintenance ? 'up' : 'down')) : null));
  }

  function drawTabs() {
    content.replaceChildren(tabs([
      { id: 'overview', label: 'Overview', render: overview },
      ...(admin ? [{ id: 'deploys', label: `Deployments${(data.app.redeploys || []).length ? ` (${data.app.redeploys.length})` : ''}`, render: deployments }, { id: 'commands', label: 'Commands', render: commands }, { id: 'env', label: '.env', render: envEditor }, { id: 'logs', label: 'Logs', render: logs }] : []),
      { id: 'settings', label: 'Settings', render: settings },
    ], tabId, (p) => { tabId = p; }));
  }

  function overview() {
    const { info, app } = data;
    const warns = laravelWarnings(info, app);
    const pill = (label, value, level, tip) => h('span', { class: 'badge ' + (level || ''), title: tip || '', style: { marginRight: '6px' } }, `${label}: ${value}`);
    const glance = h('div', { class: 'strip', style: { flexWrap: 'wrap', gap: '6px' } },
      pill('Environment', info.env.appEnv || '?', info.env.appEnv === 'production' ? 'ok' : 'warn'),
      pill('Debug', info.env.debug === 'true' ? 'on' : 'off', info.env.debug === 'true' && info.env.appEnv === 'production' ? 'bad' : (info.env.debug === 'true' ? 'warn' : 'ok'), 'APP_DEBUG shows stack traces to visitors: it must be off in production'),
      pill('Site', info.maintenance ? 'maintenance mode' : 'live', info.maintenance ? 'warn' : 'ok'),
      pill('Queue workers', info.workers.length ? String(info.workers.length) : (['sync', 'null', null, ''].includes(info.env.queue) ? 'not needed' : 'none'), info.workers.length || ['sync', 'null', null, ''].includes(info.env.queue) ? 'ok' : 'warn', info.workers.join(', ')),
      pill('Scheduler', info.scheduler.length ? 'cron entry found' : 'no cron entry', info.scheduler.length ? 'ok' : '', 'Needed only if the app uses scheduled tasks'),
      pill('Config cache', info.configCached ? 'on' : 'off', ''),
      info.git ? pill('Code', `${info.git.branch || '?'} @ ${shortSha(info.git.commit)}${info.git.dirty ? ` (+${info.git.dirty} edited)` : ''}`, info.git.dirty ? 'warn' : '') : null);
    return h('div', {},
      glance,
      warns.length ? h('div', { class: 'card', style: { marginBottom: '14px' } }, h('h2', {}, `Things to look at (${warns.length})`), h('ul', { class: 'note-list', style: { color: 'var(--text)' } }, warns.map((x) => h('li', {}, x)))) : h('div', { class: 'alert', style: { background: 'var(--ok-bg)', color: 'var(--ok)' } }, '✓ No problems detected'),
      h('div', { class: 'two' },
        h('div', { class: 'card' }, h('h2', {}, 'Application'), factsTable(info)),
        h('div', { class: 'card' }, h('h2', {}, 'Domains'), data.sites.length ? h('div', {}, data.sites.map((s) => h('div', { style: { margin: '6px 0' } }, h('a', { href: `#/domains/${s.id}` }, `${s.domain}${s.path || ''}`), s.https ? ' 🔒' : ' (HTTP only)'))) : h('div', { class: 'muted' }, 'No nginx site points at this folder’s public/ directory yet. Adopt it from the Domains page.'),
          h('div', { class: 'muted', style: { marginTop: '12px', fontSize: '12.5px' } }, `artisan commands run as “${app.runUser || 'the SSH user'}”, the owner of storage/, so cache and log files keep the right owner.`))));
  }


  // ---- re-deploy: pull, install, migrate, cache, reload
  async function redeployDialog(presetRef = '', rollbackTo = null) {
    const err = h('div', { class: 'alert crit hidden', role: 'alert', style: { whiteSpace: 'pre-wrap' } });
    const body = h('div', { style: { display: 'grid', gap: '12px' } });
    const ref = h('input', { placeholder: 'current branch', value: presetRef, 'aria-label': 'Branch, tag or commit', autocomplete: 'off', spellcheck: false });
    const checks = {};
    const check = (key, label, hint, on) => { const i = h('input', { type: 'checkbox', checked: !!on }); checks[key] = i; return h('label', { class: 'row', style: { alignItems: 'flex-start', gap: '8px', margin: '4px 0' } }, i, h('span', {}, h('b', {}, label), hint ? h('div', { class: 'muted', style: { fontSize: '12px' } }, hint) : null)); };
    const go = h('button', { class: 'primary', disabled: true }, rollbackTo ? 'Roll back' : 'Re-deploy');
    const show = (m) => { err.textContent = m || ''; err.classList.toggle('hidden', !m); };
    let pv = null;
    async function inspectIt() {
      show(''); go.disabled = true; body.replaceChildren(h('div', { class: 'muted' }, 'Fetching from the repository…'));
      try { pv = await api('/api/laravel/redeploy/preview', { method: 'POST', body: { id, ref: ref.value.trim() } }); } catch (e) { body.replaceChildren(); show(e.message); return; }
      const target = pv.target || ref.value.trim();
      const news = pv.behind > 0;
      const summary = h('div', { class: 'notice' },
        h('div', {}, 'On the server now: ', h('b', {}, `${pv.current}${pv.current === 'HEAD' ? ' (detached)' : ''} @ ${shortSha(pv.sha)}`), ` ${pv.subject}`),
        pv.kind === 'branch' ? h('div', { style: { marginTop: '6px' } }, news ? h('span', {}, h('b', {}, `${pv.behind} new commit${pv.behind === 1 ? '' : 's'}`), ` on origin/${target} (${pv.files} file${pv.files === 1 ? '' : 's'} changed)`) : h('span', { class: 'muted' }, `Nothing new on origin/${target}. You can still re-run the install and cache steps.`)) : h('div', { style: { marginTop: '6px' } }, `Will check out ${pv.kind} `, h('b', {}, target), ` (${shortSha(pv.targetSha)}). The app will be on a fixed version until you deploy a branch again.`),
        pv.commits.length ? h('ul', { class: 'note-list', style: { margin: '8px 0 0', color: 'var(--text)' } }, pv.commits.map((c) => h('li', {}, h('span', { class: 'mono' }, c.slice(0, c.indexOf(' '))), c.slice(c.indexOf(' '))))) : null);
      const warns = [];
      if (pv.fetchError) warns.push(`Could not reach the repository: ${pv.fetchError}. The list above may be out of date.`);
      if (pv.ahead > 0 && pv.kind === 'branch') warns.push(`The server has ${pv.ahead} commit${pv.ahead === 1 ? '' : 's'} that are not on origin/${target}. A fast-forward is impossible, so the re-deploy will stop. Fix it on the server first.`);
      body.replaceChildren(summary, ...warns.map((w) => h('div', { class: 'alert' }, w)),
        h('div', { class: 'field', style: { margin: 0 } }, h('label', {}, 'Branch, tag or commit'), ref, h('div', { class: 'muted', style: { fontSize: '12px' } }, rollbackTo ? 'The commit this app was on before the re-deploy you are undoing.' : 'Leave empty to follow the current branch. Type another branch or a tag to switch to it; press Enter to check it.')),
        h('div', {},
          check('maintenance', 'Maintenance mode while it runs', 'Visitors see a “be right back” page for the duration. Switched off again at the end.', true),
          check('composer', 'Install PHP packages (composer install)', pv.composerChanged ? 'composer.json / composer.lock changed in these commits.' : 'Not changed in these commits. Quick when nothing changed; untick to skip.', true),
          check('npm', 'Build front-end assets (npm ci, npm run build)', pv.packageChanged || pv.frontendChanged ? 'Front-end files changed in these commits.' : 'Only if this app builds its assets on the server. Slow on small servers.', !rollbackTo && (pv.packageChanged || pv.frontendChanged)),
          check('migrate', 'Run database migrations (migrate --force)', rollbackTo ? 'Migrations that already ran are NOT undone by a roll back.' : (pv.newMigrations ? `${pv.newMigrations} new migration file${pv.newMigrations === 1 ? '' : 's'} in these commits. Back up the database first if this is production.` : 'No new migration files in these commits.'), !rollbackTo && pv.newMigrations > 0),
          pv.dirty ? check('discard', `Discard changes made on the server (${pv.dirty} file${pv.dirty === 1 ? '' : 's'})`, 'Tracked files were edited directly on the server. Without this the re-deploy stops and nothing is lost.', false) : null),
        h('div', { class: 'muted', style: { fontSize: '12px' } }, `git, composer and npm run as “${data.info.git && data.info.git.owner ? data.info.git.owner : 'the SSH user'}” (the user who cloned the app); artisan runs as “${data.app.runUser || 'the SSH user'}”. Caches are rebuilt, queue workers restarted and PHP-FPM reloaded at the end.`));
      go.disabled = pv.kind === 'branch' && pv.ahead > 0;
    }
    ref.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inspectIt(); } });
    ref.addEventListener('change', () => inspectIt());
    go.onclick = act(go, async () => {
      show('');
      const opt = (k) => !!(checks[k] && checks[k].checked);
      if (opt('migrate') && data.info.env.appEnv === 'production' && !(await confirmDialog('Run migrations on production?', 'This changes the live database and cannot be undone by a roll back. Make sure you have a backup.', 'Run them', true))) return;
      try {
        const r = await api('/api/laravel/redeploy', { method: 'POST', body: { id, ref: ref.value.trim(), maintenance: opt('maintenance'), composer: opt('composer'), npm: opt('npm'), migrate: opt('migrate'), discard: opt('discard'), rollback: !!rollbackTo } });
        close();
        logModal(rollbackTo ? `Rolling back ${data.app.name}` : `Re-deploying ${data.app.name}`, { url: `/api/jobs/log?id=${r.id}`, onDone: () => { load(true, true).catch(() => {}); } });
      } catch (e) { show(e.message); }
    });
    const close = modal(rollbackTo ? 'Roll back' : 'Re-deploy', h('div', { style: { display: 'grid', gap: '12px' } }, err, body, h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)), { wide: true });
    inspectIt();
  }

  function deployments() {
    const list = (data.app.redeploys || []);
    if (!list.length) return h('div', { class: 'card' }, h('div', { class: 'muted' }, 'No re-deploys from the panel yet. Press “Re-deploy” to pull the latest code, install packages, run migrations and refresh the caches in one step.'));
    const badge = (r) => (r.status === 'ok' ? h('span', { class: 'badge ' + (r.health >= 500 || r.health === 0 ? 'warn' : 'ok') }, r.health >= 500 || r.health === 0 ? 'done, site error' : 'success') : r.status === 'running' ? deployBadge('running') : h('span', { class: 'badge bad' }, 'failed'));
    return h('div', { class: 'card' }, dataTable({
      columns: [
        { key: 'at', label: 'When', phone: 'title', render: (r) => h('span', { title: new Date(r.at).toLocaleString() }, ago(r.at)) },
        { key: 'user', label: 'By', phone: 'hide' },
        { key: 'ref', label: 'Version', render: (r) => h('span', {}, h('span', { class: 'mono' }, r.rollback ? 'rollback → ' : '', /^[0-9a-f]{40}$/.test(r.ref) ? shortSha(r.ref) : r.ref), r.from && r.to && r.from !== r.to ? h('span', { class: 'muted mono' }, `  ${shortSha(r.from)} → ${shortSha(r.to)}`) : (r.to ? h('span', { class: 'muted mono' }, `  ${shortSha(r.to)}`) : null)) },
        { key: 'status', label: 'Result', render: badge },
        { key: 'migrate', label: 'Migrations', phone: 'hide', render: (r) => (r.migrate ? h('span', { class: 'badge' }, 'ran') : h('span', { class: 'muted' }, '–')) },
      ],
      rows: list, empty: '',
      rowActions: (r) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        h('button', { class: 'sm', cmd: 'panel: shows the saved output of that run', onclick: () => logModal(`Re-deploy ${ago(r.at)}`, { url: `/api/jobs/log?id=${r.id}` }) }, 'Log'),
        r.status === 'ok' && r.from && r.to && r.from !== r.to ? h('button', { class: 'sm', cmd: `git checkout --detach ${shortSha(r.from)}   # then composer install, caches, reload`, onclick: () => rollbackDialog(r) }, `Roll back to ${shortSha(r.from)}`) : null),
    }));
  }
  async function rollbackDialog(r) {
    const ok = await confirmDialog('Roll back to the previous version?', `The code goes back to ${shortSha(r.from)} and packages are reinstalled for it. ${r.migrate ? 'That deploy ran database migrations: they are NOT undone, so the old code may not work with the new database. ' : ''}The app stays on that fixed commit until you re-deploy a branch.`, 'Continue', !!r.migrate);
    if (ok) redeployDialog(r.from, r);
  }

  function commands() {
    const out = h('pre', { class: 'out', style: { minHeight: '180px' } }, 'Pick a command. Output appears here.');
    const groups = [
      ['Caches', [['optimize:clear', 'Clear all caches', ''], ['optimize', 'Cache config, routes & views', ''], ['config:clear', 'config:clear', ''], ['config:cache', 'config:cache', ''], ['route:clear', 'route:clear', ''], ['route:cache', 'route:cache', ''], ['view:clear', 'view:clear', ''], ['cache:clear', 'cache:clear', '']]],
      ['Workers & schedule', [['queue:restart', 'Restart queue workers', ''], ['queue:failed', 'List failed jobs', ''], ['schedule:list', 'Show schedule', '']]],
      ['Database', [['migrate:status', 'Migration status', ''], ['migrate', 'Run pending migrations', 'danger']]],
      ['Other', [['storage:link', 'storage:link', ''], ['about', 'About this app', '']]],
    ];
    const exec = async (cmd, label, danger) => {
      out.textContent = `$ php artisan ${cmd}\n…`;
      const r = await run(cmd, danger ? { confirm: { title: 'Run migrations?', text: 'Applies all pending database migrations (migrate --force). Take a database backup first if this is production.', label: 'Run migrations' } } : {});
      if (r) out.textContent = `$ php artisan ${cmd}   (${r.ms} ms, ${r.ok ? 'ok' : 'FAILED'})\n\n${r.output || '(no output)'}`; else out.textContent = 'Cancelled.';
    };
    const fpm = (action) => { const b = h('button', { cmd: `systemctl ${action} ${data.app.fpmUnit || 'php-fpm'}` }, action === 'reload' ? 'Reload PHP-FPM' : 'Restart PHP-FPM'); b.onclick = act(b, async () => { if (action === 'restart' && !(await confirmDialog('Restart PHP-FPM?', 'Requests in flight are interrupted for a moment.', 'Restart'))) return; await api('/api/laravel/fpm', { method: 'POST', body: { id, action } }); toast(`PHP-FPM ${action}ed`); }); return b; };
    return h('div', {}, h('div', { class: 'two' }, groups.map(([title, items]) => h('div', { class: 'card' }, h('h2', {}, title), h('div', { class: 'row' }, items.map(([cmd, label, cls]) => { const b = h('button', { class: cls === 'danger' ? 'danger' : '', cmd: artisanCmd(data.app, cmd) }, label); b.onclick = act(b, () => exec(cmd, label, cls === 'danger')); return b; }))))),
      h('div', { class: 'card', style: { marginTop: '14px' } }, h('h2', {}, 'PHP-FPM', h('span', { class: 'muted' }, data.app.fpmUnit)), h('div', { class: 'row' }, fpm('reload'), fpm('restart')), h('div', { class: 'muted', style: { marginTop: '8px', fontSize: '12.5px' } }, 'Reload after changing PHP code or php.ini so OPcache picks it up.')),
      h('div', { style: { marginTop: '14px' } }, out),
      h('div', { class: 'muted', style: { marginTop: '8px', fontSize: '12px' } }, 'Only a fixed list of safe commands can be run. Destructive ones (migrate:fresh, rollback, db:wipe, db:seed) are deliberately not available.'));
  }

  function envEditor() {
    const card = h('div', { class: 'card' });
    const area = h('textarea', { class: 'editor', rows: 18, spellcheck: false, disabled: true, style: { minHeight: '300px', whiteSpace: 'pre' }, placeholder: 'Values are hidden until you click “Reveal & edit”.' });
    const err = h('div', { class: 'alert crit hidden', role: 'alert', style: { whiteSpace: 'pre-wrap' } });
    const reveal = h('button', { class: 'primary', cmd: 'cat <app>/.env   # shown to you only, recorded in the audit log' }, 'Reveal & edit');
    const save = h('button', { class: 'hidden', cmd: 'cp <app>/.env <app>/.env.bak   # backup\ntee <app>/.env   # writes your text (APP_KEY is protected)' }, 'Save');
    const apply = h('button', { class: 'primary hidden', cmd: 'tee <app>/.env   # writes your text\nphp artisan config:clear; php artisan queue:restart   # so the app and workers read it' }, 'Save & apply');
    const cancel = h('button', { class: 'hidden' }, 'Cancel');
    const show = (m) => { err.textContent = m || ''; err.classList.toggle('hidden', !m); };
    const lock = () => { area.disabled = true; area.value = ''; for (const b of [save, apply, cancel]) b.classList.add('hidden'); reveal.classList.remove('hidden'); show(''); };
    let orig = '';
    reveal.onclick = act(reveal, async () => { const r = await api(`/api/laravel/env?id=${id}`); orig = r.content; area.value = r.content; area.disabled = false; area.focus(); reveal.classList.add('hidden'); for (const b of [save, apply, cancel]) b.classList.remove('hidden'); });
    cancel.onclick = lock;
    // which settings change (names only: values can be secrets)
    const keysOf = (t) => Object.fromEntries(String(t).split('\n').map((l) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
    const changes = () => { const a = keysOf(orig); const b = keysOf(area.value); return { added: Object.keys(b).filter((k) => !(k in a)), removed: Object.keys(a).filter((k) => !(k in b)), changed: Object.keys(b).filter((k) => k in a && a[k] !== b[k]) }; };
    const put = async (applyNow, force, confirmed) => {
      show('');
      if (!confirmed) {
        const c = changes(); const n = c.added.length + c.removed.length + c.changed.length;
        if (!n && area.value === orig) { toast('Nothing changed'); return; }
        if (n && !(await confirmDialog(applyNow ? 'Save and apply these changes?' : 'Save these changes?', [c.changed.length ? `Changed: ${c.changed.join(', ')}` : '', c.added.length ? `Added: ${c.added.join(', ')}` : '', c.removed.length ? `Removed: ${c.removed.join(', ')}` : '', applyNow ? 'The config cache is rebuilt and queue workers restart, so the app uses them at once.' : 'The app keeps its old values until the config cache is rebuilt (use Save & apply for that).'].filter(Boolean).join('\n'), applyNow ? 'Save & apply' : 'Save', false))) return;
      }
      try {
        const r = await api('/api/laravel/env', { method: 'PUT', body: { id, content: area.value, apply: applyNow, force } });
        toast(applyNow ? (r.healthy ? 'Saved. Config cache refreshed and queue workers restarted.' : 'Saved, but a follow-up command failed. See Commands.') : 'Saved to .env (backup: .env.panel-bak)', applyNow && !r.healthy);
        await load(false, true);
      } catch (e) {
        if (/APP_KEY/.test(e.message) && await confirmDialog('APP_KEY is missing', e.message, 'Save anyway')) return put(applyNow, true, true);
        show(e.message);
      }
    };
    save.onclick = act(save, () => put(false));
    apply.onclick = act(apply, () => put(true));
    card.append(
      h('div', { class: 'muted', style: { marginBottom: '10px' } }, h('code', {}, `${data.app.path}/.env`), ' — edited as plain text: comments, order and quoting are kept. A copy of the previous file is saved as ', h('code', {}, '.env.panel-bak'), ' and the file’s owner and permissions are unchanged. Revealing values is recorded in the audit log.'),
      err, area, h('div', { class: 'row', style: { marginTop: '12px' } }, reveal, save, apply, cancel),
      h('div', { class: 'muted', style: { marginTop: '10px', fontSize: '12.5px' } }, h('strong', {}, 'Save'), ' only writes the file (if config is cached, Laravel keeps using the old values until the cache is rebuilt). ', h('strong', {}, 'Save & apply'), ' also runs ', h('code', {}, 'config:clear'), ' (and ', h('code', {}, 'config:cache'), ' if it was cached) and ', h('code', {}, 'queue:restart'), '.'));
    return card;
  }

  function logs() {
    const list = h('div', { class: 'lvlog' }, h('div', { class: 'muted' }, 'Loading…'));
    const status = h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '8px 2px' } });
    const file = h('select', { 'aria-label': 'Log file', onchange: () => refresh() });
    const lines = h('select', { 'aria-label': 'How many lines', onchange: () => refresh() }, [500, 1000, 3000, 5000].map((n) => h('option', { value: n }, `${n} lines`)));
    const filter = h('input', { class: 'grow', placeholder: 'Search (an error message, a class, a request id)…', 'aria-label': 'Search', oninput: () => draw() });
    const follow = h('input', { type: 'checkbox', class: 'switch', id: 'lv-follow', 'aria-label': 'Follow new entries' });
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
    let entries = []; let view = 'all'; const open = new Set();
    function draw() {
      const q = filter.value.trim().toLowerCase();
      const errs = entries.filter((e) => isErrorLevel(e.level)).length; const warns = entries.filter((e) => isWarningLevel(e.level)).length;
      seg.replaceChildren(...[['all', 'All', entries.length], ['errors', 'Errors', errs], ['warnings', 'Warnings and errors', errs + warns]].map(([v, label, n]) => h('button', { class: (view === v ? 'active ' : '') + (v === 'errors' && n ? 'has-failed' : ''), 'aria-pressed': String(view === v), onclick: () => { view = v; draw(); } }, label, h('span', { class: 'cnt' }, String(n)))));
      const pick = { all: () => true, errors: (e) => isErrorLevel(e.level), warnings: (e) => isErrorLevel(e.level) || isWarningLevel(e.level) }[view];
      const shown = entries.filter((e) => pick(e) && (!q || `${e.message}\n${e.trace.join('\n')}`.toLowerCase().includes(q))).reverse(); // newest first
      status.textContent = `${shown.length} of ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}${errs ? ` · ${errs} error${errs === 1 ? '' : 's'}` : ''} · updated ${new Date().toLocaleTimeString()}${follow.checked ? ' · following' : ''}`;
      list.replaceChildren(...(shown.length ? shown.slice(0, 300).map((e, i) => {
        const key = `${e.time}|${e.message.slice(0, 60)}`; const isOpen = open.has(key);
        const sev = isErrorLevel(e.level) ? 'bad' : isWarningLevel(e.level) ? 'warn' : '';
        const full = [`[${e.time}] ${e.env}.${e.level.toUpperCase()}: ${e.message}`, ...e.trace].join('\n');
        return h('details', { class: 'lvrow', open: isOpen, ontoggle: (ev) => { if (ev.target.open) open.add(key); else open.delete(key); } },
          h('summary', {}, h('span', { class: 't mono' }, e.time ? e.time.replace('T', ' ').slice(0, 19) : '…'), h('span', { class: 'badge ' + sev }, e.level || 'earlier'), h('span', { class: 'msg' }, entryTitle(e))),
          h('div', { class: 'lvbody' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('span', { class: 'muted', style: { fontSize: '12px' } }, e.trace.length ? `${e.trace.length} more line${e.trace.length === 1 ? '' : 's'} (stack trace)` : 'No stack trace'), h('button', { class: 'sm', onclick: async () => { try { await navigator.clipboard.writeText(full); toast('Copied'); } catch { toast('Select the text and press Ctrl+C', true); } } }, 'Copy')),
            h('pre', { class: 'out', style: { maxHeight: '45vh', overflow: 'auto', whiteSpace: 'pre-wrap' } }, full)));
      }) : [h('div', { class: 'muted', style: { padding: '8px 2px' } }, entries.length ? 'Nothing matches.' : 'No log entries yet. A healthy app is quiet.')]));
      if (shown.length > 300) list.append(h('div', { class: 'muted', style: { padding: '8px 2px' } }, `Showing the newest 300 of ${shown.length}. Search or pick Errors to narrow it down.`));
    }
    async function refresh() {
      if (!file.value) return;
      try {
        const r = await api(`/api/laravel/logs?id=${id}&file=${encodeURIComponent(file.value)}&lines=${lines.value}`);
        entries = parseLaravelLog(r.output || ''); draw();
      } catch (e) { list.replaceChildren(h('div', { class: 'alert crit' }, e.message)); }
    }
    api(`/api/laravel/logfiles?id=${id}`).then((r) => { file.replaceChildren(...r.files.map((f) => h('option', { value: f.name }, `${f.name} (${fmt.bytes(f.size)})`))); if (!r.files.length) { list.replaceChildren(h('div', { class: 'muted' }, 'No log files in storage/logs yet. A healthy app is quiet.')); return; } refresh(); }).catch((e) => { list.replaceChildren(h('div', { class: 'alert crit' }, e.message)); });
    poll(() => (follow.checked ? refresh() : null), 3000);
    return h('div', {}, h('div', { class: 'toolbar' }, seg, file, lines, h('label', { class: 'row', for: 'lv-follow', style: { gap: '6px' } }, follow, 'Follow'), h('button', { cmd: 'tail -c <size> <app>/storage/logs/<chosen log file>', onclick: refresh }, 'Refresh')),
      h('div', { class: 'toolbar' }, filter), status, list);
  }

  function settings() {
    const { app } = data;
    const forget = h('button', { class: 'danger', cmd: 'panel: forgets this app. The app, its files and its nginx site stay exactly as they are.' }, 'Remove from panel…');
    forget.onclick = async () => { if (await confirmDialog('Remove from the panel?', `${app.name} is only forgotten here. The app, its files and its nginx site stay exactly as they are.`, 'Remove')) try { await api(`/api/laravel?id=${id}`, { method: 'DELETE' }); toast('Removed from the panel'); location.hash = '#/deploy'; } catch (e) { fail(e); } };
    return h('div', { class: 'card' }, kv([['Name', app.name], ['Folder', h('code', {}, app.path)], ['artisan runs as', app.runUser || 'the SSH user'], ['PHP-FPM service', app.fpmUnit], ['Added', `${fmt.date(Date.parse(app.created))} by ${app.createdBy}`]]),
      admin ? h('div', { style: { marginTop: '14px' } }, forget) : null);
  }

  load().then(() => { try { if (sessionStorage.getItem('laravel.redeploy') === id) { sessionStorage.removeItem('laravel.redeploy'); if (admin) redeployDialog(); } } catch { /* ignore */ } })
    .catch((e) => { root.replaceChildren(h('div', { class: 'notice' }, e.message), h('p', {}, h('a', { href: '#/deploy' }, '← Back to apps'))); });
  poll(async () => { await load(false); }, 15000);
  return root;
}
