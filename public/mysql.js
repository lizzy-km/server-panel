'use strict';
/* MySQL / MariaDB panel: connect to WAMP, XAMPP or a server's database (through SSH) and manage it with clicks, like phpMyAdmin. */

const MY = { id: null, db: null, table: null, tab: 'databases', tableTab: 'browse', conn: null };
const myApi = (path, opts) => api(path, opts);
const post = (path, body) => api(path, { method: 'POST', body });
const fmtB = (n) => fmt.bytes(Number(n) || 0);
const qs = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
const ident = (n) => `\`${String(n).replace(/`/g, '``')}\``;

/** A result grid. rows: arrays; columns: [{name, numeric, binary}] */
function sqlGrid(columns, rows, { sortable, onSort, sort, rowActions } = {}) {
  const head = h('tr', {}, ...columns.map((c) => h('th', { class: sortable ? 'sortable' : '', title: sortable ? 'Sort by this column' : '', onclick: sortable ? () => onSort(c.name) : null }, c.name, sort && sort.col === c.name ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')), rowActions ? h('th', {}, '') : null);
  const body = rows.map((r, i) => h('tr', {}, ...r.map((v, j) => (v === null ? h('td', { class: 'null' }, 'NULL') : h('td', { class: columns[j].numeric ? 'num' : '', title: String(v).length > 60 ? String(v).slice(0, 2000) : '' }, String(v).length > 300 ? `${String(v).slice(0, 300)}…` : v))), rowActions ? h('td', { style: { whiteSpace: 'nowrap' } }, rowActions(r, i)) : null));
  return h('div', { class: 'sqlgrid-wrap' }, h('table', { class: 'sqlgrid' }, h('thead', {}, head), h('tbody', {}, body)));
}

// ------------------------------------------------------------------ page entry

function pageMysql() {
  const arg = routeArgs()[0];
  if (arg) { if (MY.id !== arg) { MY.id = arg; MY.db = null; MY.table = null; MY.tab = 'databases'; } return pageMysqlWorkspace(arg); }
  MY.id = null;
  return pageMysqlConnections();
}

// ------------------------------------------------------------------ connections

const mysqlTests = {}; // connection id -> { ok, text }: the last Test, kept until the page is reloaded
function pageMysqlConnections() {
  const root = h('div', {});
  const box = h('div', {});
  const quick = h('div', { class: 'card', style: { marginTop: '14px' } });
  const remoteCard = h('div', { class: 'card', style: { marginTop: '14px' } });
  root.append(pageHeader('MySQL', 'Connect to WAMP, XAMPP or any MySQL / MariaDB server and manage it from here', h('button', { class: 'primary', cmd: 'panel: opens the form to save a database connection', onclick: () => connectionDialog(null, load) }, 'Add connection')), box, quick, remoteCard);

  async function load() {
    const [c, s] = await Promise.all([myApi('/api/mysql/connections'), myApi('/api/servers')]);
    const servers = s.servers.filter((x) => x.kind === 'ssh');
    box.replaceChildren(c.connections.length ? h('div', { class: 'items' }, c.connections.map((x) => itemCard({
      title: h('a', { href: `#/mysql/${x.id}` }, x.name),
      badge: x.via ? h('span', { class: 'badge ok', title: 'The database is reached through the SSH connection to this server' }, `SSH: ${(servers.find((v) => v.id === x.via) || { name: '?' }).name}`) : h('span', { class: 'badge', title: 'The panel connects to the database directly' }, 'direct'),
      sub: h('span', { class: 'mono' }, `${x.user}@${x.host}:${x.port}`),
      meta: [x.database ? ['Database', x.database] : null, x.tls ? ['TLS', 'on'] : null, mysqlTests[x.id] ? ['Last test', h('span', {}, h('span', { class: 'badge ' + (mysqlTests[x.id].ok ? 'ok' : 'bad'), style: { marginRight: '6px' } }, mysqlTests[x.id].ok ? '✓' : '✗'), mysqlTests[x.id].text)] : null],
      actions: [
        h('button', { class: 'sm primary', cmd: 'sql: SELECT VERSION(), CURRENT_USER()   -- connects and shows the databases', onclick: () => { location.hash = `#/mysql/${x.id}`; } }, 'Open'),
        (() => { const t = h('button', { class: 'sm', cmd: 'sql: SELECT VERSION(), CURRENT_USER()   -- connects with the saved password, shows the result and disconnects' }, 'Test'); t.onclick = act(t, async () => { try { const r = await post('/api/mysql/test', { id: x.id, name: '(test)', host: x.host, port: x.port, user: x.user, database: x.database, via: x.via, tls: x.tls }); mysqlTests[x.id] = { ok: true, text: `${r.version} · ${r.ms} ms` }; } catch (e) { mysqlTests[x.id] = { ok: false, text: e.message }; } load(); }); return t; })(),
        h('button', { class: 'sm', cmd: 'panel: edit the saved connection details', onclick: () => connectionDialog(x, load, servers) }, 'Edit'),
        actionMenu([{ label: 'Remove connection…', cls: 'danger', cmd: 'panel: forgets this connection and its stored password. Nothing changes in the database.', onclick: async () => {
          if (await confirmDialog('Remove this connection?', `${x.name} is forgotten (its password is deleted from the panel). The database itself is not touched.`, 'Remove')) try { await myApi(`/api/mysql/connections?id=${x.id}`, { method: 'DELETE' }); load(); } catch (e) { fail(e); }
        } }]),
      ],
    }))) : h('div', { class: 'card empty' }, 'No connections yet. Use “Look for a local database” below, or Add connection.'));
    box.dataset.servers = JSON.stringify(servers);
    remoteCard.replaceChildren(...ownComputerDb(servers, load));
  }

  const find = h('button', { class: 'primary', cmd: 'panel: tries 127.0.0.1 on ports 3306, 3307, 3308 and 3309 with user root and an empty password (the WAMP / XAMPP defaults). Nothing is changed.' }, 'Look for a local database');
  const found = h('div', { style: { marginTop: '10px' } });
  find.onclick = act(find, async () => {
    found.replaceChildren(h('div', { class: 'muted' }, 'Looking…'));
    const r = await myApi('/api/mysql/detect-local');
    if (!r.found.length) return found.replaceChildren(h('div', { class: 'alert warn' }, 'Nothing is listening on 127.0.0.1:3306–3309. Start WAMP / XAMPP (the MySQL or MariaDB service must be green), then try again.'));
    found.replaceChildren(...r.found.map((f) => h('div', { class: 'row', style: { justifyContent: 'space-between', padding: '8px 0', borderTop: '1px solid var(--line)' } },
      h('div', {}, h('strong', {}, `127.0.0.1:${f.port}`), ' ', f.ok ? h('span', { class: 'badge ok' }, `found: ${f.version}`) : h('span', { class: 'badge warn' }, 'needs a password'), !f.ok ? h('div', { class: 'muted', style: { fontSize: '12.5px' } }, f.error) : null),
      h('button', { class: 'sm primary', cmd: 'panel: saves this connection (root' + (f.ok ? ', empty password' : ', you type the password') + ') and opens it', onclick: () => connectionDialog({ name: `Local MySQL :${f.port}`, host: '127.0.0.1', port: f.port, user: 'root', via: '' }, async (c) => { await load(); if (c) location.hash = `#/mysql/${c.id}`; }, JSON.parse(box.dataset.servers || '[]'), { isNew: true }) }, 'Save & open'))));
  });
  quick.append(h('h2', {}, 'WAMP / XAMPP on this computer'), h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'The panel talks to the database directly (port 3306). WAMP and XAMPP usually have a user “root” with no password. Use a password and a limited user for anything that matters.'), find, found);
  load().catch(fail);
  return root;
}

/** A database on the user's own computer, for a panel that runs on a production server: the computer opens a reverse SSH tunnel to a managed server, and the panel reaches it from there. */
function ownComputerDb(servers, load) {
  const head = [h('h2', {}, 'Database on my own computer'), h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'A panel running on a server cannot see a database on your PC. Open a reverse SSH tunnel from your PC to one of your servers: the database then appears on that server’s own 127.0.0.1, and the panel reaches it through the usual SSH connection. Nothing is opened to the internet.')];
  if (!servers.length) return [...head, h('div', { class: 'alert warn' }, 'Add a server first (Servers page): the tunnel ends on one of your servers.')];
  const sel = h('select', {}, ...servers.map((x) => h('option', { value: x.id }, x.name)));
  const local = h('input', { type: 'number', value: 3306, style: { width: '110px' } });
  const remote = h('input', { type: 'number', value: 13306, style: { width: '110px' } });
  const keyPath = h('input', { placeholder: 'C:\\Users\\you\\.ssh\\server.pem  (optional)', style: { width: '100%' } });
  const cmdBox = h('pre', { class: 'out', style: { userSelect: 'all', whiteSpace: 'pre-wrap' } });
  const cur = () => servers.find((x) => x.id === sel.value) || servers[0];
  const sync = () => {
    const sv = cur(); const lp = Number(local.value) || 3306; const rp = Number(remote.value) || 13306;
    const kp = keyPath.value.trim();
    cmdBox.textContent = `ssh -N -o ExitOnForwardFailure=yes ${kp ? `-i "${kp.replace(/"/g, '')}" ` : ''}-R 127.0.0.1:${rp}:127.0.0.1:${lp} ${sv.port && sv.port !== 22 ? `-p ${sv.port} ` : ''}${sv.username}@${sv.host}`;
  };
  [sel, local, remote, keyPath].forEach((el) => el.addEventListener('input', sync)); sync();
  const add = h('button', { class: 'primary', cmd: 'panel: saves a connection to 127.0.0.1 on that server (where the tunnel ends); you type the database user and password' }, 'Add this connection');
  add.onclick = () => connectionDialog({ name: 'Database on my computer', host: '127.0.0.1', port: Number(remote.value) || 13306, user: 'root', via: sel.value }, async () => { await load(); }, servers, { isNew: true });
  const field = (l, el) => h('div', { class: 'field' }, h('label', {}, l), el);
  return [...head,
    h('div', { class: 'grid2' }, field('Tunnel ends on server', sel), h('div', { class: 'row', style: { gap: '10px' } }, field('Port on my PC', local), field('Port on the server', remote))),
    field('Private key file on my PC (the key this panel uses to log in to that server; your PC’s own key is rarely authorized there)', keyPath),
    h('p', { class: 'muted', style: { fontSize: '12.5px' } }, '1. Run this on your PC and keep it open (or use autossh to keep it up):'), cmdBox,
    h('p', { class: 'muted', style: { fontSize: '12.5px' } }, '2. Then add the connection. The database must accept the user you give from 127.0.0.1 (a local WAMP / XAMPP “root” does). Use a password and a limited user for anything that matters.'), add];
}

