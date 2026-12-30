'use strict';
// The queue a backend uses: see server/lib/claudeworker.js. Shown on the Claude page.

function workerCopyBlock(text) {
  return h('div', { style: { marginBottom: '8px' } }, h('pre', { class: 'out', style: { whiteSpace: 'pre-wrap' } }, text),
    h('button', { type: 'button', class: 'sm', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select the text and copy it', true); } } }, 'Copy'));
}

/** The fields for a database on the person's computer: the SQL to run there and the tunnel command, rebuilt as they type. */
function workerComputerFields(sv) {
  const password = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 55]).join('');
  const input = (value, extra = {}) => h('input', { class: 'mono', value, oninput: () => render(), ...extra });
  const database = input('', { placeholder: 'your database name in WAMP' });
  const kind = h('select', { onchange: () => render() }, h('option', { value: 'mariadb' }, 'MariaDB'), h('option', { value: 'mysql' }, 'MySQL'));
  const pcPort = input('3306', { type: 'number' });
  const serverPort = input('13306', { type: 'number' });
  const user = input('claude_worker');
  const pass = input('', { type: 'password', autocomplete: 'off' });
  const keyFile = input('', { placeholder: 'C:\\keys\\my-server.pem' });
  const steps = h('div', {});
  let saved = false;
  function render() {
    const pw = pass.value || password;
    const name = user.value || 'claude_worker';
    const how = kind.value === 'mysql' ? `IDENTIFIED WITH mysql_native_password BY '${pw}'` : `IDENTIFIED BY '${pw}'`;
    const sql = [`USE \`${database.value || 'YOUR_DATABASE'}\`;`,
      'CREATE TABLE IF NOT EXISTS claude_jobs (', '  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,', '  prompt MEDIUMTEXT NOT NULL,',
      "  status ENUM('pending','running','done','failed') NOT NULL DEFAULT 'pending',", '  result MEDIUMTEXT,', '  error TEXT,',
      '  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,', '  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,', '  KEY pending (status, id)', ') CHARACTER SET utf8mb4;',
      ...['localhost', '127.0.0.1'].flatMap((host) => [`CREATE USER IF NOT EXISTS '${name}'@'${host}' ${how};`, `GRANT SELECT, UPDATE ON claude_jobs TO '${name}'@'${host}';`])].join('\n');
    const key = keyFile.value.replace(/"/g, '');
    const tunnel = `ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 ${key ? `-i "${key}" ` : ''}${sv.port && sv.port !== 22 ? `-p ${sv.port} ` : ''}-R 127.0.0.1:${serverPort.value}:127.0.0.1:${pcPort.value} ${sv.username || 'user'}@${sv.host || 'server'}`;
    steps.replaceChildren(...[
      h('p', {}, h('b', {}, '1. '), saved ? 'The table and user are already set up. Run this again only if you change the name or password.' : 'In phpMyAdmin on your computer, run this once (SQL tab):'),
      saved && !pass.value ? null : workerCopyBlock(sql),
      kind.value === 'mysql' ? h('p', { class: 'muted', style: { fontSize: '12px' } }, 'MySQL 8.4 and newer have mysql_native_password switched off: add mysql_native_password=ON under [mysqld] in my.ini and restart it first.') : null,
      h('p', {}, h('b', {}, '2. '), 'In a terminal on your computer, run this and keep the window open:'),
      workerCopyBlock(tunnel),
      h('p', {}, h('b', {}, '3. '), 'Then install the worker below.'),
    ].filter(Boolean));
  }
  const field = (label, el) => h('div', { class: 'field' }, h('label', {}, label), el);
  const node = h('div', {}, field('Database name in WAMP', database), field('WAMP runs', kind), field('WAMP database port', pcPort), field('Port to use on the server', serverPort),
    field('Worker’s database user', user), field('Its password', pass), field('Your SSH key file on this computer (optional)', keyFile), steps);
  render();
  return {
    node,
    values: () => ({ database: database.value, port: Number(serverPort.value), dbUser: user.value, dbPassword: saved ? pass.value : pass.value || password }),
    fill: (s) => {
      saved = s.location === 'computer';
      if (saved) { database.value = s.database; serverPort.value = String(s.port); user.value = s.user; }
      pass.placeholder = saved ? 'leave empty to keep the saved one' : 'leave empty to use the one in the SQL below';
      render();
    },
  };
}

function claudeWorkerCard(sv) {
  const box = h('div', { class: 'card', style: { marginBottom: '14px' } });
  const body = h('div', {});
  const list = h('div', {});
  let timer = null;
  onLeave(() => clearTimeout(timer));

  const database = h('select', {});
  const where = h('select', { onchange: () => showWhere() }, h('option', { value: 'server' }, 'On this server'), h('option', { value: 'computer' }, 'On my own computer (WAMP), through an SSH tunnel: for testing'));
  const pc = workerComputerFields(sv);
  const serverField = h('div', {});
  let serverDbs = [];
  const showWhere = () => { const own = where.value === 'computer'; pc.node.classList.toggle('hidden', !own); serverField.classList.toggle('hidden', own); };
  const signIn = h('select', { onchange: () => showSignIn() }, h('option', { value: 'key' }, 'Anthropic API key: for production'), h('option', { value: 'plan' }, 'Pro or Max sign-in on this server: for your own testing'));
  const keyField = h('div', { class: 'field' });
  const planNote = h('div', { class: 'alert warn', style: { marginBottom: '10px' } }, 'For testing with prompts you send yourself. Switch to an API key before production: answering your app’s users from a Pro or Max plan breaks Anthropic’s terms and can get the account restricted. Jobs count against your plan’s usage limits, and fail when the limit is reached or the sign-in expires. Sign in first (Setup, above).');
  const showSignIn = () => { keyField.classList.toggle('hidden', signIn.value !== 'key'); planNote.classList.toggle('hidden', signIn.value !== 'plan'); };
  const apiKey = h('input', { type: 'password', autocomplete: 'off', placeholder: 'sk-ant-api…' });
  const job = async (title, url, payload) => {
    try { const r = await api(url, { method: 'POST', body: payload || {} }); apiKey.value = ''; logModal(title, { url: `/api/jobs/log?id=${r.id}`, onDone: load }); } catch (e) { fail(e); }
  };
  const target = () => (where.value === 'computer' ? { location: 'computer', ...pc.values() } : { location: 'server', database: database.value });
  const testPrompt = h('input', { placeholder: 'Test prompt, for example: say hello in five words', style: { flex: '1 1 240px' }, 'aria-label': 'Test prompt' });

  const viewJob = (j) => modal(`Job #${j.id}`, h('div', {}, h('p', { style: { whiteSpace: 'pre-wrap' } }, j.prompt), h('pre', { class: 'out', style: { whiteSpace: 'pre-wrap' } }, j.status === 'failed' ? j.error : j.result)),
    { wide: true, actions: [{ label: 'Close', onclick: (c) => c() }] });
  const short = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

  const showJobs = (s) => {
    const kept = list.querySelector('.jobs-scroll');
    const top = kept ? kept.scrollTop : 0; // the list is redrawn while jobs run: stay where the reader is
    const table = h('div', { class: 'tablewrap jobs-scroll' }, h('table', { class: 'stack' },
      h('thead', {}, h('tr', {}, ['#', 'Prompt', 'Status', 'Added', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, s.jobs.map((j) => h('tr', {},
        h('td', { class: 'num', 'data-label': '#' }, String(j.id)),
        h('td', { class: 'wrap st-title' }, short(j.prompt, 100), j.status === 'failed' ? h('div', { class: 'job-error' }, short(j.error, 120)) : null),
        h('td', { 'data-label': 'Status' }, h('span', { class: 'badge ' + (j.status === 'done' ? 'ok' : j.status === 'failed' ? 'bad' : 'warn') }, j.status)),
        h('td', { 'data-label': 'Added' }, j.createdAt),
        h('td', { class: 'num cell-actions' }, j.result || j.error ? h('button', { class: 'sm', onclick: () => viewJob(j) }, 'View') : null))))));
    list.replaceChildren(...[
      s.error ? h('div', { class: 'notice' }, s.error) : null,
      s.jobs.length ? table : null,
    ].filter(Boolean));
    table.scrollTop = top;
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
    serverDbs = dbs;
    database.replaceChildren(...dbs.map((d) => h('option', { value: d, selected: d === s.database }, d)));
    serverField.replaceChildren(serverDbs.length ? h('div', { class: 'field' }, h('label', {}, 'Database your backend uses'), database)
      : h('div', { class: 'notice' }, 'This needs MariaDB / MySQL running on this server, with a database of your own (Databases page).'));
    if (s.location) where.value = s.location;
    pc.fill(s);
    showWhere();
    if (s.auth) signIn.value = s.auth;
    keyField.replaceChildren(h('label', {}, 'Anthropic API key'), apiKey,
      h('div', { class: 'muted', style: { fontSize: '12px' } }, `${s.auth === 'key' ? 'Leave empty to keep the saved key. ' : ''}Kept on the server in a root-only file, not in the panel. Jobs are billed to this key: set a spend limit in the Claude Console.`));
    showSignIn();
    body.replaceChildren(...[
      s.installed ? h('p', {}, h('span', { class: 'badge ' + (s.active ? 'ok' : 'bad') }, s.active ? 'running' : 'stopped'), ` watching ${s.database}.claude_jobs, signed in with ${s.auth === 'plan' ? 'the Pro / Max plan' : 'an API key'}`) : null,
      h('div', {},
        h('div', { class: 'field' }, h('label', {}, 'Where is the database?'), where),
        serverField, pc.node,
        h('div', { class: 'field' }, h('label', {}, 'Claude signs in with'), signIn),
        keyField, planNote,
        h('div', { class: 'row', style: { gap: '8px' } },
          h('button', { class: 'primary', cmd: 'create claude_jobs; install and start panel-claude-worker.service', onclick: () => {
            if (signIn.value === 'plan') { confirmDialog('Run the worker on your Pro or Max plan?', 'For testing with your own prompts. Do not let your app’s users send prompts through it: switch to an API key for production.', 'This is for testing', false).then((ok) => { if (ok) job('Installing the worker', '/api/claude/worker/install', { ...target(), auth: 'plan' }); }); return; }
            job('Installing the worker', '/api/claude/worker/install', { ...target(), auth: 'key', apiKey: apiKey.value });
          } }, s.installed ? 'Update worker' : 'Install worker'),
          s.installed ? h('button', { class: 'danger', cmd: 'systemctl disable --now panel-claude-worker', onclick: async () => {
            if (await confirmDialog('Remove the worker?', 'Your backend’s prompts will stay pending. The claude_jobs table is kept.', 'Remove')) job('Removing the worker', '/api/claude/worker/remove');
          } }, 'Remove worker') : null)),
      s.location === 'computer' ? h('div', { style: { margin: '12px 0' } }, h('p', {}, 'To test, run this in phpMyAdmin on your computer, then press Refresh:'), workerCopyBlock("INSERT INTO claude_jobs (prompt) VALUES ('say hello in five words');"), h('button', { onclick: refreshJobs }, 'Refresh')) : null,
      s.installed && s.location === 'server' ? h('div', { class: 'row', style: { gap: '8px', margin: '12px 0' } }, testPrompt, h('button', { onclick: async () => {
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
