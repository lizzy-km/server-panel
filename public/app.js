'use strict';
/* Server Panel frontend — vanilla JS, no build step. All DOM is built with textContent (no innerHTML) to stay XSS-safe. */

// ---------------------------------------------------------------- helpers
const SVGNS = 'http://www.w3.org/2000/svg';

// make changes

function h(tag, props, ...children) {
  const svg = ['svg', 'path', 'line', 'text', 'polyline', 'polygon', 'g', 'rect', 'circle', 'ellipse'].includes(tag);
  const el = svg ? document.createElementNS(SVGNS, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'cmd') { el.setAttribute('data-cmd', v); el.setAttribute('aria-description', `Runs: ${v}`); continue; }
    if (k === 'class') el.setAttribute('class', v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (!svg && k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const $ = (sel, root = document) => root.querySelector(sel);

/* The browser's own append() / replaceChildren() turn null, undefined and false into the TEXT "null" / "undefined" / "false".
   Pages pass conditional pieces (`cond ? element : null`) all the time, so ignore empty values here once instead of in every call. */
for (const m of ['append', 'prepend', 'replaceChildren']) {
  const native = Element.prototype[m];
  Element.prototype[m] = function (...nodes) { return native.apply(this, nodes.filter((x) => x !== null && x !== undefined && x !== false)); };
}

/* "What does this button do?": anything with a `cmd` shows the command it runs when hovered or focused. */
(function commandTips() {
  let tip = null; let current = null;
  const hide = () => { if (tip) tip.remove(); tip = null; current = null; };
  const show = (el) => {
    if (el === current) return;
    hide(); current = el;
    const text = el.getAttribute('data-cmd'); if (!text) return;
    const panelOnly = /^panel:/.test(text); const isSql = /^sql:/.test(text);
    tip = document.createElement('div'); tip.className = 'cmdtip'; tip.setAttribute('role', 'tooltip');
    const head = document.createElement('div'); head.className = 'cmdtip-head';
    head.textContent = panelOnly ? 'Panel action (no command runs on the server)' : isSql ? 'SQL sent to the database' : 'Runs on the server';
    const body = document.createElement('div'); body.className = 'cmdtip-body';
    body.textContent = panelOnly ? text.replace(/^panel:\s*/, '') : isSql ? text.replace(/^sql:\s*/, '') : text.split('\n').map((l) => (/^(#|SFTP)/.test(l) ? l : `$ ${l}`)).join('\n');
    tip.append(head, body); document.body.append(tip);
    const r = el.getBoundingClientRect(); const t = tip.getBoundingClientRect();
    let left = Math.min(Math.max(8, r.left), window.innerWidth - t.width - 8);
    let top = r.bottom + 8; if (top + t.height > window.innerHeight - 8) top = Math.max(8, r.top - t.height - 8);
    tip.style.left = `${left}px`; tip.style.top = `${top}px`;
  };
  document.addEventListener('mouseover', (e) => { const el = e.target.closest && e.target.closest('[data-cmd]'); if (el) show(el); else hide(); });
  document.addEventListener('focusin', (e) => { const el = e.target.closest && e.target.closest('[data-cmd]'); if (el) show(el); });
  document.addEventListener('focusout', hide); document.addEventListener('mousedown', hide); document.addEventListener('scroll', hide, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
}());

const fmt = {
  bytes(n, d = 1) {
    if (!Number.isFinite(n)) return '–';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0;
    while (Math.abs(n) >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(i === 0 ? 0 : d)} ${u[i]}`;
  },
  rate: (n) => `${fmt.bytes(n)}/s`,
  pct: (n, d = 0) => `${Number(n).toFixed(d)}%`,
  uptime(s) {
    const d = Math.floor(s / 86400), hr = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return [d && `${d}d`, (d || hr) && `${hr}h`, `${m}m`].filter(Boolean).join(' ');
  },
  date: (ms) => new Date(ms).toLocaleString(),
};

const level = (p, warn = 75, bad = 90) => (p >= bad ? 'bad' : p >= warn ? 'warn' : '');

const GLOBAL_API = /^\/api\/(session|setup|login|logout|account|users|audit|servers|alerts\/thresholds|mysql|dns\/(accounts|zones|records)|pages|mail)/;
function withServer(path) {
  if (!state.server || GLOBAL_API.test(path)) return path;
  return path + (path.includes('?') ? '&' : '?') + 'server=' + encodeURIComponent(state.server);
}

async function api(path, { method = 'GET', body, raw, _retried } = {}) {
  path = withServer(path);
  const opts = { method, headers: { 'X-Panel-Request': '1' }, credentials: 'same-origin', _retried };
  if (raw !== undefined) { opts.body = raw; }
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(path, opts);
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  noteState(res);
  if (res.status === 409 && data && data.reason === 'state-not-loaded' && BrowserVault.unlocked() && !opts._retried) { // the panel restarted or wiped its memory: hand the state back and try again
    await reclaimState();
    return api(path, { method, body, raw, _retried: true });
  }
  if (res.status === 401 && state.user && !path.startsWith('/api/login')) {
    // without logins a 401 only means the panel restarted or the session expired: open a new one instead of asking for credentials
    if (state.features && state.features.loginless && !opts._retried) { await reopenSession(); return api(path, { method, body, raw, _retried: true }); }
    state.user = null; render();
  }
  if (res.status === 404 && data && data.error === 'No such API endpoint') throw new Error('This page is newer than the panel program running on your computer or server. Close the panel completely and start it again (Start Server Panel.bat), then reload this page with Ctrl+F5.');
  if (res.status === 404 && data && data.error === 'Not found' && /^\/api\/(sites\/(diagnose|fix-fpm-socket|inspect-folder)|security|backups|db\/|cheat)/.test(path)) throw new Error('The panel program is older than this page. Close the panel completely and start it again (Start Server Panel.bat), then reload this page with Ctrl+F5.');
  if (!res.ok) { const err = new Error((data && data.error) || `Request failed (${res.status})`); if (data && data.reason) err.reason = data.reason; throw err; }
  return data;
}

function toast(msg, bad = false) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : '') }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), bad ? 6000 : 3000);
}
const fail = (e) => toast(e.message || String(e), true);

function modal(title, content, { wide = false, actions = [], beforeClose } = {}) {
  const close = () => bg.remove();
  const tryClose = () => { if (!beforeClose || beforeClose()) close(); }; // backdrop click and Escape ask first when there is unsaved work
  const bg = h('div', { class: 'modal-bg', onmousedown: (e) => { if (e.target === bg) tryClose(); } },
    h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('h2', {}, title), content,
      actions.length ? h('div', { class: 'actions' }, actions.map((a) => h('button', { class: a.cls || '', cmd: a.cmd, onclick: () => a.onclick(close) }, a.label))) : null));
  bg.addEventListener('keydown', (e) => { if (e.key === 'Escape') tryClose(); });
  document.body.append(bg);
  const first = bg.querySelector('input,textarea,select,button.primary');
  if (first) first.focus();
  return close;
}

function confirmDialog(title, message, label = 'Confirm', danger = true) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v, close) => { done = true; close(); resolve(v); };
    const close = modal(title, h('p', {}, message), {
      actions: [
        { label: 'Cancel', onclick: (c) => finish(false, c) },
        { label, cls: danger ? 'danger' : 'primary', onclick: (c) => finish(true, c) },
      ],
    });
    // resolve false if closed via backdrop/escape
    const obs = new MutationObserver(() => { if (!document.querySelector('.modal-bg') && !done) { done = true; resolve(false); obs.disconnect(); } });
    obs.observe(document.body, { childList: true });
  });
}

function promptDialog(title, label, value = '', { type = 'text' } = {}) {
  return new Promise((resolve) => {
    const input = h('input', { type, value, style: { width: '100%' } });
    let done = false;
    const submit = (close) => { done = true; close(); resolve(input.value); };
    const close = modal(title, h('div', { class: 'field' }, h('label', {}, label), input), {
      actions: [
        { label: 'Cancel', onclick: (c) => { done = true; c(); resolve(null); } },
        { label: 'OK', cls: 'primary', onclick: submit },
      ],
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(close); });
    const obs = new MutationObserver(() => { if (!document.querySelector('.modal-bg') && !done) { done = true; resolve(null); obs.disconnect(); } });
    obs.observe(document.body, { childList: true });
  });
}

// Run an async action on a button with busy state + error toast.
function act(btn, fn) {
  return async (...a) => {
    btn.disabled = true;
    try { await fn(...a); } catch (e) { fail(e); } finally { btn.disabled = false; }
  };
}

function sortable(rows, key, dir) {
  const s = [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x ?? '').localeCompare(String(y ?? ''));
  });
  return dir === 'desc' ? s.reverse() : s;
}

// Reusable sortable/filterable table
/** columns: {key,label,num,wrap,render,phone}. `phone`: 'title' = the card heading on narrow screens (default: the first column), 'hide' = not shown there.
    limit: show only the first N rows (not while filtering) with a "Show all" button. */
function dataTable({ columns, rows, sort, rowActions, filterText, empty = 'Nothing to show', limit, onShowAll }) {
  const keyOf = (c) => c.key;
  const head = h('tr', {}, columns.map((c) => h('th', {
    class: (c.num ? 'num ' : '') + (c.sortable === false || !sort ? '' : 'sortable') + (c.phone === 'hide' ? ' st-hide' : ''),
    onclick: c.sortable === false || !sort ? null : () => sort.onSort(keyOf(c)),
  }, c.label, sort && sort.key === keyOf(c) ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')), rowActions ? h('th', {}) : null);
  const needle = (filterText || '').toLowerCase();
  let data = rows;
  if (needle) data = data.filter((r) => columns.some((c) => String(r[c.key] ?? '').toLowerCase().includes(needle)));
  if (sort) data = sortable(data, sort.key, sort.dir);
  if (!data.length) return h('div', { class: 'empty' }, empty);
  const total = data.length;
  const limited = !!limit && !needle && total > limit;
  if (limited) data = data.slice(0, limit);
  const titleCol = columns.find((c) => c.phone === 'title') || columns[0];
  const cls = (c) => (c.num ? 'num ' : '') + (c.wrap ? 'wrap ' : '') + (c === titleCol ? 'st-title ' : '') + (c.phone === 'hide' ? 'st-hide' : '');
  // `stack`: on narrow screens every row becomes a small card (first column = title, other cells labelled) instead of scrolling sideways
  const tbl = h('div', { class: 'tablewrap' }, h('table', { class: 'stack' },
    h('thead', {}, head),
    h('tbody', {}, data.map((r) => h('tr', {},
      columns.map((c) => h('td', { class: cls(c), 'data-label': c.label }, c.render ? c.render(r) : r[c.key])),
      rowActions ? h('td', { class: 'num cell-actions' }, rowActions(r)) : null)))));
  if (!limited) return tbl;
  return h('div', {}, tbl, h('div', { class: 'muted', style: { padding: '10px 4px 0', fontSize: '12.5px' } }, `Showing the first ${limit} of ${total}. `, h('button', { class: 'sm', onclick: onShowAll }, `Show all ${total}`)));
}

// ---------------------------------------------------------------- shared list pieces
/** "⋯" menu for the less common actions of a row or card. The list uses fixed coordinates so scrolling table containers cannot clip it. */
function actionMenu(items, label = 'More actions', text = '⋯') {
  const list = h('div', { class: 'menu-list', role: 'menu' });
  const d = h('details', { class: 'menu' }, h('summary', { class: 'btn' + (text === '⋯' ? ' sm' : ''), 'aria-label': label, title: label }, text), list);
  for (const it of items.filter(Boolean)) {
    list.append(h('button', { class: 'menu-item' + (it.cls ? ' ' + it.cls : ''), role: 'menuitem', cmd: it.cmd, onclick: (e) => { d.open = false; it.onclick(e); } }, it.label));
  }
  d.addEventListener('toggle', () => {
    if (!d.open) return;
    for (const o of document.querySelectorAll('details.menu[open]')) if (o !== d) o.open = false;
    const r = d.querySelector('summary').getBoundingClientRect();
    list.style.position = 'fixed';
    const need = list.offsetHeight;
    list.style.top = `${innerHeight - r.bottom > need + 12 ? r.bottom + 4 : Math.max(8, r.top - need - 4)}px`;
    list.style.left = 'auto'; list.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  });
  return d;
}
document.addEventListener('click', (e) => { for (const o of document.querySelectorAll('details.menu[open]')) if (!o.contains(e.target)) o.open = false; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') for (const o of document.querySelectorAll('details.menu[open]')) o.open = false; });

/** A list entry as a card: title + badge, a sub line, label/value pairs, and a row of actions. Used where a table would need 5+ columns. */
function itemCard({ title, badge, sub, meta = [], actions = [] }) {
  return h('div', { class: 'item' },
    h('div', { class: 'item-head' }, h('div', { class: 'item-title' }, title), badge || null),
    sub ? h('div', { class: 'item-sub' }, sub) : null,
    meta.filter(Boolean).length ? h('div', { class: 'item-meta' }, meta.filter(Boolean).flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)])) : null,
    actions.filter(Boolean).length ? h('div', { class: 'item-actions' }, actions.filter(Boolean)) : null);
}

// ---------------------------------------------------------------- charts
function lineChart({ series, max = 100, format = (v) => `${v.toFixed(0)}%`, height = 150 }) {
  const W = 600, H = height, pad = { l: 38, r: 8, t: 8, b: 14 };
  const svg = h('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img' });
  const layers = h('g', {});
  svg.append(layers);
  return {
    el: svg,
    update(points) {
      layers.replaceChildren();
      let top = typeof max === 'function' ? max(points) : max;
      if (!top || top <= 0) top = 1;
      const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
      for (let i = 0; i <= 4; i++) {
        const y = pad.t + (ih * i) / 4;
        layers.append(h('line', { class: 'grid-line', x1: pad.l, x2: W - pad.r, y1: y, y2: y }));
        layers.append(h('text', { x: 2, y: y + 3 }, format(top * (1 - i / 4))));
      }
      if (points.length < 2) return;
      for (const s of series) {
        const xy = points.map((p, i) => [pad.l + (iw * i) / (points.length - 1), pad.t + ih * (1 - Math.min(1, Math.max(0, s.get(p) / top)))]);
        const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
        layers.append(h('polygon', { class: 'area', fill: s.color, points: `${pad.l},${pad.t + ih} ${line} ${W - pad.r},${pad.t + ih}` }));
        layers.append(h('polyline', { points: line, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }));
      }
    },
  };
}

// ---------------------------------------------------------------- stateless mode (everything lives encrypted in this browser)
// The panel keeps its configuration in memory only. This browser holds the encrypted copy (BrowserVault) and hands it over after
// the passphrase is entered; whenever the panel's revision changes the copy is pulled back and re-encrypted here.
const stl = { rev: null, timer: null, busy: false, reclaiming: null };
const isStateless = () => !!(state.features && state.features.stateless);

async function rawState(method, body) {
  const res = await fetch('/api/state', { method, credentials: 'same-origin', headers: { 'X-Panel-Request': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { /* none */ }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}
function noteState(res) {
  if (!isStateless() || !BrowserVault.unlocked() || !state.user) return;
  const who = res.headers.get('X-Panel-State'); const rev = res.headers.get('X-Panel-Rev');
  if (who && who !== 'mine') { reclaimState(); return; }
  if (rev !== null && stl.rev !== null && rev !== String(stl.rev)) scheduleStateSync();
}
function scheduleStateSync() { clearTimeout(stl.timer); stl.timer = setTimeout(pullState, 400); }
async function pullState() {
  if (stl.busy) return scheduleStateSync();
  stl.busy = true;
  try {
    const s = await rawState('GET');
    if (s.mine && BrowserVault.unlocked()) { await BrowserVault.setState({ data: s.data, key: s.key, rev: s.rev }); stl.rev = s.rev; }
  } catch { /* the next response will trigger another attempt */ } finally { stl.busy = false; }
}
/** Give the panel the state held by this browser (after a restart, an idle wipe or the first unlock). */
function reclaimState() {
  if (stl.reclaiming) return stl.reclaiming;
  stl.reclaiming = (async () => {
    try {
      const st = BrowserVault.getState();
      const r = await rawState('POST', { data: st ? st.data : null, key: st ? st.key : undefined });
      stl.rev = r.rev;
      if (!st) await pullState(); // a brand-new vault must also keep the key the panel just made
      await loadServers(); render();
    } catch (e) { state.gate = e.message; render(); } finally { stl.reclaiming = null; }
  })();
  return stl.reclaiming;
}
/** Make sure the vault is unlocked and the panel holds its state. Returns false (and sets state.gate) when the panel cannot be used yet. */
async function runGate() {
  state.gate = null;
  if (!isStateless() || !state.user || state.user.role !== 'admin') return;
  if (!BrowserVault.storageOk()) { state.gate = 'This panel keeps everything in your browser, which needs local storage and a secure page (HTTPS or localhost). Open the panel over HTTPS or on localhost.'; return; }
  let s; try { s = await rawState('GET'); } catch (e) { state.gate = e.message; return; }
  if (!BrowserVault.unlocked()) {
    const ok = await passphraseDialog(BrowserVault.exists() ? { create: false, title: 'Unlock your panel' } : { create: true, title: 'Protect your panel' });
    if (!ok) { state.gate = 'locked'; return; }
  }
  try {
    if (s.mine) { await pullState(); stl.rev = s.rev; } // the panel still holds this session's state (page reload)
    else {
      const st = BrowserVault.getState();
      const r = await rawState('POST', { data: st ? st.data : null, key: st ? st.key : undefined });
      stl.rev = r.rev;
      if (!st) await pullState();
    }
  } catch (e) { state.gate = e.message; }
}
let reopening = null;
async function reopenSession() {
  if (reopening) return reopening;
  reopening = (async () => {
    try {
      const res = await fetch('/api/session', { credentials: 'same-origin' });
      const s = await res.json();
      state.user = s.user; state.features = s.features || state.features;
      await runGate(); await loadServers(); render();
    } catch { /* the next request will try again */ } finally { reopening = null; }
  })();
  return reopening;
}
async function lockPanel() {
  BrowserVault.lock(); // first, so the next response is not taken for a wipe
  try { await api('/api/state/clear', { method: 'POST' }); } catch { /* ignore */ }
  stl.rev = null; state.servers = []; state.gate = 'locked'; render();
}
function gateScreen() {
  const msg = state.gate === 'locked' ? 'Your panel is locked. Everything it knows lives encrypted in this browser; unlock it with your passphrase.' : state.gate;
  return h('div', { class: 'auth' }, h('div', { class: 'card', style: { maxWidth: '460px', margin: '12vh auto', textAlign: 'center' } },
    h('div', { class: 'brand' }, h('span', { class: 'logo' }, h('i')), 'Server Panel'), h('p', {}, msg),
    h('div', { class: 'actions', style: { justifyContent: 'center' } },
      h('button', { class: 'primary', onclick: async () => { await runGate(); if (!state.gate) await loadServers(); render(); } }, 'Unlock'),
      state.features && state.features.loginless ? null : h('button', { onclick: async () => { BrowserVault.lock(); try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ } state.user = null; state.gate = null; render(); } }, 'Sign out'))));
}

// ---------------------------------------------------------------- app state / router
const state = { gate: null, user: null, features: {}, setupRequired: false, page: null, servers: [], server: null };

async function loadServers() {
  try { state.servers = (await api('/api/servers')).servers; } catch { state.servers = []; }
  let want = null;
  try { want = localStorage.getItem('panel-server'); } catch { /* ignore */ }
  state.server = state.servers.find((x) => x.id === want) ? want : (state.servers[0] ? state.servers[0].id : null);
}
const currentServer = () => state.servers.find((x) => x.id === state.server) || null;
function selectServer(id) {
  state.server = id;
  try { localStorage.setItem('panel-server', id); } catch { /* ignore */ }
  render();
}
let cleanups = [];
const onLeave = (fn) => cleanups.push(fn);
function setBanner(msg) {
  const b = document.getElementById('conn-banner');
  if (!b) return;
  b.textContent = msg ? '⚠ ' + msg : '';
  b.classList.toggle('hidden', !msg);
}
function poll(fn, ms) {
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    try { await fn(); setBanner(''); } catch (e) { if (!stopped) setBanner(e.message); }
  };
  const id = setInterval(() => { if (!document.hidden) tick(); }, ms);
  onLeave(() => { stopped = true; clearInterval(id); });
  return tick();
}

/* One consistent set of line icons (24x24, stroke = currentColor). */
const ICONS = {
  dashboard: [['rect', { x: 3, y: 3, width: 7, height: 7, rx: 1 }], ['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1 }], ['rect', { x: 14, y: 14, width: 7, height: 7, rx: 1 }], ['rect', { x: 3, y: 14, width: 7, height: 7, rx: 1 }]],
  processes: [['rect', { x: 4, y: 4, width: 16, height: 16, rx: 2 }], ['rect', { x: 9, y: 9, width: 6, height: 6 }], ['path', { d: 'M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3' }]],
  services: [['path', { d: 'M18.36 6.64a9 9 0 1 1-12.73 0' }], ['line', { x1: 12, y1: 2, x2: 12, y2: 12 }]],
  packages: [['polyline', { points: '23 4 23 10 17 10' }], ['polyline', { points: '1 20 1 14 7 14' }], ['path', { d: 'M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15' }]],
  network: [['circle', { cx: 12, cy: 12, r: 10 }], ['line', { x1: 2, y1: 12, x2: 22, y2: 12 }], ['path', { d: 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z' }]],
  logs: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }], ['polyline', { points: '14 2 14 8 20 8' }], ['line', { x1: 16, y1: 13, x2: 8, y2: 13 }], ['line', { x1: 16, y1: 17, x2: 8, y2: 17 }]],
  cron: [['circle', { cx: 12, cy: 12, r: 10 }], ['polyline', { points: '12 6 12 12 16 14' }]],
  files: [['path', { d: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z' }]],
  terminal: [['polyline', { points: '4 17 10 11 4 5' }], ['line', { x1: 12, y1: 19, x2: 20, y2: 19 }]],
  deploy: [['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }], ['polyline', { points: '17 8 12 3 7 8' }], ['line', { x1: 12, y1: 3, x2: 12, y2: 15 }]],
  dns: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M3 12h18' }], ['path', { d: 'M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18' }]],
  domains: [['path', { d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' }], ['path', { d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' }]],
  docker: [['path', { d: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z' }], ['polyline', { points: '3.27 6.96 12 12.01 20.73 6.96' }], ['line', { x1: 12, y1: 22.08, x2: 12, y2: 12 }]],
  compose: [['polygon', { points: '12 2 2 7 12 12 22 7 12 2' }], ['polyline', { points: '2 17 12 22 22 17' }], ['polyline', { points: '2 12 12 17 22 12' }]],
  databases: [['ellipse', { cx: 12, cy: 5, rx: 9, ry: 3 }], ['path', { d: 'M21 12c0 1.66-4 3-9 3s-9-1.34-9-3' }], ['path', { d: 'M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5' }]],
  mysql: [['line', { x1: 22, y1: 12, x2: 2, y2: 12 }], ['path', { d: 'M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z' }], ['line', { x1: 6, y1: 16, x2: 6.01, y2: 16 }], ['line', { x1: 10, y1: 16, x2: 10.01, y2: 16 }]],
  backups: [['polyline', { points: '21 8 21 21 3 21 3 8' }], ['rect', { x: 1, y: 3, width: 22, height: 5 }], ['line', { x1: 10, y1: 12, x2: 14, y2: 12 }]],
  security: [['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }]],
  ssh: [['path', { d: 'M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4' }]],
  servers: [['rect', { x: 2, y: 2, width: 20, height: 8, rx: 2 }], ['rect', { x: 2, y: 14, width: 20, height: 8, rx: 2 }], ['line', { x1: 6, y1: 6, x2: 6.01, y2: 6 }], ['line', { x1: 6, y1: 18, x2: 6.01, y2: 18 }]],
  users: [['path', { d: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2' }], ['circle', { cx: 9, cy: 7, r: 4 }], ['path', { d: 'M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75' }]],
  audit: [['path', { d: 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2' }], ['rect', { x: 8, y: 2, width: 8, height: 4, rx: 1 }], ['line', { x1: 9, y1: 12, x2: 15, y2: 12 }], ['line', { x1: 9, y1: 16, x2: 15, y2: 16 }]],
  cheatsheet: [['path', { d: 'M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z' }], ['path', { d: 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z' }]],
  user: [['path', { d: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2' }], ['circle', { cx: 12, cy: 7, r: 4 }]],
  theme: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 3v18a9 9 0 0 0 0-18z', fill: 'currentColor' }]],
  code: [['path', { d: 'M16 18l6-6-6-6' }], ['path', { d: 'M8 6l-6 6 6 6' }]],
  signout: [['path', { d: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4' }], ['polyline', { points: '16 17 21 12 16 7' }], ['line', { x1: 21, y1: 12, x2: 9, y2: 12 }]],
  chevron: [['polyline', { points: '6 9 12 15 18 9' }]],
  star: [['polygon', { points: '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2' }]],
};
function icon(name, size = 18) {
  return h('svg', { class: 'ico', viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' },
    (ICONS[name] || ICONS.dashboard).map(([tag, attrs]) => h(tag, attrs)));
}

/* The side menu, in categories. `group: null` = shown on its own at the top. */
const NAV_GROUPS = [
  { id: 'system', label: 'System' },
  { id: 'apps', label: 'Apps & web' },
  { id: 'containers', label: 'Containers' },
  { id: 'data', label: 'Data' },
  { id: 'protect', label: 'Security' },
  { id: 'panel', label: 'Panel & help' },
];
const NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: 'dashboard', group: null, page: () => pageDashboard() },
  { id: 'processes', label: 'Processes', icon: 'processes', group: 'system', page: () => pageProcesses() },
  { id: 'services', label: 'Services', icon: 'services', group: 'system', page: () => pageServices() },
  { id: 'packages', label: 'Updates', icon: 'packages', group: 'system', page: () => pagePackages() },
  { id: 'storage', label: 'Memory & Disk', icon: 'databases', group: 'system', page: () => pageStorage() },
  { id: 'network', label: 'Network', icon: 'network', group: 'system', page: () => pageNetwork() },
  { id: 'logs', label: 'Logs', icon: 'logs', group: 'system', admin: true, page: () => pageLogs() },
  { id: 'cron', label: 'Cron jobs', icon: 'cron', group: 'system', admin: true, page: () => pageCron() },
  { id: 'files', label: 'Files', icon: 'files', group: 'system', admin: true, page: () => pageFiles() },
  { id: 'terminal', label: 'Terminal', icon: 'terminal', group: 'system', admin: true, page: () => pageTerminal() },
  { id: 'claude', label: 'Claude', icon: 'terminal', group: 'system', admin: true, page: () => pageClaude() },
  { id: 'deploy', label: 'Deploy', icon: 'deploy', group: 'apps', page: () => pageDeploy() },
  { id: 'domains', label: 'Domains', icon: 'domains', group: 'apps', page: () => pageDomains() },
  { id: 'dns', label: 'DNS & Email', icon: 'dns', group: 'apps', admin: true, page: () => pageDns() },
  { id: 'cfpages', label: 'Cloudflare Pages', icon: 'dns', group: 'apps', admin: true, page: () => pageCfPages() },
  { id: 'docker', label: 'Docker', icon: 'docker', group: 'containers', page: () => pageDocker() },
  { id: 'compose', label: 'Compose', icon: 'compose', group: 'containers', page: () => pageCompose() },
  { id: 'databases', label: 'Databases', icon: 'databases', group: 'data', admin: true, page: () => pageDatabases() },
  { id: 'mysql', label: 'MySQL (WAMP…)', icon: 'mysql', group: 'data', admin: true, page: () => pageMysql() },
  { id: 'backups', label: 'Backups', icon: 'backups', group: 'data', admin: true, page: () => pageBackups() },
  { id: 'security', label: 'Security', icon: 'security', group: 'protect', admin: true, page: () => pageSecurity() },
  { id: 'ssh', label: 'SSH', icon: 'ssh', group: 'protect', admin: true, page: () => pageSshConfig() },
  { id: 'servers', label: 'Servers', icon: 'servers', group: 'panel', admin: true, page: () => pageServers() },
  { id: 'users', label: 'Users', icon: 'users', group: 'panel', admin: true, page: () => pageUsers() },
  { id: 'audit', label: 'Audit log', icon: 'audit', group: 'panel', admin: true, page: () => pageAudit() },
  { id: 'cheatsheet', label: 'Cheat sheet', icon: 'cheatsheet', group: 'panel', page: () => pageCheatSheet() },
];

/** Which menu categories the user has folded away (remembered in this browser). */
function navCollapsed() { try { return new Set(JSON.parse(localStorage.getItem('panel-nav-collapsed') || '[]')); } catch { return new Set(); } }
function saveNavCollapsed(set) { try { localStorage.setItem('panel-nav-collapsed', JSON.stringify([...set])); } catch { /* ignore */ } }


function currentRoute() { return (location.hash.replace(/^#\/?/, '') || 'dashboard'); }
const routeArgs = () => currentRoute().split('/').slice(1);

/** The categorised menu: the Dashboard on its own, then collapsible categories. The category of the open page is always shown. */
function sideNav(items, active, onPick) {
  const collapsed = navCollapsed();
  const link = (n) => h('a', { href: `#/${n.id}`, class: n.id === active.id ? 'active' : '', 'aria-current': n.id === active.id ? 'page' : null, onclick: onPick }, icon(n.icon), h('span', { class: 'lbl' }, n.label));
  const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, items.filter((n) => !n.group).map(link));
  for (const g of NAV_GROUPS) {
    const list = items.filter((n) => n.group === g.id);
    if (!list.length) continue;
    const hasActive = list.some((n) => n.id === active.id);
    const open = hasActive || !collapsed.has(g.id);
    const body = h('div', { class: 'nav-items', id: `nav-${g.id}` }, list.map(link));
    const wrap = h('div', { class: 'nav-group' + (open ? '' : ' collapsed') });
    const head = h('button', { class: 'nav-title', 'aria-expanded': String(open), 'aria-controls': `nav-${g.id}`, onclick: () => {
      const nowOpen = wrap.classList.contains('collapsed');
      wrap.classList.toggle('collapsed', !nowOpen);
      head.setAttribute('aria-expanded', String(nowOpen));
      const set = navCollapsed(); if (nowOpen) set.delete(g.id); else set.add(g.id); saveNavCollapsed(set);
    } }, h('span', {}, g.label), icon('chevron', 14));
    wrap.append(head, body);
    nav.append(wrap);
  }
  return nav;
}

function render() {
  cleanups.forEach((f) => f()); cleanups = [];
  const app = $('#app');
  app.replaceChildren();
  if (state.setupRequired) return app.append(authScreen(true));
  if (!state.user) return app.append(authScreen(false));
  if (state.gate) return app.append(gateScreen());

  const isAdmin = state.user.role === 'admin';
  const loginless = !!(state.features && state.features.loginless);
  const items = NAV.filter((n) => (isAdmin || !n.admin) && !(loginless && n.id === 'users') && !(n.id === 'cfpages' && state.features && state.features.cloudflarePages === false));
  const id = currentRoute().split('/')[0];
  const item = items.find((n) => n.id === id) || items[0];
  const content = h('div', {});
  const picker = h('select', { class: 'server-select', 'aria-label': 'Server', onchange: (e) => selectServer(e.target.value) },
    state.servers.length ? state.servers.map((x) => h('option', { value: x.id, selected: x.id === state.server }, `${x.name}${x.kind === 'local' ? '' : ` — ${x.host}`}`)) : h('option', { value: '' }, 'No servers yet'));
  const side = h('aside', { class: 'side', id: 'side' },
    h('div', { class: 'brand' }, h('span', { class: 'logo' }, h('i')), 'Server Panel'),
    state.version ? h('div', { class: 'muted', style: { fontSize: '11px', margin: '-6px 0 8px 2px' }, title: 'The version of the panel that is running. After updating the files, restart the panel to run the new version.' }, `version ${state.version}`) : null,
    h('div', { class: 'server-pick' }, h('label', {}, 'Server'), picker),
    sideNav(items, item, () => side.classList.remove('open')),
    h('div', { class: 'spacer' }),
    h('div', { class: 'nav' },
      loginless ? null : h('a', { href: '#', onclick: (e) => { e.preventDefault(); accountDialog(); } }, icon('user'), `${state.user.username} (${state.user.role})`),
      isStateless() && state.user.role === 'admin' ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); lockPanel(); } }, icon('user'), 'Lock panel') : null,
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); toggleTheme(); } }, icon('theme'), 'Toggle theme'),
      loginless ? null :
      h('a', { href: '#', onclick: async (e) => { e.preventDefault(); BrowserVault.lock(); try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ } state.user = null; render(); } }, icon('signout'), 'Sign out')));
  app.append(h('div', { class: 'shell' }, side, h('main', { class: 'main' },
    h('button', { class: 'menu-btn', 'aria-label': 'Menu', onclick: () => side.classList.toggle('open'), style: { marginBottom: '12px' } }, '☰ Menu'), content)));
  content.append(h('div', { id: 'conn-banner', class: 'alert crit hidden', role: 'alert' }), item.id === 'servers' ? null : vaultBanner());
  const needsServer = !['servers', 'users', 'audit'].includes(item.id);
  try {
    if (needsServer && !state.server) content.append(noServerState());
    else content.append(item.page());
  } catch (e) { content.append(h('div', { class: 'notice' }, `Failed to load: ${e.message}`)); }
}

function noServerState() {
  const admin = state.user.role === 'admin';
  return h('div', { class: 'card empty', style: { padding: '48px 24px' } },
    h('h2', { style: { justifyContent: 'center', fontSize: '18px' } }, 'No servers connected yet'),
    h('p', { class: 'muted' }, admin ? 'Add a server with its address and SSH key (.pem or .ppk) to start managing it.' : 'Ask an administrator to add a server.'),
    admin ? h('button', { class: 'primary', onclick: () => { location.hash = '#/servers'; setTimeout(() => addServerDialog(), 50); } }, 'Add your first server') : null);
}