function connectionDialog(existing, done, servers, { isNew } = {}) {
  const edit = existing && existing.id && !isNew;
  const f = {
    name: h('input', { value: (existing && existing.name) || '', placeholder: 'My WAMP' }),
    host: h('input', { value: (existing && existing.host) || '127.0.0.1' }),
    port: h('input', { type: 'number', value: (existing && existing.port) || 3306, style: { width: '110px' } }),
    user: h('input', { value: (existing && existing.user) || 'root', autocomplete: 'off' }),
    password: h('input', { type: 'password', autocomplete: 'new-password', placeholder: edit && existing.hasPassword ? 'unchanged (type to replace)' : 'empty for WAMP / XAMPP defaults' }),
    database: h('input', { value: (existing && existing.database) || '', placeholder: 'optional' }),
    tls: h('input', { type: 'checkbox', checked: !!(existing && existing.tls) }),
    via: h('select', {}, h('option', { value: '' }, 'Directly from the panel (this computer)'), ...(servers || []).map((x) => h('option', { value: x.id, selected: existing && existing.via === x.id }, `Through SSH on ${x.name} (its own 127.0.0.1)`))),
  };
  const err = h('div', { class: 'alert crit hidden', role: 'alert', style: { whiteSpace: 'pre-wrap' } });
  const field = (l, el, hint) => h('div', { class: 'field' }, h('label', {}, l), el, hint ? h('div', { class: 'muted', style: { fontSize: '12px' } }, hint) : null);
  const body = () => ({ name: f.name.value.trim(), host: f.host.value.trim(), port: Number(f.port.value), user: f.user.value, database: f.database.value.trim(), tls: f.tls.checked, via: f.via.value, ...(f.password.value !== '' || !edit ? { password: f.password.value } : {}) });
  const pwOpt = secretOption('this password');
  const test = h('button', { cmd: 'sql: SELECT VERSION(), CURRENT_USER()   -- a one-off connection, nothing is saved' }, 'Test connection');
  test.onclick = act(test, async () => { err.classList.add('hidden'); try { const r = await post('/api/mysql/test', { ...body(), id: edit ? existing.id : undefined, password: f.password.value !== '' || !edit ? f.password.value : '__keep__' }); toast(`Connected: ${r.version} as ${r.currentUser} (${r.ms} ms)`); } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); } });
  const go = h('button', { class: 'primary', cmd: 'panel: saves the connection (the password is stored encrypted)' }, edit ? 'Save' : 'Save connection');
  go.onclick = act(go, async () => {
    err.classList.add('hidden');
    try {
      const b = body(); if (b.password) b.password = await pwOpt.wrap(b.password);
      const r = edit ? await myApi('/api/mysql/connections', { method: 'PUT', body: { id: existing.id, ...b } }) : await post('/api/mysql/connections', b); close(); toast('Saved'); done(r.connection);
    } catch (e) { await pwOpt.discard(); err.textContent = e.message; err.classList.remove('hidden'); }
  });
  const close = modal(edit ? `Edit ${existing.name}` : 'Add a database connection', h('div', {}, err,
    field('Name', f.name), h('div', { class: 'grid2' }, field('Host', f.host, 'For WAMP / XAMPP: 127.0.0.1'), field('Port', f.port)),
    h('div', { class: 'grid2' }, field('User', f.user), field('Password', f.password)), pwOpt.el,
    field('Default database (optional)', f.database), field('How to reach it', f.via, 'Through SSH uses the managed server’s own network: its database never needs to be open to the internet.'),
    h('label', { class: 'row', style: { margin: '6px 0' } }, f.tls, 'Use TLS (encrypted connection; for databases on other machines)'),
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), test, go)), { wide: true });
}

