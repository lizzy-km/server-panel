'use strict';
// Memory, swap and disks of the selected server. The swap card is shared with Deploy → Server setup.

const fmtBytes = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : b >= 1024 ** 2 ? `${Math.round(b / 1024 ** 2)} MB` : `${Math.round(b / 1024)} KB`);
const DISK_CLEANUPS = [
  ['packages', 'Package download cache', 'Downloaded packages kept by dnf / apt. Downloaded again when needed.', 'dnf clean all   # or apt-get clean'],
  ['journal', 'System journal', 'Old systemd log entries. Keeps the newest 200 MB; the size shown is the whole journal.', 'journalctl --vacuum-size=200M'],
  ['logs', 'Rotated log files', 'Old compressed and numbered files in /var/log. Current logs stay.', "find /var/log (*.gz, *.1, *-YYYYMMDD) -delete"],
  ['tmp', 'Old temporary files', 'Files in /tmp and /var/tmp not read or changed for 10 days.', 'find /tmp /var/tmp -type f -mtime +10 -atime +10 -delete'],
];

function pageStorage() {
  const sv = currentServer() || {};
  const admin = isAdminUser();
  const disksBox = h('div', { class: 'card', style: { marginBottom: '14px' } });
  const swapBox = h('div', { style: { marginBottom: '14px' } });
  const job = async (title, url, body) => {
    try { const r = await api(url, { method: 'POST', body: body || {} }); logModal(title, { url: `/api/jobs/log?id=${r.id}`, onDone: () => { loadDisks(); showSwap(); } }); } catch (e) { fail(e); }
  };
  const showSwap = () => swapBox.replaceChildren(swapCard());
  const meter = (pct) => h('div', { class: 'bar ' + (pct > 90 ? 'bad' : pct > 75 ? 'warn' : ''), style: { minWidth: '90px' } }, h('span', { style: { width: `${Math.min(100, pct)}%` } }));

  async function loadDisks() {
    disksBox.replaceChildren(h('h2', {}, 'Disks'), h('div', { class: 'muted' }, 'Checking…'));
    let r;
    try { r = await api('/api/storage'); } catch (e) { disksBox.replaceChildren(h('h2', {}, 'Disks'), h('div', { class: 'notice' }, e.message)); return; }
    const full = r.disks.filter((d) => d.percent >= 90 || d.inodePercent >= 90);
    disksBox.replaceChildren(...[
      h('h2', {}, 'Disks', admin ? h('button', { class: 'sm', cmd: 'growpart <disk> <partition>; xfs_growfs /   # or resize2fs', onclick: async () => {
        if (await confirmDialog('Grow the root filesystem?', 'Use this after you made the volume bigger (AWS console → EC2 → Volumes → Modify volume). It extends the partition and filesystem of / to fill it. Take a snapshot first: a filesystem cannot be shrunk again.', 'Grow')) job('Growing the root filesystem', '/api/storage/grow');
      } }, 'Grow / to fill the volume') : null),
      full.length ? h('div', { class: 'alert crit', style: { marginBottom: '10px' } }, `Almost full: ${full.map((d) => d.mount).join(', ')}. Services and databases stop working when a disk fills up.`) : null,
      dataTable({
        columns: [
          { key: 'mount', label: 'Mounted at', phone: 'title' },
          { key: 'type', label: 'Type', phone: 'hide' },
          { key: 'used', label: 'Used', render: (d) => h('div', {}, `${fmtBytes(d.used)} of ${fmtBytes(d.total)} (${d.percent}%)`, meter(d.percent)) },
          { key: 'available', label: 'Free', num: true, render: (d) => fmtBytes(d.available) },
          { key: 'inodePercent', label: 'File slots used', num: true, render: (d) => (d.inodePercent === null ? '–' : `${d.inodePercent}%`) },
        ],
        rows: r.disks,
      }),
    ].filter(Boolean));
  }

  // ---- what is using the space ----
  const usageOut = h('div', {});
  const usagePath = h('input', { class: 'mono', value: '/', style: { flex: '1 1 240px' }, 'aria-label': 'Folder', onkeydown: (e) => { if (e.key === 'Enter') loadUsage(); } });
  async function loadUsage(path) {
    if (path) usagePath.value = path;
    usageOut.replaceChildren(h('div', { class: 'muted' }, 'Measuring… this can take a minute on a large folder.'));
    let u;
    try { u = await api(`/api/storage/usage?path=${encodeURIComponent(usagePath.value.trim())}`); } catch (e) { usageOut.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
    const up = u.path.replace(/\/+[^/]+\/*$/, '') || '/';
    usageOut.replaceChildren(...[
      u.partial ? h('div', { class: 'alert warn' }, 'Stopped after a minute, so these numbers are incomplete. Look at a smaller folder.') : null,
      h('p', {}, h('b', {}, u.path), u.total === null ? '' : ` uses ${fmtBytes(u.total)}`, u.path === '/' ? null : h('button', { class: 'sm', style: { marginLeft: '8px' }, onclick: () => loadUsage(up) }, 'Up one folder')),
      dataTable({ columns: [{ key: 'path', label: 'Folder', phone: 'title', render: (f) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); loadUsage(f.path); } }, f.path) }, { key: 'size', label: 'Size', num: true, render: (f) => fmtBytes(f.size) }], rows: u.folders, empty: 'No folders inside' }),
      h('h3', {}, 'Files over 50 MB (including in folders below)'),
      dataTable({ columns: [{ key: 'path', label: 'File', phone: 'title', wrap: true }, { key: 'size', label: 'Size', num: true, render: (f) => fmtBytes(f.size) }], rows: u.files, empty: 'None' }),
    ].filter(Boolean));
  }

  // ---- cleanup ----
  const cleanBox = h('div', {});
  async function loadCleanups() {
    cleanBox.replaceChildren(h('div', { class: 'muted' }, 'Measuring…'));
    let sizes;
    try { sizes = (await api('/api/storage/cleanup')).sizes; } catch (e) { cleanBox.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
    cleanBox.replaceChildren(...DISK_CLEANUPS.map(([id, title, what, cmd]) => itemCard({
      title, sub: what, badge: h('span', { class: 'badge' }, id in sizes ? fmtBytes(sizes[id]) : '?'),
      actions: [h('button', { class: 'sm', cmd, onclick: async () => { if (await confirmDialog(`Clean up: ${title}?`, `${what} This cannot be undone.`, 'Clean up')) job(`Cleaning up: ${title}`, '/api/storage/cleanup', { target: id }); } }, 'Clean up')],
    })));
  }

  loadDisks(); showSwap();
  return h('div', {}, pageHeader('Memory & Disk', `Memory, swap and storage of ${sv.name || 'this server'}`, h('button', { onclick: () => { loadDisks(); showSwap(); } }, 'Refresh')),
    swapBox,
    admin ? h('div', { class: 'row', style: { marginBottom: '14px', gap: '8px' } },
      h('button', { cmd: 'sync; echo 3 > /proc/sys/vm/drop_caches', onclick: async () => { if (await confirmDialog('Clear the file cache?', 'Linux gives this memory back by itself when programs need it, so this rarely helps and reading files is slower for a while.', 'Clear', false)) job('Clearing the file cache', '/api/memory/drop-cache'); } }, 'Clear file cache'),
      h('a', { class: 'btn', href: '#/processes' }, 'See which processes use memory')) : null,
    disksBox,
    admin ? h('div', { class: 'card', style: { marginBottom: '14px' } }, h('h2', {}, 'What is using the space'),
      h('div', { class: 'row', style: { marginBottom: '10px' } }, usagePath, h('button', { class: 'primary', cmd: 'du -xk --max-depth=1 <folder>; find <folder> -size +50M', onclick: () => loadUsage() }, 'Measure')), usageOut) : null,
    admin ? h('div', { class: 'card' }, h('h2', {}, 'Cleanup', h('button', { class: 'sm', onclick: loadCleanups }, 'Show what can be freed')), cleanBox,
      h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Unused Docker images and volumes are cleaned on the Docker page.')) : null);
}