function toggleTheme() {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('panel-theme', next); } catch { /* ignore */ }
}

function pageHeader(title, sub, ...right) {
  return h('div', { class: 'top' }, h('div', {}, h('h1', {}, title), sub ? h('div', { class: 'sub' }, sub) : null), h('div', { class: 'row' }, right));
}

// ---------------------------------------------------------------- auth screens
/** "Where do I find the setup token?": the answer depends on how this panel was started. */
function setupTokenHelp() {
  const { how, unit } = state.setupHelp || {};
  const cmd = (text) => h('div', { class: 'row', style: { gap: '6px', margin: '4px 0', flexWrap: 'nowrap' } }, h('code', { class: 'mono', style: { overflowWrap: 'anywhere', flex: '1 1 auto' } }, text),
    h('button', { type: 'button', class: 'sm', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select the text and copy it'); } } }, 'Copy'));
  const body = how === 'env' ? [h('p', {}, 'This panel was started with a token chosen by its owner: the value of the ', h('code', {}, 'PANEL_SETUP_TOKEN'), ' setting. Ask whoever deployed it, or look at the app’s environment variables on the Deploy page.')]
    : how === 'systemd' ? [h('p', {}, 'The token is in the panel’s log on the server. Run this on the server:'), cmd(`sudo journalctl -u ${unit} --no-pager -n 100 -o cat | grep "Setup token"`), h('p', { class: 'muted' }, 'Deployed with another panel? Open that panel’s Logs page, pick the service ', h('b', {}, unit), ' and search for “Setup token”.')]
      : how === 'docker' ? [h('p', {}, 'The token is in the container’s log. Run this where Docker runs:'), cmd('docker compose logs panel | grep -i "setup token"'), h('p', { class: 'muted' }, 'Not using compose? ', h('code', {}, 'docker logs <container> | grep -i "setup token"'))]
        : [h('p', {}, 'The token is printed in the window or terminal where the panel was started, in a line that says ', h('b', {}, 'Setup token:'), '. Using “Start Server Panel”? The page opens with the token already filled in.')];
  return h('details', { class: 'sec', style: { marginTop: '8px' } }, h('summary', {}, 'Where do I find the setup token?'), h('div', { class: 'sec-body', style: { fontSize: '13px' } }, ...body,
    how === 'env' ? null : h('p', { class: 'muted' }, 'A new token is created every time the panel starts, until the first admin exists. If you lost it, restart the panel and read the new one.')));
}

function authScreen(setup) {
  const err = h('div', { class: 'err', role: 'alert' });
  const user = h('input', { id: 'u', autocomplete: 'username', required: true });
  const pass = h('input', { id: 'p', type: 'password', autocomplete: setup ? 'new-password' : 'current-password', required: true });
  const fromUrl = (location.hash.match(/^#setup=([A-Za-z0-9]+)$/) || [])[1] || '';
  const help = (state.setupHelp || {}).how;
  const token = setup ? h('input', { id: 't', autocomplete: 'off', required: true, value: fromUrl, placeholder: help === 'env' ? 'The value you set as PANEL_SETUP_TOKEN' : 'Printed when the panel started' }) : null;
  if (fromUrl) history.replaceState(null, '', location.pathname); // the token is single use; do not leave it in the address bar
  const code = h('input', { id: 'c', autocomplete: 'one-time-code', inputmode: 'text', placeholder: '123456 or a recovery code' });
  const codeBox = h('div', { class: 'field hidden' }, h('label', { for: 'c' }, 'Code from your authenticator app'), code);
  const btn = h('button', { class: 'primary', type: 'submit' }, setup ? 'Create admin account' : 'Sign in');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ''; btn.disabled = true;
      try {
        const r = await api(setup ? '/api/setup' : '/api/login', { method: 'POST', body: { username: user.value, password: pass.value, setupToken: token && token.value, code: code.value.trim() || undefined } });
        if (r.needs2fa) { codeBox.classList.remove('hidden'); code.focus(); btn.disabled = false; err.textContent = 'Enter the 6-digit code from your authenticator app.'; return; }
        state.user = r.user; state.setupRequired = false; await runGate(); await loadServers(); render();
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    },
  },
    h('div', { class: 'field' }, h('label', { for: 'u' }, 'Username'), user),
    h('div', { class: 'field' }, h('label', { for: 'p' }, 'Password'), pass), codeBox,
    token ? (fromUrl ? h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '10px' } }, '✓ Setup token filled in automatically.') : h('div', { class: 'field' }, h('label', { for: 't' }, 'Setup token'), token, setupTokenHelp())) : null,
    err, btn);
  return h('div', { class: 'auth' }, h('div', { class: 'card' },
    h('h1', {}, setup ? 'Welcome — set up your panel' : 'Server Panel'),
    h('p', { class: 'muted' }, setup ? 'Create the first administrator. Use at least 10 characters.' : 'Sign in to continue.'), form));
}

/** Reboot the selected server: typed confirmation, then wait until it answers again. */
function rebootDialog() {
  const srv = currentServer();
  if (!srv) return;
  const name = srv.name;
  const input = h('input', { autocomplete: 'off', placeholder: name });
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  const go = h('button', { class: 'danger', disabled: true, cmd: 'systemctl reboot   # started 3 seconds after you confirm, so this page gets its answer first\n# the panel then waits and reconnects when the server is back (usually 30-90 seconds)' }, 'Reboot now');
  input.oninput = () => { go.disabled = input.value !== name; };
  go.onclick = act(go, async () => {
    err.classList.add('hidden');
    try { await api('/api/server/reboot', { method: 'POST', body: { confirm: input.value } }); } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); return; }
    close(); waitForReboot(name);
  });
  const close = modal(`Reboot ${name}?`, h('div', {}, err,
    h('p', {}, 'The whole server restarts. Websites and apps on it are unavailable for about a minute, running requests are cut, and your SSH sessions end. Services that start on boot come back by themselves.'),
    h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Check the Services page first: anything not enabled to start on boot will stay stopped.'),
    h('div', { class: 'field' }, h('label', {}, `Type ${name} to confirm`), input),
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)));
}

function waitForReboot(name) {
  const msg = h('div', {}, 'Waiting for the server to go down…');
  let stopped = false; const t0 = Date.now();
  const close = modal(`Rebooting ${name}`, h('div', {}, msg, h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'This page reconnects by itself. Usually 30–90 seconds.')), { actions: [{ label: 'Stop waiting', onclick: (c) => { stopped = true; c(); } }] });
  (async () => {
    let wentDown = false;
    await new Promise((r) => setTimeout(r, 6000));
    while (!stopped && Date.now() - t0 < 10 * 60 * 1000) {
      try { await api('/api/system'); if (wentDown || Date.now() - t0 > 90000) { close(); toast(`${name} is back online`); if (typeof render === 'function') render(); return; } msg.textContent = 'The server still answers (the reboot may not have started yet)…'; }
      catch { wentDown = true; msg.textContent = `The server is restarting… ${Math.round((Date.now() - t0) / 1000)} s`; }
      await new Promise((r) => setTimeout(r, 4000));
    }
  })();
}

function twoStepSection() {
  const box = h('div', { style: { marginTop: '16px', paddingTop: '12px', borderTop: '1px solid var(--line)' } });
  const paint = () => {
    const on = state.user.totp;
    const btn = h('button', { class: on ? 'danger' : 'primary' }, on ? 'Turn off two-step verification' : 'Set up two-step verification');
    btn.onclick = on ? twoStepOff : twoStepSetup;
    box.replaceChildren(h('h3', { style: { margin: '0 0 6px' } }, 'Two-step verification'),
      h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 8px' } }, on ? 'On: signing in needs a code from your authenticator app as well as your password.' : 'Adds a code from an authenticator app (Google Authenticator, Authy, 1Password…) to sign-in, so a stolen password alone is not enough.'), btn);
  };
  async function twoStepSetup() {
    const pw = await promptDialog('Confirm your password', 'Password', '', { type: 'password' }); if (!pw) return;
    let st; try { st = await api('/api/account/2fa/start', { method: 'POST', body: { password: pw } }); } catch (e) { return fail(e); }
    const code = h('input', { autocomplete: 'one-time-code', inputmode: 'numeric', placeholder: '123456' });
    const spaced = st.secret.match(/.{1,4}/g).join(' ');
    const close = modal('Set up two-step verification', h('div', {},
      h('p', {}, '1. In your authenticator app choose “add account” → “enter a setup key” and type this key (account: ', h('strong', {}, state.user.username), '):'),
      copyRow(st.secret, 'Setup key'), h('p', { class: 'muted', style: { fontSize: '12px' } }, `Shown in groups: ${spaced}. Time-based, 6 digits.`),
      h('p', {}, '2. Enter the 6-digit code the app shows now:'), h('div', { class: 'field' }, code)), {
      actions: [{ label: 'Cancel', onclick: (c) => c() }, { label: 'Turn on', cls: 'primary', onclick: async (c) => {
        try {
          const r = await api('/api/account/2fa/enable', { method: 'POST', body: { code: code.value } });
          state.user.totp = true; c(); paint();
          modal('Save your recovery codes', h('div', {}, h('p', {}, 'If you lose your phone, each of these codes lets you sign in once. They are shown only now: store them somewhere safe.'), h('pre', { class: 'out' }, r.recovery.join('\n'))), { actions: [{ label: 'I saved them', cls: 'primary', onclick: (cc) => cc() }] });
        } catch (e) { fail(e); }
      } }],
    });
    void close;
  }
  async function twoStepOff() {
    const pw = await promptDialog('Confirm your password', 'Password', '', { type: 'password' }); if (!pw) return;
    const code = await promptDialog('Code', 'Current code from the app, or a recovery code'); if (!code) return;
    try { await api('/api/account/2fa/disable', { method: 'POST', body: { password: pw, code } }); state.user.totp = false; toast('Two-step verification is off'); paint(); } catch (e) { fail(e); }
  }
  paint();
  return box;
}

function accountDialog() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const nw = h('input', { type: 'password', autocomplete: 'new-password' });
  modal('Change password', h('div', {},
    h('div', { class: 'field' }, h('label', {}, 'Current password'), cur),
    h('div', { class: 'field' }, h('label', {}, 'New password (min 10 characters)'), nw), twoStepSection()), {
    actions: [{ label: 'Cancel', onclick: (c) => c() }, {
      label: 'Change', cls: 'primary',
      onclick: async (c) => { try { await api('/api/account/password', { method: 'POST', body: { current: cur.value, password: nw.value } }); toast('Password changed'); c(); } catch (e) { fail(e); } },
    }],
  });
}

// ---------------------------------------------------------------- dashboard
function pageDashboard() {
  const root = h('div', {});
  const alertsBox = h('div', {});
  const stats = h('div', { class: 'grid g4' });
  const cpuChart = lineChart({ series: [{ color: '#2563eb', get: (p) => p.cpu }] });
  const memChart = lineChart({ series: [{ color: '#16a34a', get: (p) => p.mem.percent }] });
  const netChart = lineChart({
    series: [{ color: '#2563eb', get: (p) => p.rx }, { color: '#f59e0b', get: (p) => p.tx }],
    max: (pts) => Math.max(1024, ...pts.map((p) => Math.max(p.rx, p.tx))) * 1.1, format: (v) => fmt.bytes(v, 0),
  });
  const cores = h('div', { class: 'cores' });
  const disksBox = h('div', {});
  const infoBox = h('div', {});
  const topBox = h('div', { class: 'card' }, h('h2', {}, 'Busiest processes'), h('div', { class: 'muted' }, 'Loading…'));
  const range = h('span', { class: 'muted', style: { fontSize: '12px', fontWeight: 400, marginLeft: '8px' } });
  const header = pageHeader('Dashboard', 'Live system overview', state.user.role === 'admin' && (currentServer() || {}).kind === 'ssh' ? h('button', { class: 'danger', cmd: 'systemctl reboot   # after you type the server name to confirm', onclick: rebootDialog }, 'Reboot server…') : null);
  root.append(header, alertsBox, stats,
    h('div', { class: 'grid g2', style: { marginTop: '14px' } },
      h('div', { class: 'card' }, h('h2', {}, 'CPU usage', range), cpuChart.el),
      h('div', { class: 'card' }, h('h2', {}, 'Memory usage'), memChart.el),
      h('div', { class: 'card' }, h('h2', {}, 'Network throughput', h('span', { class: 'legend' }, h('span', {}, h('i', { style: { background: '#2563eb' } }), 'Download'), h('span', {}, h('i', { style: { background: '#f59e0b' } }), 'Upload'))), netChart.el),
      h('div', { class: 'card' }, h('h2', {}, 'CPU cores'), cores)),
    h('div', { class: 'grid g2', style: { marginTop: '14px' } },
      topBox,
      h('div', { class: 'card' }, h('h2', {}, 'Disks'), disksBox)),
    h('div', { class: 'card', style: { marginTop: '14px' } }, h('h2', {}, 'System'), infoBox));

  const statCard = (label, value, detail, pct) => h('div', { class: 'card stat' },
    h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'detail' }, detail),
    pct === undefined ? null : h('div', { class: 'bar ' + level(pct) }, h('span', { style: { width: `${Math.min(100, pct)}%` } })));

  let points = [];
  async function tickMetrics() {
    const r = await api('/api/metrics');
    points = r.points;
    const l = points[points.length - 1];
    if (!l) return;
    const perCore = l.cores.length ? (l.load[0] / l.cores.length) * 100 : undefined; // a load of 1.0 on one core is "full"; on 4 cores it is 25%
    if (points.length > 1) range.textContent = `last ${Math.max(1, Math.round((l.t - points[0].t) / 60000))} min`;
    stats.replaceChildren(
      statCard('CPU', fmt.pct(l.cpu), `Load ${l.load.map((x) => x.toFixed(2)).join(' · ')}${l.cores.length ? ` on ${l.cores.length} core${l.cores.length === 1 ? '' : 's'}` : ''}`, Math.max(l.cpu, perCore === undefined ? 0 : Math.min(perCore, 100))),
      statCard('Memory', fmt.pct(l.mem.percent), `${fmt.bytes(l.mem.used)} of ${fmt.bytes(l.mem.total)}`, l.mem.percent),
      statCard('Network ↓', fmt.rate(l.rx), 'Receive'),
      statCard('Network ↑', fmt.rate(l.tx), 'Transmit'),
      ...(l.swap.total ? [statCard('Swap', fmt.pct((l.swap.used / l.swap.total) * 100), `${fmt.bytes(l.swap.used)} of ${fmt.bytes(l.swap.total)}`, (l.swap.used / l.swap.total) * 100)] : []));
    cpuChart.update(points); memChart.update(points); netChart.update(points);
    cores.replaceChildren(...l.cores.map((c, i) => h('div', { class: 'core' }, `Core ${i}`, h('div', { class: 'bar ' + level(c) }, h('span', { style: { width: `${c}%` } })), fmt.pct(c))));
  }
  async function tickTop() {
    const r = await api('/api/processes');
    if (!r.available) { topBox.replaceChildren(h('h2', {}, 'Busiest processes'), h('div', { class: 'muted' }, r.error || 'Not available on this server')); return; }
    const mini = (title, key, fmtv) => {
      const list = [...r.list].sort((a, b) => b[key] - a[key]).slice(0, 5);
      return h('div', {}, h('div', { class: 'muted', style: { fontSize: '12px', margin: '2px 0 4px' } }, title),
        ...list.map((p) => h('div', { class: 'row', style: { justifyContent: 'space-between', gap: '8px', padding: '2px 0', flexWrap: 'nowrap' } }, h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: p.command }, p.name, h('span', { class: 'muted' }, ` ${p.pid}`)), h('b', { class: p[key] >= 50 ? 'bad-text' : '' }, fmtv(p)))));
    };
    topBox.replaceChildren(h('h2', {}, 'Busiest processes', h('a', { href: '#/processes', style: { fontSize: '12.5px', fontWeight: 400, marginLeft: '8px' } }, 'All processes →')),
      h('div', { class: 'grid g2', style: { gap: '14px' } }, mini('By CPU', 'cpu', (p) => fmt.pct(p.cpu, 1)), mini('By memory', 'mem', (p) => `${fmt.pct(p.mem, 1)} · ${fmt.bytes(p.rss, 0)}`)));
  }
  async function tickSlow() {
    const [sys, al, svc] = await Promise.all([api('/api/system'), api('/api/alerts'), api('/api/services').catch(() => null)]);
    // one box for everything that needs a look: alerts, failed services (each links to where it is fixed)
    const failed = svc && svc.available ? (svc.list || []).filter((u) => u.active === 'failed') : [];
    const items = [...al.alerts.map((a) => h('div', { class: 'alert ' + (a.level === 'crit' ? 'crit' : '') }, '⚠ ' + a.message)),
      ...(failed.length ? [h('div', { class: 'alert crit' }, `✕ ${failed.length} service${failed.length === 1 ? ' has' : 's have'} failed: ${failed.slice(0, 4).map((u) => u.unit.replace(/\.service$/, '')).join(', ')}${failed.length > 4 ? ` and ${failed.length - 4} more` : ''}. `, h('a', { href: '#/services' }, 'Open Services'))] : [])];
    alertsBox.replaceChildren(...(items.length ? items : [h('div', { class: 'alert ok', style: { display: 'flex', gap: '8px' } }, '✓ ', 'Everything looks healthy: CPU, memory and disks are below their alert thresholds' + (svc && svc.available ? ' and no service has failed.' : '.'))]));
    const i = sys.info;
    infoBox.replaceChildren(h('table', {}, h('tbody', {}, [
      ['Hostname', i.hostname], ['OS', i.os], ['Kernel', `${i.kernel} (${i.arch})`], ['CPU', `${i.cpuModel} × ${i.cpuCount}`],
      ['Uptime', fmt.uptime(i.uptime)], ['Booted', fmt.date(i.bootTime)], ['Connected as', i.user || '—'],
      ['Addresses', i.interfaces.filter((x) => !x.internal && x.family === 'IPv4').map((x) => `${x.address} (${x.name})`).join(', ') || '–'],
      ...(sys.aws ? [['EC2 instance', `${sys.aws.instanceId} · ${sys.aws.instanceType}`], ['Zone', `${sys.aws.availabilityZone} (${sys.aws.region})`],
        ['Public IP', sys.aws.publicIp || '–'], ['AMI', sys.aws.amiId || '–']] : []),
    ].map(([k, v]) => h('tr', {}, h('td', { class: 'muted' }, k), h('td', { class: 'wrap' }, v))))));
    disksBox.replaceChildren(...(sys.disks.length ? sys.disks.map((d) => h('div', { style: { marginBottom: '12px' } },
      h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('strong', {}, d.mount), h('span', { class: 'muted' }, `${fmt.bytes(d.used)} / ${fmt.bytes(d.total)} · ${d.type}`)),
      h('div', { class: 'bar ' + level(d.percent) }, h('span', { style: { width: `${d.percent}%` } })))) : [h('div', { class: 'empty' }, 'No disks reported')]));
  }
  if (state.user.role === 'admin') {
    header.lastChild.append(h('button', { class: 'sm', cmd: 'panel: sets when the dashboard shows CPU / memory / disk warnings', onclick: thresholdDialog }, 'Alert thresholds'));
  }
  poll(tickMetrics, 3000); poll(tickSlow, 15000); poll(tickTop, 6000);
  return root;
}

async function thresholdDialog() {
  const cur = (await api('/api/alerts')).thresholds;
  const inputs = {};
  const body = h('div', {}, ['cpu', 'mem', 'disk'].map((k) => {
    inputs[k] = h('input', { type: 'number', min: 1, max: 100, value: cur[k] });
    return h('div', { class: 'field' }, h('label', {}, `${k.toUpperCase()} alert at (%)`), inputs[k]);
  }));
  modal('Alert thresholds', body, { actions: [{ label: 'Cancel', onclick: (c) => c() }, {
    label: 'Save', cls: 'primary',
    onclick: async (c) => { try { await api('/api/alerts/thresholds', { method: 'PUT', body: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, Number(v.value)])) }); toast('Saved'); c(); } catch (e) { fail(e); } },
  }] });
}

// ---------------------------------------------------------------- processes
function pageProcesses() {
  const isAdmin = state.user.role === 'admin';
  const holder = h('div', { class: 'card' });
  const strip = h('div', { class: 'strip hidden' });
  const sort = { key: 'cpu', dir: 'desc', onSort(k) { if (sort.key === k) sort.dir = sort.dir === 'asc' ? 'desc' : 'asc'; else { sort.key = k; sort.dir = 'desc'; } draw(); } };
  const search = h('input', { placeholder: 'Filter by name, user, PID, command…', class: 'grow', oninput: () => draw() });
  const who = h('select', { 'aria-label': 'User', onchange: () => draw() }, h('option', { value: '' }, 'All users'));
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
  const groupSw = h('input', { type: 'checkbox', class: 'switch', id: 'proc-group', 'aria-label': 'Group by program', onchange: () => { grouped = groupSw.checked; draw(); } });
  let rows = []; let paused = false; let showAll = false; let view = 'all'; let grouped = false;
  const expanded = new Set(); // PIDs whose full command line is shown (kept across the automatic refresh)
  const pause = h('button', { cmd: 'panel: stops/starts the automatic refresh of this list', onclick: () => { paused = !paused; pause.textContent = paused ? 'Resume' : 'Pause'; strip.classList.toggle('warn', paused); } }, 'Pause');
  const busy = (r) => r.cpu >= 1 || r.mem >= 2;
  const odd = (r) => /^[ZD]/.test(r.state || '');
  const VIEWS = [['all', 'All', () => true], ['busy', 'Busy', busy], ['odd', 'Stuck or zombie', odd]];
  const levelBadge = (v, warnAt, badAt) => (v >= badAt ? h('span', { class: 'badge bad' }, v.toFixed(1)) : v >= warnAt ? h('span', { class: 'badge warn' }, v.toFixed(1)) : v.toFixed(1));
  const columns = [
    { key: 'pid', label: 'PID', num: true, phone: 'hide' }, { key: 'user', label: 'User', phone: 'hide' },
    { key: 'cpu', label: 'CPU %', num: true, render: (r) => levelBadge(r.cpu, 20, 60) }, { key: 'mem', label: 'MEM %', num: true, render: (r) => levelBadge(r.mem, 10, 30) },
    { key: 'rss', label: 'RSS', num: true, render: (r) => fmt.bytes(r.rss), phone: 'hide' },
    { key: 'state', label: 'State', phone: 'hide', render: (r) => (odd(r) ? h('span', { class: 'badge warn', title: /^Z/.test(r.state) ? 'Zombie: finished, but its parent has not collected it' : 'Uninterruptible sleep (usually waiting for disk or network)' }, r.state) : r.state) },
    { key: 'elapsed', label: 'Elapsed', phone: 'hide' },
    // the program name, then its full command line on one clamped line (click to read all of it)
    { key: 'command', label: 'Command', phone: 'title', render: (r) => h('div', { class: 'proc' }, h('b', {}, r.name),
      h('span', { class: 'clamp mono' + (expanded.has(r.pid) ? ' open' : ''), title: r.command, onclick: (e) => { const on = !expanded.has(r.pid); if (on) expanded.add(r.pid); else expanded.delete(r.pid); e.currentTarget.classList.toggle('open', on); } }, r.command)) },
  ];
  const groupColumns = [
    { key: 'name', label: 'Program', phone: 'title', render: (g) => h('b', {}, g.name) },
    { key: 'count', label: 'Processes', num: true },
    { key: 'cpu', label: 'CPU %', num: true, render: (g) => levelBadge(g.cpu, 40, 100) }, { key: 'mem', label: 'MEM %', num: true, render: (g) => levelBadge(g.mem, 20, 50) },
    { key: 'rss', label: 'RSS', num: true, render: (g) => fmt.bytes(g.rss), phone: 'hide' },
    { key: 'users', label: 'User', phone: 'hide' },
  ];
  const sum = (l, k) => l.reduce((n, x) => n + (Number(x[k]) || 0), 0);
  function groupsOf(list) {
    const m = new Map();
    for (const r of list) { const g = m.get(r.name) || { name: r.name, count: 0, cpu: 0, mem: 0, rss: 0, set: new Set(), pids: [] }; g.count++; g.cpu += r.cpu; g.mem += r.mem; g.rss += r.rss; g.set.add(r.user); g.pids.push(r.pid); m.set(r.name, g); }
    return [...m.values()].map((g) => ({ ...g, users: [...g.set].join(', ') }));
  }
  function draw() {
    const pick = VIEWS.find((v) => v[0] === view)[2];
    const list = rows.filter((r) => pick(r) && (!who.value || r.user === who.value));
    const states = (k) => rows.filter((r) => r.state && r.state.startsWith(k)).length;
    strip.className = 'strip' + (paused ? ' warn' : '');
    strip.replaceChildren(h('span', { class: 'label' }, `${rows.length} processes`), h('span', { class: 'muted' }, `${states('R')} running · ${states('S') + states('I')} sleeping${states('Z') ? ` · ${states('Z')} zombie` : ''}${states('D') ? ` · ${states('D')} waiting for disk` : ''} · together ${fmt.pct(sum(rows, 'cpu'), 0)} CPU, ${fmt.pct(sum(rows, 'mem'), 0)} memory${paused ? ' · refresh paused' : ''}`));
    seg.replaceChildren(...VIEWS.map(([v, label, fn]) => h('button', { class: view === v ? 'active' : '', 'aria-pressed': String(view === v), onclick: () => { view = v; draw(); } }, label, h('span', { class: 'cnt' }, String(rows.filter(fn).length)))));
    if (grouped) {
      const gs = groupsOf(list).sort((a, b) => b[sort.key === 'cpu' || sort.key === 'mem' || sort.key === 'rss' || sort.key === 'count' ? sort.key : 'cpu'] - a[sort.key === 'cpu' || sort.key === 'mem' || sort.key === 'rss' || sort.key === 'count' ? sort.key : 'cpu']);
      holder.replaceChildren(dataTable({
        columns: groupColumns, rows: gs, sort: { key: 'none', dir: 'asc', onSort: (k) => { sort.key = k; sort.dir = 'desc'; draw(); } }, filterText: search.value, empty: 'No matching processes',
        rowActions: (g) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
          h('button', { class: 'sm', cmd: 'panel: shows the individual processes of this program', onclick: () => { grouped = false; groupSw.checked = false; search.value = g.name; draw(); } }, 'Show'),
          isAdmin && g.count > 1 ? actionMenu([{ label: `Stop all ${g.count}…`, cls: 'danger', cmd: `kill -s TERM ${g.pids.slice(0, 6).join(' ')} ...   # each one is asked to exit cleanly`, onclick: () => stopAll(g) }]) : null),
      }));
      return;
    }
    holder.replaceChildren(dataTable({
      columns, rows: list, sort, filterText: search.value, empty: 'No matching processes', limit: showAll ? 0 : (matchMedia('(max-width: 640px)').matches ? 25 : 60), onShowAll: () => { showAll = true; draw(); },
      rowActions: isAdmin ? (r) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        h('button', { class: 'sm', cmd: `kill -s TERM ${r.pid}   # asks the process to exit cleanly`, onclick: () => signal(r, 'SIGTERM') }, 'Stop'),
        actionMenu([{ label: 'Kill (SIGKILL)…', cls: 'danger', cmd: `kill -s KILL ${r.pid}   # ends it immediately`, onclick: () => signal(r, 'SIGKILL') }])) : null,
    }));
  }
  async function signal(r, sig) {
    if (!(await confirmDialog(`Send ${sig}?`, `Process ${r.pid} (${r.name}) owned by ${r.user}.\n${r.command.slice(0, 200)}`, sig === 'SIGKILL' ? 'Kill' : 'Stop'))) return;
    try { await api('/api/processes/kill', { method: 'POST', body: { pid: r.pid, signal: sig } }); toast(`${sig} sent to ${r.pid}`); load(true); } catch (e) { fail(e); }
  }
  async function stopAll(g) {
    if (!(await confirmDialog(`Stop all ${g.count} “${g.name}” processes?`, `Each one is asked to exit cleanly (SIGTERM). If this program is a web server or a worker pool, the apps behind it stop answering until it is started again.`, `Stop ${g.count}`))) return;
    let ok = 0; let firstErr = null;
    for (const pid of g.pids) { try { await api('/api/processes/kill', { method: 'POST', body: { pid, signal: 'SIGTERM' } }); ok++; } catch (e) { firstErr = firstErr || e; } }
    toast(`SIGTERM sent to ${ok} of ${g.count}`, ok < g.count); if (firstErr && !ok) fail(firstErr); load(true);
  }
  async function load(force) {
    if (paused && !force) return;
    const r = await api('/api/processes');
    if (!r.available) { holder.replaceChildren(h('div', { class: 'notice' }, r.error)); return; }
    rows = r.list;
    const users = [...new Set(rows.map((x) => x.user))].sort(); const cur = who.value;
    who.replaceChildren(h('option', { value: '' }, 'All users'), ...users.map((u) => h('option', { value: u }, u))); who.value = users.includes(cur) ? cur : '';
    draw();
  }
  poll(load, 4000);
  return h('div', {}, pageHeader('Processes', 'Sorted by CPU by default — click a column header to re-sort'), strip,
    h('div', { class: 'toolbar' }, seg, who, h('label', { class: 'row', for: 'proc-group', style: { gap: '6px' } }, groupSw, 'Group by program')),
    h('div', { class: 'toolbar' }, search, pause), holder);
}

// ---------------------------------------------------------------- services
function pageServices() {
  const isAdmin = state.user.role === 'admin';
  const holder = h('div', { class: 'card' });
  const search = h('input', { class: 'grow', placeholder: 'Filter services…', oninput: () => draw() });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
  const strip = h('div', { class: 'strip bad hidden', role: 'alert' });
  const sort = { key: 'rank', dir: 'asc', onSort(k) { sort.dir = sort.key === k && sort.dir === 'asc' ? 'desc' : 'asc'; sort.key = k; draw(); } };
  let list = []; let filter = 'all';
  // the services people look for first, shown as a row of status dots above the table
  const KEY = [['nginx', 'nginx'], ['php-fpm', 'PHP-FPM'], ['mariadb', 'MariaDB'], ['mysqld', 'MySQL'], ['postgresql', 'PostgreSQL'], ['docker', 'Docker'], ['sshd', 'SSH'], ['crond', 'Cron'], ['fail2ban', 'fail2ban'], ['firewalld', 'Firewall'], ['redis', 'Redis'], ['chronyd', 'Time sync']];
  const keyRow = h('div', { class: 'pills', style: { marginBottom: '10px' }, role: 'group', 'aria-label': 'Common services' });
  // stopping these can lock you out of the server (the panel itself connects over SSH) or take the network down
  const RISKY = /^(sshd|NetworkManager|systemd-networkd|systemd-resolved|amazon-ssm-agent|chronyd)\.service$|^php.*fpm|^nginx|^httpd|^docker/;
  const RISK_TEXT = { sshd: 'The panel connects to this server over SSH. Stopping sshd ends every SSH session and blocks new ones until you start it again from the cloud console.', NetworkManager: 'Stopping the network service can disconnect this server completely.', 'systemd-networkd': 'Stopping the network service can disconnect this server completely.' };
  const matches = (u, f) => f === 'all' || (f === 'inactive' ? u.active === 'inactive' : u.active === f);
  async function act_(unit, action) {
    const base = unit.replace(/\.service$/, '');
    const extra = RISK_TEXT[base] || (RISKY.test(unit) && action !== 'start' ? 'Sites or apps that depend on it stop answering while it is down.' : '');
    if (['stop', 'disable', 'restart'].includes(action) && !(await confirmDialog(`${action[0].toUpperCase()}${action.slice(1)} ${unit}?`, `${extra || 'This affects the running system.'}${RISK_TEXT[base] ? '' : ''}`, action, action === 'stop' && !!RISK_TEXT[base]))) return;
    try { await api('/api/services/action', { method: 'POST', body: { unit, action } }); toast(`${action} ${unit}: ok`); load(); } catch (e) { fail(e); }
  }
  async function showLogs(unit) {
    try { const r = await api('/api/logs/journal?lines=150&unit=' + encodeURIComponent(unit)); modal(`Recent log of ${unit}`, h('pre', { class: 'out', style: { maxHeight: '60vh', overflow: 'auto' } }, r.output || '(nothing logged)'), { wide: true, actions: [{ label: 'Open in Logs', onclick: (c) => { c(); try { sessionStorage.setItem('logs.unit', unit.replace(/\.service$/, '')); } catch { /* ignore */ } location.hash = '#/logs'; } }, { label: 'Close', onclick: (c) => c() }] }); } catch (e) { fail(e); }
  }
  async function showStatus(unit) {
    try { const r = await api('/api/services/status?unit=' + encodeURIComponent(unit)); modal(unit, h('pre', { class: 'out' }, r.output), { wide: true, actions: [{ label: 'Close', onclick: (c) => c() }] }); } catch (e) { fail(e); }
  }
  function drawSeg() {
    const n = (f) => list.filter((u) => matches(u, f)).length;
    seg.replaceChildren(...[['all', 'All'], ['active', 'Active'], ['failed', 'Failed'], ['inactive', 'Inactive']].map(([id, label]) =>
      h('button', { class: (filter === id ? 'active ' : '') + (id === 'failed' && n('failed') ? 'has-failed' : ''), 'aria-pressed': String(filter === id), onclick: () => { filter = id; drawSeg(); draw(); } }, label, h('span', { class: 'cnt' }, n(id)))));
    keyRow.replaceChildren(...KEY.map(([name, label]) => list.find((u) => u.unit === `${name}.service`)).filter(Boolean).map((u, i) => {
      const label = KEY.find(([n]) => `${n}.service` === u.unit)[1];
      return h('button', { class: 'pill', title: `${u.unit}: ${u.active} (${u.sub})`, onclick: () => { search.value = u.unit.replace(/\.service$/, ''); filter = 'all'; drawSeg(); draw(); } }, label, h('span', { class: 'sdot ' + (u.active === 'active' ? 'ok' : u.active === 'failed' ? 'bad' : 'warn'), style: { marginLeft: '6px' }, 'aria-hidden': 'true' }));
    }));
    keyRow.style.display = keyRow.children.length ? '' : 'none';
    const failed = list.filter((u) => u.active === 'failed');
    if (failed.length && filter !== 'failed') {
      strip.className = 'strip bad';
      strip.replaceChildren(h('span', { class: 'grow' }, `${failed.length} service${failed.length === 1 ? ' has' : 's have'} failed: `, h('b', {}, failed.slice(0, 4).map((u) => u.unit.replace(/\.service$/, '')).join(', ') + (failed.length > 4 ? ` and ${failed.length - 4} more` : ''))),
        h('button', { class: 'sm', onclick: () => { filter = 'failed'; drawSeg(); draw(); } }, 'Show'));
    } else strip.className = 'strip bad hidden';
  }
  function draw() {
    const rank = { failed: 0, activating: 1, active: 2 };
    const rows = list.filter((u) => matches(u, filter)).map((u) => ({ ...u, rank: rank[u.active] ?? 3 }));
    holder.replaceChildren(dataTable({
      columns: [
        { key: 'unit', label: 'Unit', phone: 'title', render: (r) => h('a', { href: '#', title: 'Show systemctl status', onclick: (e) => { e.preventDefault(); showStatus(r.unit); } }, r.unit) },
        { key: 'active', label: 'State', render: (r) => h('span', { class: 'badge ' + (r.active === 'active' ? 'ok' : r.active === 'failed' ? 'bad' : '') }, `${r.active} (${r.sub})`) },
        { key: 'enabled', label: 'Starts at boot', render: (r) => (isAdmin && ['enabled', 'disabled'].includes(r.enabled)
          ? h('button', { class: 'sm', title: r.enabled === 'enabled' ? 'Click to stop it starting at boot' : 'Click to start it at boot', cmd: `systemctl ${r.enabled === 'enabled' ? 'disable' : 'enable'} ${r.unit}   # ${r.enabled === 'enabled' ? 'no longer starts at boot' : 'starts at boot'}`, onclick: () => act_(r.unit, r.enabled === 'enabled' ? 'disable' : 'enable') }, r.enabled === 'enabled' ? '✓ enabled' : 'disabled')
          : r.enabled) },
        { key: 'description', label: 'Description', wrap: true, phone: 'hide' },
      ],
      rows, sort, filterText: search.value, empty: 'No matching services',
      rowActions: isAdmin ? (r) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        r.active === 'active' ? h('button', { class: 'sm', cmd: `systemctl restart ${r.unit}`, onclick: () => act_(r.unit, 'restart') }, 'Restart') : h('button', { class: 'sm primary', cmd: `systemctl start ${r.unit}`, onclick: () => act_(r.unit, 'start') }, 'Start'),
        actionMenu([
          { label: 'Status', cmd: `systemctl status ${r.unit}`, onclick: () => showStatus(r.unit) },
          { label: 'Recent log…', cmd: `journalctl -u ${r.unit} -n 150`, onclick: () => showLogs(r.unit) },
          r.active === 'active' ? { label: 'Stop…', cls: 'danger', cmd: `systemctl stop ${r.unit}`, onclick: () => act_(r.unit, 'stop') } : null,
        ], 'More')) : undefined,
    }));
  }
  async function load() {
    const r = await api('/api/services');
    if (!r.available) { holder.replaceChildren(h('div', { class: 'notice' }, `systemd is not available on this host. ${r.error || ''}`)); seg.replaceChildren(); return; }
    list = r.list; drawSeg(); draw();
  }
  poll(load, 10000);
  return h('div', {}, pageHeader('Services', `systemd units on ${(currentServer() || {}).name || 'this server'}`), strip, keyRow, h('div', { class: 'toolbar' }, seg, search), holder);
}