// ------------------------------------------------------------------ workspace

function pageMysqlWorkspace(id) {
  const root = h('div', {});
  const content = h('div', {});
  const head = h('div', {});
  root.append(head, content);
  const tabs = [['databases', 'Databases'], ['sql', 'SQL'], ['users', 'Users'], ['server', 'Server']];
  const go = (tab) => { MY.tab = tab; draw(); };
  function drawHead(conn) {
    head.replaceChildren(h('div', { class: 'muted', style: { marginBottom: '6px' } }, h('a', { href: '#/mysql' }, '← All connections')),
      pageHeader(conn ? conn.name : 'MySQL', conn ? `${conn.user}@${conn.host}:${conn.port}${conn.via ? ' (through SSH)' : ''}` : ''),
      h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([t, l]) => h('button', { role: 'tab', class: t === MY.tab ? 'active' : '', onclick: () => go(t) }, l))));
  }
  async function draw() {
    drawHead(MY.conn);
    content.replaceChildren(h('div', { class: 'muted' }, 'Loading…'));
    try { await ({ databases: tabDatabases, sql: tabSql, users: tabUsers, server: tabServer })[MY.tab](content, id); } catch (e) { content.replaceChildren(h('div', { class: 'alert crit', style: { whiteSpace: 'pre-wrap' } }, e.message), h('button', { onclick: draw }, 'Try again')); }
  }
  myApi('/api/mysql/connections').then((r) => { MY.conn = r.connections.find((c) => c.id === id) || null; if (MY.conn && MY.conn.database && !MY.db) MY.db = MY.conn.database; draw(); }).catch(fail);
  drawHead(null);
  return root;
}

// ---- databases + tables
async function tabDatabases(content, id) {
  const { databases } = await myApi(`/api/mysql/databases?id=${id}`);
  const sysNames = new Set(['information_schema', 'mysql', 'performance_schema', 'sys']);
  databases.sort((a, b) => (sysNames.has(a.name) ? 1 : 0) - (sysNames.has(b.name) ? 1 : 0) || a.name.localeCompare(b.name));
  const treeQ = h('input', { placeholder: 'Filter…', 'aria-label': 'Filter databases', class: databases.length > 10 ? '' : 'hidden', style: { width: '100%', margin: '8px 0' }, oninput: () => { const n = treeQ.value.trim().toLowerCase(); for (const b of tree.querySelectorAll('button[data-db]')) b.classList.toggle('hidden', !!n && !b.dataset.db.toLowerCase().includes(n)); } });
  const tree = h('div', { class: 'card dbtree' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('strong', {}, 'Databases'), h('button', { class: 'sm primary', cmd: 'panel: opens the form to create a database', onclick: () => newDatabaseDialog(id, () => draw2()) }, 'New')), treeQ,
    ...databases.map((d) => h('button', { 'data-db': d.name, class: `sm${MY.db === d.name ? ' primary' : ''}${sysNames.has(d.name) && MY.db !== d.name ? ' sysdb' : ''}`, title: `${d.tables} tables, ${fmtB(d.bytes)}`, cmd: `sql: SELECT table_name, engine, table_rows ... FROM information_schema.tables WHERE table_schema = '${d.name}'`, onclick: () => { MY.db = d.name; MY.table = null; draw2(); } }, d.name, h('span', { class: 'muted', style: { float: 'right' } }, d.tables))));
  const main = h('div', {});
  content.replaceChildren(h('div', { class: 'dbsplit' }, tree, main));
  async function draw2() { await tabDatabases(content, id).catch(fail); }
  if (!MY.db || !databases.some((d) => d.name === MY.db)) { main.replaceChildren(h('div', { class: 'card' }, h('h2', {}, 'Choose a database'), h('p', { class: 'muted' }, 'Pick one on the left to see its tables, or create a new one.'), dataTable({ columns: [{ key: 'name', label: 'Name' }, { key: 'collation', label: 'Collation' }, { key: 'tables', label: 'Tables', num: true }, { key: 'bytes', label: 'Size', render: (d) => fmtB(d.bytes) }], rows: databases, empty: '' }))); return; }
  const dbInfo = databases.find((d) => d.name === MY.db);
  if (MY.table) return tableView(main, id, MY.db, MY.table, draw2);
  const { tables } = await myApi(`/api/mysql/tables?id=${id}&db=${encodeURIComponent(MY.db)}`);
  const export_ = h('button', { class: 'sm', cmd: `sql: SHOW CREATE TABLE ...; SELECT * FROM <each table> ...   -- written to a .sql.gz file you download`, onclick: () => exportDialog(id, MY.db, tables) }, 'Export');
  const import_ = h('button', { class: 'sm', cmd: 'sql: runs the statements of your .sql file inside this database (a safety export is saved first)', onclick: () => importDialog(id, MY.db, draw2) }, 'Import');
  const drop = h('button', { class: 'sm danger', disabled: dbInfo.system, cmd: `sql: DROP DATABASE ${ident(MY.db)}`, onclick: async () => { if (await typedConfirm('Drop database', `Permanently deletes ${MY.db} and everything in it. Export it first if you may need it.`, MY.db, 'Drop database')) try { await myApi(`/api/mysql/databases?${qs({ id, name: MY.db, confirm: MY.db })}`, { method: 'DELETE' }); toast('Database dropped'); MY.db = null; draw2(); } catch (e) { fail(e); } } }, 'Drop');
  main.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h2', {}, `${MY.db} `, h('span', { class: 'muted', style: { fontSize: '13px' } }, `${tables.length} tables · ${dbInfo.collation}`)), h('span', { class: 'row' }, export_, import_, drop)),
    tables.length ? dataTable({
      columns: [{ key: 'name', label: 'Table', phone: 'title', render: (t) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); MY.table = t.name; MY.tableTab = 'browse'; draw2(); } }, t.name, t.view ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'view') : null) }, { key: 'engine', label: 'Engine', phone: 'hide' }, { key: 'rows', label: 'Rows', num: true, render: (t) => (t.rows === null ? '–' : `~${t.rows}`) }, { key: 'bytes', label: 'Size', num: true, render: (t) => fmtB(t.bytes) }, { key: 'collation', label: 'Collation', phone: 'hide' }],
      rows: tables, empty: '',
      rowActions: (t) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        h('button', { class: 'sm', cmd: `sql: SELECT * FROM ${ident(MY.db)}.${ident(t.name)} LIMIT 50`, onclick: () => { MY.table = t.name; MY.tableTab = 'browse'; draw2(); } }, 'Browse'),
        h('button', { class: 'sm', cmd: `sql: SHOW FULL COLUMNS FROM ${ident(t.name)}; SHOW INDEX FROM ${ident(t.name)}; SHOW CREATE TABLE ${ident(t.name)}`, onclick: () => { MY.table = t.name; MY.tableTab = 'structure'; draw2(); } }, 'Structure')),
    }) : h('div', { class: 'empty' }, 'This database has no tables yet. Use the SQL tab to create one, or Import a .sql file.')));
}

