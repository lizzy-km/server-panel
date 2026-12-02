'use strict';
const { httpError } = require('./auth');

const PKG_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;

/** Parse `dnf -q check-update` output: "name.arch  version  repo" lines. Stops at the "Obsoleting Packages" section. */
function parseCheckUpdate(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (/^Obsoleting Packages/i.test(line)) break;
    const m = line.trim().match(/^(\S+)\.([A-Za-z0-9_]+)\s+(\S+)\s+(\S+)$/);
    if (m) out.push({ name: m[1], arch: m[2], version: m[3], repo: m[4] });
  }
  return out;
}

/** Parse `dnf -q updateinfo list --security`: "ALAS2023-2024-001 Important/Sec. pkg-1.2-3.amzn2023.x86_64". */
function parseSecurity(text) {
  const map = {};
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(ALAS\S*|\S+-\d{4}-\d+)\s+(\S+)\s+(\S+)$/);
    if (!m) continue;
    // strip version-release.arch to get the package name
    const name = m[3].replace(/\.[A-Za-z0-9_]+$/, '').replace(/-[^-]+-[^-]+$/, '');
    const raw = m[2].split('/')[0];
    const severity = raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
    const rank = { Critical: 4, Important: 3, Moderate: 2, Low: 1 };
    if (!map[name] || (rank[severity] || 0) > (rank[map[name].severity] || 0)) map[name] = { advisory: m[1], severity };
  }
  return map;
}

/** `needs-restarting -s`: one service per line ("nginx.service"). Anything else (headers, process lines) is ignored. */
function parseRestartServices(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const m = line.trim().match(/^([A-Za-z0-9@._-]+\.service)$/);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out.slice(0, 50);
}

/** `dnf history list`: "ID | Command line | Date and time | Action(s) | Altered" rows, newest first. */
function parseHistory(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const p = line.split('|').map((x) => x.trim());
    if (p.length < 5 || !/^\d+$/.test(p[0])) continue;
    out.push({ id: Number(p[0]), command: p[1], when: p[2], actions: p[3], altered: parseInt(p[4], 10) || 0 });
  }
  return out;
}

async function history(host) {
  const r = await host.runPriv('dnf', ['-q', 'history', 'list'], { timeout: 60000 });
  if (r.missing) return { available: false, entries: [] };
  return { available: true, entries: parseHistory(r.stdout).slice(0, 12) };
}

const busyHosts = new Set();

async function listUpdates(host, { refresh = false } = {}) {
  const args = ['-q', 'check-update'];
  if (refresh) args.push('--refresh');
  const r = await host.run('dnf', args, { timeout: 180000 });
  if (r.missing) return { available: false, error: 'dnf not found (this page targets Amazon Linux 2023 / Fedora-family hosts)', updates: [] };
  // dnf exits 100 when updates are available, 0 when none, 1 on error
  if (r.code !== 0 && r.code !== 100) return { available: true, error: (r.stderr || 'dnf check-update failed').trim(), updates: [] };
  const [sec, reboot, restart] = await Promise.all([
    host.run('dnf', ['-q', 'updateinfo', 'list', '--security'], { timeout: 120000 }),
    host.runPriv('needs-restarting', ['-r'], { timeout: 30000 }),
    host.runPriv('needs-restarting', ['-s'], { timeout: 30000 }).catch(() => null),
  ]);
  const secMap = parseSecurity(sec.stdout);
  const updates = parseCheckUpdate(r.stdout).map((u) => ({ ...u, security: secMap[u.name] ? secMap[u.name].severity : '', advisory: secMap[u.name] ? secMap[u.name].advisory : '' }));
  return {
    available: true,
    updates,
    securityCount: updates.filter((u) => u.security).length,
    // needs-restarting exits 1 when a reboot is advised; null when the tool (dnf-utils) is missing
    rebootRequired: reboot.missing ? null : reboot.code === 1,
    // services still running code from before the last update (they should be restarted, or the server rebooted)
    restartServices: restart && restart.ok ? parseRestartServices(restart.stdout) : [],
    busy: busyHosts.has(host.id),
  };
}

/** Check an upgrade request and build the script that runs it (live output, like the other long jobs). */
function upgradeScript(host, { packages = [], securityOnly = false } = {}) {
  if (!Array.isArray(packages) || packages.length > 200 || !packages.every((p) => typeof p === 'string' && PKG_RE.test(p))) {
    throw httpError(400, 'Invalid package list');
  }
  const args = ['-y', 'upgrade'];
  if (securityOnly) args.push('--security');
  args.push(...packages);
  return `USE_SUDO=${host.useSudo ? 1 : 0}
priv() { if [ "$USE_SUDO" = 1 ] && [ "$(id -u)" != 0 ]; then sudo -n "$@"; else "$@"; fi; }
echo "==> ${securityOnly ? 'Installing security updates' : packages.length ? `Updating ${packages.join(' ')}` : 'Updating all packages'}"
echo "$ dnf ${args.join(' ')}"
priv dnf ${args.join(' ')} 2>&1
rc=$?
echo
if [ "$rc" = 0 ]; then echo "==> Done. Check the list below for services that should be restarted."; echo "@@STATE ok"; else echo "!! dnf failed (exit $rc). Nothing is rolled back automatically: see the output above."; echo "@@STATE failed"; fi
exit $rc
`;
}

/** Start an upgrade as a live job. One at a time per server. Returns { id }. */
async function startUpgrade(host, runner, opts) {
  if (busyHosts.has(host.id)) throw httpError(409, 'Another package operation is already running');
  const script = upgradeScript(host, opts); // validates first
  await host.connect();
  const id = require('crypto').randomUUID();
  busyHosts.add(host.id);
  Promise.resolve().then(() => runner.run({ id, host, script, timeout: 30 * 60 * 1000 })).catch(() => {}).finally(() => busyHosts.delete(host.id));
  return { id };
}

module.exports = { listUpdates, startUpgrade, upgradeScript, history, parseCheckUpdate, parseSecurity, parseRestartServices, parseHistory, PKG_RE };