// ---------------------------------------------------------------- packages (dnf)
function pagePackages() {
  const isAdmin = state.user.role === 'admin';
  const box = h('div', { class: 'card' }), banner = h('div', {});
  const strip = h('div', { class: 'strip hidden' }), seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
  let onlySec = false;
  const search = h('input', { class: 'grow', placeholder: 'Filter packages…', oninput: () => draw() });
  const sort = { key: 'sev', dir: 'asc', onSort(k) { sort.dir = sort.key === k && sort.dir === 'asc' ? 'desc' : 'asc'; sort.key = k; draw(); } };
  let data = null; let checkedAt = null;
  const picked = new Set(); // package names ticked for "Update selected"
  const SEV = { Critical: 0, Important: 1, Moderate: 2, Low: 3 };
  // packages that only take full effect after a reboot or a service restart
  const RESTART = /^(kernel|glibc|systemd|dbus|openssl|linux-firmware|microcode|dracut)/;
  const checked = h('span', { class: 'muted', style: { fontSize: '12.5px' } });
  const refresh = h('button', { cmd: 'dnf -q check-update --refresh\ndnf -q updateinfo list --security' }, 'Check for updates');
  const secBtn = h('button', { class: 'primary', disabled: true, cmd: 'dnf -y upgrade --security' }, 'Install security updates');
  const allBtn = h('button', { class: 'danger', disabled: true, cmd: 'dnf -y upgrade' }, 'Update everything');

  // the upgrade runs as a live job: you watch dnf work, and it keeps going if you close this page
  async function run(body, label) {
    if (!(await confirmDialog(label + '?', 'This runs dnf on the server and can take several minutes. Services may restart.', 'Run', false))) return;
    for (const b of [refresh, secBtn, allBtn]) b.disabled = true;
    try {
      const r = await api('/api/packages/upgrade', { method: 'POST', body });
      picked.clear();
      logModal(label, { url: `/api/jobs/log?id=${r.id}`, onDone: () => { for (const b of [refresh, secBtn, allBtn]) b.disabled = false; load(true); } });
    } catch (e) { fail(e); for (const b of [refresh, secBtn, allBtn]) b.disabled = false; }
  }
  secBtn.onclick = () => run({ securityOnly: true }, 'Install security updates');
  allBtn.onclick = () => run({}, 'Update all packages');
  refresh.onclick = () => load(true);

  /** Services that still run code from before the update: restart them to pick up the fixed version. */
  function restartBox() {
    const l = (data && data.restartServices) || [];
    if (!l.length) return null;
    return h('div', { class: 'alert', style: { marginBottom: '10px' } }, h('b', {}, `${l.length} service${l.length === 1 ? ' is' : 's are'} still running code from before an update`),
      h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '4px 0 6px' } }, 'Restart them to use the updated version (or reboot the server). Restarting briefly interrupts what they serve.'),
      h('div', { class: 'row', style: { gap: '6px' } }, l.map((u) => (isAdmin
        ? h('button', { class: 'sm', cmd: `systemctl restart ${u}`, onclick: async () => { if (!(await confirmDialog(`Restart ${u}?`, 'Whatever it serves is interrupted for a moment.', 'Restart', false))) return; try { await api('/api/services/action', { method: 'POST', body: { unit: u, action: 'restart' } }); toast(`${u} restarted`); load(true); } catch (e) { fail(e); } } }, u.replace(/\.service$/, ''))
        : h('span', { class: 'badge' }, u.replace(/\.service$/, ''))))));
  }
  function historyBox() {
    if (!isAdmin) return null;
    const body = h('div', { class: 'muted' }, 'Loading…'); let loaded = false;
    const d = h('details', { class: 'sec', style: { marginTop: '14px' } }, h('summary', {}, 'Recent update history'), h('div', { class: 'sec-body' }, body));
    d.addEventListener('toggle', async () => {
      if (!d.open || loaded) return; loaded = true;
      try {
        const r = await api('/api/packages/history');
        body.replaceChildren(r.entries.length ? dataTable({ columns: [{ key: 'id', label: '#', num: true, phone: 'hide' }, { key: 'when', label: 'When', phone: 'title' }, { key: 'actions', label: 'What' }, { key: 'altered', label: 'Packages', num: true }, { key: 'command', label: 'Command', phone: 'hide', render: (x) => h('span', { class: 'mono' }, x.command || '–') }], rows: r.entries, empty: '' }) : h('div', { class: 'muted' }, r.available ? 'dnf has no history yet.' : 'dnf is not available.'));
      } catch (e) { body.textContent = e.message; }
    });
    return d;
  }
  function draw() {
    if (!data) return;
    banner.replaceChildren();
    if (data.busy) banner.append(h('div', { class: 'alert' }, 'Another package operation is running on this server right now. Check again in a minute.'));
    if (data.rebootRequired) banner.append(h('div', { class: 'alert' }, '⚠ A reboot is recommended (core packages were updated since boot). ', isAdmin && (currentServer() || {}).kind === 'ssh' ? h('button', { class: 'sm danger', cmd: 'systemctl reboot   # after you type the server name to confirm', onclick: rebootDialog }, 'Reboot server…') : null));
    if (data.error) { box.replaceChildren(h('div', { class: 'notice' }, data.error)); return; }
    secBtn.disabled = !data.securityCount; allBtn.disabled = !data.updates.length;
    const n = data.updates.length;
    if (n) {
      strip.className = 'strip';
      const hi = data.updates.filter((u) => u.security === 'Critical' || u.security === 'Important').length;
      const selBtn = h('button', { class: 'primary', cmd: `dnf -y upgrade ${[...picked].slice(0, 6).join(' ')}${picked.size > 6 ? ' …' : ''}`, onclick: () => run({ packages: [...picked] }, `Update ${picked.size} package${picked.size === 1 ? '' : 's'}`) }, `Update selected (${picked.size})`);
      strip.replaceChildren(h('span', { class: 'label' }, `${n} update${n === 1 ? '' : 's'} available`), h('span', { class: 'muted' }, data.securityCount ? `${data.securityCount} security${hi ? ` · ${hi} critical or important` : ''}` : 'no security fixes'), h('span', { class: 'grow' }),
        isAdmin && picked.size ? selBtn : null, isAdmin ? secBtn : null, isAdmin ? allBtn : null);
    } else strip.className = 'strip hidden';
    const all = data.updates.map((u) => ({ ...u, sev: u.security ? (SEV[u.security] ?? 4) : 9 }));
    const shown = onlySec ? all.filter((u) => u.security) : all;
    checked.textContent = checkedAt ? `Checked ${checkedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    seg.replaceChildren(...[[false, 'All', n], [true, 'Security', data.securityCount]].map(([val, label, count]) =>
      h('button', { class: onlySec === val ? 'active' : '', 'aria-pressed': String(onlySec === val), onclick: () => { onlySec = val; draw(); } }, label, h('span', { class: 'cnt' }, count))));
    seg.style.display = n ? '' : 'none';
    const visible = shown.filter((u) => !search.value || u.name.toLowerCase().includes(search.value.toLowerCase())).map((u) => u.name);
    const allOn = visible.length > 0 && visible.every((x) => picked.has(x));
    box.replaceChildren(restartBox(), dataTable({
      columns: [
        ...(isAdmin ? [{ key: 'pick', label: h('input', { type: 'checkbox', checked: allOn, 'aria-label': 'Select all shown', onchange: (e) => { for (const x of visible) { if (e.target.checked) picked.add(x); else picked.delete(x); } draw(); } }), sortable: false, render: (u) => h('input', { type: 'checkbox', checked: picked.has(u.name), 'aria-label': `Select ${u.name}`, onchange: (e) => { if (e.target.checked) picked.add(u.name); else picked.delete(u.name); draw(); } }) }] : []),
        { key: 'name', label: 'Package', phone: 'title', render: (u) => h('span', {}, u.name, RESTART.test(u.name) ? h('span', { class: 'badge warn', style: { marginLeft: '8px' }, title: 'Takes full effect after a reboot or restart of services that use it' }, 'needs restart') : null) },
        { key: 'sev', label: 'Security', render: (u) => {
          if (!u.security) return h('span', { class: 'muted' }, '–');
          const badge = h('span', { class: 'badge ' + (['Critical', 'Important'].includes(u.security) ? 'bad' : 'warn'), title: u.advisory }, u.security);
          const m = /^ALAS2023-(\d{4}-\d+)$/.exec(u.advisory || ''); // Amazon Linux 2023 advisory pages
          return m ? h('a', { href: `https://alas.aws.amazon.com/AL2023/ALAS-${m[1]}.html`, target: '_blank', rel: 'noopener noreferrer', title: `Read the advisory ${u.advisory}`, style: { textDecoration: 'none' } }, badge) : badge;
        } },
        { key: 'version', label: 'New version', render: (u) => h('span', {}, u.version, u.arch ? h('span', { class: 'muted' }, ` · ${u.arch}`) : null) },
        { key: 'repo', label: 'Repo', phone: 'hide' },
      ],
      rows: shown, sort, filterText: search.value, empty: onlySec ? 'No security updates 🎉' : 'System is up to date 🎉',
      rowActions: isAdmin ? (u) => h('button', { class: 'sm', cmd: `dnf -y upgrade ${u.name}`, onclick: () => run({ packages: [u.name] }, `Update ${u.name}`) }, 'Update') : null,
    }));
  }
  async function load(force) {
    box.replaceChildren(h('div', { class: 'empty' }, force ? 'Refreshing repository metadata…' : 'Checking for updates…'));
    try {
      const r = await api('/api/packages' + (force ? '?refresh=1' : ''));
      if (!r.available) { box.replaceChildren(h('div', { class: 'notice' }, r.error)); return; }
      data = r; checkedAt = new Date(); draw();
    } catch (e) { box.replaceChildren(h('div', { class: 'notice' }, e.message)); }
  }
  load(false);
  return h('div', {}, pageHeader('System updates', `dnf updates on ${(currentServer() || {}).name || 'this server'}`, refresh),
    banner, strip, h('div', { class: 'toolbar' }, seg, search, checked), box, historyBox(),
    h('p', { class: 'muted', style: { fontSize: '12.5px', marginTop: '14px' } }, 'Want these installed by themselves? Turn on automatic security updates on the ', h('a', { href: '#/security' }, 'Security page'), '.'));
}

// ---------------------------------------------------------------- links to published container ports
/** The address links open on: what the panel uses to reach the server, unless you set a public one for it. */
function linkHost() {
  const sv = currentServer();
  if (!sv) return '';
  try { const v = localStorage.getItem(`panel-linkhost-${sv.id}`); if (v) return v; } catch { /* ignore */ }
  return sv.kind === 'local' ? location.hostname : sv.host;
}
/** "Test" next to a published port: runs the check on the server and explains what is wrong, if anything. */
async function probePort(container, port, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Testing…'; }
  try {
    const r = await api('/api/docker/probe', { method: 'POST', body: { id: container.id, port } });
    const lvl = { ok: 'ok', warn: 'warn', bad: 'bad' }[r.verdict.level] || '';
    modal(`Test port ${port}`, h('div', {},
      h('div', { class: 'notice', style: { marginBottom: '10px' } }, h('span', { class: 'badge ' + lvl, style: { marginRight: '8px' } }, r.verdict.level === 'ok' ? 'works' : r.verdict.level === 'warn' ? 'check' : 'problem'), r.verdict.message),
      r.advice ? h('p', {}, r.advice) : null,
      h('div', { style: { margin: '8px 0' } }, r.checks.map((c) => h('div', { style: { margin: '3px 0' } }, h('span', { class: 'badge ' + (c.ok ? 'ok' : 'bad'), style: { marginRight: '8px' } }, c.ok ? '✓' : '✗'), h('b', {}, c.label), h('div', { class: 'muted', style: { marginLeft: '34px', fontSize: '12px' } }, c.detail)))),
      r.logs ? h('div', {}, h('div', { class: 'muted', style: { margin: '8px 0 4px' } }, 'Last log lines of the container'), h('pre', { class: 'out', style: { maxHeight: '25vh', overflow: 'auto' } }, r.logs)) : null),
    { wide: true, actions: [{ label: 'Close', onclick: (c) => c() }] });
  } catch (e) { fail(e); }
  if (btn) { btn.disabled = false; btn.textContent = 'Test'; }
}
/** Clickable URLs for the ports a container publishes (127.0.0.1 binds are shown as local only). */
function portCell(text, container) {
  const { published, other } = parsePublishedPorts(text);
  const host = linkHost();
  const testBtn = (p) => (container && state.user.role === 'admin' ? h('button', { class: 'sm', style: { marginLeft: '8px', padding: '0 7px' }, cmd: `curl -sI http://127.0.0.1:${p.hostPort}/   # run on the server\ndocker inspect ${container.id}   # state and port mapping\ndocker logs --tail 15 ${container.id}`, onclick: (e) => probePort(container, p.hostPort, e.currentTarget) }, 'Test') : null);
  const nodes = published.map((p) => {
    const label = `${p.hostPort}${p.hostPortEnd ? '-' + p.hostPortEnd : ''} → ${p.containerPort}`;
    if (p.local) return h('span', {}, h('span', { class: 'muted', title: 'Bound to 127.0.0.1: only reachable from the server itself. Use an SSH tunnel, or publish it as hostPort:containerPort.' }, `${label} (local only)`), testBtn(p));
    const url = portUrl(p, host);
    return url ? h('span', {}, h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title: `Open ${url}\nThe port must be open in the server's firewall / security group.` }, `${host}:${p.hostPort}`, p.hostPortEnd ? `-${p.hostPortEnd}` : '', h('span', { class: 'muted' }, ` → ${p.containerPort}`)), testBtn(p)) : h('span', {}, label);
  });
  const rest = other.map((o) => h('span', { class: 'muted', title: 'Not published to the server' }, o));
  const all = [...nodes, ...rest];
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', whiteSpace: 'nowrap', wordBreak: 'normal' } }, all.length ? all : '');
}
/** "Links open on <address> · change": for servers whose panel address is private or differs from the public one. */
function linkHostLine(onChange) {
  const sv = currentServer();
  if (!sv) return null;
  return h('div', { class: 'muted', style: { fontSize: '12px', margin: '0 0 8px' } }, 'Port links open on ', h('b', {}, linkHost() || '?'), ' · ',
    h('a', { href: '#', onclick: async (e) => {
      e.preventDefault();
      const v = await promptDialog('Address for port links', `Public address of ${sv.name} (a DNS name or IP). Leave empty to use ${sv.kind === 'local' ? location.hostname : sv.host}.`, linkHost());
      if (v === null || v === undefined) return;
      try { if (v.trim()) localStorage.setItem(`panel-linkhost-${sv.id}`, v.trim()); else localStorage.removeItem(`panel-linkhost-${sv.id}`); } catch { /* ignore */ }
      onChange();
    } }, 'change'));
}
/** URLs a "hostPort:containerPort" list (create-container form) will be reachable on, for the confirmation message. */
function urlsForPortLines(text) {
  const host = linkHost();
  const synth = String(text || '').split('\n').map((l) => l.trim()).map((l) => /^(?:(\d+\.\d+\.\d+\.\d+):)?(\d+):(\d+)(?:\/(tcp|udp))?$/.exec(l)).filter(Boolean).map((m) => `${m[1] || '0.0.0.0'}:${m[2]}->${m[3]}/${m[4] || 'tcp'}`).join(', ');
  return parsePublishedPorts(synth).published.filter((p) => !p.local).map((p) => portUrl(p, host)).filter(Boolean);
}

// ---------------------------------------------------------------- container shell (Docker and Compose pages)
/** One-command-at-a-time shell inside a running container (docker exec). `c` = {id, name}; the folder you cd into is remembered. */
function shellModal(c) {
  const out = h('div', { class: 'terminal-out', style: { minHeight: '38vh', maxHeight: '55vh', overflow: 'auto' }, tabindex: 0 });
  const input = h('input', { class: 'grow mono', placeholder: 'Run a command in the container (no TTY, 30 s timeout)…', autocomplete: 'off', spellcheck: false });
  const shell = h('select', {}, h('option', { value: 'sh' }, 'sh'), h('option', { value: 'bash' }, 'bash'));
  const user = h('input', { placeholder: 'user (default: image user)', style: { width: '170px' }, autocomplete: 'off' });
  const prompt = h('span', { class: 'mono muted' }, '$');
  let cwd = ''; const history = []; let hi = 0;
  const line = (cls, text) => out.append(h('div', { class: cls }, text));
  async function runIt() {
    const cmd = input.value.trim(); if (!cmd) return;
    history.push(cmd); hi = history.length; input.value = ''; line('cmd', `${cwd || ''}$ ${cmd}`); input.disabled = true;
    try {
      const r = await api('/api/docker/exec', { method: 'POST', body: { id: c.id, command: cmd, shell: shell.value, user: user.value.trim(), workdir: cwd } });
      if (r.output) line('', r.output.replace(/\n$/, ''));
      line('meta', `exit ${r.code ?? '?'} · ${r.ms} ms${r.timedOut ? ' · TIMED OUT' : ''}`);
      if (r.cwd) { cwd = r.cwd; prompt.textContent = `${cwd} $`; }
    } catch (e) { line('err', e.message); }
    input.disabled = false; input.focus(); out.scrollTop = out.scrollHeight;
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runIt();
    else if (e.key === 'ArrowUp' && history.length) { hi = Math.max(0, hi - 1); input.value = history[hi]; e.preventDefault(); }
    else if (e.key === 'ArrowDown') { hi = Math.min(history.length, hi + 1); input.value = history[hi] || ''; e.preventDefault(); }
  });
  line('meta', `docker exec in ${c.name}. Each command is a separate process (no TTY, so no vim/top); the folder you cd into is remembered. Every command is recorded in the audit log.`);
  modal(`Shell — ${c.name}`, h('div', {}, h('div', { class: 'row', style: { gap: '8px', marginBottom: '8px' } }, 'Shell', shell, user), out,
    h('div', { class: 'row', style: { marginTop: '8px', gap: '8px' } }, prompt, input, h('button', { class: 'primary', cmd: 'docker exec [-u <user>] [-w <dir>] <container> sh -c "<what you typed>"', onclick: runIt }, 'Run'))),
    { wide: true, actions: [{ label: 'Clear', onclick: () => out.replaceChildren() }, { label: 'Close', onclick: (x) => x() }] });
}