async function tableView(main, id, db, table, back) {
  const bar = h('div', { class: 'row', style: { justifyContent: 'space-between', marginBottom: '10px' } }, h('h2', { style: { margin: 0 } }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); MY.table = null; back(); } }, db), ' / ', table),
    h('span', { class: 'row' }, [['browse', 'Browse'], ['structure', 'Structure'], ['operations', 'Operations']].map(([t, l]) => h('button', { class: `sm${MY.tableTab === t ? ' primary' : ''}`, onclick: () => { MY.tableTab = t; tableView(main, id, db, table, back); } }, l))));
  const body = h('div', { class: 'card' });
  main.replaceChildren(bar, body);
  if (MY.tableTab === 'structure') return structureTab(body, id, db, table);
  if (MY.tableTab === 'operations') return operationsTab(body, id, db, table, back);
  return browseTab(body, id, db, table);
}

const BROWSE = { page: 1, pageSize: 50, sort: null, filters: [] };
async function browseTab(body, id, db, table) {
  const st = BROWSE;
  const r = await post('/api/mysql/browse', { id, db, table, page: st.page, pageSize: st.pageSize, sort: st.sort && st.sort.col, dir: st.sort && st.sort.dir, filters: st.filters });
  const redraw = () => browseTab(body, id, db, table).catch(fail);
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  // filter bar
  const col = h('select', {}, r.columns.map((c) => h('option', { value: c.name }, c.name)));
  const op = h('select', {}, [['=', 'equals'], ['!=', 'is not'], ['like', 'contains (use %)'], ['notlike', 'does not match'], ['>', '>'], ['<', '<'], ['null', 'is NULL'], ['notnull', 'is not NULL']].map(([v, l]) => h('option', { value: v }, l)));
  const val = h('input', { placeholder: 'value' });
  const addF = h('button', { class: 'sm', cmd: `sql: SELECT * FROM ${ident(table)} WHERE <column> <operator> '<value>' LIMIT ${r.pageSize}`, onclick: () => { st.filters.push({ col: col.value, op: op.value, value: val.value }); st.page = 1; redraw(); } }, 'Add filter');
  const filterBar = h('div', { class: 'row', style: { marginBottom: '8px', flexWrap: 'wrap' } }, col, op, val, addF, ...st.filters.map((f, i) => h('span', { class: 'chip' }, `${f.col} ${f.op}${f.op.includes('null') ? '' : ` ${f.value}`}`, h('button', { class: 'sm', style: { marginLeft: '6px' }, onclick: () => { st.filters.splice(i, 1); st.page = 1; redraw(); } }, '✕'))));
  const ins = h('button', { class: 'sm primary', disabled: !r.editable && !r.columns.length, cmd: `sql: INSERT INTO ${ident(table)} (<columns>) VALUES (<values>)`, onclick: () => rowDialog(id, db, table, r, null, redraw) }, 'Insert row');
  const grid = sqlGrid(r.columns, r.rows, {
    sortable: true, sort: st.sort, onSort: (c) => { st.sort = st.sort && st.sort.col === c && st.sort.dir === 'asc' ? { col: c, dir: 'desc' } : { col: c, dir: 'asc' }; redraw(); },
    rowActions: r.editable ? (row) => h('span', { class: 'row', style: { flexWrap: 'nowrap', gap: '4px' } },
      h('button', { class: 'sm', cmd: `sql: UPDATE ${ident(table)} SET <changed columns> WHERE <primary key> LIMIT 1`, onclick: () => rowDialog(id, db, table, r, row, redraw) }, 'Edit'),
      h('button', { class: 'sm danger', cmd: `sql: DELETE FROM ${ident(table)} WHERE <primary key> LIMIT 1`, onclick: async () => { if (!(await confirmDialog('Delete this row?', `${r.primaryKey.map((k) => `${k} = ${row[r.columns.findIndex((c) => c.name === k)]}`).join(', ')}`, 'Delete'))) return; try { await post('/api/mysql/row/delete', { id, db, table, key: keyOf(r, row) }); toast('Row deleted'); redraw(); } catch (e) { fail(e); } } }, 'Delete')) : null,
  });
  const pager = h('div', { class: 'row', style: { justifyContent: 'space-between', marginTop: '8px' } },
    h('span', { class: 'muted' }, `${r.total}${r.totalIsExact ? '' : '+'} rows${!r.editable ? ' · read-only (no primary key, or a view)' : ''}`),
    h('span', { class: 'row' }, h('button', { class: 'sm', disabled: st.page <= 1, onclick: () => { st.page -= 1; redraw(); } }, '‹ Prev'), h('span', {}, `page ${r.page} of ${pages}`), h('button', { class: 'sm', disabled: r.page >= pages, onclick: () => { st.page += 1; redraw(); } }, 'Next ›'),
      (() => { const s = h('select', {}, [25, 50, 100, 250, 500].map((n) => h('option', { value: n, selected: n === r.pageSize }, `${n} / page`))); s.onchange = () => { st.pageSize = Number(s.value); st.page = 1; redraw(); }; return s; })()));
  body.replaceChildren(h('div', { class: 'row', style: { justifyContent: 'space-between', marginBottom: '8px' } }, h('span', { class: 'muted' }, 'Click a column heading to sort.'), ins), filterBar, r.rows.length ? grid : h('div', { class: 'empty' }, 'No rows.'), pager);
}
const keyOf = (r, row) => Object.fromEntries(r.primaryKey.map((k) => [k, row[r.columns.findIndex((c) => c.name === k)]]));

function rowDialog(id, db, table, r, row, done) {
  const editing = !!row; const inputs = {};
  const fields = r.columns.map((c, i) => {
    const cur = row ? row[i] : '';
    const isNull = row ? cur === null : false;
    const long = row && typeof cur === 'string' && (cur.length > 80 || cur.includes('\n'));
    const el = long || /text|json|blob/i.test(r.types[c.name] || '') ? h('textarea', { rows: 3, style: { width: '100%' } }, cur === null ? '' : cur) : h('input', { value: cur === null ? '' : cur, style: { width: '100%' } });
    const nul = h('input', { type: 'checkbox', checked: isNull }); const def = !editing && c.auto ? h('input', { type: 'checkbox', checked: true }) : null;
    inputs[c.name] = { el, nul, def, original: cur, wasNull: isNull };
    return h('div', { class: 'field' }, h('label', {}, c.name, ' ', h('span', { class: 'muted' }, r.types[c.name] || ''), r.primaryKey.includes(c.name) ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'key') : null),
      h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, el, h('label', { class: 'row', style: { whiteSpace: 'nowrap' } }, nul, 'NULL'), def ? h('label', { class: 'row', style: { whiteSpace: 'nowrap' } }, def, 'auto') : null));
  });
  const err = h('div', { class: 'alert crit hidden', role: 'alert', style: { whiteSpace: 'pre-wrap' } });
  const save = h('button', { class: 'primary', cmd: editing ? `sql: UPDATE ${ident(table)} SET <changed columns> WHERE <primary key> LIMIT 1` : `sql: INSERT INTO ${ident(table)} (<columns>) VALUES (<values>)` }, editing ? 'Save changes' : 'Insert');
  save.onclick = act(save, async () => {
    err.classList.add('hidden');
    const values = {};
    for (const [name, x] of Object.entries(inputs)) {
      const v = x.nul.checked ? { null: true } : x.el.value;
      if (editing) { if (x.nul.checked ? !x.wasNull : (x.wasNull || x.el.value !== String(x.original))) values[name] = v; }
      else if (x.def && x.def.checked) continue; else if (x.nul.checked) values[name] = { null: true }; else if (x.el.value !== '' || !/int|decimal|float|double|date|time|year/i.test(r.types[name] || '')) values[name] = x.el.value;
    }
    try {
      if (editing) { if (!Object.keys(values).length) { close(); return toast('Nothing changed'); } await myApi('/api/mysql/row', { method: 'PUT', body: { id, db, table, key: keyOf(r, row), values } }); } else await post('/api/mysql/row', { id, db, table, values });
      close(); toast(editing ? 'Row saved' : 'Row inserted'); done();
    } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
  const close = modal(`${editing ? 'Edit' : 'Insert'} row — ${table}`, h('div', {}, err, ...fields, h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), save)), { wide: true });
}

async function structureTab(body, id, db, table) {
  const s = await myApi(`/api/mysql/structure?${qs({ id, db, table })}`);
  body.replaceChildren(h('h3', {}, 'Columns'), dataTable({ columns: [{ key: 'name', label: 'Name' }, { key: 'type', label: 'Type' }, { key: 'nullable', label: 'Null', render: (c) => (c.nullable ? 'yes' : 'no') }, { key: 'key', label: 'Key' }, { key: 'default', label: 'Default', render: (c) => (c.default === null ? h('i', { class: 'muted' }, 'NULL') : c.default) }, { key: 'extra', label: 'Extra' }, { key: 'comment', label: 'Comment' }], rows: s.columns, empty: '' }),
    h('h3', {}, 'Indexes'), s.indexes.length ? dataTable({ columns: [{ key: 'name', label: 'Name' }, { key: 'unique', label: 'Unique', render: (i) => (i.unique ? 'yes' : 'no') }, { key: 'columns', label: 'Columns', render: (i) => i.columns.join(', ') }, { key: 'type', label: 'Type' }], rows: s.indexes, empty: '' }) : h('div', { class: 'muted' }, 'None'),
    s.foreignKeys.length ? h('div', {}, h('h3', {}, 'Foreign keys'), dataTable({ columns: [{ key: 'name', label: 'Name' }, { key: 'col', label: 'Column' }, { key: 'ref', label: 'References', render: (f) => `${f.ref_db}.${f.ref_table}(${f.ref_col})` }], rows: s.foreignKeys, empty: '' })) : null,
    h('h3', {}, 'CREATE statement'), h('pre', { class: 'out', style: { whiteSpace: 'pre-wrap' } }, s.createSql));
}