// ---------------------------------------------------------------- docker
function pageDocker() {
  const isAdmin = state.user.role === 'admin';
  const cBox = h('div', { class: 'card' }), iBox = h('div', { class: 'card', style: { marginTop: '14px' } });
  const vBox = h('div', { class: 'card', style: { marginTop: '14px' } }), nBox = h('div', { class: 'card', style: { marginTop: '14px' } });
  const rBox = h('div', { class: 'card', style: { marginTop: '14px' } });
  const dBox = h('div', { class: 'card', style: { marginTop: '14px' } });
  async function dact(id, action, label) {
    const what = { stop: 'Stop', kill: 'Kill', rm: 'Remove', restart: 'Restart' }[action];
    if (what && !(await confirmDialog(`${what} ${label || 'this container'}?`, { stop: 'It stops answering until you start it again.', kill: 'It is ended immediately, without a clean shutdown.', rm: 'The container is deleted (its image and named volumes stay).', restart: 'It is unavailable for a moment while it restarts.' }[action], what, action !== 'restart'))) return;
    try { await api('/api/docker/action', { method: 'POST', body: { id, action } }); toast(`${action}: ok`); load(); } catch (e) { fail(e); }
  }
  async function logs(c) {
    try { const r = await api(`/api/docker/logs?id=${encodeURIComponent(c.id)}&lines=500`); modal(`Logs — ${c.name}`, h('pre', { class: 'out' }, r.output || '(empty)'), { wide: true, actions: [{ label: 'Close', onclick: (x) => x() }] }); } catch (e) { fail(e); }
  }
  const field = (label, control, hint) => h('div', { class: 'field' }, h('label', {}, label), control, hint ? h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '3px' } }, hint) : null);
  function createContainer(image = '') {
    const f = {
      image: h('input', { value: image, placeholder: 'nginx:alpine', style: { width: '100%' } }),
      name: h('input', { placeholder: 'optional, e.g. web', style: { width: '100%' } }),
      ports: h('textarea', { rows: 2, placeholder: '8080:80\n127.0.0.1:5432:5432', style: { width: '100%' } }),
      env: h('textarea', { rows: 2, placeholder: 'NAME=value', style: { width: '100%' } }),
      volumes: h('textarea', { rows: 2, placeholder: '/srv/data:/data\nmyvolume:/var/lib/app:ro', style: { width: '100%' } }),
      command: h('input', { placeholder: 'optional, overrides the image command', style: { width: '100%' } }),
      memory: h('input', { placeholder: 'e.g. 512m (empty = unlimited)', style: { width: '100%' } }),
      cpus: h('input', { placeholder: 'e.g. 0.5 (empty = unlimited)', style: { width: '100%' } }),
      restart: h('select', {}, ['unless-stopped', 'always', 'on-failure', 'no'].map((v) => h('option', { value: v }, v))),
      start: h('input', { type: 'checkbox', checked: true }),
    };
    const body = h('div', {}, field('Image', f.image, 'Pulled automatically if it is not on the server yet.'), field('Container name', f.name),
      field('Published ports (one per line)', f.ports, 'hostPort:containerPort. Use 127.0.0.1:host:container to keep it off the internet.'),
      field('Environment variables (one per line)', f.env), field('Volumes (one per line)', f.volumes, '/host/path:/container/path[:ro] or volume-name:/container/path'),
      field('Command', f.command, 'Split on spaces; quotes are not interpreted.'), field('Memory limit', f.memory), field('CPUs', f.cpus), field('Restart policy', f.restart),
      h('label', { class: 'row', style: { gap: '6px', alignItems: 'center' } }, f.start, 'Start it now'));
    modal('Create container', body, { wide: true, actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: 'Create', cls: 'primary', cmd: 'docker run -d --name <name> --restart <policy> -p … -e … -v … <image>', onclick: async (close) => {
        try {
          const r = await api('/api/docker/run', { method: 'POST', body: { image: f.image.value, name: f.name.value, ports: f.ports.value, env: f.env.value, volumes: f.volumes.value, command: f.command.value, memory: f.memory.value, cpus: f.cpus.value, restart: f.restart.value, start: f.start.checked } });
          close(); const urls = f.start.checked ? urlsForPortLines(f.ports.value) : []; toast(`Container ${r.id} ${f.start.checked ? 'started' : 'created'}${urls.length ? ' — open ' + urls.join('  ') : ''}`); load();
        } catch (e) { fail(e); }
      } },
    ] });
  }
  function createImage() {
    const mode = h('select', {}, h('option', { value: 'pull' }, 'Pull from a registry'), h('option', { value: 'dockerfile' }, 'Build from a Dockerfile'), h('option', { value: 'git' }, 'Build from a Git repository'));
    const image = h('input', { placeholder: 'nginx:alpine', style: { width: '100%' } });
    const tag = h('input', { placeholder: 'myapp:latest', style: { width: '100%' } });
    const dockerfile = h('textarea', { rows: 10, placeholder: 'FROM alpine:3.20\nRUN apk add --no-cache curl\nCMD ["sleep", "infinity"]', style: { width: '100%', fontFamily: 'monospace' } });
    const git = h('input', { placeholder: 'https://github.com/owner/repo.git#main', style: { width: '100%' } });
    const boxes = { pull: field('Image', image), dockerfile: h('div', {}, field('Tag for the new image', tag), field('Dockerfile', dockerfile, 'Built without a build context, so COPY/ADD of local files is not available; use RUN, FROM and friends, or build from a Git repository.')), git: h('div', {}, field('Tag for the new image', tag.cloneNode()), field('Repository (https)', git, 'Needs git on the server. The repository must contain a Dockerfile; #branch selects a branch.')) };
    const gitTag = boxes.git.querySelector('input');
    const sync = () => { for (const k of Object.keys(boxes)) boxes[k].style.display = k === mode.value ? '' : 'none'; };
    mode.onchange = sync; sync();
    modal('Create image', h('div', {}, field('Source', mode), boxes.pull, boxes.dockerfile, boxes.git), { wide: true, actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: 'Start', cls: 'primary', cmd: 'docker pull <image>   # or: docker build -t <tag> -   (Dockerfile on stdin) / docker build -t <tag> <git-url>', onclick: async (close) => {
        const body = mode.value === 'pull' ? { action: 'pull', image: image.value } : mode.value === 'dockerfile' ? { action: 'build', source: 'dockerfile', tag: tag.value, dockerfile: dockerfile.value } : { action: 'build', source: 'git', tag: gitTag.value, gitUrl: git.value };
        try { const j = await api('/api/docker/image', { method: 'POST', body }); close(); logModal(mode.value === 'pull' ? `Pulling ${image.value}` : 'Building image', { url: `/api/jobs/log?id=${j.id}`, onDone: () => load() }); } catch (e) { fail(e); }
      } },
    ] });
  }
  async function removeImage(i) {
    const ref = i.repo && i.repo !== '<none>' ? `${i.repo}:${i.tag}` : i.id;
    if (!(await confirmDialog('Remove image?', ref, 'Remove'))) return;
    try { await api('/api/docker/image/remove', { method: 'POST', body: { image: ref } }); toast('Image removed'); load(); } catch (e) { fail(e); }
  }
  function statsModal(c) {
    const cpuChart = lineChart({ series: [{ color: '#2563eb', get: (p) => p.cpu }], max: (pts) => Math.max(10, ...pts.map((p) => p.cpu)) * 1.2, height: 110 });
    const memChart = lineChart({ series: [{ color: '#16a34a', get: (p) => p.memPercent }], max: (pts) => Math.max(10, ...pts.map((p) => p.memPercent)) * 1.2, height: 110 });
    const tiles = h('div', { class: 'row', style: { gap: '18px', flexWrap: 'wrap', marginBottom: '8px' } });
    const top = h('pre', { class: 'out', style: { maxHeight: '22vh', overflow: 'auto' } }, '');
    const body = h('div', {}, tiles, h('div', { class: 'muted' }, 'CPU %'), cpuChart.el, h('div', { class: 'muted', style: { marginTop: '6px' } }, 'Memory %'), memChart.el,
      isAdmin ? h('div', { class: 'muted', style: { margin: '8px 0 4px' } }, 'Processes (docker top)') : null, isAdmin ? top : null);
    const points = []; let stopped = false;
    const close = modal(`Stats — ${c.name}`, body, { wide: true, actions: [{ label: 'Close', onclick: (x) => { stopped = true; x(); } }] });
    const tile = (label, value) => h('div', {}, h('div', { class: 'muted', style: { fontSize: '12px' } }, label), h('div', { style: { fontWeight: 600 } }, value));
    (async function loop() {
      while (!stopped && document.body.contains(body)) {
        try {
          const r = await api(`/api/docker/stats?id=${encodeURIComponent(c.id)}`);
          points.push(r); if (points.length > 90) points.shift();
          cpuChart.update(points); memChart.update(points);
          tiles.replaceChildren(tile('CPU', `${r.cpu.toFixed(2)}%`), tile('Memory', `${r.memUsage} (${r.memPercent.toFixed(1)}%)`), tile('Network I/O', r.netIO), tile('Disk I/O', r.blockIO), tile('Processes', String(r.pids)));
          if (isAdmin) top.textContent = r.top || '';
        } catch (e) { tiles.replaceChildren(h('div', { class: 'notice' }, e.message)); }
        await new Promise((res) => setTimeout(res, 2000));
      }
    }());
    return close;
  }
  const REGISTRY_PRESETS = ['', 'ghcr.io', 'quay.io', 'registry.gitlab.com', 'public.ecr.aws'];
  function loginForm({ registry = '', username = '' } = {}) {
    const reg = h('input', { value: registry, placeholder: 'empty = Docker Hub, or ghcr.io, registry.example.com:5000', list: 'reg-presets', style: { width: '100%' }, autocomplete: 'off' });
    const presets = h('datalist', { id: 'reg-presets' }, REGISTRY_PRESETS.filter(Boolean).map((v) => h('option', { value: v })));
    const user = h('input', { value: username, style: { width: '100%' }, autocomplete: 'off' });
    const secret = h('input', { type: 'password', style: { width: '100%' }, autocomplete: 'new-password' });
    const remember = h('input', { type: 'checkbox' });
    const regSecret = secretOption('the remembered login');
    // pick where you are logging in: the form fills in what that registry expects and says where to get the token
    const GUIDE = [
      { label: 'Docker Hub', registry: '', ph: 'empty = Docker Hub', user: 'Your Docker Hub username', secret: 'An access token (hub.docker.com → Account settings → Personal access tokens). Read-only is enough to pull.' },
      { label: 'GitHub', registry: 'ghcr.io', user: 'Your GitHub username', secret: 'A personal access token with the read:packages permission (GitHub → Settings → Developer settings).' },
      { label: 'GitLab', registry: 'registry.gitlab.com', user: 'Your GitLab username, or the deploy token’s name', secret: 'A deploy token or personal access token with read_registry.' },
      { label: 'Amazon ECR', registry: '', ph: '<account>.dkr.ecr.<region>.amazonaws.com', user: 'AWS', secret: 'The output of: aws ecr get-login-password --region <region>. It expires after 12 hours, so log in again when pulls start failing.' },
      { label: 'Google', registry: '', ph: '<region>-docker.pkg.dev', user: '_json_key', secret: 'The service account’s JSON key file: paste the whole JSON.' },
      { label: 'Quay', registry: 'quay.io', user: 'Your Quay username (or robot account name)', secret: 'An encrypted password or robot token from Quay’s account settings.' },
    ];
    const userHint = h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '3px' } }, 'The account name for this registry.');
    const secretHint = h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '3px' } }, 'Prefer an access token with read-only scope over your password.');
    const chosen = h('div', { class: 'pills', style: { marginBottom: '10px' }, role: 'group', 'aria-label': 'Registry' });
    const pickGuide = (g) => { reg.value = g.registry; reg.placeholder = g.ph || 'empty = Docker Hub, or ghcr.io, registry.example.com:5000'; if (!user.value || GUIDE.some((x) => x.user === user.value)) user.value = ['AWS', '_json_key'].includes(g.user) ? g.user : ''; userHint.textContent = g.user; secretHint.textContent = g.secret; for (const b of chosen.children) b.classList.toggle('active', b.textContent === g.label); reg.focus(); };
    chosen.replaceChildren(...GUIDE.map((g) => h('button', { type: 'button', class: 'pill', onclick: () => pickGuide(g) }, g.label)));
    modal('Log in to a registry', h('div', {}, presets, h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 6px' } }, 'Where do you log in?'), chosen, field('Registry', reg), h('div', { class: 'field' }, h('label', {}, 'Username'), user, userHint),
      h('div', { class: 'field' }, h('label', {}, 'Password or access token'), secret, secretHint),
      h('label', { class: 'row', style: { gap: '6px', alignItems: 'center' } }, remember, 'Remember in the panel (encrypted) so I can log in on other servers'),
      regSecret.el,
      h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } }, 'The secret is sent to the server on stdin, never in a command line. Docker keeps it in the server user\'s ~/.docker/config.json (base64, not encrypted) unless a credential helper is installed there.')),
    { actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: 'Log in', cls: 'primary', cmd: 'docker login [registry] -u <user> --password-stdin   # the secret is piped to stdin', onclick: async (close) => {
        try { const sv = remember.checked ? await regSecret.wrap(secret.value) : secret.value; const r = await api('/api/registry/login', { method: 'POST', body: { registry: reg.value, username: user.value, secret: sv, remember: remember.checked } }); secret.value = ''; close(); toast(`Logged in to ${r.registry} as ${r.username}`); load(); } catch (e) { await regSecret.discard(); fail(e); }
      } },
    ] });
  }
  async function loadRegistries() {
    if (!isAdmin) return;
    const [lg, sv] = await Promise.all([api('/api/registry/logins').catch(() => ({ logins: [] })), api('/api/registry/saved').catch(() => ({ saved: [] }))]);
    const here = new Set(lg.logins.map((l) => `${l.registry || ''}|${l.username}`));
    const stored = lg.logins.filter((l) => !/helper|keychain|credsStore/i.test(l.storedBy || '')).length;
    rBox.replaceChildren(h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center' } }, h('h2', { style: { margin: 0 } }, 'Registries'),
      h('button', { class: 'sm primary', cmd: 'docker login [registry] -u <user> --password-stdin', onclick: () => loginForm() }, 'Log in…')),
      h('div', { class: 'strip' }, h('span', { class: 'label' }, `${lg.logins.length} login${lg.logins.length === 1 ? '' : 's'} on this server`), h('span', { class: 'muted' }, `${sv.saved.length} saved in the panel for other servers${stored ? ` · ${stored} stored in Docker’s config file (readable by that user)` : ''}`)),
      h('div', { class: 'muted', style: { fontSize: '12px', margin: '4px 0 8px' } }, 'Needed to pull or run private images. Applies to the user the panel runs Docker as on this server.'),
      dataTable({
        columns: [{ key: 'display', label: 'Registry', phone: 'title' }, { key: 'username', label: 'User' }, { key: 'storedBy', label: 'Stored in', phone: 'hide' }],
        rows: lg.logins, empty: h('div', {}, h('p', {}, 'Not logged in to any registry.'), h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Public images (nginx, mariadb…) work without it. Log in to pull private images from Docker Hub, GitHub, GitLab, Amazon ECR and others.'), h('button', { class: 'primary', onclick: () => loginForm() }, 'Log in to a registry')),
        rowActions: (l) => h('button', { class: 'sm danger', cmd: `docker logout ${l.display === 'Docker Hub' ? '' : l.registry}`, onclick: async () => {
          if (!(await confirmDialog('Log out?', `Removes the stored login for ${l.display} on this server.`, 'Log out'))) return;
          try { await api('/api/registry/logout', { method: 'POST', body: { registry: l.registry } }); toast('Logged out'); load(); } catch (e) { fail(e); }
        } }, 'Log out'),
      }),
      h('h3', { style: { margin: '16px 0 6px' } }, `Saved in the panel (${sv.saved.length})`),
      dataTable({
        columns: [{ key: 'name', label: 'Name', phone: 'title' }, { key: 'display', label: 'Registry' }, { key: 'username', label: 'User', phone: 'hide' },
          { key: 'here', label: 'On this server', sortable: false, render: (r) => (here.has(`${r.registry || ''}|${r.username}`) ? h('span', { class: 'badge ok' }, 'logged in') : h('span', { class: 'badge' }, 'not here')) }],
        rows: sv.saved, empty: 'Nothing saved. Tick "Remember in the panel" when logging in to reuse a login on other servers.',
        rowActions: (r) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
          h('button', { class: 'sm', cmd: `docker login ${r.registry} -u ${r.username} --password-stdin   # stored secret piped to stdin`, onclick: async () => { try { const x = await api('/api/registry/login', { method: 'POST', body: { savedId: r.id } }); toast(`Logged in to ${x.registry}`); load(); } catch (e) { fail(e); } } }, 'Log in here'),
          h('button', { class: 'sm danger', cmd: 'panel: deletes the saved credential from the panel (servers stay logged in)', onclick: async () => { if (!(await confirmDialog('Forget saved login?', `${r.name}. Servers that are already logged in stay logged in.`, 'Forget'))) return; try { await api('/api/registry/saved/delete', { method: 'POST', body: { id: r.id } }); load(); } catch (e) { fail(e); } } }, 'Forget')),
      }));
  }
  let usage = []; let usageAt = 0; // `docker system df` can be slow on busy hosts: refresh at most once a minute (and after a cleanup)
  const reclaimOf = (type) => (usage.find((u) => u.type === type) || {}).reclaimable || 'unknown';
  async function doPrune(body, okLabel) {
    try {
      const r = await api('/api/docker/prune', { method: 'POST', body });
      usageAt = 0;
      toast(`${okLabel}: ${r.reclaimed ? r.reclaimed + ' freed' : 'nothing to remove'}`);
      if (r.output) modal('Cleanup result', h('pre', { class: 'out' }, r.output), { wide: true, actions: [{ label: 'Close', onclick: (c) => c() }] });
      load();
    } catch (e) { fail(e); }
  }
  function ageField() {
    const input = h('input', { type: 'number', min: 1, placeholder: 'any age', style: { width: '110px' } });
    const unit = h('select', {}, h('option', { value: 24 }, 'days'), h('option', { value: 1 }, 'hours'));
    return { input, el: field('Only older than', h('span', { class: 'row', style: { gap: '6px' } }, input, unit), 'Leave empty to include everything that is unused. Does not apply to volumes.'), hours: () => (input.value ? Number(input.value) * Number(unit.value) : undefined) };
  }
  function pruneImages() {
    const all = h('select', {}, h('option', { value: 'dangling' }, 'Dangling only (untagged leftovers of builds)'), h('option', { value: 'all' }, 'All unused images (not used by any container)'));
    const age = ageField();
    modal('Remove unused images', h('div', {}, field('Which images', all, `Reclaimable now: ${reclaimOf('Images')}. Images used by any container, running or stopped, are never removed.`), age.el), { actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: 'Remove', cls: 'danger', cmd: 'docker image prune -f [-a] [--filter until=<age>]', onclick: (close) => { close(); doPrune({ target: 'images', all: all.value === 'all', olderThanHours: age.hours() }, 'Images'); } },
    ] });
  }
  function systemCleanup() {
    const allImg = h('input', { type: 'checkbox' }), cache = h('input', { type: 'checkbox', checked: true }), vols = h('input', { type: 'checkbox' });
    const age = ageField();
    age.input.addEventListener('input', () => { vols.disabled = !!age.input.value; if (vols.disabled) vols.checked = false; });
    const row = (box, text) => h('label', { class: 'row', style: { gap: '6px', alignItems: 'center', margin: '4px 0' } }, box, text);
    modal('System cleanup', h('div', {}, h('p', { class: 'muted' }, 'Always removes stopped containers, unused networks and dangling images.'),
      row(allImg, 'Also remove ALL unused images (anything no container uses; compose projects that are down will have to pull again)'),
      row(cache, 'Also remove build cache'), row(vols, 'Also remove ALL UNUSED VOLUMES, named ones too (their data is deleted and cannot be recovered; not available together with an age)'), age.el), { wide: true, actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: 'Clean up', cls: 'danger', cmd: 'docker system prune -f [-a] [--filter until=<age>]\ndocker builder prune -f   # when build cache is ticked\ndocker volume prune -f -a   # when volumes are ticked', onclick: async (close) => {
        if (vols.checked) { const t = await promptDialog('Delete unused volumes?', 'Their data is deleted for good. Type "delete volumes" to confirm.'); if (t !== 'delete volumes') { if (t !== null && t !== undefined) toast('Not confirmed, nothing was removed'); return; } }
        close();
        await doPrune({ target: 'system', all: allImg.checked, olderThanHours: age.hours() }, 'System cleanup');
        if (vols.checked) { try { const v = await api('/api/docker/volume', { method: 'POST', body: { action: 'prune', all: true } }); toast(`Volumes: ${v.reclaimed ? v.reclaimed + ' freed' : 'nothing to remove'}`); load(); } catch (e) { fail(e); } }
        if (cache.checked) await doPrune({ target: 'builder', all: allImg.checked, olderThanHours: age.hours() }, 'Build cache');
      } },
    ] });
  }
  async function loadUsage() {
    const r = await api('/api/docker/df').catch(() => ({ usage: [] }));
    usage = r.usage; usageAt = Date.now();
    dBox.replaceChildren(h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center' } }, h('h2', { style: { margin: 0 } }, 'Disk usage and cleanup'),
      isAdmin ? h('span', { class: 'row' },
        h('button', { class: 'sm', cmd: 'docker image prune -f   # dangling images; "all unused" adds -a', onclick: pruneImages }, 'Prune images…'),
        h('button', { class: 'sm', cmd: 'docker container prune -f   # removes every stopped container', onclick: async () => { if (await confirmDialog('Remove stopped containers?', `Removes every container that is not running. Reclaimable: ${reclaimOf('Containers')}.`, 'Remove')) doPrune({ target: 'containers' }, 'Containers'); } }, 'Prune containers'),
        h('button', { class: 'sm', cmd: 'docker builder prune -f   # build cache', onclick: async () => { if (await confirmDialog('Remove build cache?', `Next builds will be slower once. Reclaimable: ${reclaimOf('Build Cache')}.`, 'Remove')) doPrune({ target: 'builder' }, 'Build cache'); } }, 'Prune build cache'),
        h('button', { class: 'sm danger', cmd: 'docker system prune -f [-a]   # volumes and build cache are separate options', onclick: systemCleanup }, 'System cleanup…')) : null),
      (() => {
        const bytes = (t) => { const m = /^([\d.]+)\s*([kKMGT]?B)/.exec(String(t || '').trim()); return m ? Number(m[1]) * { B: 1, KB: 1e3, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[m[2]] : 0; };
        const total = usage.reduce((n, u) => n + bytes(u.size), 0); const rec = usage.reduce((n, u) => n + bytes(u.reclaimable), 0);
        // how risky it is to clean each kind of thing
        const RISK = { 'Build Cache': ['ok', 'safe', 'Only slows the next build once.'], Images: ['warn', 'check', 'Unused images are downloaded again when needed; “dangling” ones are plain leftovers.'], Containers: ['warn', 'check', 'Stopped containers lose their writable layer (not their volumes).'], 'Local Volumes': ['bad', 'careful', 'Volumes hold data such as databases and uploads: deleting them is permanent.'] };
        return h('div', {}, h('div', { class: 'strip' + (rec > 2e9 ? ' warn' : '') }, h('span', { class: 'label' }, `${fmt.bytes(total, 1)} used by Docker`), h('span', { class: 'muted' }, rec ? `about ${fmt.bytes(rec, 1)} could be reclaimed` : 'nothing to reclaim right now')),
          dataTable({ columns: [{ key: 'type', label: 'Type', phone: 'title', render: (u) => h('span', {}, u.type, ' ', RISK[u.type] ? h('span', { class: 'badge ' + RISK[u.type][0], title: RISK[u.type][2] }, RISK[u.type][1]) : null) }, { key: 'total', label: 'Total', num: true, phone: 'hide' }, { key: 'active', label: 'Active', num: true, phone: 'hide' }, { key: 'size', label: 'Size', num: true }, { key: 'reclaimable', label: 'Reclaimable', num: true }], rows: usage, empty: 'No data' }),
          h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '8px' } }, 'Safe means nothing you care about is lost. Check means something is downloaded or rebuilt later. Careful means data is deleted for good.'));
      })());
  }
  const sizeText = (b) => { if (!b) return ''; for (const [u, f] of [['g', 1024 ** 3], ['m', 1024 ** 2], ['k', 1024]]) if (b % f === 0) return `${b / f}${u}`; return String(b); };
  async function limitsModal(c) {
    let cur;
    try { cur = await api(`/api/docker/limits?id=${encodeURIComponent(c.id)}`); } catch (e) { fail(e); return; }
    const inp = (value, placeholder) => h('input', { value, placeholder, style: { width: '100%' }, autocomplete: 'off' });
    const mem = inp(sizeText(cur.memory), 'e.g. 512m or 2g (empty = unlimited)');
    const soft = inp(sizeText(cur.memoryReservation), 'e.g. 256m (empty = none)');
    const swap = h('select', {}, h('option', { value: 'keep' }, 'Leave unchanged'), h('option', { value: 'none' }, 'No swap (memory limit only)'), h('option', { value: 'unlimited' }, 'Unlimited swap'));
    const cpus = inp(cur.cpus ? String(cur.cpus) : '', 'e.g. 0.5 or 2 (empty = unlimited)');
    const pids = inp(cur.pidsLimit ? String(cur.pidsLimit) : '', 'e.g. 200 (empty = unlimited)');
    const policy = h('select', {}, ['no', 'always', 'unless-stopped', 'on-failure'].map((v) => h('option', { value: v, selected: v === cur.restart.name }, v)));
    const retries = h('input', { type: 'number', min: 1, max: 1000, value: cur.restart.maxRetries || '', placeholder: 'unlimited', style: { width: '110px' } });
    const retryRow = field('Maximum retries (on-failure only)', retries);
    const syncRetry = () => { retryRow.style.display = policy.value === 'on-failure' ? '' : 'none'; };
    policy.onchange = syncRetry; syncRetry();
    modal(`Limits — ${c.name}`, h('div', {},
      cur.project ? h('div', { class: 'notice', style: { marginBottom: '10px' } }, `This container belongs to the compose project "${cur.project}". Changes made here are lost when compose recreates it; set limits in the project's compose.yaml (deploy.resources / mem_limit / cpus / restart) to make them permanent.`) : null,
      h('div', { class: 'muted', style: { marginBottom: '8px' } }, `Applied live with docker update; no restart needed. Currently ${cur.state}.`),
      field('Memory limit', mem, 'The container is killed (out of memory) if it goes over. At least 6m. Docker cannot remove an existing memory, soft or CPU limit from a running container: change it to another value, or recreate the container.'),
      field('Soft memory limit', soft, 'Docker reclaims memory down to this under pressure. Must not exceed the memory limit.'),
      field('Swap', swap, 'Lowering the memory limit below the current swap total needs "No swap" or "Unlimited".'),
      field('CPUs', cpus, '1 = one full core, 0.5 = half a core.'), field('Maximum processes', pids),
      field('Restart policy', policy, 'no: never · always: also after a Docker or server restart · unless-stopped: same, but not if you stopped it · on-failure: only after a crash'), retryRow),
    { wide: true, actions: [
      { label: 'Cancel', onclick: (x) => x() },
      { label: 'Apply', cls: 'primary', cmd: 'docker update [--memory …] [--memory-reservation …] [--memory-swap …] [--cpus …] [--pids-limit …] [--restart …] <container>', onclick: async (close) => {
        try {
          await api('/api/docker/update', { method: 'POST', body: { id: c.id, memory: mem.value, memoryReservation: soft.value, swap: swap.value, cpus: cpus.value, pidsLimit: pids.value, restart: policy.value, maxRetries: retries.value } });
          close(); toast('Limits applied'); load();
        } catch (e) { fail(e); }
      } },
    ] });
  }
  async function inspect(kind, name) {
    try { const r = await api(`/api/docker/inspect?kind=${kind}&name=${encodeURIComponent(name)}`); modal(`${kind} ${name}`, h('pre', { class: 'out' }, r.output), { wide: true, actions: [{ label: 'Close', onclick: (x) => x() }] }); } catch (e) { fail(e); }
  }
  async function dockerObj(kind, body, okMsg) {
    try { const r = await api(`/api/docker/${kind}`, { method: 'POST', body }); toast(okMsg || 'Done'); load(); return r; } catch (e) { fail(e); }
  }
  async function pruneVolumes() {
    const mode = h('select', {}, h('option', { value: 'anon' }, 'Anonymous volumes only (leftovers of removed containers)'), h('option', { value: 'all' }, 'ALL unused volumes, including named ones'));
    modal('Remove unused volumes', h('div', {}, field('Which volumes', mode, 'A volume is unused when no container (running or stopped) uses it. Their data is deleted and cannot be recovered.')), { actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: 'Remove', cls: 'danger', cmd: 'docker volume prune -f [-a]', onclick: async (close) => {
        if (mode.value === 'all') { const t = await promptDialog('Delete all unused volumes?', 'Named volumes may hold databases or uploads. Type "delete volumes" to confirm.'); if (t !== 'delete volumes') { if (t !== null && t !== undefined) toast('Not confirmed, nothing was removed'); return; } }
        close();
        const x = await dockerObj('volume', { action: 'prune', all: mode.value === 'all' }, 'Unused volumes removed');
        if (x && x.output) modal('Prune result', h('pre', { class: 'out' }, x.output), { actions: [{ label: 'Close', onclick: (c) => c() }] });
      } },
    ] });
  }
  function createVolume() {
    const name = h('input', { placeholder: 'app-data', style: { width: '100%' } });
    modal('Create volume', field('Volume name', name, 'A local named volume. Use it in a container as app-data:/path or in a compose file.'), { actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: 'Create', cls: 'primary', cmd: 'docker volume create <name>', onclick: async (close) => { if (await dockerObj('volume', { action: 'create', name: name.value }, 'Volume created')) close(); } },
    ] });
  }
  function createNetwork() {
    const name = h('input', { placeholder: 'backend', style: { width: '100%' } });
    const subnet = h('input', { placeholder: 'optional, e.g. 172.28.0.0/16', style: { width: '100%' } });
    const internal = h('input', { type: 'checkbox' });
    modal('Create network', h('div', {}, field('Network name', name, 'A bridge network: containers on it reach each other by name.'), field('Subnet', subnet),
      h('label', { class: 'row', style: { gap: '6px', alignItems: 'center' } }, internal, 'Internal (no access to the outside world)')), { actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: 'Create', cls: 'primary', cmd: 'docker network create --driver bridge [--subnet …] [--internal] <name>', onclick: async (close) => { if (await dockerObj('network', { action: 'create', name: name.value, subnet: subnet.value, internal: internal.checked }, 'Network created')) close(); } },
    ] });
  }
  let showAnon = false;
  const isAnon = (v) => /^[0-9a-f]{64}$/.test(v.name);
  // ---- volumes: what uses them, how big they are, which ones are leftovers
  let vData = null; let vSizes = null; let vSizesAt = 0; let vView = 'all'; let nData = null; let nView = 'all';
  const vSearch = h('input', { class: 'grow', placeholder: 'Filter volumes…', 'aria-label': 'Filter volumes', oninput: () => drawVolumes() });
  const vSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }); const vStrip = h('div', { class: 'strip hidden' });
  const nSearch = h('input', { class: 'grow', placeholder: 'Filter networks…', 'aria-label': 'Filter networks', oninput: () => drawNetworks() });
  const nSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }); const nStrip = h('div', { class: 'strip hidden' });
  const chips = (names, max = 3) => (names.length ? h('span', {}, names.slice(0, max).map((n) => h('span', { class: 'badge', style: { marginRight: '4px' } }, n)), names.length > max ? h('span', { class: 'muted', title: names.join(', ') }, `+${names.length - max}`) : null) : h('span', { class: 'muted' }, 'nothing'));
  async function loadVolumes() {
    vData = await api('/api/docker/volumes').catch(() => ({ volumes: [] }));
    drawVolumes();
    // sizes come from reading every volume folder: slower, so they arrive a moment later and fill in
    if (isAdmin && (!vSizes || Date.now() - vSizesAt > 60000)) api('/api/docker/volumes/sizes').then((r) => { vSizes = r.sizes; vSizesAt = Date.now(); drawVolumes(); }).catch(() => { vSizes = vSizes || {}; drawVolumes(); });
  }
  function drawVolumes() {
    if (!vData) return;
    const all = vData.volumes; const anon = all.filter(isAnon).length;
    const base = showAnon ? all : all.filter((v) => !isAnon(v));
    const kbOf = (v) => (vSizes && vSizes[v.name] ? vSizes[v.name].kb : undefined);
    const bytesOf = (v) => (kbOf(v) == null ? 0 : kbOf(v) * 1024);
    const unused = base.filter((v) => v.unused); const total = base.reduce((n, v) => n + bytesOf(v), 0); const unusedBytes = unused.reduce((n, v) => n + bytesOf(v), 0);
    vStrip.className = 'strip' + (unusedBytes > 1e9 ? ' warn' : '');
    vStrip.replaceChildren(h('span', { class: 'label' }, `${all.length - anon} volume${all.length - anon === 1 ? '' : 's'}${anon ? ` + ${anon} anonymous` : ''}`),
      h('span', { class: 'muted' }, `${base.length - unused.length} in use · ${unused.length} not used by any container${vSizes ? ` · ${fmt.bytes(total, 1)} on disk${unusedBytes ? `, ${fmt.bytes(unusedBytes, 1)} of it in unused volumes` : ''}` : (isAdmin ? ' · measuring sizes…' : '')}`),
      isAdmin ? h('span', { class: 'grow' }) : null,
      isAdmin ? h('button', { class: 'sm', cmd: 'docker volume create <name>', onclick: createVolume }, 'Create volume') : null,
      isAdmin ? h('button', { class: 'sm danger', cmd: 'docker volume prune -f [-a]   # -a also removes named volumes', onclick: pruneVolumes }, 'Prune unused') : null);
    vSeg.replaceChildren(...[['all', 'All', base.length], ['used', 'In use', base.length - unused.length], ['unused', 'Unused', unused.length]].map(([v, label, n]) => h('button', { class: vView === v ? 'active' : '', 'aria-pressed': String(vView === v), onclick: () => { vView = v; drawVolumes(); } }, label, h('span', { class: 'cnt' }, String(n)))));
    const q = vSearch.value.trim().toLowerCase();
    const rows = base.filter((v) => (vView === 'all' || (vView === 'used' ? !v.unused : v.unused)) && (!q || `${v.name} ${v.project || ''} ${(v.usedBy || []).join(' ')}`.toLowerCase().includes(q)))
      .sort((a, b) => bytesOf(b) - bytesOf(a) || a.name.localeCompare(b.name));
    vBox.replaceChildren(h('h2', {}, 'Volumes'), vStrip, base.length ? h('div', { class: 'toolbar' }, vSeg, vSearch) : null, dataTable({
      columns: [
        { key: 'name', label: 'Name', phone: 'title', render: (v) => h('div', {}, h('div', { class: 'mono', style: { fontWeight: 600, overflowWrap: 'anywhere' } }, isAnon(v) ? `${v.name.slice(0, 12)}…` : v.name), v.project ? h('div', { class: 'muted', style: { fontSize: '12px' } }, `compose project ${v.project}`) : null) },
        { key: 'usedBy', label: 'Used by', sortable: false, render: (v) => chips(v.usedBy || []) },
        { key: 'size', label: 'Size', num: true, render: (v) => { const kb = kbOf(v); return kb == null ? h('span', { class: 'muted' }, vSizes ? '–' : '…') : h('span', {}, fmt.bytes(kb * 1024, 1), v.unused && kb * 1024 > 1e9 ? h('span', { class: 'badge warn', style: { marginLeft: '6px' }, title: 'Unused and large: a candidate for cleaning up' }, 'big') : null); } },
        { key: 'created', label: 'Created', phone: 'hide', render: (v) => { const c = vSizes && vSizes[v.name] ? vSizes[v.name].created : ''; return c ? ago(c) : ''; } },
        { key: 'unused', label: 'State', render: (v) => h('span', { class: 'badge ' + (v.unused ? 'warn' : 'ok') }, v.unused ? 'unused' : 'in use') },
      ],
      rows, empty: base.length ? 'No volume matches' : h('div', {}, h('p', {}, 'No volumes yet.'), h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Volumes hold the data of containers (databases, uploads) so it survives when a container is replaced.')),
      rowActions: isAdmin ? (v) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        h('button', { class: 'sm', cmd: `docker volume inspect ${v.name}`, onclick: () => inspect('volume', v.name) }, 'Inspect'),
        h('button', { class: 'sm danger', disabled: !v.unused, title: v.unused ? '' : `In use by ${(v.usedBy || []).join(', ') || 'a container'}: remove or recreate that container first`, cmd: `docker volume rm ${v.name}   # deletes its data`,
          onclick: async () => { const kb = kbOf(v); if (await confirmDialog('Remove this volume?', `${v.name}${kb != null ? ` (${fmt.bytes(kb * 1024, 1)})` : ''} and everything in it is deleted for good. Back it up first if you might need it.`, 'Remove')) dockerObj('volume', { action: 'rm', name: v.name }, 'Volume removed'); } }, 'Remove')) : undefined,
    }));
    if (anon) vBox.append(h('label', { class: 'row', style: { gap: '6px', alignItems: 'center', marginTop: '10px' } },
      h('input', { type: 'checkbox', checked: showAnon, onchange: (e) => { showAnon = e.target.checked; drawVolumes(); } }),
      h('span', { class: 'muted' }, `Show ${anon} anonymous volume${anon === 1 ? '' : 's'} (random 64-character names, created by containers that declare a volume without naming it)`)));
  }
  // ---- networks: who is attached, which ones nothing uses
  async function loadNetworks() { nData = await api('/api/docker/networks').catch(() => ({ networks: [] })); drawNetworks(); }
  function drawNetworks() {
    if (!nData) return;
    const all = nData.networks; const custom = all.filter((n) => !n.builtin); const idle = custom.filter((n) => !n.containers);
    nStrip.className = 'strip';
    nStrip.replaceChildren(h('span', { class: 'label' }, `${all.length} network${all.length === 1 ? '' : 's'}`), h('span', { class: 'muted' }, `${custom.length} of your own · ${idle.length} with no container attached`),
      isAdmin ? h('span', { class: 'grow' }) : null,
      isAdmin ? h('button', { class: 'sm', cmd: 'docker network create <name>', onclick: createNetwork }, 'Create network') : null,
      isAdmin ? h('button', { class: 'sm danger', cmd: 'docker network prune -f   # removes networks no container uses', onclick: async () => { if (await confirmDialog('Remove unused networks?', 'Removes every network that no container is attached to.', 'Prune')) dockerObj('network', { action: 'prune' }, 'Unused networks removed'); } }, 'Prune unused') : null);
    nSeg.replaceChildren(...[['all', 'All', all.length], ['custom', 'Your own', custom.length], ['idle', 'Nothing attached', idle.length]].map(([v, label, n]) => h('button', { class: nView === v ? 'active' : '', 'aria-pressed': String(nView === v), onclick: () => { nView = v; drawNetworks(); } }, label, h('span', { class: 'cnt' }, String(n)))));
    const q = nSearch.value.trim().toLowerCase();
    const rows = all.filter((n) => (nView === 'all' || (nView === 'custom' ? !n.builtin : (!n.builtin && !n.containers))) && (!q || `${n.name} ${n.subnet} ${n.project || ''} ${(n.containerNames || []).join(' ')}`.toLowerCase().includes(q)))
      .sort((a, b) => (a.builtin - b.builtin) || a.name.localeCompare(b.name));
    nBox.replaceChildren(h('h2', {}, 'Networks'), nStrip, all.length ? h('div', { class: 'toolbar' }, nSeg, nSearch) : null, dataTable({
      columns: [
        { key: 'name', label: 'Name', phone: 'title', render: (n) => h('div', {}, h('b', {}, n.name), n.builtin ? h('span', { class: 'badge', style: { marginLeft: '6px' }, title: 'Created by Docker itself; it cannot be removed' }, 'built-in') : null, n.internal ? h('span', { class: 'badge warn', style: { marginLeft: '6px' }, title: 'Containers on it cannot reach the outside world' }, 'internal') : null, n.project ? h('div', { class: 'muted', style: { fontSize: '12px' } }, `compose project ${n.project}`) : null) },
        { key: 'containers', label: 'Containers', sortable: false, render: (n) => (n.containers ? chips(n.containerNames || [], 3) : h('span', { class: 'muted' }, 'none attached')) },
        { key: 'subnet', label: 'Subnet', phone: 'hide', render: (n) => h('div', {}, h('span', { class: 'mono' }, n.subnet || '–'), n.gateway ? h('div', { class: 'muted mono', style: { fontSize: '11.5px' } }, `gateway ${n.gateway}`) : null) },
        { key: 'driver', label: 'Driver', phone: 'hide' },
      ],
      rows, empty: all.length ? 'No network matches' : 'No networks',
      rowActions: isAdmin ? (n) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        h('button', { class: 'sm', cmd: `docker network inspect ${n.name}`, onclick: () => inspect('network', n.name) }, 'Inspect'),
        !n.builtin ? h('button', { class: 'sm danger', disabled: n.containers > 0, title: n.containers ? `${n.containers} container${n.containers === 1 ? ' is' : 's are'} attached: stop or disconnect ${n.containers === 1 ? 'it' : 'them'} first` : '', cmd: `docker network rm ${n.name}`, onclick: async () => { if (await confirmDialog('Remove this network?', `${n.name} is deleted. Containers started later that name it will fail until it exists again.`, 'Remove')) dockerObj('network', { action: 'rm', name: n.name }, 'Network removed'); } }, 'Remove') : null) : undefined,
    }));
  }
  // ---- tabs: only the open tab loads its data
  const TABS = [['containers', 'Containers', cBox], ['images', 'Images', iBox], ['volumes', 'Volumes', vBox], ['networks', 'Networks', nBox], ['cleanup', 'Cleanup', dBox], ['registries', 'Registries', rBox]]
    .filter(([id]) => id !== 'registries' || isAdmin);
  let tab = 'containers';
  try { const t = localStorage.getItem('panel-docker-tab'); if (TABS.some(([id]) => id === t)) tab = t; } catch { /* ignore */ }
  const tabBtns = {};
  const tabsBar = h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => (tabBtns[id] = h('button', { role: 'tab', onclick: () => showTab(id) }, label))));
  function applyTab() {
    for (const [id, , box] of TABS) { box.style.display = id === tab ? '' : 'none'; box.style.marginTop = '0'; tabBtns[id].classList.toggle('active', id === tab); tabBtns[id].setAttribute('aria-selected', String(id === tab)); }
  }
  function showTab(id) {
    tab = id; try { localStorage.setItem('panel-docker-tab', id); } catch { /* ignore */ }
    applyTab();
    const box = TABS.find(([t]) => t === id)[2];
    if (!box.childNodes.length) box.replaceChildren(h('div', { class: 'muted', style: { padding: '8px 2px' } }, 'Loading…'));
    loadTab().catch((e) => fail(e)); // only this tab's data: no need to wait for the container overview
  }
  applyTab();
  // ---- containers: one line each, the everyday actions as buttons, the rest in a menu
  let lastDocker = null; let cView = 'all'; let imgView = 'all';
  const cSearch = h('input', { class: 'grow', placeholder: 'Filter by name, image, port…', 'aria-label': 'Filter containers', oninput: () => drawContainers() });
  const cSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
  const cStrip = h('div', { class: 'strip hidden' });
  const iSearch = h('input', { class: 'grow', placeholder: 'Filter images…', 'aria-label': 'Filter images', oninput: () => drawImages() });
  const iSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
  const iStrip = h('div', { class: 'strip hidden' });
  const problemOf = (c) => (c.state === 'restarting' ? 'restarting again and again' : c.state === 'dead' ? 'dead' : /unhealthy/i.test(c.status || '') ? 'unhealthy' : (c.state === 'exited' && /Exited \((?!0\))\d+\)/.test(c.status || '') ? 'stopped with an error' : ''));
  const sizeBytes = (t) => { const m = /^([\d.]+)\s*([kKMGT]?B)$/.exec(String(t || '').trim()); return m ? Number(m[1]) * { B: 1, KB: 1e3, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[m[2]] : 0; };
  function drawContainers() {
    const r = lastDocker; if (!r) return;
    const all = r.containers; const run = all.filter((c) => c.state === 'running'); const bad = all.filter((c) => problemOf(c));
    cStrip.className = 'strip' + (bad.length ? ' warn' : '');
    cStrip.replaceChildren(h('span', { class: 'label' }, `${all.length} container${all.length === 1 ? '' : 's'}`), h('span', { class: 'muted' }, `${run.length} running · ${all.length - run.length} stopped${bad.length ? ` · ${bad.length} with a problem` : ''}`),
      bad.length && cView !== 'problems' ? h('span', { class: 'grow' }) : null, bad.length && cView !== 'problems' ? h('button', { class: 'sm', onclick: () => { cView = 'problems'; drawContainers(); } }, 'Show them') : null);
    const VIEWS = [['all', 'All', all.length], ['running', 'Running', run.length], ['stopped', 'Stopped', all.length - run.length], ['problems', 'Problems', bad.length]];
    cSeg.replaceChildren(...VIEWS.map(([v, label, n]) => h('button', { class: (cView === v ? 'active ' : '') + (v === 'problems' && n ? 'has-failed' : ''), 'aria-pressed': String(cView === v), onclick: () => { cView = v; drawContainers(); } }, label, h('span', { class: 'cnt' }, String(n)))));
    const pick = { all: () => true, running: (c) => c.state === 'running', stopped: (c) => c.state !== 'running', problems: (c) => !!problemOf(c) }[cView];
    const q = cSearch.value.trim().toLowerCase();
    const rank = (c) => (problemOf(c) ? 0 : c.state === 'running' ? 1 : 2);
    const rows = all.filter((c) => pick(c) && (!q || [c.name, c.image, c.ports, c.state].some((v) => String(v || '').toLowerCase().includes(q)))).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    cBox.replaceChildren(h('h2', {}, 'Containers'), cStrip, all.length ? h('div', { class: 'toolbar' }, cSeg, cSearch) : null, dataTable({
      columns: [
        { key: 'name', label: 'Name', phone: 'title', render: (c) => h('div', {}, h('div', { style: { fontWeight: 600 } }, c.name), h('div', { class: 'muted mono', style: { fontSize: '11.5px', overflowWrap: 'anywhere' } }, c.image)) },
        { key: 'state', label: 'State', render: (c) => { const pr = problemOf(c); return h('div', {}, h('span', { class: 'badge ' + (pr ? 'bad' : c.state === 'running' ? 'ok' : c.state === 'exited' ? '' : 'warn') }, pr || c.state), h('div', { class: 'muted', style: { fontSize: '12px', whiteSpace: 'normal', maxWidth: '170px', marginTop: '3px' } }, c.status)); } },
        { key: 'cpu', label: 'CPU', num: true, phone: 'hide' }, { key: 'mem', label: 'Memory', num: true, phone: 'hide' }, { key: 'ports', label: 'Ports', render: (c) => portCell(c.ports, c) },
      ],
      rows, empty: all.length ? 'No container matches' : h('div', {}, h('p', {}, 'No containers yet.'), h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Run an image with the form, or manage several containers together on the Compose page.'), isAdmin ? h('button', { class: 'primary', onclick: () => createContainer() }, 'Create your first container') : null),
      rowActions: isAdmin ? (c) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        h('button', { class: 'sm', cmd: `docker logs --tail 500 --timestamps ${c.name}`, onclick: () => logs(c) }, 'Logs'),
        ['running', 'restarting'].includes(c.state) ? h('button', { class: 'sm', cmd: `docker restart ${c.name}`, onclick: () => dact(c.id, 'restart', c.name) }, 'Restart') : h('button', { class: 'sm primary', cmd: `docker start ${c.name}`, onclick: () => dact(c.id, 'start', c.name) }, 'Start'),
        actionMenu([
          c.state === 'running' ? { label: 'Stats', cmd: `docker stats ${c.name}   # refreshed every 2 s\\ndocker top ${c.name}`, onclick: () => statsModal(c) } : null,
          c.state === 'running' && state.features.exec ? { label: 'Shell', cmd: `docker exec ${c.name} sh -c "<what you type>"`, onclick: () => shellModal(c) } : null,
          { label: 'Limits & restart policy', cmd: `docker inspect ${c.name}   # then: docker update --memory/--cpus/--restart …`, onclick: () => limitsModal(c) },
          ['running', 'restarting'].includes(c.state) ? { label: 'Stop…', cls: 'danger', cmd: `docker stop ${c.name}`, onclick: () => dact(c.id, 'stop', c.name) } : { label: 'Remove…', cls: 'danger', cmd: `docker rm ${c.name}   # removes the stopped container (not its image)`, onclick: () => dact(c.id, 'rm', c.name) },
        ], 'More container actions')) : undefined,
    }));
  }
  // ---- images: which ones containers use, which are leftovers
  function drawImages() {
    const r = lastDocker; if (!r) return;
    const used = new Set(r.containers.map((c) => c.image));
    const inUse = (i) => used.has(`${i.repo}:${i.tag}`) || (i.tag === 'latest' && used.has(i.repo)) || [...used].some((u) => u && /^[0-9a-f]{6,}$/.test(u) && i.id.startsWith(u));
    const rows = r.images.map((i) => ({ ...i, bytes: sizeBytes(i.size), dangling: i.repo === '<none>', used: inUse(i) }));
    const unused = rows.filter((i) => !i.used); const total = rows.reduce((n, i) => n + i.bytes, 0); const reclaim = unused.reduce((n, i) => n + i.bytes, 0);
    iStrip.className = 'strip';
    iStrip.replaceChildren(h('span', { class: 'label' }, `${rows.length} image${rows.length === 1 ? '' : 's'}`), h('span', { class: 'muted' }, `${fmt.bytes(total, 1)} on disk · ${unused.length} not used by a container${unused.length ? ` (about ${fmt.bytes(reclaim, 1)})` : ''}`),
      unused.length ? h('span', { class: 'grow' }) : null, unused.length && isAdmin ? h('button', { class: 'sm', cmd: 'docker image prune -a   # opens Cleanup: you choose what goes', onclick: () => { tab = 'cleanup'; applyTab(); try { localStorage.setItem('panel-docker-tab', 'cleanup'); } catch { /* ignore */ } loadTab().catch(fail); } }, 'Clean up…') : null);
    const VIEWS = [['all', 'All', rows.length], ['used', 'In use', rows.length - unused.length], ['unused', 'Not in use', unused.length]];
    iSeg.replaceChildren(...VIEWS.map(([v, label, n]) => h('button', { class: imgView === v ? 'active' : '', 'aria-pressed': String(imgView === v), onclick: () => { imgView = v; drawImages(); } }, label, h('span', { class: 'cnt' }, String(n)))));
    const q = iSearch.value.trim().toLowerCase();
    const shown = rows.filter((i) => (imgView === 'all' || (imgView === 'used' ? i.used : !i.used)) && (!q || `${i.repo}:${i.tag} ${i.id}`.toLowerCase().includes(q))).sort((a, b) => b.bytes - a.bytes);
    iBox.replaceChildren(h('h2', {}, 'Images'), iStrip, rows.length ? h('div', { class: 'toolbar' }, iSeg, iSearch) : null, dataTable({
      columns: [{ key: 'repo', label: 'Image', phone: 'title', render: (i) => h('span', {}, i.dangling ? h('span', { class: 'muted' }, '<untagged>') : `${i.repo}:${i.tag}`, ' ', i.used ? h('span', { class: 'badge ok', title: 'A container uses it' }, 'in use') : (i.dangling ? h('span', { class: 'badge warn', title: 'No name or tag: usually a leftover of a rebuilt image' }, 'leftover') : null)) },
        { key: 'id', label: 'ID', phone: 'hide', render: (i) => h('span', { class: 'mono' }, i.id) }, { key: 'size', label: 'Size', num: true }, { key: 'created', label: 'Created', phone: 'hide' }],
      rows: shown, empty: rows.length ? 'No image matches' : h('div', {}, h('p', {}, 'No images on this server yet.'), isAdmin ? h('button', { class: 'primary', onclick: createImage }, 'Pull or build an image') : null),
      rowActions: isAdmin ? (i) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        h('button', { class: 'sm', cmd: `docker run -d ${i.repo}:${i.tag}   # opens the Create container form`, onclick: () => createContainer(i.repo && i.repo !== '<none>' ? `${i.repo}:${i.tag}` : i.id) }, 'Run'),
        h('button', { class: 'sm danger', cmd: `docker rmi ${i.repo}:${i.tag}`, onclick: () => removeImage(i) }, 'Remove')) : undefined,
    }));
  }
  async function load() {
    const r = await api('/api/docker');
    if (!r.available) {
      cBox.replaceChildren(h('div', { class: 'notice' }, `Docker is unavailable: ${r.error}`,
        r.notInstalled && isAdmin ? h('div', { style: { marginTop: '10px' } }, h('button', { class: 'sm', cmd: 'sudo dnf -y install docker && sudo systemctl enable --now docker',
          onclick: async () => {
            if (!(await confirmDialog('Install Docker?', 'Installs the docker package with dnf on this server and starts it at boot.', 'Install'))) return;
            try { const j = await api('/api/provision/install', { method: 'POST', body: { tools: ['docker'] } }); logModal('Installing Docker', { url: `/api/jobs/log?id=${j.id}` }); } catch (e) { fail(e); }
          } }, 'Install Docker')) : null));
      iBox.replaceChildren(); vBox.replaceChildren(); nBox.replaceChildren(); rBox.replaceChildren(); dBox.replaceChildren();
      tabsBar.style.display = 'none'; for (const [, , box] of TABS) box.style.display = box === cBox ? '' : 'none'; return;
    }
    tabsBar.style.display = ''; applyTab();
    lastDocker = r; drawContainers(); drawImages();
    tabBtns.containers.textContent = `Containers (${r.containers.length})`; tabBtns.images.textContent = `Images (${r.images.length})`;
    await loadTab();
  }
  /** The data of the open tab (containers and images come with the overview that load() always fetches). */
  async function loadTab() {
    if (tab === 'volumes') await loadVolumes();
    else if (tab === 'networks') await loadNetworks();
    else if (tab === 'cleanup' && (!usageAt || Date.now() - usageAt > 60000)) await loadUsage();
    else if (tab === 'registries') await loadRegistries();
  }
  poll(load, 8000);
  const linkLine = h('div', {}); const drawLinkLine = () => linkLine.replaceChildren(linkHostLine(() => { drawLinkLine(); load(); }) || ''); drawLinkLine();
  return h('div', {}, pageHeader('Docker', 'Containers and images', isAdmin ? h('span', { class: 'row' },
    h('button', { class: 'primary', cmd: 'docker run -d …   # opens the form', onclick: () => createContainer() }, 'Create container'),
    h('button', { cmd: 'docker pull <image>  /  docker build -t <tag> …', onclick: createImage }, 'Create image')) : null), linkLine, tabsBar, cBox, iBox, dBox, vBox, nBox, rBox);
}