async function operationsTab(body, id, db, table, back) {
  const act_ = (action, extra, msg) => async () => { try { const r = await post('/api/mysql/table-action', { id, db, table, action, ...extra }); toast(msg); return r; } catch (e) { fail(e); return null; } };
  const rename = h('input', { value: table });
  const T = `${ident(db)}.${ident(table)}`;
  const btn = (label, cmd, fn, cls = '') => { const b = h('button', { class: cls, cmd }, label); b.onclick = act(b, fn); return b; };
  body.replaceChildren(h('h3', {}, 'Maintenance'), h('div', { class: 'row' }, btn('Optimize', `sql: OPTIMIZE TABLE ${T}`, async () => { const r = await act_('optimize', {}, 'Optimized')(); if (r && r.result) modal('Result', h('pre', { class: 'out' }, JSON.stringify(r.result, null, 2)), { actions: [{ label: 'Close', onclick: (c) => c() }] }); }),
    btn('Analyze', `sql: ANALYZE TABLE ${T}`, act_('analyze', {}, 'Analyzed')), btn('Check', `sql: CHECK TABLE ${T}`, async () => { const r = await act_('check', {}, 'Checked')(); if (r && r.result) modal('Result', h('pre', { class: 'out' }, r.result.map((x) => `${x.Msg_type}: ${x.Msg_text}`).join('\n')), { actions: [{ label: 'Close', onclick: (c) => c() }] }); })),
    h('h3', {}, 'Rename'), h('div', { class: 'row' }, rename, btn('Rename', `sql: RENAME TABLE ${T} TO ${ident(db)}.<new name>`, async () => { const r = await act_('rename', { newName: rename.value.trim() }, 'Renamed')(); if (r) { MY.table = rename.value.trim(); back(); } })),
    h('h3', {}, 'Danger zone'), h('div', { class: 'row' },
      btn('Empty table…', `sql: TRUNCATE TABLE ${T}`, async () => { if (await typedConfirm('Empty table', `Deletes every row of ${table}. This cannot be undone.`, table, 'Empty table')) { await act_('truncate', { confirm: table }, 'Table emptied')(); } }, 'danger'),
      btn('Drop table…', `sql: DROP TABLE ${T}`, async () => { if (await typedConfirm('Drop table', `Deletes ${table} with all its data and structure.`, table, 'Drop table')) { const r = await act_('drop', { confirm: table }, 'Table dropped')(); if (r) { MY.table = null; back(); } } }, 'danger')));
}

function newDatabaseDialog(id, done) {
  const name = h('input', { placeholder: 'my_database' }); const coll = h('select', {}, h('option', { value: '' }, 'Server default'), ...['utf8mb4_unicode_ci', 'utf8mb4_general_ci', 'utf8mb4_0900_ai_ci', 'utf8_general_ci', 'latin1_swedish_ci'].map((c) => h('option', { value: c }, c)));
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  const go = h('button', { class: 'primary', cmd: 'sql: CREATE DATABASE `<name>` CHARACTER SET <charset> COLLATE <collation>' }, 'Create');
  go.onclick = act(go, async () => { err.classList.add('hidden'); try { const c = coll.value; await post('/api/mysql/databases', { id, name: name.value.trim(), collation: c || undefined, charset: c ? c.split('_')[0] : undefined }); MY.db = name.value.trim(); MY.table = null; close(); toast('Database created'); done(); } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); } });
  const close = modal('New database', h('div', {}, err, h('div', { class: 'field' }, h('label', {}, 'Name'), name, h('div', { class: 'muted', style: { fontSize: '12px' } }, 'Letters, digits, _ $ -')), h('div', { class: 'field' }, h('label', {}, 'Collation'), coll), h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)));
}

function exportDialog(id, db, tables) {
  const boxes = tables.map((t) => ({ t, cb: h('input', { type: 'checkbox', checked: true }) }));
  const structure = h('input', { type: 'checkbox', checked: true }); const data = h('input', { type: 'checkbox', checked: true }); const gz = h('input', { type: 'checkbox', checked: true });
  const go = h('button', { class: 'primary', cmd: 'sql: SHOW CREATE TABLE ...; SELECT * FROM <table> LIMIT 500 OFFSET n ...   -- streamed to a file you download' }, 'Download export');
  go.onclick = () => { const chosen = boxes.filter((b) => b.cb.checked).map((b) => b.t.name); if (!chosen.length) return toast('Choose at least one table', true); window.location.href = `/api/mysql/export?${qs({ id, db, tables: chosen.length === tables.length ? '' : chosen.join(','), structure: structure.checked ? 1 : 0, data: data.checked ? 1 : 0, gzip: gz.checked ? 1 : 0 })}`; close(); };
  const close = modal(`Export ${db}`, h('div', {}, h('div', { class: 'row', style: { gap: '14px' } }, h('label', { class: 'row' }, structure, 'Structure'), h('label', { class: 'row' }, data, 'Data'), h('label', { class: 'row' }, gz, 'Compress (.gz)')),
    h('div', { style: { margin: '10px 0', maxHeight: '240px', overflow: 'auto' } }, ...boxes.map((b) => h('label', { class: 'row', style: { margin: '2px 0' } }, b.cb, b.t.name))),
    h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'The file can be imported with this panel, phpMyAdmin or the mysql command. Views, triggers and stored routines are included with a full export.'),
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)));
}