// ---------------------------------------------------------------- docker compose
const COMPOSE_TEMPLATES = {
  blank: { label: 'Blank', yaml: 'services:\n  app:\n    image: nginx:alpine\n    restart: unless-stopped\n    ports:\n      - "8081:80"\n', env: '' },
  nginx: { label: 'Nginx web server', yaml: 'services:\n  web:\n    image: nginx:alpine\n    restart: unless-stopped\n    ports:\n      - "8081:80"\n    volumes:\n      - ./html:/usr/share/nginx/html:ro\n', env: '' },
  postgres: { label: 'PostgreSQL + Adminer', yaml: 'services:\n  db:\n    image: postgres:16-alpine\n    restart: unless-stopped\n    environment:\n      POSTGRES_PASSWORD: ${DB_PASSWORD:?set DB_PASSWORD in .env}\n    volumes:\n      - dbdata:/var/lib/postgresql/data\n  adminer:\n    image: adminer\n    restart: unless-stopped\n    ports:\n      - "127.0.0.1:8082:8080"\n    depends_on: [db]\nvolumes:\n  dbdata:\n', env: 'DB_PASSWORD=change-me\n' },
  phpfpm: { label: 'PHP-FPM app + nginx (your image on port 9000)', yaml: `# Your image runs PHP-FPM (port 9000, FastCGI: browsers cannot open it); nginx in front serves the site.
# Set PHP_IMAGE, APP_ROOT, WEB_ROOT and HTTP_PORT in .env below. Laravel: WEB_ROOT=public. WordPress / plain PHP: WEB_ROOT=.
# The code in the image is shared with nginx through the "code" volume (copied from the image the first time).
# Everything in .env is also passed to the PHP container as environment variables: put your app settings there (APP_KEY, DB_*, ...).
# To deploy a NEW image version: Down, delete the "code" volume (Docker page > Volumes), then Up.
services:
  app:
    image: \${PHP_IMAGE:?set PHP_IMAGE in .env (the image that runs php-fpm)}
    restart: unless-stopped
    env_file: .env
    volumes:
      - code:\${APP_ROOT:-/var/www/html}
  web:
    image: nginx:alpine
    restart: unless-stopped
    depends_on: [app]
    ports:
      - "\${HTTP_PORT:-8080}:80"
    volumes:
      - code:\${APP_ROOT:-/var/www/html}:ro
    command:
      - /bin/sh
      - -c
      - |
        cat > /etc/nginx/conf.d/default.conf <<'EOF'
        server {
          listen 80;
          root \${APP_ROOT:-/var/www/html}/\${WEB_ROOT:-public};
          index index.php index.html;
          client_max_body_size 64m;
          location / {
            try_files $$uri $$uri/ /index.php?$$query_string;
          }
          location ~ \\.php$$ {
            fastcgi_pass app:9000;
            include fastcgi_params;
            fastcgi_param SCRIPT_FILENAME $$document_root$$fastcgi_script_name;
            fastcgi_param DOCUMENT_ROOT $$document_root;
            fastcgi_read_timeout 120s;
          }
          location ~ /\\.(?!well-known) {
            deny all;
          }
        }
        EOF
        exec nginx -g 'daemon off;'
volumes:
  code:
`, env: 'PHP_IMAGE=\nAPP_ROOT=/var/www/html\nWEB_ROOT=public\nHTTP_PORT=8080\n\n# Settings for your app (Laravel examples; remove the # to use). Get a key with:  php artisan key:generate --show\n# APP_ENV=production\n# APP_DEBUG=false\n# APP_KEY=base64:...\n# SESSION_DRIVER=file\n# CACHE_STORE=file\n' },
  wordpress: { label: 'WordPress + MariaDB', yaml: 'services:\n  db:\n    image: mariadb:11\n    restart: unless-stopped\n    environment:\n      MARIADB_DATABASE: wordpress\n      MARIADB_USER: wordpress\n      MARIADB_PASSWORD: ${DB_PASSWORD:?set DB_PASSWORD in .env}\n      MARIADB_ROOT_PASSWORD: ${DB_ROOT_PASSWORD:?set DB_ROOT_PASSWORD in .env}\n    volumes:\n      - dbdata:/var/lib/mysql\n  wordpress:\n    image: wordpress:latest\n    restart: unless-stopped\n    depends_on: [db]\n    ports:\n      - "8083:80"\n    environment:\n      WORDPRESS_DB_HOST: db\n      WORDPRESS_DB_NAME: wordpress\n      WORDPRESS_DB_USER: wordpress\n      WORDPRESS_DB_PASSWORD: ${DB_PASSWORD}\n    volumes:\n      - wpdata:/var/www/html\nvolumes:\n  dbdata:\n  wpdata:\n', env: 'DB_PASSWORD=change-me\nDB_ROOT_PASSWORD=change-me-too\n' },
};

function pageCompose() {
  const isAdmin = state.user.role === 'admin';
  const listBox = h('div', { class: 'card' }), detailBox = h('div', { class: 'card', style: { marginTop: '14px', display: 'none' } });
  let selected = null; let managedSel = false;
  const mono = { width: '100%', fontFamily: 'monospace' };
  const field = (label, control, hint) => h('div', { class: 'field' }, h('label', {}, label), control, hint ? h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '3px' } }, hint) : null);

  async function run(name, action, extra = {}, title) {
    try {
      const j = await api('/api/compose/action', { method: 'POST', body: { name, action, ...extra } });
      logModal(title || `${action}: ${name}`, { url: `/api/jobs/log?id=${j.id}`, onDone: () => { load(); if (selected === name) openProject(name); } });
    } catch (e) { fail(e); }
  }
  async function showLogs(name, service) {
    try {
      const r = await api(`/api/compose/logs?name=${encodeURIComponent(name)}&lines=500${service ? '&service=' + encodeURIComponent(service) : ''}`);
      modal(`Logs: ${name}${service ? ' / ' + service : ''}`, h('pre', { class: 'out' }, r.output || '(empty)'), { wide: true, actions: [{ label: 'Close', onclick: (x) => x() }] });
    } catch (e) { fail(e); }
  }

  function editor({ name = '', yaml = COMPOSE_TEMPLATES.blank.yaml, env = '', create }) {
    const nameIn = h('input', { value: name, placeholder: 'my-project', disabled: !create, style: { width: '100%' } });
    const tpl = create ? h('select', { onchange: () => { const t = COMPOSE_TEMPLATES[tpl.value]; yamlIn.value = t.yaml; envIn.value = t.env; } }, Object.entries(COMPOSE_TEMPLATES).map(([k, t]) => h('option', { value: k }, t.label))) : null;
    const yamlIn = h('textarea', { rows: 16, spellcheck: 'false', style: mono }); yamlIn.value = yaml;
    const envIn = h('textarea', { rows: 4, spellcheck: 'false', placeholder: 'NAME=value', style: mono }); envIn.value = env;
    const apply = h('input', { type: 'checkbox', checked: true });
    async function save(close) {
      try {
        const r = await api('/api/compose/file', { method: 'PUT', body: { name: nameIn.value.trim(), yaml: yamlIn.value, env: envIn.value, create } });
        close(); toast(r.validated ? 'Saved (validated by docker compose)' : 'Saved (docker compose not available to validate)');
        const n = nameIn.value.trim(); load();
        if (apply.checked) run(n, 'up', {}, `Applying ${n}`); else openProject(n);
      } catch (e) { fail(e); }
    }
    modal(create ? 'New compose project' : `Edit ${name}`, h('div', {},
      field('Project name', nameIn, create ? `Stored in the server's compose folder as <name>/compose.yaml.` : null), tpl ? field('Start from', tpl) : null,
      field('compose.yaml', yamlIn, 'Validated with `docker compose config` before it replaces the file; if it is rejected nothing changes.'),
      field('.env (optional)', envIn, 'Variables for ${…} in the file. Stored with mode 0600.'),
      h('label', { class: 'row', style: { gap: '6px', alignItems: 'center' } }, apply, create ? 'Start it now (docker compose up -d)' : 'Apply now (docker compose up -d)')),
    { wide: true, actions: [{ label: 'Cancel', onclick: (c) => c() }, { label: 'Save', cls: 'primary', cmd: 'docker compose -f compose.yaml config -q   # then: docker compose up -d', onclick: save }] });
  }

  async function openProject(name) {
    selected = name; detailBox.style.display = '';
    const proj = (listBox._projects || []).find((p) => p.name === name) || { managed: false };
    managedSel = proj.managed;
    try {
      const r = await api(`/api/compose/ps?name=${encodeURIComponent(name)}`);
      const act = (label, action, cls = '', extra = {}, cmd) => h('button', { class: 'sm ' + cls, cmd: cmd || `docker compose -p ${name} ${action}`, onclick: () => run(name, action, extra) }, label);
      const projectButtons = !isAdmin ? [] : managedSel ? [
        act('Up', 'up', 'primary', {}, 'docker compose up -d --remove-orphans'), act('Recreate', 'recreate', '', {}, 'docker compose up -d --force-recreate'), act('Pull', 'pull'), act('Build', 'build'),
        act('Restart', 'restart'), act('Stop', 'stop'), act('Start', 'start'),
        h('button', { class: 'sm', cmd: 'cat compose.yaml .env', onclick: async () => { try { const f = await api(`/api/compose/file?name=${encodeURIComponent(name)}`); editor({ name, yaml: f.yaml, env: f.env, create: false }); } catch (e) { fail(e); } } }, 'Edit files'),
        h('button', { class: 'sm danger', cmd: 'docker compose down --remove-orphans', onclick: async () => { if (await confirmDialog('Take the project down?', `Stops and removes the containers and network of ${name}. Named volumes are kept.`, 'Down')) run(name, 'down'); } }, 'Down'),
        h('button', { class: 'sm danger', cmd: 'docker compose down -v && rm -rf <project folder>', onclick: async () => {
          const t = await promptDialog('Delete project', `Removes the containers, the volumes (all data!) and the project folder. Type "${name}" to confirm.`);
          if (t === name) run(name, 'delete', { removeVolumes: true }, `Deleting ${name}`); else if (t !== null && t !== undefined) toast('Name did not match, nothing was deleted');
        } }, 'Delete…'),
      ] : [act('Restart', 'restart'), act('Stop', 'stop'), act('Start', 'start'), h('button', { class: 'sm danger', cmd: `docker compose -p ${name} down`, onclick: async () => { if (await confirmDialog('Take the project down?', `Stops and removes the containers of ${name}.`, 'Down')) run(name, 'down'); } }, 'Down')];
      // the everyday actions stay as buttons; Recreate, Pull, Build, Edit, Take down and Delete move into a menu
      const KEEP = ['Up', 'Restart', 'Stop', 'Start'];
      const keepButtons = projectButtons.filter((b) => KEEP.includes(b.textContent));
      const moreItems = projectButtons.filter((b) => !KEEP.includes(b.textContent)).map((b) => ({ label: b.textContent, cls: b.classList.contains('danger') ? 'danger' : '', cmd: b.getAttribute('data-cmd') || undefined, onclick: () => b.click() }));
      const moreMenu = moreItems.length ? actionMenu(moreItems, 'More project actions') : null;
      detailBox.replaceChildren(
        h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center' } }, h('h2', { style: { margin: 0 } }, `${name} `, h('span', { class: 'badge' }, managedSel ? 'managed by the panel' : 'running on the server, not managed')),
          h('span', { class: 'row' }, ...keepButtons, isAdmin ? h('button', { class: 'sm', cmd: `docker compose -p ${name} logs --tail 500 -t`, onclick: () => showLogs(name) }, 'Logs') : null, moreMenu)),
        dataTable({
          columns: [{ key: 'service', label: 'Service', phone: 'title' }, { key: 'image', label: 'Image', phone: 'hide' },
            { key: 'state', label: 'State', render: (c) => h('span', { class: 'badge ' + (c.state === 'running' ? 'ok' : c.state === 'exited' ? '' : 'warn') }, c.state + (c.health ? ` (${c.health})` : '')) },
            { key: 'status', label: 'Status', phone: 'hide' }, { key: 'ports', label: 'Ports', render: (c) => portCell(c.ports, { id: c.name }) }],
          rows: r.services, empty: managedSel ? 'No containers yet. Press Up to create them.' : 'No containers',
          rowActions: isAdmin ? (c) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
            c.state === 'running' && state.features.exec ? h('button', { class: 'sm', cmd: `docker exec ${c.name} sh -c "<what you type>"   # service ${c.service}`, onclick: () => shellModal({ id: c.name, name: `${c.service} (${c.name})` }) }, 'Shell') : null,
            h('button', { class: 'sm', cmd: `docker compose -p ${name} logs --tail 500 ${c.service}`, onclick: () => showLogs(name, c.service) }, 'Logs'),
            h('button', { class: 'sm', cmd: `docker compose -p ${name} restart ${c.service}`, onclick: () => run(name, 'restart', { service: c.service }, `Restarting ${c.service}`) }, 'Restart')) : undefined,
        }));
    } catch (e) { detailBox.replaceChildren(h('div', { class: 'notice' }, e.message)); }
  }

  async function load() {
    const r = await api('/api/compose');
    listBox._projects = r.projects;
    if (!r.docker || !r.compose) {
      const tool = !r.docker ? 'docker' : 'dockercompose';
      listBox.replaceChildren(h('div', { class: 'notice' }, !r.docker ? 'Docker is not installed on this server. ' : 'Docker Compose is not installed on this server. ',
        isAdmin ? h('button', { class: 'sm', cmd: !r.docker ? 'sudo dnf -y install docker && sudo systemctl enable --now docker' : 'sudo dnf -y install docker-compose-plugin   # or the official release binary, checksum verified',
          onclick: async () => {
            if (!(await confirmDialog(!r.docker ? 'Install Docker?' : 'Install Docker Compose?', 'Installs it on this server.', 'Install'))) return;
            try { const j = await api('/api/provision/install', { method: 'POST', body: { tools: [tool] } }); logModal('Installing', { url: `/api/jobs/log?id=${j.id}`, onDone: () => load() }); } catch (e) { fail(e); }
          } }, !r.docker ? 'Install Docker' : 'Install Docker Compose') : null));
      detailBox.style.display = 'none'; return;
    }
    const stateOf = (p) => { const t = String(p.status || ''); const up = /running/.test(t); const down = /exited|created|paused|dead|restarting/.test(t); return up && down ? 'warn' : up ? 'ok' : ''; };
    const running = r.projects.filter((p) => stateOf(p) === 'ok').length; const partial = r.projects.filter((p) => stateOf(p) === 'warn').length;
    listBox.replaceChildren(h('h2', {}, `Projects (${r.projects.length}) `, h('span', { class: 'muted', style: { fontSize: '13px' } }, `Compose ${r.version}`)),
      r.projects.length ? h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 8px' } }, `${running} running${partial ? ` · ${partial} partly running` : ''}${r.projects.length - running - partial ? ` · ${r.projects.length - running - partial} stopped` : ''}`) : null,
      dataTable({
        columns: [{ key: 'name', label: 'Project', phone: 'title', render: (p) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); openProject(p.name); detailBox.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, p.name) },
          { key: 'status', label: 'Status', render: (p) => h('span', { class: 'badge ' + stateOf(p) }, p.status || 'no containers') },
          { key: 'managed', label: 'Managed', phone: 'hide', render: (p) => (p.managed ? 'by the panel' : 'external') }],
        rows: r.projects, empty: h('div', {}, h('p', {}, 'No compose projects yet.'), h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'A project is one compose.yaml with several containers (a web server plus a database, for example). Start from a template such as nginx + PHP-FPM.'), isAdmin ? h('button', { class: 'primary', onclick: () => editor({ create: true }) }, 'Create the first project') : null),
        rowActions: (p) => h('button', { class: 'sm', onclick: () => { openProject(p.name); detailBox.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, 'Open'),
      }));
    if (selected && r.projects.some((p) => p.name === selected)) openProject(selected); else if (selected) { selected = null; detailBox.style.display = 'none'; }
  }
  poll(load, 10000);
  const linkLine = h('div', {}); const drawLinkLine = () => linkLine.replaceChildren(linkHostLine(() => { drawLinkLine(); load(); }) || ''); drawLinkLine();
  return h('div', {}, pageHeader('Compose', 'Docker Compose projects', isAdmin ? h('button', { class: 'primary', cmd: 'mkdir -p /srv/compose/<name> && docker compose up -d', onclick: () => editor({ create: true }) }, 'New project') : null), linkLine, listBox, detailBox);
}

// ---------------------------------------------------------------- network
function pageNetwork() {
  const sv = currentServer() || {};
  const admin = state.user.role === 'admin'; const remote = sv.kind === 'ssh';
  const strip = h('div', { class: 'strip hidden' }), explain = h('div', {});
  const portsBox = h('div', { class: 'card' }), ifBox = h('div', { class: 'card' });
  const search = h('input', { class: 'grow', placeholder: 'Filter by port, service, program…', 'aria-label': 'Filter', oninput: () => draw() });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
  const testAll = h('button', { class: 'primary', disabled: !remote, cmd: 'panel: the panel tries to open a TCP connection to each public port of this server, from where the panel runs', title: remote ? '' : 'The panel runs on this server, so a test from here proves nothing about the internet' }, 'Test public ports');
  let rows = []; let view = 'all'; let publicIp = ''; const tests = {}; // port -> result of "Test"
  const sort = { key: 'port', dir: 'asc', onSort(k) { sort.dir = sort.key === k && sort.dir === 'asc' ? 'desc' : 'asc'; sort.key = k; draw(); } };
  const scopeBadge = (r) => (r.scope === 'public' ? h('span', { class: 'badge warn', title: `Listens on ${r.addresses.join(', ')}: reachable from outside unless a firewall or cloud security group blocks it` }, 'all networks')
    : r.scope === 'private' ? h('span', { class: 'badge', title: `Listens on ${r.addresses.join(', ')} (a private network address)` }, 'private network') : h('span', { class: 'badge ok', title: `Listens on ${r.addresses.join(', ')}: only programs on this server can connect` }, 'this server only'));
  const resultBadge = (r) => {
    const t = tests[`${r.proto}/${r.port}`];
    if (!t) return null;
    const map = { open: ['ok', 'reachable', `A connection from the panel to ${t.address || 'the server'}:${r.port} worked (${t.ms} ms).`],
      timeout: ['warn', 'no answer', 'Nothing came back: a firewall or cloud security group is probably dropping the packets. Open this port there if it should be public.'],
      refused: ['bad', 'refused', 'The server answered but nothing accepts connections on this port from outside (it may listen on another address, or a firewall rejects it).'],
      unreachable: ['bad', 'unreachable', 'No route to the server from the panel.'], error: ['bad', 'error', t.detail || 'The test failed'] };
    const [cls, label, tip] = map[t.state] || map.error;
    return h('span', { class: 'badge ' + cls, title: tip }, label);
  };
  function draw() {
    const pub = rows.filter((r) => r.scope === 'public'); const loc = rows.filter((r) => r.scope === 'local');
    const exposed = pub.filter((r) => r.sensitive);
    strip.className = 'strip' + (exposed.length ? ' warn' : '');
    strip.replaceChildren(h('span', { class: 'label' }, `${rows.length} listening`), h('span', { class: 'muted' }, `${pub.length} on all networks · ${rows.length - pub.length - loc.length} on a private network · ${loc.length} for this server only${publicIp ? ` · public address ${publicIp}` : ''}`),
      exposed.length ? h('span', { class: 'grow' }) : null, exposed.length ? h('span', { class: 'badge bad', title: 'Databases and admin ports should be reachable only from this server or a private network' }, `${exposed.map((r) => r.service || r.port).join(', ')} open to all networks`) : null);
    seg.replaceChildren(...[['all', 'All', rows.length], ['public', 'Reachable from outside', pub.length], ['local', 'This server only', loc.length]].map(([v, label, n]) => h('button', { class: view === v ? 'active' : '', 'aria-pressed': String(view === v), onclick: () => { view = v; draw(); } }, label, h('span', { class: 'cnt' }, String(n)))));
    const shown = rows.filter((r) => view === 'all' || (view === 'public' ? r.scope === 'public' : r.scope === 'local')).map((r) => ({ ...r, what: `${r.service} ${r.process}`.trim(), where: r.scope }));
    portsBox.replaceChildren(h('h2', {}, 'Listening sockets'), dataTable({
      columns: [
        { key: 'port', label: 'Port', num: true, phone: 'title', render: (r) => h('b', {}, `${r.port}`, h('span', { class: 'muted' }, `/${r.proto}`)) },
        { key: 'what', label: 'Service', wrap: true, render: (r) => h('span', {}, r.service || h('span', { class: 'muted' }, 'unknown'), r.process ? h('span', { class: 'muted' }, ` · ${r.process}${r.pid ? ` (${r.pid})` : ''}`) : null, r.scope === 'public' && r.sensitive ? h('span', { class: 'badge bad', style: { marginLeft: '6px' }, title: 'This kind of service should not be open to the internet. Bind it to 127.0.0.1 or close the port in the firewall and the security group.' }, 'exposed') : null) },
        { key: 'where', label: 'Reachable from', render: (r) => h('span', {}, scopeBadge(r), ' ', resultBadge(r)) },
      ],
      rows: shown, sort, filterText: search.value, empty: rows.length ? 'No sockets match' : 'No listening sockets found',
      rowActions: admin && remote ? (r) => (r.proto === 'tcp' && r.scope !== 'local' ? h('button', { class: 'sm', cmd: `panel: tries to connect to ${sv.host || '<server>'}:${r.port} from where the panel runs`, onclick: (e) => testPorts([r.port], e.currentTarget) }, 'Test') : null) : undefined,
    }));
  }
  async function testPorts(ports, btn) {
    if (btn) { btn.disabled = true; btn.textContent = 'Testing…'; }
    try {
      const r = await api('/api/network/reach', { method: 'POST', body: { ports } });
      for (const x of r.results) tests[`tcp/${x.port}`] = { ...x, address: r.address };
      draw();
      const bad = r.results.filter((x) => x.state !== 'open');
      explain.replaceChildren(h('div', { class: 'notice', style: { marginBottom: '10px' } }, h('b', {}, `Tested ${r.results.length} port${r.results.length === 1 ? '' : 's'} on ${r.address} from the machine the panel runs on. `), bad.length ? `${r.results.length - bad.length} reachable, ${bad.length} not. ` : 'All reachable. ', 'A cloud security group can behave differently for the panel (for example when it runs in the same network) than for the public internet.'));
    } catch (e) { fail(e); }
    if (btn) { btn.disabled = false; btn.textContent = 'Test'; }
  }
  testAll.onclick = async () => { const ports = [...new Set(rows.filter((r) => r.proto === 'tcp' && r.scope === 'public').map((r) => r.port))].slice(0, 40); if (!ports.length) return toast('No port listens on all networks'); testAll.disabled = true; testAll.textContent = 'Testing…'; await testPorts(ports); testAll.disabled = !remote; testAll.textContent = 'Test public ports'; };
  (async () => {
    try {
      const [p, sys] = await Promise.all([api('/api/network/ports'), api('/api/system')]);
      publicIp = (sys.aws && sys.aws.publicIp) || (remote ? sv.host : '') || '';
      // one row per interface, with all its addresses
      const byName = new Map();
      for (const i of sys.info.interfaces.filter((x) => !x.internal)) { const e = byName.get(i.name) || { name: i.name, v4: [], v6: [] }; (i.family === 'IPv4' ? e.v4 : e.v6).push(i.address); byName.set(i.name, e); }
      const copy = (t) => h('button', { class: 'sm', title: 'Copy', 'aria-label': `Copy ${t}`, style: { marginLeft: '6px', padding: '0 6px' }, onclick: async () => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast(t); } } }, 'copy');
      ifBox.replaceChildren(h('h2', {}, 'Interfaces'), dataTable({
        columns: [{ key: 'name', label: 'Name', phone: 'title', render: (r) => h('b', {}, r.name) },
          { key: 'v4', label: 'IPv4', sortable: false, render: (r) => (r.v4.length ? r.v4.map((a) => h('div', { class: 'mono' }, a, copy(a))) : h('span', { class: 'muted' }, '–')) },
          { key: 'v6', label: 'IPv6', sortable: false, phone: 'hide', render: (r) => (r.v6.length ? r.v6.map((a) => h('div', { class: 'mono', style: { fontSize: '12px', overflowWrap: 'anywhere' } }, a)) : h('span', { class: 'muted' }, '–')) }],
        rows: [...byName.values()], empty: 'No interfaces',
      }));
      if (!p.available) { portsBox.replaceChildren(h('div', { class: 'notice' }, 'The `ss` command is not available on this host.')); return; }
      rows = mergeSockets(p.list.filter((x) => /LISTEN|UNCONN/.test(x.state)));
      draw();
    } catch (e) { fail(e); }
  })();
  return h('div', {}, pageHeader('Network', `Interfaces and listening ports on ${sv.name || 'this server'}`, admin ? testAll : null), strip, explain, ifBox, h('div', { style: { height: '14px' } }), h('div', { class: 'toolbar' }, seg, search), portsBox);
}

// ---------------------------------------------------------------- files
function pageFiles() {
  const root = h('div', {});
  const cwdKey = 'panel-cwd-' + state.server;
  let cwd = sessionStorageGet(cwdKey) || '/';
  let loaded = false; // the first successful listing; before that a bad remembered folder falls back to the top
  const crumbs = h('div', { class: 'crumbs' });
  const listBox = h('div', { class: 'card' });
  const join = (a, b) => (a === '/' ? '' : a) + '/' + b;
  const parent = (p) => p.replace(/\/[^/]+\/?$/, '') || '/';
  const sv = currentServer() || {};
  const rootReal = (sv.fileRoot || '/').replace(/(.)\/+$/, '$1');
  // the folders people look for on a server; Home is the SSH user's own folder
  const homeReal = sv.kind === 'local' ? rootReal : (sv.username === 'root' ? '/root' : `/home/${sv.username}`);
  const PLACES = [['Home', homeReal], ['/var/www', '/var/www'], ['/srv', '/srv'], ['/mnt', '/mnt'], ['/var', '/var'], ['/opt', '/opt'], ['/etc', '/etc'], ['/tmp', '/tmp']];
  /** Real server path -> path inside the file manager's root (null when it lies outside the root). */
  const virt = (real) => { if (rootReal === '/') return real; if (real === rootReal) return '/'; return real.startsWith(rootReal + '/') ? real.slice(rootReal.length) : null; };
  const placesEl = h('div', { class: 'pills', style: { marginBottom: '10px' }, role: 'group', 'aria-label': 'Places' });
  function drawPlaces() {
    placesEl.replaceChildren(...PLACES.map(([label, real]) => {
      const v = virt(real);
      const active = v !== null && (cwd === v || (v !== '/' && cwd.startsWith(v + '/')));
      return h('button', { class: 'pill' + (active ? ' active' : ''), disabled: v === null, title: v === null ? `${real} is outside this server's file manager root (${rootReal}). Use "Allow the whole server" above.` : `Open ${real}`,
        onclick: () => go(v).catch(() => {}) }, label === 'Home' && sv.kind === 'local' ? 'Root' : label);
    }));
  }
  const accessStrip = h('div', { class: 'strip hidden' });
  if (rootReal !== '/' && sv.kind === 'ssh') {
    accessStrip.className = 'strip warn';
    accessStrip.replaceChildren(h('span', { class: 'grow' }, `The file manager of this server is limited to ${rootReal}, so /var/www, /srv, /mnt and /var are out of reach.`),
      h('button', { class: 'sm primary', cmd: 'panel: changes this server\'s "File manager root" to / (nothing on the server is changed)', onclick: async () => {
        if (!(await confirmDialog('Allow the whole server?', 'The Files page will be able to browse every folder on the server, like /var/www, /srv, /mnt and /var. It still works as the SSH user, so folders owned by root stay read-only unless you change their owner in the Terminal.', 'Allow', false))) return;
        try { await api('/api/servers', { method: 'PUT', body: { id: sv.id, fileRoot: '/' } }); toast('The Files page can now browse the whole server'); await loadServers(); render(); } catch (e) { ffail(e); }
      } }, 'Allow the whole server'));
  } else if (rootReal !== '/' && sv.kind === 'local') {
    accessStrip.className = 'strip';
    accessStrip.replaceChildren(h('span', { class: 'grow muted' }, `The file manager of this panel host is limited to ${rootReal}. Start the panel with PANEL_FILES_ROOT=/ to browse /var/www, /srv, /mnt and /var.`));
  }
  /** Writes fail on folders owned by another user: say why and what to do, instead of just "Permission denied". */
  function permissionHelp(vpath = cwd) {
    const user = sv.username || '$USER';
    const who = sv.username || 'the user the panel runs as';
    const real = rootReal === '/' ? vpath : (vpath === '/' ? rootReal : rootReal + vpath);
    const cmd = `sudo chown -R ${user}: ${real}`;
    modal('Permission denied', h('div', {},
      h('p', {}, `This folder belongs to another user (often root or the web server), and the Files page works as ${who}.`),
      h('p', {}, 'Give yourself ownership in the Terminal if you want to change files here:'),
      copyRow(cmd, 'Command'),
      h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Only do this for folders you manage (a site folder, for example), not for whole system folders like /var or /etc. Reading and downloading files already works.')),
      { actions: [{ label: 'Open the Terminal', onclick: (c) => { c(); try { sessionStorage.setItem('cheat.prefill', cmd); } catch { /* ignore */ } location.hash = '#/terminal'; } }, { label: 'Close', cls: 'primary', onclick: (c) => c() }] });
  }
  const ffail = (e, vpath) => (e && e.message === 'Permission denied' ? permissionHelp(vpath) : fail(e)); // vpath: the folder that was refused (default: the open one)

  // ---- pinned files and folders (stored on the panel per server, as real paths, in groups)
  let pinGroups = []; let pinsLoaded = false; let lastListing = null;
  const toReal = (v) => (rootReal === '/' ? v : (v === '/' ? rootReal : rootReal + v));
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsPut = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
  const lastGroupKey = `panel-pin-group-${state.server}`;
  const collapsedKey = `panel-pin-collapsed-${state.server}`;
  const pinnedEl = h('div', { class: 'pinned-wrap' });
  const defaultGroup = () => { const g = lsGet(lastGroupKey); return pinGroups.some((x) => x.name === g) ? g : (pinGroups[0] ? pinGroups[0].name : PIN_DEFAULT_GROUP); };
  async function savePins(next, msg) {
    try { const r = await api('/api/files/pins', { method: 'PUT', body: { groups: next } }); pinGroups = r.groups; if (msg) toast(msg); } catch (e) { fail(e); }
    drawPinned(); redrawList(); drawCrumbs();
  }
  function togglePin(real, type) {
    if (pinsHas(pinGroups, real)) return savePins(pinsRemove(pinGroups, real), 'Unpinned');
    const g = defaultGroup(); lsPut(lastGroupKey, g);
    return savePins(pinsAdd(pinGroups, g, { path: real, type }), `Pinned to “${g}”`);
  }
  /** Pick a group (or make a new one): used by “Pin to a group…” and “Move to group…”. */
  function groupDialog(title, current, onPick) {
    const NEW = '\u0000new';
    const names = pinGroups.map((g) => g.name);
    const sel = h('select', {}, names.map((n) => h('option', { value: n, selected: n === current }, n)), h('option', { value: NEW }, 'New group…'));
    const nm = h('input', { placeholder: 'Group name, e.g. Websites', maxlength: 40, class: names.length ? 'hidden' : '' });
    if (!names.length) sel.value = NEW;
    sel.onchange = () => nm.classList.toggle('hidden', sel.value !== NEW);
    const err = h('div', { class: 'alert crit hidden', role: 'alert' });
    modal(title, h('div', { style: { display: 'grid', gap: '10px' } }, err, h('div', { class: 'field', style: { margin: 0 } }, h('label', {}, 'Group'), sel), nm), { actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: 'OK', cls: 'primary', onclick: (close) => {
        const name = sel.value === NEW ? nm.value.trim() : sel.value;
        if (!name) { err.textContent = 'Give the group a name.'; err.classList.remove('hidden'); return; }
        close(); lsPut(lastGroupKey, name); onPick(name);
      } },
    ] });
  }
  function openPin(it) {
    const v = virt(it.path);
    if (v === null) { toast(`${it.path} is outside this server's file manager root.`, true); return; }
    if (it.type === 'dir') { go(v).catch(() => {}); return; }
    go(parent(v)).then(() => edit(v)).catch(() => {});
  }
  function drawPinned() {
    if (!pinsLoaded) { pinnedEl.replaceChildren(); return; }
    const total = pinsCount(pinGroups);
    if (!pinGroups.length) {
      pinnedEl.replaceChildren(h('div', { class: 'muted pin-hint' }, icon('star', 14), 'Pin folders and files you use often with the star on any row. They stay here, at the top, in groups you choose.'));
      return;
    }
    const collapsed = lsGet(collapsedKey) === '1';
    const newGroup = h('button', { class: 'sm', cmd: 'panel: adds an empty group of pins (stored in the panel, nothing changes on the server)', onclick: async () => {
      const name = await promptDialog('New group', 'Group name');
      if (name === null || name === undefined) return;
      try { await savePins(pinsAddGroup(pinGroups, name)); } catch (e) { fail(e); }
    } }, 'New group');
    const toggle = h('button', { class: 'sm', 'aria-expanded': String(!collapsed), onclick: () => { lsPut(collapsedKey, collapsed ? '0' : '1'); drawPinned(); } }, collapsed ? 'Show' : 'Hide');
    const head = h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center' } }, h('h2', { style: { margin: 0, display: 'flex', alignItems: 'center', gap: '8px' } }, icon('star', 16), `Pinned (${total})`), h('span', { class: 'row' }, collapsed ? null : newGroup, toggle));
    const dragPath = (e) => (e.dataTransfer && e.dataTransfer.getData('text/plain')) || '';
    const groupBlock = (g) => {
      const chips = h('div', { class: 'pchips' }, g.items.length ? g.items.map((it) => {
        const v = virt(it.path); const reachable = v !== null;
        const active = reachable && it.type === 'dir' && cwd === v;
        const el = h('div', { class: 'pin' + (active ? ' active' : '') + (reachable ? '' : ' off'), draggable: 'true' },
          h('button', { class: 'pin-open', disabled: !reachable, title: reachable ? `${it.path}${it.type === 'dir' ? '' : ' (file)'}` : `${it.path} is outside this server's file manager root`, onclick: () => openPin(it) }, icon(it.type === 'dir' ? 'files' : 'logs', 15), h('span', {}, pinTitle(it))),
          actionMenu([
            { label: 'Rename…', cmd: 'panel: changes the name shown on the pin (the file or folder itself is not renamed)', onclick: async () => { const l = await promptDialog('Rename pin', 'Name shown here (empty = the real name)', pinTitle(it)); if (l !== null && l !== undefined) savePins(pinsRenameItem(pinGroups, it.path, l.trim() === baseName(it.path) ? '' : l)); } },
            { label: 'Move to group…', cmd: 'panel: moves the pin to another group', onclick: () => groupDialog('Move to group', g.name, (name) => { try { savePins(pinsMove(name === g.name || pinGroups.some((x) => x.name === name) ? pinGroups : pinsAddGroup(pinGroups, name), it.path, name)); } catch (e) { fail(e); } }) },
            { label: 'Unpin', cls: 'danger', cmd: 'panel: removes the pin (nothing changes on the server)', onclick: () => savePins(pinsRemove(pinGroups, it.path), 'Unpinned') },
          ], 'Pin options'));
        el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', it.path); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); });
        el.addEventListener('dragend', () => el.classList.remove('dragging'));
        el.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
        el.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); const src = dragPath(e); if (src && src !== it.path && pinsHas(pinGroups, src)) savePins(pinsMove(pinGroups, src, g.name, it.path)); });
        return el;
      }) : [h('span', { class: 'pempty' }, 'Drag a pin here')]);
      const block = h('div', { class: 'pgroup' },
        h('div', { class: 'pghead' }, h('span', {}, g.name), h('span', { class: 'cnt' }, String(g.items.length)), actionMenu([
          { label: 'Rename group…', cmd: 'panel: renames the group', onclick: async () => { const n = await promptDialog('Rename group', 'Group name', g.name); if (n === null || n === undefined) return; try { await savePins(pinsRenameGroup(pinGroups, g.name, n)); } catch (e) { fail(e); } } },
          { label: g.items.length ? `Delete group and unpin ${g.items.length}…` : 'Delete group…', cls: 'danger', cmd: 'panel: deletes the group and its pins (nothing changes on the server)', onclick: async () => { if (await confirmDialog('Delete this group?', g.items.length ? `“${g.name}” and its ${g.items.length} pin(s) are removed from this list. The files and folders themselves are not touched.` : `“${g.name}” is removed.`, 'Delete')) savePins(pinsDeleteGroup(pinGroups, g.name)); } },
        ], 'Group options')), chips);
      block.addEventListener('dragover', (e) => { e.preventDefault(); block.classList.add('over'); });
      block.addEventListener('dragleave', (e) => { if (!block.contains(e.relatedTarget)) block.classList.remove('over'); });
      block.addEventListener('drop', (e) => { e.preventDefault(); block.classList.remove('over'); const src = dragPath(e); if (src && pinsHas(pinGroups, src)) savePins(pinsMove(pinGroups, src, g.name)); });
      return block;
    };
    pinnedEl.replaceChildren(h('div', { class: 'card pinned' }, head, ...(collapsed ? [] : pinGroups.map(groupBlock))));
  }

  const fileQ = h('input', { placeholder: 'Filter this folder…', 'aria-label': 'Filter this folder', style: { width: '190px' }, oninput: () => redrawList() });
  const hiddenOn = h('input', { type: 'checkbox', class: 'switch', id: 'files-hidden', 'aria-label': 'Show hidden files', checked: sessionStorageGet('panel-files-hidden') !== '0', onchange: () => { sessionStoragePut('panel-files-hidden', hiddenOn.checked ? '1' : '0'); redrawList(); } });
  const fsort = { key: 'name', dir: 'asc' };
  const sortBy = (k) => { fsort.dir = fsort.key === k && fsort.dir === 'asc' ? 'desc' : 'asc'; fsort.key = k; redrawList(); };
  const arrow = (k) => (fsort.key === k ? (fsort.dir === 'asc' ? ' ▲' : ' ▼') : '');
  /** Folders first, then by the chosen column. */
  function visibleRows(r) {
    const q = fileQ.value.trim().toLowerCase();
    const rows = r.entries.filter((e) => (hiddenOn.checked || !e.name.startsWith('.')) && (!q || e.name.toLowerCase().includes(q)));
    const dir = fsort.dir === 'asc' ? 1 : -1;
    const val = (e) => (fsort.key === 'name' ? e.name.toLowerCase() : e[fsort.key]);
    rows.sort((a, b) => ((b.type === 'dir') - (a.type === 'dir')) || ((val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * dir) || a.name.localeCompare(b.name));
    return rows.map((e, i) => ({ ...e, _ord: i }));
  }
  function renderList(r) {
    const rows = visibleRows(r);
    const hiddenCount = r.entries.length - rows.length;
    listBox.replaceChildren(dataTable({
        columns: [
          { key: 'name', label: 'Name' + arrow('name'), render: (e) => e.type === 'dir'
            ? h('a', { class: 'fname', href: '#', onclick: (ev) => { ev.preventDefault(); go(join(cwd, e.name)); } }, icon('files', 16), e.name)
            : h('a', { class: 'fname', href: '#', onclick: (ev) => { ev.preventDefault(e.type === 'file' ? edit(join(cwd, e.name)) : go(join(cwd, e.name)).catch(() => {})); } }, icon(e.type === 'link' ? 'domains' : 'logs', 16), e.name) },
          { key: 'size', label: 'Size' + arrow('size'), num: true, render: (e) => (e.type === 'dir' ? '–' : fmt.bytes(e.size)) },
          { key: 'mode', label: 'Mode', phone: 'hide', sortable: false }, { key: 'mtime', label: 'Modified' + arrow('mtime'), render: (e) => fmt.date(e.mtime) },
        ],
        rows, sort: { key: '_ord', dir: 'asc', onSort: sortBy }, empty: hiddenCount || fileQ.value ? `Nothing to show here (${hiddenCount} item${hiddenCount === 1 ? '' : 's'} hidden by the filter or “Hidden files”)` : 'This folder is empty',
        rowActions: (e) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
          (() => { const real = toReal(join(cwd, e.name)); const type = e.type === 'dir' ? 'dir' : 'file'; const on = pinsHas(pinGroups, real); return h('button', { class: 'sm star' + (on ? ' on' : ''), title: on ? 'Unpin' : 'Pin to the top', 'aria-pressed': String(on), 'aria-label': `${on ? 'Unpin' : 'Pin'} ${e.name}`, cmd: 'panel: pins it at the top of this page (nothing changes on the server)', onclick: () => togglePin(real, type) }, icon('star', 14)); })(),
          e.type === 'file' ? h('a', { class: 'btn sm', style: { textDecoration: 'none', fontSize: '12px', padding: '3px 9px' }, href: withServer('/api/files/download?path=' + encodeURIComponent(join(cwd, e.name))) }, 'Download') : null,
          actionMenu([
            { label: 'Pin to a group…', cmd: 'panel: pins it at the top of this page, in a group you choose', onclick: () => { const real = toReal(join(cwd, e.name)); groupDialog('Pin to group', defaultGroup(), (name) => { try { savePins(pinsAdd(pinGroups.some((x) => x.name === name) ? pinGroups : pinsAddGroup(pinGroups, name), name, { path: real, type: e.type === 'dir' ? 'dir' : 'file' }), `Pinned to “${name}”`); } catch (er) { fail(er); } }); } },
            { label: 'Copy path', cmd: 'panel: copies the full path to the clipboard', onclick: async () => { try { await navigator.clipboard.writeText(toReal(join(cwd, e.name))); toast('Path copied'); } catch { toast(toReal(join(cwd, e.name))); } } },
            state.features.exec && isAdminUser() ? { label: e.type === 'dir' ? 'Open terminal here' : 'Open terminal in this folder', cmd: 'panel: opens the Terminal with this folder as the current one (cd)', onclick: () => openTerminalAt(e.type === 'dir' ? toReal(join(cwd, e.name)) : toReal(cwd)) } : null,
            { label: 'Rename…', cmd: `SFTP rename ${e.name}   # no shell command`, onclick: () => rename(e) },
            { label: 'Permissions (chmod)…', cmd: `SFTP chmod <mode> ${e.name}   # same as: chmod <mode> ${e.name}`, onclick: () => chmod(e) },
            { label: e.type === 'dir' ? 'Delete folder…' : 'Delete…', cls: 'danger', cmd: `SFTP ${e.type === 'dir' ? 'rmdir / delete' : 'remove'} ${e.name}   # same as: rm ${e.type === 'dir' ? '-r ' : ''}${e.name}`, onclick: () => del(e) },
          ])),
      }));
  }
  const redrawList = () => { if (lastListing) renderList(lastListing); };

  async function go(path) {
    try {
      const r = await api('/api/files/list?path=' + encodeURIComponent(path));
      cwd = r.path; loaded = true; sessionStoragePut(cwdKey, cwd);
      drawCrumbs();
      lastListing = r; if (!r._keepFilter) fileQ.value = ''; renderList(r);
    } catch (e) { ffail(e, path); if (!loaded && cwd !== '/') { cwd = '/'; go('/'); } }
  }
  const openTerminalAt = (real) => { const key = (currentServer() || {}).id || 'local'; (termSessions[key] = termSessions[key] || { blocks: [], cwd: '' }).cwd = real; location.hash = '#/terminal'; };
  const pinFolder = h('button', { cmd: 'panel: pins this folder at the top of this page (nothing changes on the server)', onclick: () => togglePin(toReal(cwd), 'dir') });
  function drawCrumbs() {
    drawPlaces();
    { const on = pinsHas(pinGroups, toReal(cwd)); pinFolder.replaceChildren(icon('star', 14), on ? ' Pinned' : ' Pin folder'); pinFolder.className = 'star' + (on ? ' on' : ''); pinFolder.setAttribute('aria-pressed', String(on)); }
    const parts = cwd.split('/').filter(Boolean);
    let acc = '';
    crumbs.replaceChildren(h('a', { onclick: () => go('/') }, '⌂ root'), ...parts.flatMap((p) => { acc += '/' + p; const target = acc; return [h('span', { class: 'muted' }, '/'), h('a', { onclick: () => go(target) }, p)]; }));
  }
  async function edit(path) {
    let data;
    try { data = await api('/api/files/read?path=' + encodeURIComponent(path)); } catch (e) { return ffail(e); }
    let saved = data.content;
    const ta = h('textarea', { class: 'editor', spellcheck: false, value: data.content, 'aria-label': `Contents of ${path}` });
    const badge = h('span', { class: 'badge warn hidden' }, 'unsaved changes');
    const info = h('span', { class: 'muted', style: { fontSize: '12px' } });
    const wrap = h('input', { type: 'checkbox', class: 'switch', id: 'ed-wrap', 'aria-label': 'Wrap long lines', onchange: () => { ta.style.whiteSpace = wrap.checked ? 'pre-wrap' : 'pre'; if (script) script.refresh(wrap.checked); } });
    ta.style.whiteSpace = 'pre';
    const script = isShellScript(path, data.content) ? shellEditor(ta) : null;
    const dirty = () => ta.value !== saved;
    const refresh = () => {
      const v = ta.value; const pos = ta.selectionStart; const before = v.slice(0, pos).split('\n');
      info.textContent = `${v.split('\n').length} lines · ${fmt.bytes(new Blob([v]).size)} · line ${before.length}, column ${before[before.length - 1].length + 1}`;
      badge.classList.toggle('hidden', !dirty());
      if (script) script.refresh(wrap.checked);
    };
    ['input', 'keyup', 'click'].forEach((ev) => ta.addEventListener(ev, refresh));
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') { e.preventDefault(); const s = ta.selectionStart; ta.setRangeText('\t', s, ta.selectionEnd, 'end'); refresh(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save.click(); }
    });
    const save = h('button', { class: 'primary', cmd: 'SFTP write file   # replaces the file with the editor contents' }, 'Save');
    save.onclick = act(save, async () => { await api('/api/files/write', { method: 'PUT', body: { path, content: ta.value } }); saved = ta.value; refresh(); toast('Saved'); });
    const leave = () => { if (!dirty() || window.confirm('This file has unsaved changes. Close without saving?')) return true; setTimeout(() => ta.focus(), 0); return false; };
    const dl = h('a', { class: 'btn sm', style: { textDecoration: 'none', fontSize: '12px', padding: '3px 9px' }, href: withServer('/api/files/download?path=' + encodeURIComponent(path)) }, 'Download');
    const bar = h('div', { class: 'row', style: { justifyContent: 'space-between', margin: '0 0 8px', flexWrap: 'wrap' } }, h('span', { class: 'row', style: { gap: '10px' } }, badge, info), h('span', { class: 'row', style: { gap: '10px' } }, h('label', { class: 'row', for: 'ed-wrap', style: { gap: '6px', fontSize: '12.5px' } }, wrap, 'Wrap'), dl));
    modal(path, h('div', {}, bar, script ? script.node : ta), { wide: true, beforeClose: leave, actions: [{ label: 'Close', onclick: (c) => { if (leave()) c(); } }] });
    document.querySelector('.modal .actions').prepend(save);
    refresh();
  }
  async function rename(e) {
    const to = await promptDialog('Rename', 'New path', join(cwd, e.name));
    if (to) try { await api('/api/files/rename', { method: 'POST', body: { from: join(cwd, e.name), to } }); go(cwd); } catch (x) { ffail(x); }
  }
  async function chmod(e) {
    const mode = await promptDialog('Change permissions', 'Octal mode (e.g. 644)', e.mode);
    if (mode) try { await api('/api/files/chmod', { method: 'POST', body: { path: join(cwd, e.name), mode } }); go(cwd); } catch (x) { ffail(x); }
  }
  async function del(e) {
    if (!(await confirmDialog('Delete?', `${join(cwd, e.name)}${e.type === 'dir' ? ' and everything inside it' : ''} will be permanently deleted.`, 'Delete'))) return;
    try { await api('/api/files/delete', { method: 'POST', body: { path: join(cwd, e.name) } }); go(cwd); } catch (x) { ffail(x); }
  }
  async function newItem(kind) {
    const name = await promptDialog(kind === 'dir' ? 'New folder' : 'New file', 'Name');
    if (!name) return;
    try {
      if (kind === 'dir') await api('/api/files/mkdir', { method: 'POST', body: { path: join(cwd, name) } });
      else await api('/api/files/write', { method: 'PUT', body: { path: join(cwd, name), content: '' } });
      go(cwd);
    } catch (x) { ffail(x); }
  }
  async function upload(files) {
    for (const f of files) {
      try { await api(`/api/files/upload?path=${encodeURIComponent(cwd)}&name=${encodeURIComponent(f.name)}`, { method: 'POST', raw: f }); toast(`Uploaded ${f.name}`); } catch (x) { ffail(x); }
    }
    go(cwd);
  }
  const picker = h('input', { type: 'file', multiple: true, class: 'hidden', onchange: () => upload([...picker.files]) });
  const drop = h('div', { class: 'dropzone hidden' }, 'Drop files to upload to the current folder');
  root.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.remove('hidden'); });
  root.addEventListener('dragleave', (e) => { if (e.target === drop) drop.classList.add('hidden'); });
  root.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.add('hidden'); upload([...e.dataTransfer.files]); });
  root.append(pageHeader('Files', `Browse and edit files on ${(currentServer() || {}).name || ''} (root: ${(currentServer() || {}).fileRoot || '/'})`),
    accessStrip, pinnedEl, placesEl,
    h('div', { class: 'toolbar' }, crumbs, h('span', { class: 'grow' }),
      fileQ, h('label', { class: 'row', for: 'files-hidden', style: { gap: '6px', fontSize: '12.5px' } }, hiddenOn, 'Hidden'),
      pinFolder,
      state.features.exec && isAdminUser() ? h('button', { cmd: 'panel: opens the Terminal in this folder (cd)', onclick: () => openTerminalAt(toReal(cwd)) }, 'Terminal') : null,
      h('button', { cmd: 'SFTP list parent folder   # same as: ls -la ..', onclick: () => go(parent(cwd)) }, '↑ Up'), h('button', { cmd: 'SFTP list this folder   # same as: ls -la', onclick: () => go(cwd) }, 'Refresh'),
      actionMenu([{ label: 'New file…', cmd: 'SFTP create empty file   # same as: touch <name>', onclick: () => newItem('file') }, { label: 'New folder…', cmd: 'SFTP mkdir   # same as: mkdir <name>', onclick: () => newItem('dir') }], 'Create', 'New ▾'),
      h('button', { class: 'primary', cmd: 'SFTP upload   # writes the chosen file into this folder', onclick: () => picker.click() }, 'Upload'), picker),
    drop, listBox);
  go(cwd);
  api('/api/files/pins').then((r) => { pinGroups = r.groups; pinsLoaded = true; drawPinned(); redrawList(); drawCrumbs(); }).catch(() => { pinsLoaded = true; drawPinned(); });
  return root;
}
function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionStoragePut(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } }

// ---------------------------------------------------------------- logs
function pageLogs() {
  const view = h('div', { class: 'logview', tabindex: 0, role: 'log', 'aria-label': 'Log output' }, h('div', { class: 'll muted' }, 'Select a log source…'));
  const status = h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '8px 2px' } }, '');
  let prefs = {}; try { prefs = JSON.parse(sessionStorage.getItem('panel-logprefs') || '{}'); } catch { prefs = {}; }
  let source = prefs.source || 'journal'; let level = prefs.level || ''; let journalOk = true; let lastText = ''; let since = prefs.since || '';
  const savePrefs = () => { try { sessionStorage.setItem('panel-logprefs', JSON.stringify({ source, level, since, lines: lines.value, wrap: !wrap.checked })); } catch { /* ignore */ } };
  const seg = (name, items, get, set) => {
    const el = h('div', { class: 'seg', role: 'group', 'aria-label': name });
    const draw = () => el.replaceChildren(...(typeof items === 'function' ? items() : items).map(([v, l, off]) => h('button', { class: get() === v ? 'active' : '', disabled: !!off, 'aria-pressed': String(get() === v), onclick: () => { set(v); draw(); sync(); load(); } }, l)));
    draw(); el.redraw = draw; return el;
  };
  const sourceSeg = seg('Source', () => [['journal', 'System journal', !journalOk], ['file', 'Log files']], () => source, (v) => { source = v; savePrefs(); });
  const levelSeg = seg('Level', [['', 'All'], ['info', 'Info+'], ['warning', 'Warnings+'], ['err', 'Errors']], () => level, (v) => { level = v; savePrefs(); });
  const sinceSel = h('select', { class: 'hidden', 'aria-label': 'Time range', onchange: () => { since = sinceSel.value; savePrefs(); load(); } }, [['', 'Any time'], ['1h', 'Last hour'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days']].map(([v, l]) => h('option', { value: v, selected: v === since }, l)));
  const wrap = h('input', { type: 'checkbox', class: 'switch', id: 'log-wrap', 'aria-label': 'Wrap long lines', checked: prefs.wrap !== true, onchange: () => { view.classList.toggle('nowrap', !wrap.checked); savePrefs(); } });
  const fileSel = h('select', { class: 'hidden', 'aria-label': 'Log file', onchange: () => load() });
  const unit = h('input', { placeholder: 'Service, e.g. nginx', 'aria-label': 'Service', style: { width: '180px' }, onchange: () => load() });
  const lines = h('select', { 'aria-label': 'How many lines', onchange: () => { savePrefs(); load(); } }, [200, 500, 1000, 3000].map((n) => h('option', { value: n, selected: String(n) === String(prefs.lines || 200) }, `${n} lines`)));
  const filter = h('input', { class: 'grow', placeholder: 'Search in the log…', 'aria-label': 'Search', oninput: () => { clearTimeout(filter.t); filter.t = setTimeout(load, 350); } });
  const follow = h('input', { type: 'checkbox', class: 'switch', id: 'log-follow', 'aria-label': 'Follow new lines' });
  function sync() {
    const j = source === 'journal';
    fileSel.classList.toggle('hidden', j); unit.classList.toggle('hidden', !j); levelSeg.classList.toggle('hidden', !j); sinceSel.classList.toggle('hidden', !j);
  }

  // one line: dim time/host, coloured level, the service name picked out, search matches highlighted
  const hl = (text, q) => {
    if (!q) return [text];
    const out = []; const low = text.toLowerCase(); const needle = q.toLowerCase(); let i = 0;
    for (let k = low.indexOf(needle); k >= 0; k = low.indexOf(needle, i)) { out.push(text.slice(i, k), h('mark', {}, text.slice(k, k + q.length))); i = k + q.length; }
    out.push(text.slice(i)); return out;
  };
  const levelOf = (line) => (/\b(emerg|alert|crit(ical)?|err(or)?|fatal|panic|fail(ed|ure)?)\b/i.test(line) || /" 5\d\d /.test(line) ? 'err' : /\bwarn(ing)?\b/i.test(line) || /" 4\d\d /.test(line) ? 'warn' : '');
  function lineNode(line, q) {
    const lvl = levelOf(line);
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)|[A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d) (\S+) (.*)$/.exec(line); // journal (ISO time) or syslog: "Dec 01 05:00:12 host unit[123]: message"
    if (!m) return h('div', { class: 'll ' + lvl }, ...hl(line, q));
    const u = /^([^\s:]+?(?:\[\d+\])?):\s?(.*)$/.exec(m[3]);
    return h('div', { class: 'll ' + lvl }, h('span', { class: 't' }, ...hl(`${m[1]} ${m[2]} `, q)), u ? [h('span', { class: 'u' }, ...hl(u[1], q)), ': ', ...hl(u[2], q)] : hl(m[3], q));
  }

  async function load() {
    try {
      let r;
      if (source === 'journal') r = await api(`/api/logs/journal?lines=${lines.value}&unit=${encodeURIComponent(unit.value)}&priority=${level}&since=${since}&q=${encodeURIComponent(filter.value)}`);
      else { if (!fileSel.value) return; r = await api(`/api/logs/file?path=${encodeURIComponent(fileSel.value)}&lines=${lines.value}&q=${encodeURIComponent(filter.value)}`); }
      const atBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 40;
      lastText = r.output || '';
      const rows = lastText.split('\n').filter((l, i, a) => l !== '' || i < a.length - 1);
      view.replaceChildren(...(lastText ? rows.map((l) => lineNode(l, filter.value.trim())) : [h('div', { class: 'll muted' }, '(no matching lines)')]));
      if (atBottom || !view.dataset.seen) { view.scrollTop = view.scrollHeight; view.dataset.seen = '1'; }
      status.textContent = `${lastText ? rows.length : 0} line${rows.length === 1 ? '' : 's'} · updated ${new Date().toLocaleTimeString()}${follow.checked ? ' · following' : ''}`;
    } catch (e) { view.replaceChildren(h('div', { class: 'll err' }, e.message)); status.textContent = ''; }
  }
  (async () => {
    try {
      const s = await api('/api/logs/sources');
      fileSel.replaceChildren(...s.files.map((f) => h('option', { value: f.path }, `${f.path} (${fmt.bytes(f.size)})`)));
      journalOk = !!s.journal;
      if (!journalOk) source = 'file';
      // coming from the Services page ("Open in Logs"): that service, in the journal
      try { const pre = sessionStorage.getItem('logs.unit'); if (pre) { sessionStorage.removeItem('logs.unit'); unit.value = pre; source = 'journal'; if (!journalOk) { source = 'file'; } } } catch { /* ignore */ }
      sourceSeg.redraw();
      sync(); load();
    } catch (e) { fail(e); }
  })();
  poll(() => (follow.checked ? load() : null), 3000);
  const copy = h('button', { cmd: 'panel: copies the text shown below', onclick: async () => { try { await navigator.clipboard.writeText(lastText); toast('Copied'); } catch { toast('Select the text and press Ctrl+C', true); } } }, 'Copy');
  const refresh = h('button', { cmd: 'journalctl -u <service> -n <lines> --no-pager [-p <level>]\ntail -c 2097152 <log file>   # whichever source is selected', onclick: () => load() }, 'Refresh');
  const download = h('button', { cmd: 'panel: saves the text shown below as a .txt file on this computer', onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob([lastText], { type: 'text/plain' })), download: `log-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt` }); document.body.append(a); a.click(); a.remove(); } }, 'Download');
  view.classList.toggle('nowrap', !wrap.checked);
  return h('div', {}, pageHeader('Logs', `Journal and log files on ${(currentServer() || {}).name || 'this server'}`, copy, download, refresh),
    h('div', { class: 'toolbar' }, sourceSeg, fileSel, unit, levelSeg, sinceSel),
    h('div', { class: 'toolbar', style: { marginBottom: '0' } }, filter, lines, h('label', { class: 'row', for: 'log-wrap', style: { gap: '6px' } }, wrap, 'Wrap'), h('label', { class: 'row', for: 'log-follow', style: { gap: '6px' } }, follow, 'Follow')),
    status, view);
}