function importDialog(id, db, done) {
  const file = h('input', { type: 'file', accept: '.sql,.gz,.sql.gz' }); const confirm = h('input', { placeholder: db, autocomplete: 'off' }); const safety = h('input', { type: 'checkbox', checked: true });
  const err = h('div', { class: 'alert crit hidden', role: 'alert', style: { whiteSpace: 'pre-wrap' } });
  const go = h('button', { class: 'danger', cmd: 'sql: <runs each statement of your file inside ' + ident(db) + '>\nsql: before that, with the box ticked: a full export of the current contents is saved' }, 'Run the file');
  go.onclick = act(go, async () => {
    err.classList.add('hidden'); const f = file.files[0];
    if (!f) { err.textContent = 'Choose a .sql or .sql.gz file.'; err.classList.remove('hidden'); return; }
    try { const r = await api(`/api/mysql/import?${qs({ id, db, confirm: confirm.value, filename: f.name, safety: safety.checked ? 1 : 0 })}`, { method: 'POST', raw: f }); close(); toast(`Done: ${r.statements} statements in ${r.ms} ms${r.safetyFile ? `. Previous contents saved as ${r.safetyFile}` : ''}`); done(); } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
  const close = modal(`Import into ${db}`, h('div', {}, err, h('div', { class: 'alert warn' }, `The statements of the file run inside ${db}. Tables that exist in the file are replaced if the file drops them first. The run stops at the first error and tells you which statement failed.`),
    h('div', { class: 'field' }, h('label', {}, 'SQL file (.sql or .sql.gz)'), file), h('label', { class: 'row', style: { margin: '6px 0' } }, safety, 'Save a full export of the current contents first (recommended)'),
    h('div', { class: 'field' }, h('label', {}, `Type ${db} to confirm`), confirm), h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)));
}

// ---- SQL console
async function tabSql(content, id) {
  const { databases } = await myApi(`/api/mysql/databases?id=${id}`);
  const db = h('select', {}, h('option', { value: '' }, '(no default database)'), ...databases.map((d) => h('option', { value: d.name, selected: d.name === MY.db }, d.name)));
  let hist = []; try { hist = JSON.parse(sessionStorage.getItem('mysql.hist') || '[]'); } catch { /* none */ }
  const area = h('textarea', { class: 'sqlarea', spellcheck: false, placeholder: 'SELECT * FROM users LIMIT 10;\n\nSeveral statements can be run at once, separated by ;', value: MY.lastSql || (MY.table ? `SELECT * FROM ${ident(MY.table)} LIMIT 50;` : '') });
  const out = h('div', { style: { marginTop: '12px' } });
  const run = h('button', { class: 'primary', cmd: 'sql: exactly what you typed, statement by statement, in the chosen database' }, 'Run (Ctrl+Enter)');
  const danger = (sql) => /\b(drop\s+(database|table|schema|user)|truncate\b|delete\s+from\s+\S+\s*(;|$)|update\s+\S+\s+set\b(?![\s\S]*\bwhere\b))/i.test(sql);
  async function exec() {
    const sql = area.value; MY.lastSql = sql;
    if (!sql.trim()) return;
    if (danger(sql) && !(await confirmDialog('Run this?', 'This looks destructive (DROP, TRUNCATE, or DELETE / UPDATE without WHERE). It changes data immediately and cannot be undone.', 'Run it'))) return;
    out.replaceChildren(h('div', { class: 'muted' }, 'Running…'));
    try {
      const r = await post('/api/mysql/console', { id, sql, db: db.value || undefined, maxRows: 1000 });
      hist = [sql, ...hist.filter((x) => x !== sql)].slice(0, 20); try { sessionStorage.setItem('mysql.hist', JSON.stringify(hist)); } catch { /* ignore */ }
      out.replaceChildren(...r.results.map((x) => h('div', { class: 'card', style: { margin: '0 0 10px', padding: '10px' } },
        h('div', { class: 'mono', style: { fontSize: '12px', whiteSpace: 'pre-wrap', marginBottom: '6px' } }, x.sql), x.error ? h('div', { class: 'alert crit', style: { whiteSpace: 'pre-wrap' } }, `Error ${x.errorCode || ''}: ${x.error}`)
          : x.columns ? h('div', {}, sqlGrid(x.columns, x.rows), h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } }, `${x.rows.length} row(s)${x.truncated ? ' (showing the first 1000; add LIMIT or filters)' : ''} · ${x.ms} ms`))
            : h('div', { class: 'alert ok' }, `OK: ${x.affectedRows} row(s) affected${x.insertId ? `, last insert id ${x.insertId}` : ''}${x.warnings ? `, ${x.warnings} warning(s)` : ''} · ${x.ms} ms`))));
      if (r.stoppedAt) out.append(h('div', { class: 'muted' }, 'Stopped at the statement with the error; later statements did not run.'));
    } catch (e) { out.replaceChildren(h('div', { class: 'alert crit', style: { whiteSpace: 'pre-wrap' } }, e.message)); }
  }
  run.onclick = act(run, exec);
  area.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run.click(); } });
  const histSel = h('select', { onchange: (e) => { if (e.target.value) { area.value = hist[Number(e.target.value) - 1]; e.target.value = ''; } } }, h('option', { value: '' }, 'History…'), ...hist.map((x, i) => h('option', { value: i + 1 }, x.replace(/\s+/g, ' ').slice(0, 70))));
  content.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row', style: { marginBottom: '8px' } }, h('span', {}, 'Database:'), db, histSel), area, h('div', { class: 'row', style: { marginTop: '8px' } }, run), out));
}

// ---- users
async function tabUsers(content, id) {
  const [{ users }, { databases }] = await Promise.all([myApi(`/api/mysql/users?id=${id}`), myApi(`/api/mysql/databases?id=${id}`)]);
  const redraw = () => tabUsers(content, id).catch(fail);
  content.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h2', {}, `Users (${users.length})`), h('button', { class: 'primary', cmd: "sql: CREATE USER '<user>'@'<host>' IDENTIFIED BY '<password>'", onclick: () => userDialog(id, databases, redraw) }, 'New user')),
    dataTable({ columns: [{ key: 'user', label: 'User', phone: 'title', render: (u) => h('span', {}, u.user, u.system ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'system') : null) }, { key: 'host', label: 'From' }, { key: 'plugin', label: 'Login method', phone: 'hide' }], rows: users, empty: '',
      rowActions: (u) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        h('button', { class: 'sm', cmd: `sql: SHOW GRANTS FOR '${u.user}'@'${u.host}'`, onclick: () => grantsDialog(id, u, databases, redraw) }, 'Privileges'),
        h('button', { class: 'sm', cmd: `sql: ALTER USER '${u.user}'@'${u.host}' IDENTIFIED BY '<new password>'`, onclick: async () => { const pw = await promptDialog(`New password for ${u.user}@${u.host}`, 'Password', '', { type: 'password' }); if (pw) try { await post('/api/mysql/users/password', { id, user: u.user, host: u.host, password: pw }); toast('Password changed'); } catch (e) { fail(e); } } }, 'New password'),
        u.system ? null : h('button', { class: 'sm danger', cmd: `sql: DROP USER '${u.user}'@'${u.host}'`, onclick: async () => { if (await typedConfirm('Delete user', `${u.user}@${u.host} will no longer be able to log in.`, u.user, 'Delete user')) try { await post('/api/mysql/users/delete', { id, user: u.user, host: u.host, confirm: u.user }); toast('User deleted'); redraw(); } catch (e) { fail(e); } } }, 'Delete')) })));
}