// ---------------------------------------------------------------- cron
const DAYS_FOR_FORM = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function pageCron() {
  const sv = currentServer() || {};
  const who = sv.kind === 'ssh' ? sv.username : 'the user running the panel';
  let entries = []; let mode = 'jobs'; let available = true; let hint = ''; let serverNow = null; let nowAt = 0; let daemon = null;
  const wallNow = () => (serverNow ? new Date(Date.parse(serverNow.wall + 'Z') + (Date.now() - nowAt)) : null); // the server's clock, kept ticking
  const strip = h('div', {});
  const subtitle = h('span', {});
  const body = h('div', {});
  const modeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'View' });
  const addBtn = h('button', { class: 'primary', cmd: 'crontab -   # the whole crontab is rewritten with your change; lines you did not touch stay exactly as they were', onclick: () => jobDialog(null) }, 'Add job');

  async function persist(next, okMsg) {
    try { await api('/api/cron', { method: 'PUT', body: { content: formatCrontab(next) } }); entries = next; toast(okMsg); draw(); } catch (e) { fail(e); await load(); }
  }
  const jobs = () => entries.filter((e) => e.kind === 'job');

  function jobDialog(job) {
    const init = job ? inferPreset(job.schedule) : { preset: 'daily', time: '03:00' };
    const name = h('input', { value: job ? job.note : '', placeholder: 'Optional, e.g. Nightly database dump', maxlength: 80 });
    const preset = h('select', {}, [['every5', 'Every 5 minutes'], ['every15', 'Every 15 minutes'], ['hourly', 'Every hour'], ['daily', 'Every day'], ['weekdays', 'Weekdays (Monday to Friday)'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['minute', 'Every minute'], ['reboot', 'When the server starts'], ['custom', 'Custom (cron expression)']].map(([v, l]) => h('option', { value: v, selected: v === init.preset }, l)));
    const time = h('input', { type: 'time', value: init.time || '03:00', style: { width: '130px' } });
    const minute = h('input', { type: 'number', min: 0, max: 59, value: init.minute ?? 0, style: { width: '90px' } });
    const wday = h('select', {}, DAYS_FOR_FORM.map((d, i) => h('option', { value: i, selected: i === (init.weekday ?? 1) }, d)));
    const mday = h('input', { type: 'number', min: 1, max: 28, value: init.monthday ?? 1, style: { width: '90px' } });
    const custom = h('input', { class: 'mono', value: init.custom || '', placeholder: '0 3 * * 1', style: { width: '100%' } });
    const command = h('input', { class: 'mono', value: job ? unescapeCommand(job.command) : '', placeholder: '/usr/local/bin/backup.sh', style: { width: '100%' }, autocomplete: 'off', spellcheck: 'false' });
    const err = h('div', { class: 'alert crit hidden', role: 'alert' });
    const preview = h('div', { class: 'muted', style: { fontSize: '12.5px' } });
    const row = (label, el) => h('div', { class: 'field', style: { margin: '0' } }, h('label', {}, label), el);
    const when = h('div', { class: 'row', style: { gap: '12px', alignItems: 'flex-end' } });
    const schedule = () => buildSchedule({ preset: preset.value, minute: minute.value, time: time.value, weekday: wday.value, monthday: mday.value, custom: custom.value });
    function sync() {
      const p = preset.value;
      const parts = [];
      if (p === 'hourly') parts.push(row('At minute', minute));
      if (['daily', 'weekdays', 'weekly', 'monthly'].includes(p)) parts.push(row('At', time));
      if (p === 'weekly') parts.unshift(row('On', wday));
      if (p === 'monthly') parts.unshift(row('On day', mday));
      when.replaceChildren(...parts);
      custom.parentElement && (custom.parentElement.style.display = p === 'custom' ? '' : 'none');
      const s = schedule();
      preview.replaceChildren(describeCron(s), ' → ', h('code', {}, `${s} ${escapeCommand(command.value.trim()) || '<command>'}`));
      const c = command.value.trim();
      if (c && !/>|\|\s*(logger|tee)\b|\blogger\b/.test(c)) {
        const slug = (name.value.trim() || c.split(/\s+/)[0].split('/').pop() || 'job').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'job';
        preview.append(h('div', { style: { marginTop: '6px' } }, 'Nothing saves this job’s output, so errors vanish (cron tries to e-mail them to a mailbox nobody reads). ', h('button', { type: 'button', class: 'sm', onclick: () => { command.value = `${c} >> "$HOME/cron-${slug}.log" 2>&1`; sync(); } }, 'Write output to a log file')));
      }
    }
    [preset, time, minute, wday, mday, custom, command].forEach((el) => { el.addEventListener('input', sync); el.addEventListener('change', sync); });
    const customRow = h('div', { class: 'field', style: { margin: '0' } }, h('label', {}, 'Cron expression'), custom, h('div', { class: 'muted', style: { fontSize: '12px' } }, 'minute hour day-of-month month day-of-week, for example 0 3 * * 1 = Mondays at 03:00'));
    const content = h('div', { style: { display: 'grid', gap: '12px' } }, err, row('Name', name), row('When', preset), when, customRow, row('Command', command), preview);
    sync();
    modal(job && !job._copy ? 'Edit job' : 'Add job', content, { wide: true, actions: [
      { label: 'Cancel', onclick: (c) => c() },
      { label: job && !job._copy ? 'Save' : 'Add job', cls: 'primary', cmd: 'crontab -   # rewritten with this job; everything else is kept as it was', onclick: async (close) => {
        err.classList.add('hidden');
        const sched = schedule(); const cmd = command.value.trim();
        const problem = !cmd ? 'Enter the command to run.' : /[\r\n]/.test(cmd) ? 'The command must be a single line (put several steps in a script).' : checkSchedule(sched);
        if (problem) { err.textContent = problem; err.classList.remove('hidden'); return; }
        const next = entries.slice();
        const fields = { schedule: sched, command: escapeCommand(cmd), note: name.value.trim().replace(/[\r\n]/g, ' ') };
        if (job && !job._copy) Object.assign(next[next.indexOf(job)], fields);
        else next.push({ kind: 'job', enabled: true, ...fields });
        close(); await persist(next, job && !job._copy ? 'Job saved' : 'Job added');
      } },
    ] });
  }

  function draw() {
    modeSeg.replaceChildren(...[['jobs', `Jobs (${jobs().length})`], ['text', 'Text']].map(([v, l]) => h('button', { class: mode === v ? 'active' : '', 'aria-pressed': String(mode === v), onclick: () => { mode = v; draw(); } }, l)));
    addBtn.style.display = available && mode === 'jobs' ? '' : 'none';
    if (!available) { body.replaceChildren(h('div', { class: 'strip warn' }, h('span', { class: 'grow' }, hint || 'crontab is not installed on this host.'))); return; }
    if (mode === 'text') return drawText();
    const list = jobs();
    const others = entries.filter((e) => e.kind === 'env' || e.kind === 'other');
    body.replaceChildren(
      list.length ? h('div', { class: 'card' }, dataTable({
        columns: [
          { key: 'on', label: 'On', render: (j) => h('input', { type: 'checkbox', class: 'switch', checked: j.enabled, 'aria-label': `${j.enabled ? 'Switch off' : 'Switch on'} ${j.note || j.command}`, title: j.enabled ? 'Running on schedule: click to switch off (the line is kept, commented out)' : 'Switched off: click to switch on',
            onchange: (e) => { const next = entries.slice(); next[next.indexOf(j)].enabled = e.target.checked; persist(next, e.target.checked ? 'Job switched on' : 'Job switched off'); } }) },
          { key: 'command', label: 'Job', phone: 'title', render: (j) => h('div', { class: 'proc' }, j.note ? h('b', {}, j.note) : null, h('span', { class: 'clamp mono' + (j.note ? '' : ' plain'), title: unescapeCommand(j.command) }, unescapeCommand(j.command))) },
          { key: 'schedule', label: 'When', render: (j) => h('div', {}, h('div', {}, describeCron(j.schedule)), h('div', { class: 'muted mono', style: { fontSize: '11.5px' } }, j.schedule)) },
          { key: 'next', label: 'Next run', sortable: false, phone: 'hide', render: (j) => {
            if (!j.enabled) return h('span', { class: 'muted' }, 'switched off');
            if (/^@reboot$/i.test(j.schedule.trim())) return h('span', { class: 'muted' }, 'at boot');
            const n = wallNow(); const nx = n ? nextRun(j.schedule, n) : null;
            return nx ? h('span', { title: `${nx.toUTCString().replace(/ GMT$/, '').replace(/:00$/, '')} (server time${serverNow.zone ? ', ' + serverNow.zone : ''})` }, describeNext(nx, n)) : h('span', { class: 'muted' }, '–');
          } },
        ],
        rows: list, empty: '',
        rowActions: (j) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
          h('button', { class: 'sm', cmd: 'panel: opens the job to change it', onclick: () => jobDialog(j) }, 'Edit'),
          actionMenu([
            state.features.exec && state.user.role === 'admin' ? { label: 'Run now…', cmd: unescapeCommand(j.command), onclick: () => runNow(j) } : null,
            { label: 'Duplicate', cmd: 'panel: opens a copy of this job to change before it is added', onclick: () => jobDialog({ ...j, _copy: true, note: j.note ? `${j.note} (copy)` : '' }) },
            { label: 'Delete job…', cls: 'danger', cmd: 'crontab -   # rewritten without this line', onclick: async () => {
            if (!(await confirmDialog('Delete this job?', `${j.note ? j.note + ': ' : ''}${unescapeCommand(j.command)}`, 'Delete'))) return;
            const next = entries.slice(); next.splice(next.indexOf(j), 1); persist(next, 'Job deleted');
          } }])),
      })) : h('div', { class: 'card empty' }, 'No scheduled jobs yet. Use “Add job” to run a command on a schedule.'),
      others.length ? h('details', { class: 'sec', style: { marginTop: '14px' } }, h('summary', {}, `Settings and other lines kept as they are (${others.length})`), h('pre', { class: 'out', style: { margin: '6px 0 0' } }, others.map((o) => o.raw).join('\n'))) : null,
      h('p', { class: 'muted', style: { fontSize: '12.5px', marginTop: '14px' } }, `These jobs run as ${who}. Every change rewrites the crontab; comments, MAILTO= and other lines you did not touch stay exactly as they were. Percent signs in a command are escaped for you.`));
  }

  /** Run the job's command once, right now, as the same user cron would use. Cron's own environment is smaller (PATH=/usr/bin:/bin), so a job that works here can still fail in cron. */
  async function runNow(j) {
    const cmd = unescapeCommand(j.command);
    if (!(await confirmDialog('Run this job now?', `${cmd}\n\nIt runs once, immediately, as ${who}, and this does not change its schedule.`, 'Run now', false))) return;
    const out = h('pre', { class: 'out', style: { maxHeight: '55vh', overflow: 'auto' } }, 'Running…');
    modal(j.note || 'Run now', h('div', {}, h('div', { class: 'mono muted', style: { marginBottom: '6px', overflowWrap: 'anywhere' } }, `$ ${cmd}`), out), { wide: true, actions: [{ label: 'Close', onclick: (c) => c() }] });
    try {
      const r = await api('/api/exec', { method: 'POST', body: { command: cmd, timeoutMs: 120000 } });
      out.textContent = `${r.output || '(no output)'}\n\n— exit ${r.code ?? r.signal ?? '?'} · ${r.ms} ms${r.timedOut ? ' · TIMED OUT after 2 minutes' : ''}`;
    } catch (e) { out.textContent = e.message; }
  }
  async function recentRuns() {
    try {
      let unit = 'crond'; let r = await api('/api/logs/journal?lines=150&unit=crond');
      if (!r.output || !r.output.trim()) { const r2 = await api('/api/logs/journal?lines=150&unit=cron').catch(() => null); if (r2 && r2.output && r2.output.trim()) { r = r2; unit = 'cron'; } }
      modal('Recent cron activity', h('div', {}, h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '6px' } }, 'Each line is a job cron started (CMD) or a problem it hit. A job’s own output is not here unless the job writes it to a file.'), h('pre', { class: 'out', style: { maxHeight: '60vh', overflow: 'auto' } }, r.output || '(nothing logged yet)')),
        { wide: true, actions: [{ label: 'Open in Logs', onclick: (c) => { c(); try { sessionStorage.setItem('logs.unit', unit); } catch { /* ignore */ } location.hash = '#/logs'; } }, { label: 'Close', onclick: (c) => c() }] });
    } catch (e) { fail(e); }
  }
  async function checkDaemon() {
    try {
      const r = await api('/api/services');
      daemon = r.available ? (r.list || []).find((u) => /^(crond|cron)\.service$/.test(u.unit)) || null : null;
    } catch { daemon = null; }
    if (daemon && daemon.active !== 'active') {
      strip.replaceChildren(h('div', { class: 'strip warn' }, h('span', { class: 'grow' }, `The cron service (${daemon.unit}) is ${daemon.active}: no job will run until it is started.`),
        state.user.role === 'admin' ? h('button', { class: 'sm primary', cmd: `systemctl enable --now ${daemon.unit}`, onclick: async () => { try { await api('/api/services/action', { method: 'POST', body: { unit: daemon.unit, action: 'start' } }); await api('/api/services/action', { method: 'POST', body: { unit: daemon.unit, action: 'enable' } }).catch(() => {}); toast('Cron service started'); checkDaemon(); } catch (e) { fail(e); } } }, 'Start it') : null));
    } else strip.replaceChildren();
  }

  function drawText() {
    const ta = h('textarea', { class: 'editor', spellcheck: false, style: { minHeight: '40vh', width: '100%' } });
    ta.value = formatCrontab(entries);
    const save = h('button', { class: 'primary', cmd: 'crontab -   # replaces the crontab with the text in the editor' }, 'Save crontab');
    save.onclick = act(save, async () => { await api('/api/cron', { method: 'PUT', body: { content: ta.value } }); entries = parseCrontab(ta.value); toast('Crontab saved'); draw(); });
    body.replaceChildren(h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px' } }, 'The crontab as text. Format: minute hour day-of-month month day-of-week command'), ta,
      h('div', { class: 'row', style: { marginTop: '10px' } }, save), h('div', { class: 'muted', style: { marginTop: '10px', fontSize: '12px' } }, 'Examples: ', h('code', {}, '*/5 * * * * /usr/local/bin/task.sh'), ' · ', h('code', {}, '0 3 * * 1 /usr/bin/backup'), ' · ', h('code', {}, '@reboot /opt/start.sh')));
  }

  async function load() {
    try {
      const r = await api('/api/cron');
      available = !!r.available; hint = r.hint || '';
      serverNow = r.now || null; nowAt = Date.now();
      subtitle.textContent = serverNow ? ` · server time ${serverNow.wall.slice(11, 16)}${serverNow.zone ? ' ' + serverNow.zone : ''}` : '';
      entries = parseCrontab(r.content || '');
      draw(); if (available) checkDaemon();
    } catch (e) { fail(e); }
  }
  load();
  poll(() => { if (serverNow && mode === 'jobs' && available) draw(); }, 30000); // keeps "in 5 min" honest
  const sub = h('span', {}, `Scheduled commands on ${sv.name || 'this server'}`, subtitle);
  return h('div', {}, pageHeader('Cron jobs', sub, h('button', { cmd: 'journalctl -u crond -n 150', onclick: recentRuns }, 'Recent activity'), addBtn), strip, h('div', { class: 'toolbar' }, modeSeg), body);
}

// ---------------------------------------------------------------- terminal
/** Terminal sessions are kept per server while the page is open, so leaving the page and coming back does not lose the output or the folder. */
const termSessions = {};
const TERM_QUICK = [['Disk', 'df -h'], ['Memory', 'free -h'], ['Load', 'uptime'], ['Listening ports', 'ss -tlnp'], ['Top memory', 'ps aux --sort=-%mem | head -n 12'], ['Docker', 'docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"']];
const TERM_DANGER = /(\brm\s+-[a-zA-Z]*[rRf][a-zA-Z]*(\s+-\S+)*(\s+\S+)*?\s+(\/\*?|~\/?\*?|\*|\$HOME\/?)(\s|$)|\bmkfs(\.\w+)?\b|\bdd\b[^|;]*\bof=\/dev\/|:\s*\(\s*\)\s*\{|(^|[;&|]\s*|\bsudo\s+)(shutdown|reboot|poweroff|halt)\b|\bsystemctl\s+(reboot|poweroff|halt)\b|>\s*\/dev\/(sd|nvme|xvd)|\bchmod\s+-R\s+7?77\s+\/(\s|$)|\bchown\s+-R\b[^|;]*\s\/(\s|$))/;
function pageTerminal() {
  const sv = currentServer() || {};
  const sess = termSessions[sv.id || 'local'] || (termSessions[sv.id || 'local'] = { blocks: [], cwd: '' });
  const execOn = !!state.features.exec;
  const out = h('div', { class: 'terminal-out tsession', style: { minHeight: '40vh' }, tabindex: 0, role: 'log', 'aria-label': 'Command output' });
  const prompt = h('span', { class: 'mono muted', style: { whiteSpace: 'nowrap', maxWidth: '45vw', overflow: 'hidden', textOverflow: 'ellipsis' } }, '$');
  const input = h('input', { class: 'mono', style: { flex: '1 1 240px', minWidth: '0' }, placeholder: execOn ? 'Run a command…  (↑ ↓ for history)' : 'Command execution is disabled on this server', disabled: !execOn, autocomplete: 'off', spellcheck: false, 'aria-label': 'Command' });
  const timeout = h('select', { 'aria-label': 'Time limit', title: 'The command is stopped after this long' }, [[30, '30 s'], [60, '1 min'], [120, '2 min']].map(([v, l]) => h('option', { value: v }, l)));
  try { const pre = sessionStorage.getItem('cheat.prefill'); if (pre) { input.value = pre; sessionStorage.removeItem('cheat.prefill'); } } catch { /* ignore */ }
  let history = []; try { history = JSON.parse(sessionStorageGet('panel-hist') || '[]'); } catch { history = []; }
  let hi = history.length;
  const showCwd = () => { prompt.textContent = sess.cwd ? `${sess.cwd.length > 34 ? '…' + sess.cwd.slice(-33) : sess.cwd} $` : '$'; prompt.title = sess.cwd || 'Each command starts where the last one ended (cd works)'; };

  const LIMIT = 60;
  function blockNode(bk) {
    const lines = bk.output ? bk.output.replace(/\n$/, '').split('\n') : [];
    const body = h('pre', { class: 'tout' });
    const full = lines.join('\n');
    const showAll = () => { body.textContent = full; more.classList.add('hidden'); };
    const more = h('button', { class: 'sm hidden', onclick: showAll }, `Show all ${lines.length} lines`);
    if (lines.length > LIMIT + 20) { body.textContent = lines.slice(0, LIMIT).join('\n'); more.classList.remove('hidden'); more.textContent = `Show all ${lines.length} lines (${lines.length - LIMIT} hidden)`; } else body.textContent = full;
    if (!lines.length && !bk.pending) body.classList.add('hidden');
    const meta = bk.pending ? h('span', { class: 'muted' }, 'running…')
      : bk.error ? h('span', { class: 'badge bad' }, 'could not run')
        : h('span', {}, h('span', { class: 'badge ' + (bk.timedOut ? 'warn' : bk.code === 0 ? 'ok' : 'bad') }, bk.timedOut ? 'timed out' : `exit ${bk.code ?? bk.signal ?? '?'}`), h('span', { class: 'muted' }, ` ${bk.ms} ms${bk.truncated ? ' · output truncated' : ''}`));
    const copyBtn = h('button', { class: 'sm', title: 'Copy the output', 'aria-label': 'Copy the output', onclick: async () => { try { await navigator.clipboard.writeText(full); toast('Copied'); } catch { toast('Select the text and press Ctrl+C', true); } } }, 'Copy');
    const again = h('button', { class: 'sm', title: 'Put this command back in the input', onclick: () => { input.value = bk.cmd; input.focus(); } }, 'Again');
    return h('div', { class: 'tblock' + (bk.error ? ' err' : '') },
      h('div', { class: 'thead' }, h('span', { class: 'tcmd mono' }, h('span', { class: 'muted' }, `${bk.cwd ? bk.cwd + ' ' : ''}$ `), bk.cmd), h('span', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, bk.pending ? null : [copyBtn, again])),
      body, more, h('div', { class: 'tmeta' }, meta));
  }
  const redraw = () => { out.replaceChildren(...(sess.blocks.length ? sess.blocks.map(blockNode) : [h('div', { class: 'meta muted', style: { padding: '6px 2px' } }, 'Each command runs in its own bash (no TTY: no vim or top), but `cd` is remembered. Every command is recorded in the audit log.')])); out.scrollTop = out.scrollHeight; };

  async function runIt(text) {
    const cmd = String(text !== undefined ? text : input.value).trim();
    if (!cmd || !execOn) return;
    if (cmd === 'clear') { sess.blocks = []; input.value = ''; redraw(); return; }
    if (TERM_DANGER.test(cmd) && !(await confirmDialog('Run this command?', `This looks destructive:\n${cmd}\n\nIt runs immediately on ${sv.name || 'this server'} and cannot be undone.`, 'Run it'))) return;
    history = [...history.filter((x) => x !== cmd), cmd].slice(-100); hi = history.length; sessionStoragePut('panel-hist', JSON.stringify(history));
    input.value = ''; input.disabled = true;
    const bk = { cmd, cwd: sess.cwd, output: '', pending: true };
    sess.blocks.push(bk); if (sess.blocks.length > 60) sess.blocks.shift(); redraw();
    try {
      const r = await api('/api/exec', { method: 'POST', body: { command: cmd, cwd: sess.cwd || undefined, timeoutMs: Number(timeout.value) * 1000 } });
      Object.assign(bk, { pending: false, output: r.output || '', code: r.code, signal: r.signal, ms: r.ms, timedOut: !!r.timedOut, truncated: !!r.truncated });
      if (r.cwd) sess.cwd = r.cwd;
    } catch (e) { Object.assign(bk, { pending: false, error: true, output: e.message }); }
    showCwd(); redraw(); input.disabled = false; input.focus();
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runIt();
    else if (e.key === 'ArrowUp' && history.length) { hi = Math.max(0, hi - 1); input.value = history[hi]; e.preventDefault(); }
    else if (e.key === 'ArrowDown') { hi = Math.min(history.length, hi + 1); input.value = history[hi] || ''; e.preventDefault(); }
  });
  const histSel = h('select', { 'aria-label': 'History', onchange: () => { if (histSel.value) { input.value = history[Number(histSel.value) - 1]; input.focus(); } histSel.value = ''; } }, h('option', { value: '' }, 'History…'), ...[...history].reverse().slice(0, 30).map((c, i) => h('option', { value: history.length - i }, c.length > 60 ? c.slice(0, 58) + '…' : c)));
  const quick = h('div', { class: 'pills', style: { margin: '0 0 10px' }, role: 'group', 'aria-label': 'Quick commands' }, TERM_QUICK.map(([label, c]) => h('button', { class: 'pill', title: c, disabled: !execOn, cmd: c, onclick: () => runIt(c) }, label)));
  const copyAll = h('button', { cmd: 'panel: copies everything shown below', onclick: async () => { const t = sess.blocks.map((b) => `${b.cwd ? b.cwd + ' ' : ''}$ ${b.cmd}\n${b.output || ''}`).join('\n'); try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Select the text and press Ctrl+C', true); } } }, 'Copy all');
  showCwd(); redraw();
  return h('div', {}, pageHeader('Terminal', `Command runner on ${sv.name || 'this server'}`, copyAll, h('button', { cmd: 'panel: clears the output below', onclick: () => { sess.blocks = []; redraw(); } }, 'Clear')),
    execOn ? null : h('div', { class: 'alert warn', style: { marginBottom: '10px' } }, 'Command execution is turned off on this panel (PANEL_ENABLE_EXEC=false), so commands cannot be run here.'),
    quick, out,
    h('div', { class: 'row termbar', style: { marginTop: '10px', flexWrap: 'wrap' } }, prompt, input, h('button', { class: 'primary', disabled: !execOn, cmd: 'bash -c "<what you typed>"   # exactly your text, in the folder the last command ended in', onclick: () => runIt() }, 'Run'), timeout, histSel));
}

// ---------------------------------------------------------------- servers (SSH targets)
function statusBadge(sv) {
  const map = { connected: ['ok', 'connected'], idle: ['', 'idle'], error: ['bad', 'error'], local: ['ok', 'local'] };
  const [cls, label] = map[sv.status] || ['', sv.status];
  return h('span', { class: 'badge ' + cls, title: sv.lastError || '' }, label);
}

function readFileText(file) {
  return new Promise((resolve, reject) => {
    if (file.size > 64 * 1024) return reject(new Error('That file is too large to be a key (max 64 KB)'));
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('Could not read the file'));
    fr.readAsText(file);
  });
}

/** Key picker: choose a .pem/.ppk file or paste its text. Exposes get(). */
function keyField(initialHint) {
  let text = '';
  const status = h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } }, initialHint || 'Accepted: AWS .pem, OpenSSH private key, PuTTY .ppk (v2 or v3, with or without passphrase).');
  const area = h('textarea', { rows: 4, spellcheck: false, placeholder: '…or paste the private key here (-----BEGIN … PRIVATE KEY----- / PuTTY-User-Key-File-…)', oninput: () => { text = area.value; } });
  area.style.fontSize = '11px';
  const file = h('input', {
    type: 'file', accept: '.pem,.ppk,.key,*/*',
    onchange: async () => {
      if (!file.files[0]) return;
      try { text = await readFileText(file.files[0]); area.value = text; status.textContent = `Loaded ${file.files[0].name}`; } catch (e) { fail(e); }
    },
  });
  const pass = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Only if the key is passphrase-protected' });
  return {
    el: h('div', {}, h('div', { class: 'field' }, h('label', {}, 'Private key file'), file, area, status),
      h('div', { class: 'field' }, h('label', {}, 'Key passphrase (optional)'), pass)),
    get: () => ({ privateKey: text, passphrase: pass.value || undefined }),
  };
}