function userDialog(id, databases, done) {
  const user = h('input', { autocomplete: 'off' }); const host = h('input', { value: 'localhost' }); const pw = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  const go = h('button', { class: 'primary', cmd: "sql: CREATE USER '<user>'@'<host>' IDENTIFIED BY '<password>'" }, 'Create user');
  go.onclick = act(go, async () => { err.classList.add('hidden'); try { await post('/api/mysql/users', { id, user: user.value.trim(), host: host.value.trim() || '%', password: pw.value }); close(); toast('User created. Give it privileges next.'); done(); } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); } });
  const close = modal('New user', h('div', {}, err, h('div', { class: 'field' }, h('label', {}, 'User name'), user), h('div', { class: 'field' }, h('label', {}, 'Allowed from (host)'), host, h('div', { class: 'muted', style: { fontSize: '12px' } }, 'localhost = only this computer; % = from anywhere.')), h('div', { class: 'field' }, h('label', {}, 'Password'), pw), h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)));
  void databases;
}

async function grantsDialog(id, u, databases, done) {
  let grants = []; try { grants = (await myApi(`/api/mysql/grants?${qs({ id, user: u.user, host: u.host })}`)).grants; } catch (e) { return fail(e); }
  const db = h('select', {}, h('option', { value: '*' }, 'All databases (*.*)'), ...databases.map((d) => h('option', { value: d.name }, d.name)));
  const PR = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES', 'CREATE VIEW', 'SHOW VIEW', 'TRIGGER', 'EXECUTE', 'CREATE ROUTINE', 'ALTER ROUTINE', 'LOCK TABLES', 'EVENT', 'CREATE TEMPORARY TABLES'];
  const all = h('input', { type: 'checkbox', checked: true }); const boxes = PR.map((p) => ({ p, cb: h('input', { type: 'checkbox' }) }));
  const priv = () => (all.checked ? ['ALL PRIVILEGES'] : boxes.filter((b) => b.cb.checked).map((b) => b.p));
  const run = (revoke) => async () => { const p = priv(); if (!p.length) return toast('Choose at least one privilege', true); try { await post('/api/mysql/grant', { id, user: u.user, host: u.host, database: db.value, privileges: p, revoke }); toast(revoke ? 'Revoked' : 'Granted'); close(); done(); } catch (e) { fail(e); } };
  const g = h('button', { class: 'primary', cmd: `sql: GRANT <privileges> ON <database>.* TO '${u.user}'@'${u.host}'` }, 'Grant'); g.onclick = act(g, run(false));
  const rv = h('button', { class: 'danger', cmd: `sql: REVOKE <privileges> ON <database>.* FROM '${u.user}'@'${u.host}'` }, 'Revoke'); rv.onclick = act(rv, run(true));
  const close = modal(`Privileges of ${u.user}@${u.host}`, h('div', {}, h('h3', {}, 'Current'), h('pre', { class: 'out', style: { whiteSpace: 'pre-wrap' } }, grants.join('\n')),
    h('h3', {}, 'Change'), h('div', { class: 'field' }, h('label', {}, 'On'), db), h('label', { class: 'row' }, all, 'All privileges'),
    h('div', { style: { columns: 2, margin: '8px 0' } }, ...boxes.map((b) => h('label', { class: 'row', style: { margin: '2px 0' } }, b.cb, b.p))),
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Close'), rv, g)), { wide: true });
  const sync = () => { for (const b of boxes) b.cb.disabled = all.checked; }; all.onchange = sync; sync();
}

// ---- server
async function tabServer(content, id) {
  const [info, procs] = await Promise.all([myApi(`/api/mysql/info?id=${id}`), myApi(`/api/mysql/processes?id=${id}`)]);
  const like = h('input', { placeholder: 'filter variables, e.g. max_ or innodb%', style: { width: '260px' } }); const vars = h('div', {});
  const loadVars = async () => { const r = await myApi(`/api/mysql/variables?${qs({ id, like: like.value ? (like.value.includes('%') ? like.value : `%${like.value}%`) : '%max_connections%' })}`); vars.replaceChildren(dataTable({ columns: [{ key: 'name', label: 'Variable' }, { key: 'value', label: 'Value' }], rows: r.variables, empty: 'No match' })); };
  const find = h('button', { class: 'sm', cmd: "sql: SHOW GLOBAL VARIABLES LIKE '<filter>'", onclick: () => loadVars().catch(fail) }, 'Show'); loadVars().catch(() => {});
  const s = info.status;
  content.replaceChildren(h('div', { class: 'grid2' },
    h('div', { class: 'card' }, h('h2', {}, 'Server'), kv([['Version', `${info.version} (${info.comment})`], ['Connected as', info.currentUser], ['Host / port', `${info.hostname} : ${info.port}`], ['Data folder', info.datadir], ['Character set', `${info.charset} / ${info.collation}`], ['Max connections', info.maxConnections], ['SQL mode', info.sqlMode || '–']])),
    h('div', { class: 'card' }, h('h2', {}, 'Status'), kv([['Uptime', fmt.uptime(Number(s.Uptime || 0))], ['Connections now / running', `${s.Threads_connected} / ${s.Threads_running}`], ['Connections since start', s.Connections], ['Aborted connects', s.Aborted_connects], ['Queries', s.Questions], ['Slow queries', s.Slow_queries], ['Received / sent', `${fmtB(s.Bytes_received)} / ${fmtB(s.Bytes_sent)}`], ['Temp tables on disk', s.Created_tmp_disk_tables]]))),
    h('div', { class: 'card', style: { marginTop: '14px' } }, h('h2', {}, 'Variables'), h('div', { class: 'row' }, like, find), vars),
    h('div', { class: 'card', style: { marginTop: '14px' } }, h('h2', {}, `Running now (${procs.processes.length})`), dataTable({ columns: [{ key: 'id', label: 'Id', num: true }, { key: 'user', label: 'User' }, { key: 'host', label: 'From' }, { key: 'db', label: 'Database', render: (p) => p.db || '–' }, { key: 'command', label: 'Command' }, { key: 'time', label: 'Seconds', num: true }, { key: 'info', label: 'Query', render: (p) => h('span', { class: 'mono', title: p.info || '' }, (p.info || '').slice(0, 80)) }], rows: procs.processes, empty: '',
      rowActions: (p) => h('button', { class: 'sm danger', cmd: `sql: KILL ${p.id}`, onclick: async () => { if (await confirmDialog('End this connection?', `Process ${p.id} (${p.user}) is cut off; a running statement is rolled back.`, 'End it')) try { await post('/api/mysql/kill', { id, pid: p.id }); toast('Ended'); tabServer(content, id).catch(fail); } catch (e) { fail(e); } } }, 'Kill') })));
}