function hostKeyConfirm(fp, onChange) {
  const ok = h('input', { type: 'checkbox', onchange: () => onChange(ok.checked) });
  return h('div', { class: 'notice', style: { marginBottom: '12px' } },
    h('div', { style: { marginBottom: '6px' } }, 'The server presented this host key. Confirm it is really your server before trusting it — a mismatch would mean someone is intercepting the connection:'),
    h('div', { class: 'fp mono' }, fp),
    h('div', { class: 'muted', style: { fontSize: '12px', margin: '8px 0' } }, 'On the server (via SSM or the EC2 console) run: ', h('code', {}, 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub'), ' — or compare with the “SSH HOST KEY FINGERPRINTS” in the instance’s system log.'),
    h('label', { class: 'row' }, ok, 'I have verified this fingerprint'));
}

// ---------------------------------------------------------------- browser-only servers
/** Servers kept only in this browser (encrypted with a passphrase). The panel holds them in memory while they are unlocked. */
const lockedServerCount = () => Math.max(0, BrowserVault.count() - state.servers.filter((x) => x.private).length);
const vaultPending = () => !isStateless() && BrowserVault.exists() && (lockedServerCount() > 0 || (!BrowserVault.unlocked() && BrowserVault.secretCount() > 0));
const lockedSummary = () => [lockedServerCount() ? `${lockedServerCount()} server${lockedServerCount() === 1 ? '' : 's'}` : '', BrowserVault.secretCount() ? `${BrowserVault.secretCount()} saved secret${BrowserVault.secretCount() === 1 ? '' : 's'} (tokens, passwords)` : ''].filter(Boolean).join(' and ');

/**
 * "Keep this secret only in this browser" option for forms that take a token or password.
 * wrap(value) returns a reference the panel can store instead of the value (the value stays in the encrypted
 * browser vault and is held by the panel in memory while unlocked); discard() undoes it if saving then fails.
 */
function secretOption(what = 'this secret') {
  const ok = BrowserVault.storageOk() && !isStateless(); // in stateless mode everything is already kept in the browser
  const cb = h('input', { type: 'checkbox', checked: ok });
  let made = null;
  return {
    el: ok ? h('label', { class: 'row', style: { gap: '6px', alignItems: 'center', margin: '4px 0 10px', fontSize: '13px' } }, cb, `Keep ${what} only in this browser (encrypted with your passphrase; the panel holds it in memory while unlocked)`) : null,
    checked: () => ok && cb.checked,
    async wrap(value) {
      if (!value || !ok || !cb.checked) return value;
      if (!await ensureVault()) throw new Error('Unlock or create the browser vault to keep this only in the browser, or untick the option.');
      const id = 'bv:' + crypto.randomUUID();
      await api('/api/secrets', { method: 'POST', body: { id, value } });
      try { await BrowserVault.putSecret(id, value); } catch (e) { await api('/api/secrets?id=' + encodeURIComponent(id), { method: 'DELETE' }).catch(() => {}); throw e; }
      made = id; return id;
    },
    async discard() {
      if (!made) return;
      const id = made; made = null;
      await api('/api/secrets?id=' + encodeURIComponent(id), { method: 'DELETE' }).catch(() => {});
      await BrowserVault.removeSecrets([id]).catch(() => {});
    },
  };
}


function passphraseDialog({ create, title }) {
  return new Promise((resolve) => {
    let done = false;
    const pw = h('input', { type: 'password', autocomplete: create ? 'new-password' : 'current-password', placeholder: create ? 'At least 8 characters' : 'Your vault passphrase' });
    const pw2 = create ? h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Type it again' }) : null;
    const err = h('div', { class: 'alert crit hidden', role: 'alert' });
    const go = h('button', { class: 'primary' }, create ? 'Create vault' : 'Unlock');
    const finish = (v, close) => { done = true; close(); resolve(v); };
    const field = (l, el) => h('div', { class: 'field' }, h('label', {}, l), el);
    const close = modal(title, h('div', {}, err,
      h('p', { class: 'muted' }, create && isStateless()
        ? 'Everything this panel knows (servers, SSH keys, apps, domains, tokens, backup jobs) is saved only in this browser, encrypted with this passphrase. The panel keeps it in memory while you are signed in and writes nothing to disk. Other browsers and devices start empty, and clearing this browser’s site data deletes it. If you forget the passphrase it cannot be recovered; you would set everything up again.'
        : create ? 'Servers kept only in this browser are saved here, encrypted with this passphrase. The panel never stores them and only holds them in memory while you are signed in. Other browsers and devices will not see them, and clearing this browser’s site data deletes them. If you forget the passphrase they cannot be recovered; you would add them again.'
        : 'Enter the passphrase for the servers kept in this browser. It is used here to decrypt them and is never sent to the panel or stored.'),
      field(create ? 'Choose a passphrase' : 'Passphrase', pw), pw2 ? field('Confirm passphrase', pw2) : null,
      h('div', { class: 'actions' }, h('button', { onclick: () => finish(false, close) }, 'Cancel'), go)));
    const submit = act(go, async () => {
      err.classList.add('hidden');
      try {
        if (create) { if (pw.value !== pw2.value) throw new Error('The two passphrases are different'); await BrowserVault.create(pw.value); }
        else await BrowserVault.unlock(pw.value);
        finish(true, close);
      } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
    });
    go.onclick = submit;
    for (const el of [pw, pw2]) if (el) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    const obs = new MutationObserver(() => { if (!document.querySelector('.modal-bg') && !done) { done = true; resolve(false); obs.disconnect(); } });
    obs.observe(document.body, { childList: true });
  });
}

/** Re-register every vault server the panel does not hold (after a restart, sign-in or lock). Returns the failures. */
async function restorePrivateServers() {
  const have = new Set(state.servers.filter((x) => x.private).map((x) => x.id));
  const failed = [];
  const sec = BrowserVault.secrets(); const ids = Object.keys(sec);
  if (ids.length) {
    try {
      await api('/api/secrets', { method: 'POST', body: { items: ids.map((id) => ({ id, value: sec[id] })) } });
      const r = await api('/api/secrets/referenced', { method: 'POST', body: { ids } });
      const gone = ids.filter((id) => !r.referenced.includes(id)); // the panel no longer uses these: drop them from the vault
      if (gone.length) await BrowserVault.removeSecrets(gone);
    } catch (e) { failed.push(`secrets: ${e.message}`); }
  }
  for (const v of BrowserVault.list()) {
    if (have.has(v.id)) continue;
    try { await api('/api/servers/private', { method: 'POST', body: v }); } catch (e) { failed.push(`${v.name}: ${e.message}`); }
  }
  await loadServers();
  return failed;
}

/** Make the vault usable: create it on first use, unlock it otherwise, and hand the servers to the panel. */
async function ensureVault() {
  if (BrowserVault.unlocked()) return true;
  if (!BrowserVault.storageOk()) { toast('Keeping servers in the browser needs local storage and a secure page (HTTPS or localhost).', true); return false; }
  const ok = await passphraseDialog(BrowserVault.exists() ? { create: false, title: 'Unlock browser servers' } : { create: true, title: 'Keep servers in this browser' });
  if (!ok) return false;
  const failed = await restorePrivateServers();
  if (failed.length) toast(`Could not reconnect: ${failed.join(' · ')}`, true);
  return true;
}

async function unlockBrowserServers() {
  if (!await ensureVault()) return;
  toast(`Browser vault unlocked (${BrowserVault.list().length} server${BrowserVault.list().length === 1 ? '' : 's'}, ${Object.keys(BrowserVault.secrets()).length} secret${Object.keys(BrowserVault.secrets()).length === 1 ? '' : 's'})`);
  render();
}
async function lockBrowserServers() {
  try { await api('/api/servers/private/lock', { method: 'POST' }); } catch { /* the panel drops them on sign-out anyway */ }
  BrowserVault.lock();
  await loadServers();
  toast('Browser-only servers locked');
  render();
}
function forgetBrowserServers() {
  return confirmDialog('Forget all browser-only servers?', 'This deletes the encrypted servers, SSH keys and saved secrets (API tokens, passwords) in this browser. Things on the panel that depend on them stop working until you enter them again. The panel is told to drop them too. The servers themselves are not touched.', 'Forget all').then(async (yes) => {
    if (!yes) return;
    try { await api('/api/servers/private/lock', { method: 'POST' }); } catch { /* ignore */ }
    BrowserVault.forget(); await loadServers(); toast('Browser-only servers forgotten'); render();
  });
}
function changeVaultPassphrase() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' }), n1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters' }), n2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  const go = h('button', { class: 'primary' }, 'Change passphrase');
  const field = (l, el) => h('div', { class: 'field' }, h('label', {}, l), el);
  const close = modal('Change vault passphrase', h('div', {}, err, field('Current passphrase', cur), field('New passphrase', n1), field('Confirm new passphrase', n2), h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)));
  go.onclick = act(go, async () => {
    err.classList.add('hidden');
    try { if (n1.value !== n2.value) throw new Error('The two new passphrases are different'); await BrowserVault.changePassphrase(cur.value, n1.value); close(); toast('Passphrase changed'); } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
}
/** Banner shown when servers kept in this browser exist but are not unlocked yet. */
function vaultBanner() {
  if (!state.user || state.user.role !== 'admin' || !vaultPending() || BrowserVault.unlocked()) return null;
  return h('div', { class: 'alert', role: 'status', style: { display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' } },
    h('span', { class: 'grow' }, `${lockedSummary()} kept in this browser and locked.`),
    h('button', { class: 'sm primary', onclick: unlockBrowserServers }, 'Unlock'));
}

function addServerDialog() {
  const f = {
    name: h('input', { placeholder: 'e.g. production-web' }),
    host: h('input', { placeholder: 'ec2-203-0-113-10.compute-1.amazonaws.com or 203.0.113.10' }),
    port: h('input', { type: 'number', value: 22, min: 1, max: 65535 }),
    username: h('input', { value: 'ec2-user', autocomplete: 'off' }),
    fileRoot: h('input', { value: '/' }),
  };
  const key = keyField();
  const where = h('select', { 'aria-label': 'Where to keep it' },
    h('option', { value: 'browser' }, 'Only in this browser (encrypted with a passphrase)'),
    h('option', { value: 'panel' }, 'On the panel (shared with everyone who signs in)'));
  const whereHint = h('div', { class: 'muted', style: { fontSize: '12px' } });
  const syncWhere = () => { whereHint.textContent = where.value === 'browser' ? 'The details and key are saved in this browser, encrypted. The panel only keeps them in memory while unlocked. Other browsers and devices will not see this server.' : 'The details and key are stored on the panel (encrypted with its vault key), so every browser and every admin sees the server.'; };
  where.onchange = syncWhere; syncWhere();
  if (isStateless()) where.value = 'panel'; // the whole panel is already kept in this browser
  try { if (!BrowserVault.storageOk()) { where.value = 'panel'; where.querySelector('option[value=browser]').disabled = true; syncWhere(); whereHint.textContent = 'Keeping a server in the browser needs local storage and a secure page (HTTPS or localhost). This page cannot do that, so the server is saved on the panel.'; } } catch { /* ignore */ }
  const field = (label, el, hint) => h('div', { class: 'field' }, h('label', {}, label), el, hint ? h('div', { class: 'muted', style: { fontSize: '12px' } }, hint) : null);
  const body = h('div', {});
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  let fingerprint = null; let confirmed = false;

  const next = h('button', { class: 'primary', cmd: 'ssh-keyscan -p <port> <host>   # shows the host key fingerprint so you can confirm it' }, 'Next: verify host key');
  const add = h('button', { class: 'primary', disabled: true, cmd: 'ssh <user>@<host> true   # connects once with your key, then saves the server (the key is stored encrypted, in this browser or on the panel)' }, 'Connect & add server');
  const back = h('button', { class: 'hidden' }, 'Back');
  const cancel = h('button', {}, 'Cancel');
  const showErr = (m) => { err.textContent = m; err.classList.toggle('hidden', !m); };

  const step1 = h('div', {},
    h('div', { class: 'field' + (isStateless() ? ' hidden' : '') }, h('label', {}, 'Where to keep it'), where, whereHint),
    h('div', { class: 'grid', style: { gridTemplateColumns: '2fr 1fr', gap: '12px' } }, field('Server name', f.name), field('SSH port', f.port)),
    field('Address', f.host, 'Public DNS name or IP. The panel must be able to reach this on the SSH port (check the security group).'),
    field('Username', f.username, 'Amazon Linux: ec2-user'),
    key.el,
    field('File manager root', f.fileRoot, 'The Files page can browse this folder and everything below it. / = the whole server (/var/www, /srv, /mnt, /var…); a folder like /home/ec2-user limits it. Changes are made as the SSH user, so root-owned folders stay read-only.'));
  const step2 = h('div', { class: 'hidden' });
  body.append(step1, step2);

  const close = modal('Add server', h('div', {}, err, body, h('div', { class: 'actions' }, cancel, back, next, add)), { wide: false });
  cancel.onclick = close;

  next.onclick = act(next, async () => {
    showErr('');
    if (!f.name.value.trim() || !f.host.value.trim() || !key.get().privateKey.trim()) return showErr('Name, address and a private key are required.');
    const r = await api('/api/servers/probe', { method: 'POST', body: { host: f.host.value.trim(), port: Number(f.port.value) } }).catch((e) => { showErr(e.message); return null; });
    if (!r) return;
    fingerprint = r.fingerprint;
    step2.replaceChildren(hostKeyConfirm(fingerprint, (v) => { confirmed = v; add.disabled = !v; }));
    step1.classList.add('hidden'); step2.classList.remove('hidden');
    next.classList.add('hidden'); add.classList.remove('hidden'); back.classList.remove('hidden');
  });
  back.onclick = () => { step1.classList.remove('hidden'); step2.classList.add('hidden'); next.classList.remove('hidden'); add.classList.add('hidden'); back.classList.add('hidden'); showErr(''); };
  add.classList.add('hidden');
  add.onclick = act(add, async () => {
    showErr('');
    if (!confirmed) return;
    try {
      const body = {
        name: f.name.value.trim(), host: f.host.value.trim(), port: Number(f.port.value), username: f.username.value.trim(),
        fileRoot: f.fileRoot.value.trim(), hostKey: fingerprint, ...key.get(),
      };
      let r;
      if (where.value === 'browser') {
        if (!await ensureVault()) return showErr('Create or unlock the browser vault to keep this server in this browser.');
        body.id = 'b-' + crypto.randomUUID();
        r = await api('/api/servers/private', { method: 'POST', body });
        try { await BrowserVault.put({ ...body, useSudo: true }); } catch (e) { await api('/api/servers/private?id=' + encodeURIComponent(body.id), { method: 'DELETE' }).catch(() => {}); throw e; }
      } else r = await api('/api/servers', { method: 'POST', body });
      close();
      await loadServers();
      state.server = r.server.id; try { localStorage.setItem('panel-server', r.server.id); } catch { /* ignore */ }
      toast(`Connected to ${r.server.name} (${r.info.os || 'Linux'}) as ${r.info.user}`);
      if (!r.info.sudo) toast('Note: passwordless sudo is not available for this user — service control and updates may be refused.', true);
      api('/api/apps/sync', { method: 'POST' }).then((d) => { if (d.restored.length) toast(`Restored ${d.restored.length} app${d.restored.length === 1 ? '' : 's'} already deployed on this server (${d.restored.map((x) => x.name).join(', ')}).`); if (d.pending.length) toast(`${d.pending.length} more app${d.pending.length === 1 ? '' : 's'} found. Open Deploy to finish restoring ${d.pending.length === 1 ? 'it' : 'them'}.`); }).catch(() => {});
      location.hash = '#/dashboard'; render();
    } catch (e) { showErr(e.message); }
  });
}

function editServerDialog(sv) {
  if (sv.private && !BrowserVault.unlocked()) { ensureVault().then((ok) => { if (ok) editServerDialog(state.servers.find((x) => x.id === sv.id) || sv); }); return; }
  const f = {
    name: h('input', { value: sv.name }), host: h('input', { value: sv.host }), port: h('input', { type: 'number', value: sv.port }),
    username: h('input', { value: sv.username }), fileRoot: h('input', { value: sv.fileRoot }),
    useSudo: h('input', { type: 'checkbox', checked: sv.useSudo }),
  };
  const key = keyField('Leave empty to keep the current key.');
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  let newFp = null; let newFpOk = false;
  const fpBox = h('div', {});
  const reverify = h('button', { class: 'sm', cmd: 'ssh-keyscan -p <port> <host>   # reads the server host key to compare its fingerprint' }, 'Re-verify host key');
  reverify.onclick = act(reverify, async () => {
    const r = await api('/api/servers/probe', { method: 'POST', body: { host: f.host.value.trim(), port: Number(f.port.value) } });
    newFp = r.fingerprint; newFpOk = false;
    fpBox.replaceChildren(r.fingerprint === sv.hostKey ? h('div', { class: 'muted' }, 'The server still presents the pinned key — nothing to change.') : hostKeyConfirm(r.fingerprint, (v) => { newFpOk = v; }));
  });
  const field = (label, el) => h('div', { class: 'field' }, h('label', {}, label), el);
  const save = h('button', { class: 'primary' }, 'Save & verify');
  const close = modal(`Edit ${sv.name}`, h('div', {}, err,
    field('Name', f.name),
    h('div', { class: 'grid', style: { gridTemplateColumns: '2fr 1fr', gap: '12px' } }, field('Address', f.host), field('Port', f.port)),
    field('Username', f.username), field('File manager root', f.fileRoot, '/ = the whole server (/var/www, /srv, /mnt, /var…). A folder limits the Files page to it.'),
    h('label', { class: 'row', style: { marginBottom: '12px' } }, f.useSudo, 'Use passwordless sudo for privileged actions (services, updates, journal)'),
    h('div', { class: 'field' }, h('label', {}, 'Pinned host key'), h('div', { class: 'fp mono' }, sv.hostKey), reverify, fpBox),
    h('h2', { style: { margin: '14px 0 8px' } }, 'Replace SSH key'), key.el,
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), save)));
  save.onclick = act(save, async () => {
    err.classList.add('hidden');
    const body = { id: sv.id, name: f.name.value.trim(), host: f.host.value.trim(), port: Number(f.port.value), username: f.username.value.trim(), fileRoot: f.fileRoot.value.trim(), useSudo: f.useSudo.checked };
    if (newFp && newFp !== sv.hostKey) { if (!newFpOk) { err.textContent = 'Confirm the new host key fingerprint first.'; err.classList.remove('hidden'); return; } body.hostKey = newFp; }
    const k = key.get(); if (k.privateKey.trim()) Object.assign(body, k);
    try {
      if (sv.private) {
        const saved = BrowserVault.get(sv.id);
        if (!saved) throw new Error('This server is not in the vault of this browser, so it cannot be edited here.');
        const next = { ...saved, ...body, hostKey: body.hostKey || saved.hostKey };
        if (!body.privateKey) { next.privateKey = saved.privateKey; next.passphrase = saved.passphrase; }
        await api('/api/servers/private', { method: 'POST', body: next });
        await BrowserVault.put(next);
      } else await api('/api/servers', { method: 'PUT', body });
      close(); toast('Server updated'); await loadServers(); render();
    } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
}

const serverTestResults = {}; // server id -> { ok, text, at }: what the last Test said, kept until the page is reloaded
function pageServers() {
  const box = h('div', {}), strip = h('div', { class: 'strip hidden' });
  const lastTest = serverTestResults;
  const testAllBtn = h('button', { cmd: 'ssh <user>@<host> true   # for every server, one after another' }, 'Test all');
  let current = [];
  const vaultBtns = h('span', { style: { display: 'contents' } });
  async function testOne(x) {
    try { const r = await api('/api/servers/test', { method: 'POST', body: { id: x.id } }); lastTest[x.id] = { ok: !!r.sudo, text: `OK in ${r.latencyMs} ms · ${r.os || 'Linux'} · user ${r.user} · sudo ${r.sudo ? 'available' : 'NOT available'}`, at: new Date() }; return r; }
    catch (e) { lastTest[x.id] = { ok: false, text: e.message, at: new Date() }; throw e; }
  }
  testAllBtn.onclick = async () => {
    testAllBtn.disabled = true; testAllBtn.textContent = 'Testing…';
    for (const x of current) { try { await testOne(x); } catch { /* shown on the card */ } }
    testAllBtn.disabled = false; testAllBtn.textContent = 'Test all';
    load();
  };
  let view = 'all';
  const search = h('input', { class: 'grow', placeholder: 'Filter servers…', 'aria-label': 'Filter servers', oninput: () => draw() });
  const copyText = async (t, what) => { try { await navigator.clipboard.writeText(t); toast(`${what} copied`); } catch { toast(t); } };
  const goTo = (x, hash) => { selectServer(x.id); location.hash = hash; };
  async function load() {
    await loadServers();
    const rows = state.servers.filter((x) => x.kind === 'ssh'); current = rows;
    testAllBtn.style.display = rows.length > 1 ? '' : 'none';
    draw();
  }
  function draw() {
    const rows = current;
    const local = state.servers.find((x) => x.kind === 'local');
    const locked = vaultPending() ? h('div', { class: 'items', style: { marginBottom: '12px' } }, itemCard({ title: `${lockedSummary()} kept in this browser`, badge: h('span', { class: 'badge warn' }, 'locked'), sub: h('span', { class: 'muted' }, 'Encrypted in this browser. Unlock them with your passphrase to use them.'), meta: [], actions: [h('button', { class: 'sm primary', onclick: unlockBrowserServers }, 'Unlock'), h('button', { class: 'sm', onclick: forgetBrowserServers }, 'Forget…')] })) : null;
    vaultBtns.replaceChildren(...(!isStateless() && BrowserVault.unlocked() ? [h('button', { cmd: 'panel: drops the browser-only servers from the panel’s memory; they stay encrypted in this browser', onclick: lockBrowserServers }, 'Lock browser servers'), actionMenu([{ label: 'Change vault passphrase…', cmd: 'browser: re-encrypts the vault with a new passphrase', onclick: changeVaultPassphrase }, { label: 'Forget all browser servers…', cls: 'danger', cmd: 'browser: deletes the encrypted servers saved in this browser', onclick: forgetBrowserServers }], 'Vault options')] : []));
    if (!rows.length) {
      strip.className = 'strip hidden';
      box.replaceChildren(locked, local ? h('div', { class: 'items', style: { marginBottom: '12px' } }, localCard(local)) : null, h('div', { class: 'card empty' }, h('p', {}, 'No remote servers yet.'), h('p', { class: 'muted' }, 'Add a server with its address, the SSH user and a private key. The user needs sudo for installs and service control.'), h('button', { class: 'primary', onclick: addServerDialog }, 'Add your first server')));
      return;
    }
    const up = rows.filter((x) => x.status === 'connected').length, bad = rows.filter((x) => x.status === 'error').length;
    strip.className = 'strip' + (bad ? ' warn' : '');
    strip.replaceChildren(h('span', { class: 'label' }, `${rows.length} server${rows.length === 1 ? '' : 's'}`), h('span', { class: 'muted' }, `${up} connected${bad ? ` · ${bad} with errors` : ''}`));
    const views = [['all', 'All', rows.length], ['error', 'Errors', bad], ['connected', 'Connected', up]].filter(([v, , n]) => v === 'all' || n > 0);
    if (!views.some(([v]) => v === view)) view = 'all';
    const needle = search.value.trim().toLowerCase();
    const shown = rows.filter((x) => (view === 'all' || x.status === view) && (!needle || `${x.name} ${x.host} ${x.username}`.toLowerCase().includes(needle)));
    const hadFocus = document.activeElement === search;
    box.replaceChildren(locked, rows.length > 1 ? h('div', { class: 'toolbar' }, rows.length > 6 ? search : null, views.length > 1 ? h('div', { class: 'pills', role: 'group', 'aria-label': 'Show servers' }, views.map(([v, l, n]) => h('button', { class: 'pill' + (view === v ? ' active' : ''), 'aria-pressed': String(view === v), onclick: () => { view = v; draw(); } }, l, h('span', { class: 'cnt' }, n)))) : null) : null,
      h('div', { class: 'items' }, local && view === 'all' && !needle ? localCard(local) : null, shown.length ? shown.map(serverCard) : h('div', { class: 'empty' }, 'No server matches')));
    if (hadFocus) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }
  }
  const localCard = (x) => itemCard({ title: x.name, badge: statusBadge(x), sub: h('span', { class: 'muted' }, 'The machine this panel runs on'), meta: [], actions: [h('button', { class: 'sm primary', onclick: () => goTo(x, '#/dashboard') }, 'Open')] });
  const serverCard = (x) => {
    const test = h('button', { class: 'sm', cmd: `ssh ${x.username}@${x.host} -p ${x.port} true   # opens an SSH connection and measures the delay` }, 'Test');
    test.onclick = act(test, async () => { try { const r = await testOne(x); toast(`${x.name}: OK in ${r.latencyMs} ms`, !r.sudo); } catch (e) { fail(e); } load(); });
    const lt = lastTest[x.id];
    return itemCard({
      title: x.name, badge: h('span', {}, statusBadge(x), x.private ? h('span', { class: 'badge', style: { marginLeft: '6px' }, title: 'Saved only in this browser, encrypted. Other browsers and devices do not see it.' }, 'this browser only') : null), sub: h('span', { class: 'mono' }, `${x.username}@${x.host}:${x.port}`),
      meta: [['SSH key', h('span', { title: x.keyComment || '' }, `${x.keyType} · ${x.keyFingerprint.slice(0, 22)}…`)], ['Host key', h('span', { class: 'mono', title: x.hostKey }, x.hostKey.slice(0, 22) + '…')], ['sudo', x.useSudo ? 'yes' : h('span', { class: 'badge warn' }, 'no: installs and service control will fail')], ...(x.lastError && x.status === 'error' && !lt ? [['Last error', h('span', { class: 'badge bad', style: { whiteSpace: 'normal' } }, x.lastError)]] : []), ...(lt ? [['Last test', h('span', { title: lt.at.toLocaleString() }, h('span', { class: 'badge ' + (lt.ok ? 'ok' : 'bad'), style: { marginRight: '6px' } }, lt.ok ? '✓' : '✗'), lt.text, h('span', { class: 'muted' }, ` · ${auditAgo(lt.at.getTime())}`))]] : [])],
      actions: [
        h('button', { class: 'sm primary', onclick: () => goTo(x, '#/dashboard') }, 'Open'), test,
        h('button', { class: 'sm', cmd: 'panel: edit the saved connection details', onclick: () => editServerDialog(x) }, 'Edit'),
        actionMenu([
          { label: 'Open terminal', cmd: 'panel: opens this server’s terminal page', onclick: () => goTo(x, '#/terminal') },
          { label: 'Open files', cmd: 'panel: opens this server’s file manager', onclick: () => goTo(x, '#/files') },
          { label: 'Copy SSH command', cmd: `ssh -p ${x.port} ${x.username}@${x.host}`, onclick: () => copyText(`ssh -p ${x.port} ${x.username}@${x.host}`, 'SSH command') },
          { label: 'Copy host key', cmd: 'panel: copies the host key the panel pinned for this server, to compare it with what ssh-keyscan shows', onclick: () => copyText(x.hostKey, 'Host key') },
          { label: 'Remove server…', cls: 'danger', cmd: 'panel: forgets this server and its stored key. Nothing is changed on the server itself.', onclick: async () => {
            if (x.private && !await ensureVault()) return;
            if (await confirmDialog('Remove server?', x.private ? `${x.name} will be deleted from this browser’s vault and dropped from the panel. The server itself is not touched.` : `${x.name} will be removed from the panel and its stored SSH key deleted. The server itself is not touched.`, 'Remove')) try {
              await api(x.private ? '/api/servers/private?id=' + encodeURIComponent(x.id) : '/api/servers?id=' + encodeURIComponent(x.id), { method: 'DELETE' });
              if (x.private) await BrowserVault.remove(x.id);
              await loadServers(); render();
            } catch (e) { fail(e); }
          } }]),
      ],
    });
  };
  load().catch(fail);
  const vaultNote = isStateless() ? 'Everything here (servers, SSH keys, tokens) is kept encrypted in this browser only; the panel holds it in memory while you are signed in and writes nothing to disk.' : state.features.vault === 'env' ? 'SSH keys are encrypted with PANEL_SECRET.' : 'SSH keys are encrypted with a key stored in the panel’s data directory. Set PANEL_SECRET to keep that key off disk.';
  return h('div', {}, pageHeader('Servers', 'Machines this panel manages over SSH', vaultBtns, testAllBtn, h('button', { class: 'primary', onclick: addServerDialog }, 'Add server')), strip, box,
    h('p', { class: 'muted', style: { fontSize: '12.5px', marginTop: '14px' } }, `${vaultNote} Servers marked “this browser only” (and secrets you keep in the browser) are not stored on the panel at all: they live encrypted in this browser and the panel holds them in memory while unlocked. Private keys are never shown again after upload.`));
}

// ---------------------------------------------------------------- users
function pageUsers() {
  const box = h('div', { class: 'card' }), strip = h('div', { class: 'strip hidden' }), warn = h('div', {});
  async function load() {
    const r = await api('/api/users');
    const admins = r.users.filter((u) => u.role === 'admin'), with2 = r.users.filter((u) => u.totp).length;
    strip.className = 'strip';
    strip.replaceChildren(h('span', { class: 'label' }, `${r.users.length} user${r.users.length === 1 ? '' : 's'}`), h('span', { class: 'muted' }, `${admins.length} admin${admins.length === 1 ? '' : 's'} · ${with2} of ${r.users.length} use two-step verification`));
    const open = admins.filter((u) => !u.totp);
    warn.replaceChildren(open.length ? h('div', { class: 'alert' }, `Admin ${open.map((u) => u.username).join(', ')} ${open.length === 1 ? 'has' : 'have'} no two-step verification. Admins can run commands on your servers, so turn it on: click your name at the bottom of the menu, then Two-step verification.`) : null);
    box.replaceChildren(dataTable({
      columns: [
        { key: 'username', label: 'Username', phone: 'title', render: (u) => h('span', {}, h('b', {}, u.username), u.id === state.user.id ? h('span', { class: 'muted' }, ' (you)') : null) },
        { key: 'role', label: 'Role', render: (u) => h('span', { class: 'badge ' + (u.role === 'admin' ? 'warn' : ''), title: u.role === 'admin' ? 'Full control' : 'Read-only monitoring' }, u.role) },
        { key: 'totp', label: '2-step', render: (u) => (u.totp ? h('span', { class: 'badge ok' }, 'on') : h('span', { class: 'badge ' + (u.role === 'admin' ? 'bad' : ''), title: 'Sign-in needs only the password' }, 'off')) },
        { key: 'lastLogin', label: 'Last sign-in', phone: 'hide', render: (u) => h('span', { title: u.lastLogin ? new Date(u.lastLogin).toLocaleString() : '' }, u.sessions ? h('span', { class: 'badge ok', title: `${u.sessions} open session${u.sessions === 1 ? '' : 's'}` }, 'signed in') : null, u.sessions && u.lastLogin ? ' ' : null, u.lastLogin ? auditAgo(Date.parse(u.lastLogin)) : h('span', { class: 'muted' }, 'never')) },
        { key: 'created', label: 'Created', phone: 'hide', render: (u) => fmt.date(Date.parse(u.created)) },
      ],
      rows: r.users, sort: undefined,
      rowActions: (u) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        h('button', { class: 'sm', cmd: 'panel: changes this panel account only', onclick: async () => { const pw = await promptDialog(`New password for ${u.username}`, 'At least 10 characters', '', { type: 'password' }); if (pw) try { await api('/api/users/password', { method: 'POST', body: { id: u.id, password: pw } }); toast('Password updated'); } catch (e) { fail(e); } } }, 'Reset password'),
        actionMenu([
          { label: 'Activity…', cmd: 'panel: opens the Audit log filtered to this user', onclick: () => { try { sessionStorage.setItem('audit.user', u.username); } catch { /* ignore */ } location.hash = '#/audit'; } },
          u.id === state.user.id ? null : { label: 'Change role…', cmd: 'panel: switch this account between viewer and admin', onclick: () => roleDialog(u) },
          u.id !== state.user.id && u.sessions ? { label: 'Sign out everywhere…', cmd: 'panel: ends every open session of this account', onclick: async () => { if (await confirmDialog('Sign out everywhere?', `${u.username} is signed out of every browser and has to sign in again.`, 'Sign out', false)) try { await api('/api/users/signout', { method: 'POST', body: { id: u.id } }); toast(`${u.username} signed out`); load(); } catch (e) { fail(e); } } } : null,
          u.totp ? { label: 'Reset 2-step…', cmd: 'panel: removes this account\'s second sign-in step', onclick: async () => { if (await confirmDialog('Turn off two-step verification?', `${u.username} will sign in with the password only until they set it up again, and is signed out everywhere.`, 'Turn off')) try { await api('/api/users/2fa/reset', { method: 'POST', body: { id: u.id } }); toast('Two-step verification reset'); load(); } catch (e) { fail(e); } } } : null,
          u.id === state.user.id ? null : { label: 'Delete user…', cls: 'danger', cmd: 'panel: deletes this panel account', onclick: async () => { if (await confirmDialog('Delete user?', `${u.username} can no longer sign in. Their past actions stay in the audit log.`, 'Delete')) try { await api('/api/users?id=' + encodeURIComponent(u.id), { method: 'DELETE' }); load(); } catch (e) { fail(e); } } },
        ], 'User options')),
    }));
  }
  function roleDialog(u) {
    const sel = h('select', {}, h('option', { value: 'viewer', selected: u.role === 'viewer' }, 'Viewer: read-only monitoring'), h('option', { value: 'admin', selected: u.role === 'admin' }, 'Admin: full control, can run commands'));
    const note = h('div', { class: 'muted', style: { fontSize: '12px' } });
    const sync = () => { note.textContent = sel.value === 'admin' ? 'An admin can deploy, edit files, open a shell and change settings on every server.' : 'A viewer can see dashboards, processes, logs and lists but change nothing. Open sessions keep working with the new role at once.'; };
    sel.onchange = sync; sync();
    modal(`Role of ${u.username}`, h('div', { style: { display: 'grid', gap: '10px' } }, h('div', { class: 'field', style: { margin: 0 } }, h('label', {}, 'Role'), sel), note), { actions: [{ label: 'Cancel', onclick: (c) => c() }, { label: 'Change role', cls: 'primary', onclick: async (c) => { if (sel.value === u.role) return c(); try { await api('/api/users/role', { method: 'POST', body: { id: u.id, role: sel.value } }); c(); toast(`${u.username} is now ${sel.value}`); load(); } catch (e) { fail(e); } } }] });
  }
  function add() {
    const un = h('input', { autocomplete: 'off', placeholder: 'e.g. maria' }), pw = h('input', { type: 'password', autocomplete: 'new-password' });
    const role = h('select', {}, h('option', { value: 'viewer' }, 'Viewer: read-only monitoring'), h('option', { value: 'admin' }, 'Admin: full control, can run commands'));
    const hint = h('div', { class: 'muted', style: { fontSize: '12px' } });
    const err = h('div', { class: 'alert crit hidden', role: 'alert' });
    const sync = () => { hint.textContent = role.value === 'admin' ? 'Admins can deploy, edit files, open a shell and change settings on every server. Give this role sparingly.' : 'Viewers can see dashboards, processes, logs and lists, but cannot change anything.'; };
    role.onchange = sync; sync();
    modal('Add user', h('div', { style: { display: 'grid', gap: '10px' } }, err, h('div', { class: 'field', style: { margin: 0 } }, h('label', {}, 'Username'), un, h('div', { class: 'muted', style: { fontSize: '12px' } }, '2 to 32 characters: letters, digits, . _ -')), h('div', { class: 'field', style: { margin: 0 } }, h('label', {}, 'Password'), pw, h('div', { class: 'muted', style: { fontSize: '12px' } }, 'At least 10 characters. They can change it after signing in.')), h('div', { class: 'field', style: { margin: 0 } }, h('label', {}, 'Role'), role, hint)), {
      actions: [{ label: 'Cancel', onclick: (c) => c() }, { label: 'Create', cls: 'primary', onclick: async (c) => { try { await api('/api/users', { method: 'POST', body: { username: un.value.trim(), password: pw.value, role: role.value } }); c(); toast(`${un.value.trim()} added`); load(); } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); } } }],
    });
  }
  load().catch(fail);
  return h('div', {}, pageHeader('Users', 'Viewers can monitor; admins can change things', h('button', { class: 'primary', cmd: 'panel: creates a panel account', onclick: add }, 'Add user')), strip, warn, box);
}

// ---------------------------------------------------------------- audit
/** Which group of the audit filter an action belongs to. */
function auditGroup(a) {
  if (/^(login|logout|setup|two_step|password|user_)/.test(a)) return 'signin';
  if (/^(file|files_|ssh_file|nginx_file)/.test(a)) return 'files';
  if (/^(docker|compose|registry)/.test(a)) return 'containers';
  if (/^(db_|mysql_)/.test(a)) return 'databases';
  return 'server';
}
const auditLabel = (a) => { const t = String(a).replace(/_/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
function auditAgo(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return fmt.date(ms);
}
function pageAudit() {
  const box = h('div', { class: 'card' }), strip = h('div', { class: 'strip hidden' }), seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Kind' });
  const search = h('input', { class: 'grow', placeholder: 'Filter…', 'aria-label': 'Filter', oninput: () => draw() });
  const who = h('select', { 'aria-label': 'User', onchange: () => draw() }), where = h('select', { 'aria-label': 'Server', onchange: () => draw() });
  const csvBtn = h('button', { cmd: 'panel: downloads the entries shown as a CSV file', onclick: () => csv() }, 'Download CSV');
  const GROUPS = [['all', 'All'], ['signin', 'Sign-ins & users'], ['files', 'Files'], ['containers', 'Containers'], ['databases', 'Databases'], ['server', 'Server & apps']];
  let rows = [], group = 'all', shown = [], full = false;
  let wantUser = ''; try { wantUser = sessionStorage.getItem('audit.user') || ''; sessionStorage.removeItem('audit.user'); } catch { /* ignore */ }
  function fillSelect(sel, label, values) {
    const cur = sel.value; sel.replaceChildren(h('option', { value: '' }, label), ...values.map((v) => h('option', { value: v }, v))); sel.value = values.includes(cur) ? cur : '';
  }
  function csv() {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const text = ['time,user,server,action,detail,ip', ...shown.map((r) => [r.ts, r.user, r.server, r.action, r.detail, r.ip].map(q).join(','))].join('\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: `audit-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove();
  }
  function draw() {
    const day = Date.now() - 86400000;
    const failed = rows.filter((r) => r.action === 'login_failed' && Date.parse(r.ts) > day);
    if (failed.length) { strip.className = 'strip'; strip.replaceChildren(h('span', { class: 'badge bad' }, `${failed.length} failed sign-in${failed.length === 1 ? '' : 's'}`), h('span', { class: 'muted' }, `in the last 24 hours from ${new Set(failed.map((r) => r.ip)).size} address(es). `), h('button', { class: 'sm', onclick: () => { group = 'signin'; search.value = 'login_failed'; draw(); } }, 'Show them')); } else strip.className = 'strip hidden';
    fillSelect(who, 'All users', [...new Set(rows.map((r) => r.user).filter(Boolean))].sort());
    if (wantUser) { if ([...who.options].some((o) => o.value === wantUser)) who.value = wantUser; wantUser = ''; }
    fillSelect(where, 'All servers', [...new Set(rows.map((r) => r.server).filter(Boolean))].sort());
    const base = rows.filter((r) => (!who.value || r.user === who.value) && (!where.value || r.server === where.value));
    seg.replaceChildren(...GROUPS.map(([k, label]) => h('button', { class: group === k ? 'active' : '', 'aria-pressed': String(group === k), onclick: () => { group = k; draw(); } }, label, h('span', { class: 'cnt' }, String(k === 'all' ? base.length : base.filter((r) => auditGroup(r.action) === k).length)))));
    shown = base.filter((r) => group === 'all' || auditGroup(r.action) === group);
    const needle = search.value.trim().toLowerCase();
    if (needle) shown = shown.filter((r) => [r.user, r.server, r.action, r.detail, r.ip].some((v) => String(v ?? '').toLowerCase().includes(needle)));
    shown = [...shown].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
    csvBtn.disabled = !shown.length;
    box.replaceChildren(dataTable({
      columns: [
        { key: 'ts', label: 'Time', phone: 'title', render: (r) => h('span', { title: new Date(r.ts).toLocaleString() }, auditAgo(Date.parse(r.ts))) },
        { key: 'user', label: 'User' }, { key: 'server', label: 'Server', phone: 'hide' },
        { key: 'action', label: 'Action', render: (r) => h('span', { class: 'badge ' + (r.action === 'login_failed' ? 'bad' : ''), title: r.action }, auditLabel(r.action)) },
        { key: 'detail', label: 'Detail', wrap: true }, { key: 'ip', label: 'IP', phone: 'hide' },
      ],
      rows: shown, limit: full ? undefined : 100, onShowAll: () => { full = true; draw(); }, empty: rows.length ? 'Nothing matches these filters' : 'No audit entries yet',
    }));
  }
  async function load() { rows = (await api('/api/audit?limit=500')).entries; draw(); }
  poll(load, 10000);
  return h('div', {}, pageHeader('Audit log', 'Sign-ins and every state-changing action', csvBtn), strip, h('div', { class: 'toolbar' }, seg), h('div', { class: 'toolbar' }, search, who, where), box);
}

// ---------------------------------------------------------------- boot
(async function boot() {
  try { const t = localStorage.getItem('panel-theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* ignore */ }
  try {
    const s = await api('/api/session');
    state.user = s.user; state.setupRequired = s.setupRequired; state.setupHelp = s.setupHelp || null; state.features = s.features; state.version = s.version;
    if (s.user && !s.version) toast('The panel program is old (it does not report a version). Close it and start it again so the new features work.', true);
    if (s.user) { await runGate(); await loadServers(); }
  } catch (e) { toast(e.message, true); }
  window.addEventListener('hashchange', render);
  render();
})();
