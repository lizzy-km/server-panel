'use strict';
/** Operations on a target machine (services, Docker, files, logs, cron). Every function takes a Host. */
const path = require('path');
const { Transform } = require('stream');
const { httpError } = require('./auth');

// ======================= systemd services =======================

const UNIT_RE = /^[a-zA-Z0-9@._:\\-]{1,200}\.(service|socket|timer)$/;
const SERVICE_ACTIONS = ['start', 'stop', 'restart', 'reload', 'enable', 'disable'];

function parseUnits(text) {
  return text.trim().split('\n').filter(Boolean).map((line) => {
    const m = line.trim().match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
    return m ? { unit: m[1], load: m[2], active: m[3], sub: m[4], description: m[5] } : null;
  }).filter(Boolean);
}

async function listServices(host) {
  const r = await host.run('systemctl', ['list-units', '--type=service', '--all', '--no-pager', '--plain', '--no-legend']);
  if (r.missing || (!r.stdout && !r.ok)) return { available: false, error: r.stderr.trim() || 'systemd not available', list: [] };
  const enabled = await host.run('systemctl', ['list-unit-files', '--type=service', '--no-pager', '--plain', '--no-legend']);
  const map = {};
  for (const line of enabled.stdout.trim().split('\n')) {
    const [u, st] = line.trim().split(/\s+/);
    if (u) map[u] = st;
  }
  return { available: true, list: parseUnits(r.stdout).map((u) => ({ ...u, enabled: map[u.unit] || 'unknown' })) };
}

async function serviceAction(host, unit, action) {
  if (!UNIT_RE.test(unit)) throw httpError(400, 'Invalid unit name');
  if (!SERVICE_ACTIONS.includes(action)) throw httpError(400, 'Invalid action');
  const r = await host.runPriv('systemctl', [action, unit], { timeout: 60000 });
  if (!r.ok) throw httpError(500, (r.stderr || r.stdout || 'systemctl failed').trim());
  return { ok: true };
}

async function serviceStatus(host, unit) {
  if (!UNIT_RE.test(unit)) throw httpError(400, 'Invalid unit name');
  const r = await host.run('systemctl', ['status', unit, '--no-pager', '-n', '30']);
  return { output: r.stdout || r.stderr };
}

// ======================= Docker =======================

const DOCKER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const DOCKER_ACTIONS = ['start', 'stop', 'restart', 'pause', 'unpause', 'kill', 'rm'];

const jsonLines = (text) => text.trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

async function dockerOverview(host) {
  const ps = await host.runPriv('docker', ['ps', '-a', '--format', '{{json .}}'], { timeout: 20000 });
  if (ps.missing || /command not found|not found/i.test(ps.stderr)) return { available: false, error: 'Docker is not installed on this server', notInstalled: true, containers: [], images: [] };
  if (!ps.ok) return { available: false, error: ps.stderr.trim() || 'Docker daemon not reachable', containers: [], images: [] };
  const [stats, images] = await Promise.all([
    host.runPriv('docker', ['stats', '--no-stream', '--format', '{{json .}}'], { timeout: 20000 }),
    host.runPriv('docker', ['images', '--format', '{{json .}}'], { timeout: 20000 }),
  ]);
  const statMap = {};
  for (const s of jsonLines(stats.stdout)) statMap[s.ID || s.Container] = s;
  return {
    available: true,
    containers: jsonLines(ps.stdout).map((c) => {
      const s = statMap[c.ID] || {};
      return { id: c.ID, name: c.Names, image: c.Image, state: c.State, status: c.Status, ports: c.Ports, created: c.RunningFor, cpu: s.CPUPerc || '', mem: s.MemUsage || '', net: s.NetIO || '', pids: s.PIDs || '', project: ((/(?:^|,)com\.docker\.compose\.project=([^,]*)/.exec(c.Labels || '')) || [])[1] || '' };
    }),
    images: jsonLines(images.stdout).map((i) => ({ id: i.ID, repo: i.Repository, tag: i.Tag, size: i.Size, created: i.CreatedSince })),
  };
}

async function dockerAction(host, id, action) {
  if (!DOCKER_ID_RE.test(id)) throw httpError(400, 'Invalid container id');
  if (!DOCKER_ACTIONS.includes(action)) throw httpError(400, 'Invalid action');
  const r = await host.runPriv('docker', action === 'rm' ? ['rm', id] : [action, id], { timeout: 60000 });
  if (!r.ok) throw httpError(500, (r.stderr || 'docker failed').trim());
  return { ok: true };
}

async function dockerLogs(host, id, lines = 200) {
  if (!DOCKER_ID_RE.test(id)) throw httpError(400, 'Invalid container id');
  const n = Math.max(1, Math.min(2000, Number(lines) || 200));
  const r = await host.runPriv('docker', ['logs', '--tail', String(n), '--timestamps', id], { timeout: 20000 });
  return { output: (r.stdout + r.stderr).slice(-500_000) };
}


// ---- create images / containers ----
const IMAGE_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\/:@-]{0,254}$/;
const PORT_RE = /^((\d{1,3}\.){3}\d{1,3}:)?\d{1,5}:\d{1,5}(\/(tcp|udp))?$/;
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*=[^\0\r\n]*$/;
const VOLUME_RE = /^(\/[^:\0\r\n]*|[a-zA-Z0-9][a-zA-Z0-9_.-]*):\/[^:\0\r\n]*(:(ro|rw))?$/;
const RESTART_POLICIES = ['no', 'always', 'unless-stopped', 'on-failure'];
const lines = (v) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((x) => String(x).trim()).filter(Boolean);
const imageRef = (v) => {
  const r = String(v || '').trim();
  if (!IMAGE_REF_RE.test(r)) throw httpError(400, 'Invalid image name (example: nginx:alpine or ghcr.io/owner/app:1.2)');
  return r;
};

/** Validated `docker run`/`docker create` argument list (no shell involved: every value is its own argument). */
function dockerRunArgs(spec) {
  const image = imageRef(spec.image);
  const args = [spec.start === false ? 'create' : 'run'];
  if (spec.start !== false) args.push('-d');
  const name = String(spec.name || '').trim();
  if (name) { if (!DOCKER_ID_RE.test(name)) throw httpError(400, 'Invalid container name (letters, digits, _ . -)'); args.push('--name', name); }
  const restart = String(spec.restart || 'unless-stopped');
  if (!RESTART_POLICIES.includes(restart)) throw httpError(400, 'Invalid restart policy');
  args.push('--restart', restart);
  for (const p of lines(spec.ports)) { if (!PORT_RE.test(p)) throw httpError(400, `Invalid port mapping "${p}" (use hostPort:containerPort, e.g. 8080:80 or 127.0.0.1:8080:80)`); args.push('-p', p); }
  for (const e of lines(spec.env)) { if (!ENV_RE.test(e)) throw httpError(400, `Invalid environment variable "${e}" (use NAME=value)`); args.push('-e', e); }
  for (const v of lines(spec.volumes)) { if (!VOLUME_RE.test(v)) throw httpError(400, `Invalid volume "${v}" (use /host/path:/container/path[:ro] or volume-name:/container/path)`); args.push('-v', v); }
  const mem = parseMemory(spec.memory, 'Memory');
  if (mem) args.push('--memory', String(mem));
  const cpus = parseCpus(spec.cpus);
  if (cpus) args.push('--cpus', String(cpus));
  args.push(image);
  const cmd = String(spec.command || '').trim();
  if (cmd) { if (/[\0\r\n]/.test(cmd)) throw httpError(400, 'Invalid command'); args.push(...cmd.split(/\s+/)); }
  return args;
}

async function dockerRun(host, spec) {
  const args = dockerRunArgs(spec || {});
  const r = await host.runPriv('docker', args, { timeout: 10 * 60 * 1000 });
  if (!r.ok) throw httpError(400, (r.stderr || 'docker failed').trim().slice(-800));
  return { ok: true, id: r.stdout.trim().split('\n').pop().slice(0, 12) };
}

async function dockerRemoveImage(host, ref) {
  const r = await host.runPriv('docker', ['rmi', imageRef(ref)], { timeout: 60000 });
  if (!r.ok) throw httpError(400, (r.stderr || 'docker failed').trim().slice(-800));
  return { ok: true };
}

/** Bash script (run as a live job) that pulls an image, or builds one from pasted Dockerfile text / a git URL. */
function dockerImageScript({ useSudo }, spec) {
  const { shq } = require('./host');
  const sudo = useSudo ? 'sudo -n ' : '';
  const head = `set -e\ncommand -v docker >/dev/null 2>&1 || { echo "!! Docker is not installed on this server"; exit 1; }\n`;
  if (spec.action === 'pull') return `${head}${sudo}docker pull ${shq(imageRef(spec.image))}\necho "Done."\n`;
  const tag = imageRef(spec.tag);
  if (spec.source === 'git') {
    const url = String(spec.gitUrl || '').trim();
    if (!/^https:\/\/[^\s'"`$\\]{3,500}$/.test(url)) throw httpError(400, 'Git URL must be an https:// address (optionally ending in #branch)');
    return `${head}command -v git >/dev/null 2>&1 || { echo "!! git is not installed on this server"; exit 1; }\n${sudo}docker build --progress=plain -t ${shq(tag)} ${shq(url)}\necho "Done."\n`;
  }
  const text = String(spec.dockerfile || '');
  if (!/^\s*(FROM|ARG)\s/im.test(text)) throw httpError(400, 'The Dockerfile must contain a FROM line');
  if (text.length > 64 * 1024) throw httpError(400, 'Dockerfile is too large (64 KB max)');
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  return `${head}printf %s ${shq(b64)} | base64 -d | ${sudo}docker build --progress=plain -t ${shq(tag)} -\necho "Done."\n`;
}

// ---- volumes and networks ----
const CIDR_RE = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;
const BUILTIN_NETWORKS = ['bridge', 'host', 'none'];
const composeProject = (labels) => { const m = /(?:^|,)com\.docker\.compose\.project=([^,]*)/.exec(labels || ''); return m ? m[1] : ''; };
const dockerFail = (r) => httpError(400, (r.stderr || 'docker failed').trim().slice(-800));

/** "name|mount1,mount2" lines of `docker ps -a --format '{{.Names}}|{{.Mounts}}'` -> { volumeOrPath: [container names] }. */
function parseMountUsers(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const i = line.indexOf('|');
    if (i < 1) continue;
    const name = line.slice(0, i).trim();
    for (const m of line.slice(i + 1).split(',').map((x) => x.trim()).filter(Boolean)) { (out[m] = out[m] || []); if (!out[m].includes(name)) out[m].push(name); }
  }
  return out;
}

async function dockerVolumes(host) {
  const [ls, dangling, ps] = await Promise.all([
    host.runPriv('docker', ['volume', 'ls', '--format', '{{json .}}'], { timeout: 20000 }),
    host.runPriv('docker', ['volume', 'ls', '-f', 'dangling=true', '--format', '{{.Name}}'], { timeout: 20000 }),
    host.runPriv('docker', ['ps', '-a', '--no-trunc', '--format', '{{.Names}}|{{.Mounts}}'], { timeout: 20000 }),
  ]);
  if (!ls.ok) throw dockerFail(ls);
  const unused = new Set(dangling.stdout.split('\n').map((x) => x.trim()).filter(Boolean));
  const users = ps.ok ? parseMountUsers(ps.stdout) : {};
  return { volumes: jsonLines(ls.stdout).map((v) => ({ name: v.Name, driver: v.Driver, scope: v.Scope, project: composeProject(v.Labels), unused: unused.has(v.Name), usedBy: users[v.Name] || [] })) };
}

/** Disk use and creation time of every volume (read from each volume's folder). Slower than the list, so the page asks for it separately. */
async function dockerVolumeSizes(host) {
  const script = `for v in $(docker volume ls -q | head -n 80); do p=$(docker volume inspect -f '{{.Mountpoint}}' "$v" 2>/dev/null); s=$(timeout 20 du -sk "$p" 2>/dev/null | cut -f1); c=$(docker volume inspect -f '{{.CreatedAt}}' "$v" 2>/dev/null); echo "$v|\${s:-}|$c"; done`;
  const r = await host.runPriv('bash', ['-c', script], { timeout: 120000, maxBuffer: 2 * 1024 * 1024 });
  const sizes = {};
  for (const line of r.stdout.split('\n')) {
    const p = line.split('|');
    if (p.length < 3 || !p[0]) continue;
    sizes[p[0]] = { kb: /^\d+$/.test(p[1]) ? Number(p[1]) : null, created: p.slice(2).join('|').trim() };
  }
  return { sizes };
}

async function dockerNetworks(host) {
  const ls = await host.runPriv('docker', ['network', 'ls', '--no-trunc', '--format', '{{json .}}'], { timeout: 20000 });
  if (!ls.ok) throw dockerFail(ls);
  const rows = jsonLines(ls.stdout);
  const detail = {};
  if (rows.length) {
    const ins = await host.runPriv('docker', ['network', 'inspect', '--format', '{{json .}}', ...rows.map((n) => n.ID)], { timeout: 30000 });
    for (const d of jsonLines(ins.stdout)) detail[d.Id] = d;
  }
  return {
    networks: rows.map((n) => {
      const d = detail[n.ID] || {};
      const cfg = (d.IPAM && d.IPAM.Config) || [];
      return { id: n.ID.slice(0, 12), name: n.Name, driver: n.Driver, scope: n.Scope, internal: n.Internal === 'true' || d.Internal === true,
        subnet: cfg.map((c) => c.Subnet).filter(Boolean).join(', '), gateway: cfg.map((c) => c.Gateway).filter(Boolean).join(', '), containers: Object.keys(d.Containers || {}).length,
        containerNames: Object.values(d.Containers || {}).map((c) => c.Name).filter(Boolean).sort(), created: d.Created || '', project: composeProject(n.Labels), builtin: BUILTIN_NETWORKS.includes(n.Name) };
    }),
  };
}

async function dockerInspect(host, kind, name) {
  if (!['volume', 'network'].includes(kind)) throw httpError(400, 'Invalid kind');
  if (!DOCKER_ID_RE.test(name)) throw httpError(400, 'Invalid name');
  const r = await host.runPriv('docker', [kind, 'inspect', name], { timeout: 20000 });
  if (!r.ok) throw dockerFail(r);
  return { output: r.stdout.slice(0, 200_000) };
}

async function dockerVolumeAction(host, spec) {
  const action = String(spec.action || '');
  if (action === 'prune') {
    // Docker 23+ removes only ANONYMOUS volumes unless -a is given; older versions removed every unused volume and do not know -a
    let r = await host.runPriv('docker', ['volume', 'prune', '-f', ...(spec.all === true ? ['-a'] : [])], { timeout: 120000 });
    if (!r.ok && spec.all === true && /unknown shorthand flag/i.test(r.stderr)) r = await host.runPriv('docker', ['volume', 'prune', '-f'], { timeout: 120000 });
    if (!r.ok) throw dockerFail(r);
    const m = /Total reclaimed space:\s*(.+)/i.exec(r.stdout);
    return { ok: true, reclaimed: m ? m[1].trim() : '', output: r.stdout.trim() };
  }
  const name = String(spec.name || '').trim();
  if (!DOCKER_ID_RE.test(name)) throw httpError(400, 'Invalid volume name (letters, digits, _ . -)');
  if (action === 'create') {
    const r = await host.runPriv('docker', ['volume', 'create', name], { timeout: 30000 });
    if (!r.ok) throw dockerFail(r);
    return { ok: true };
  }
  if (action === 'rm') {
    const r = await host.runPriv('docker', ['volume', 'rm', name], { timeout: 60000 });
    if (!r.ok) throw dockerFail(r);
    return { ok: true };
  }
  throw httpError(400, 'Invalid action');
}

async function dockerNetworkAction(host, spec) {
  const action = String(spec.action || '');
  if (action === 'prune') {
    const r = await host.runPriv('docker', ['network', 'prune', '-f'], { timeout: 120000 });
    if (!r.ok) throw dockerFail(r);
    return { ok: true, output: r.stdout.trim() };
  }
  const name = String(spec.name || '').trim();
  if (!DOCKER_ID_RE.test(name)) throw httpError(400, 'Invalid network name (letters, digits, _ . -)');
  if (action === 'create') {
    const args = ['network', 'create', '--driver', 'bridge'];
    const subnet = String(spec.subnet || '').trim();
    if (subnet) {
      const ok = CIDR_RE.test(subnet) && subnet.split('/')[0].split('.').every((o) => Number(o) <= 255) && Number(subnet.split('/')[1]) <= 30;
      if (!ok) throw httpError(400, 'Invalid subnet (example: 172.28.0.0/16)');
      args.push('--subnet', subnet);
    }
    if (spec.internal === true) args.push('--internal');
    args.push(name);
    const r = await host.runPriv('docker', args, { timeout: 30000 });
    if (!r.ok) throw dockerFail(r);
    return { ok: true };
  }
  if (action === 'rm') {
    if (BUILTIN_NETWORKS.includes(name)) throw httpError(400, 'The built-in networks cannot be removed');
    const r = await host.runPriv('docker', ['network', 'rm', name], { timeout: 60000 });
    if (!r.ok) throw dockerFail(r);
    return { ok: true };
  }
  throw httpError(400, 'Invalid action');
}

// ---- live stats and exec shell ----
const EXEC_USER_RE = /^([a-zA-Z0-9_.-]{1,64}|\d{1,10})(:([a-zA-Z0-9_.-]{1,64}|\d{1,10}))?$/;
const WORKDIR_RE = /^\/[^\0\r\n]{0,500}$/;
const num = (v) => { const n = parseFloat(String(v || '').replace('%', '')); return Number.isFinite(n) ? n : 0; };

async function dockerStats(host, id, { withTop = false } = {}) {
  if (!DOCKER_ID_RE.test(id)) throw httpError(400, 'Invalid container id');
  const [st, top] = await Promise.all([
    host.runPriv('docker', ['stats', '--no-stream', '--format', '{{json .}}', id], { timeout: 20000 }),
    withTop ? host.runPriv('docker', ['top', id], { timeout: 15000 }) : Promise.resolve(null),
  ]);
  if (!st.ok) throw httpError(400, (st.stderr || 'docker failed').trim().slice(-500));
  const o = jsonLines(st.stdout)[0];
  if (!o) throw httpError(400, 'No statistics (is the container running?)');
  return {
    name: o.Name, cpu: num(o.CPUPerc), memUsage: o.MemUsage || '', memPercent: num(o.MemPerc), netIO: o.NetIO || '', blockIO: o.BlockIO || '', pids: Number(o.PIDs) || 0,
    top: top && top.ok ? top.stdout.slice(0, 100_000) : '',
  };
}

const CWD_MARK = '@@CWD:';
/** Run one command inside a running container (no TTY). The working directory is read back so `cd` carries over to the next call. */
async function dockerExec(host, spec) {
  const id = String(spec.id || '');
  if (!DOCKER_ID_RE.test(id)) throw httpError(400, 'Invalid container id');
  const command = spec.command;
  if (typeof command !== 'string' || !command.trim() || command.length > 10000) throw httpError(400, 'Invalid command');
  const shell = String(spec.shell || 'sh');
  if (!['sh', 'bash'].includes(shell)) throw httpError(400, 'Shell must be sh or bash');
  const user = String(spec.user || '').trim();
  if (user && !EXEC_USER_RE.test(user)) throw httpError(400, 'Invalid user (name, uid, or name:group)');
  const workdir = String(spec.workdir || '').trim();
  if (workdir && !WORKDIR_RE.test(workdir)) throw httpError(400, 'Invalid working directory');
  const limit = Math.min(Math.max(Number(spec.timeoutMs) || 30000, 1000), 120000);
  const started = Date.now();
  // the EXIT trap prints the folder even when the command itself calls `exit`; the shell keeps the command's own exit status
  const wrapper = `exec 2>&1; trap 'printf "\\n${CWD_MARK}%s\\n" "$PWD"' EXIT; eval "$1"`;
  const args = ['exec', ...(user ? ['-u', user] : []), ...(workdir ? ['-w', workdir] : []), id, shell, '-c', wrapper, shell, command];
  const r = await host.runPriv('docker', args, { timeout: limit, maxBuffer: 512 * 1024 });
  const out = r.stdout || '';
  const i = out.lastIndexOf('\n' + CWD_MARK);
  if (i < 0) {
    if (r.timedOut || Date.now() - started >= limit - 200) return { output: out, code: null, cwd: workdir || '', ms: Date.now() - started, timedOut: true };
    if (r.stderr.trim()) throw httpError(400, r.stderr.trim().slice(-500)); // docker itself failed (not running, no such container, ...)
    return { output: out, code: r.code, cwd: workdir, ms: Date.now() - started, timedOut: false }; // e.g. the command replaced the shell with `exec`
  }
  return { output: out.slice(0, i), cwd: out.slice(i + 1 + CWD_MARK.length).trim(), code: r.code, ms: Date.now() - started, timedOut: !!r.timedOut };
}

// ---- disk usage and cleanup ----
const PRUNE_TARGETS = ['images', 'containers', 'builder', 'system'];

async function dockerDiskUsage(host) {
  const r = await host.runPriv('docker', ['system', 'df', '--format', '{{json .}}'], { timeout: 60000 });
  if (!r.ok) throw httpError(400, (r.stderr || 'docker failed').trim().slice(-500));
  return { usage: jsonLines(r.stdout).map((o) => ({ type: o.Type, total: Number(o.TotalCount) || 0, active: Number(o.Active) || 0, size: o.Size || '', reclaimable: o.Reclaimable || '' })) };
}

/** Argument list for one of docker's prune commands. `all` = every unused image / cache entry, not only dangling ones. */
function dockerPruneArgs(spec) {
  const target = String(spec.target || '');
  if (!PRUNE_TARGETS.includes(target)) throw httpError(400, 'Invalid cleanup target');
  const args = target === 'images' ? ['image', 'prune'] : target === 'containers' ? ['container', 'prune'] : target === 'builder' ? ['builder', 'prune'] : ['system', 'prune'];
  args.push('-f');
  if (spec.all === true && target !== 'containers') args.push('-a');
  if (spec.volumes !== undefined) throw httpError(400, 'Volumes are cleaned up separately (volume prune): `system prune --volumes` only removes anonymous ones and needs -a, which would also delete every unused image');
  if (spec.olderThanHours !== undefined && spec.olderThanHours !== null && spec.olderThanHours !== '') {
    const n = Number(spec.olderThanHours);
    if (!Number.isInteger(n) || n < 1 || n > 87600) throw httpError(400, 'Age must be a whole number of hours between 1 and 87600');
    args.push('--filter', `until=${n}h`);
  }
  return args;
}

async function dockerPrune(host, spec) {
  const args = dockerPruneArgs(spec || {});
  const r = await host.runPriv('docker', args, { timeout: 10 * 60 * 1000 });
  if (!r.ok) throw httpError(400, (r.stderr || 'docker failed').trim().slice(-800));
  const m = /Total reclaimed space:\s*(.+)/i.exec(r.stdout);
  return { ok: true, reclaimed: m ? m[1].trim() : '', output: r.stdout.trim().slice(-20000) };
}

// ---- resource limits and restart policy ----
const UNITS = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 };
const MIN_MEMORY = 6 * 1024 * 1024; // docker refuses less than 6 MiB
const MAX_MEMORY = 1024 ** 5;

/** "512m", "2g", "1.5g", "1048576" -> bytes. '', '0' and 'unlimited' -> 0 (no limit). */
function parseMemory(v, what = 'Memory') {
  const t = String(v ?? '').trim().toLowerCase();
  if (t === '' || t === '0' || t === 'unlimited') return 0;
  const m = /^(\d+(?:\.\d+)?)([kmg])?b?$/.exec(t);
  if (!m) throw httpError(400, `${what}: use a size like 512m, 2g or 1.5g (empty or 0 = unlimited)`);
  const bytes = Math.round(Number(m[1]) * UNITS[m[2] || '']);
  if (bytes < MIN_MEMORY) throw httpError(400, `${what}: at least 6m`);
  if (bytes > MAX_MEMORY) throw httpError(400, `${what}: too large`);
  return bytes;
}
function parseCpus(v) {
  const t = String(v ?? '').trim();
  if (t === '' || t === '0') return 0;
  if (!/^\d{1,3}(\.\d{1,3})?$/.test(t) || Number(t) > 512 || Number(t) < 0.01) throw httpError(400, 'CPUs: a number like 0.5 or 2 (empty or 0 = unlimited)');
  return Number(t);
}
function parsePids(v) {
  const t = String(v ?? '').trim();
  if (t === '' || t === '0' || t === '-1') return -1;
  if (!/^\d{1,7}$/.test(t) || Number(t) < 1) throw httpError(400, 'Processes: a whole number (empty or 0 = unlimited)');
  return Number(t);
}

async function dockerLimits(host, id) {
  if (!DOCKER_ID_RE.test(id)) throw httpError(400, 'Invalid container id');
  const r = await host.runPriv('docker', ['inspect', '--format', '{{json .}}', id], { timeout: 20000 });
  if (!r.ok) throw httpError(400, (r.stderr || 'docker failed').trim().slice(-500));
  const o = jsonLines(r.stdout)[0];
  if (!o) throw httpError(404, 'No such container');
  const hc = o.HostConfig || {};
  const rp = hc.RestartPolicy || {};
  return {
    name: String(o.Name || '').replace(/^\//, ''), state: (o.State || {}).Status || '',
    memory: hc.Memory || 0, memoryReservation: hc.MemoryReservation || 0, memorySwap: hc.MemorySwap || 0,
    cpus: hc.NanoCpus ? hc.NanoCpus / 1e9 : 0, pidsLimit: hc.PidsLimit && hc.PidsLimit > 0 ? hc.PidsLimit : 0,
    restart: { name: rp.Name || 'no', maxRetries: rp.MaximumRetryCount || 0 },
    project: ((o.Config || {}).Labels || {})['com.docker.compose.project'] || '',
  };
}

/**
 * `docker update` flags from a validated form. Only keys that are present are considered; empty / 0 means "no limit".
 * Docker cannot REMOVE a memory, soft-memory or CPU limit from an existing container (`--memory 0` / `--cpus 0` are silently ignored and
 * negative values are rejected), so asking for "no limit" where one is set is refused instead of pretending to work. `current` = dockerLimits().
 */
function dockerUpdateArgs(spec, current) {
  const args = [];
  const cannotRemove = (what, hint) => httpError(400, `Docker cannot remove the ${what} limit from a container that already has one. Set a higher value (${hint}) or recreate the container without it.`);
  const mem = spec.memory !== undefined ? parseMemory(spec.memory, 'Memory') : undefined;
  const res = spec.memoryReservation !== undefined ? parseMemory(spec.memoryReservation, 'Soft limit') : undefined;
  if (mem === 0 && current && current.memory > 0) throw cannotRemove('memory', 'for example more than the server has');
  if (res === 0 && current && current.memoryReservation > 0) throw cannotRemove('soft memory', 'for example the same as the memory limit');
  const effMem = mem || (current ? current.memory : 0);
  if (effMem && res && res > effMem) throw httpError(400, 'The soft memory limit cannot be larger than the memory limit');
  if (mem) args.push('--memory', String(mem));
  if (res) args.push('--memory-reservation', String(res));
  const swap = String(spec.swap || 'keep');
  if (!['keep', 'none', 'unlimited'].includes(swap)) throw httpError(400, 'Invalid swap option');
  if (swap === 'none') { if (!effMem) throw httpError(400, 'Swap can only be disabled together with a memory limit'); args.push('--memory-swap', String(effMem)); }
  if (swap === 'unlimited') args.push('--memory-swap', '-1');
  if (spec.cpus !== undefined) {
    const c = parseCpus(spec.cpus);
    if (c === 0 && current && current.cpus > 0) throw cannotRemove('CPU', 'for example the number of CPUs the server has');
    if (c) args.push('--cpus', String(c));
  }
  if (spec.pidsLimit !== undefined) {
    const n = parsePids(spec.pidsLimit);
    if (n !== -1 || !current || current.pidsLimit > 0) args.push('--pids-limit', String(n));
  }
  if (spec.restart !== undefined) {
    const name = String(spec.restart);
    if (!RESTART_POLICIES.includes(name)) throw httpError(400, 'Invalid restart policy');
    let val = name;
    if (name === 'on-failure' && spec.maxRetries !== undefined && String(spec.maxRetries) !== '' && String(spec.maxRetries) !== '0') {
      const n = Number(spec.maxRetries);
      if (!Number.isInteger(n) || n < 1 || n > 1000) throw httpError(400, 'Maximum retries: a whole number from 1 to 1000 (empty = unlimited)');
      val = `${name}:${n}`;
    }
    args.push('--restart', val);
  }
  if (!args.length) throw httpError(400, 'Nothing to change');
  return args;
}

async function dockerUpdate(host, id, spec) {
  if (!DOCKER_ID_RE.test(id)) throw httpError(400, 'Invalid container id');
  const args = dockerUpdateArgs(spec || {}, await dockerLimits(host, id));
  const r = await host.runPriv('docker', ['update', ...args, id], { timeout: 60000 });
  if (!r.ok) {
    let msg = (r.stderr || 'docker update failed').trim().slice(-600);
    if (/memory limit should be smaller than already set memoryswap/i.test(msg)) msg += '\nTip: choose "No swap" (or "Unlimited") for swap when lowering the memory limit.';
    throw httpError(400, msg);
  }
  return { ok: true, limits: await dockerLimits(host, id) };
}

// ---- "why can't I open this port?" ----
const PROBE_SCRIPT = (port) => `P=${Number(port)}
if command -v curl >/dev/null 2>&1; then
  o=$(curl -sS -o /dev/null -m 6 -w '%{http_code}' "http://127.0.0.1:$P/" 2>&1); rc=$?
  echo "http $rc \${o:0:3}"
  case $rc in 35|52|56|60) o=$(curl -sSk -o /dev/null -m 6 -w '%{http_code}' "https://127.0.0.1:$P/" 2>&1); rc=$?; echo "https $rc \${o:0:3}";; esac
else
  if (exec 3<>/dev/tcp/127.0.0.1/$P) 2>/dev/null; then echo "tcp 0 000"; else echo "tcp 7 000"; fi
fi
`;

/** Turn the probe's output lines ("http 0 200", "https 35 000", "tcp 7 000") into a verdict. Pure, so it can be tested. */
function classifyProbe(lines) {
  const tries = lines.map((l) => l.trim().split(/\s+/)).filter((x) => x.length >= 3).map(([scheme, rc, code]) => ({ scheme, rc: Number(rc), code }));
  const ok = tries.find((t) => t.rc === 0);
  if (ok) return ok.scheme === 'tcp'
    ? { level: 'ok', code: 'open', message: 'The port accepts connections on the server (curl is not installed there, so HTTP was not tested).' }
    : { level: 'ok', code: 'ok', message: `The app answers on the server: HTTP ${ok.code} (${ok.scheme}).`, status: Number(ok.code) };
  // the first attempt (plain HTTP) decides; the https retry only matters when it succeeded (handled above) or fails for a TLS reason of its own
  const last = tries.length > 1 && tries[tries.length - 1].rc === 60 ? tries[tries.length - 1] : tries[0];
  if (!last) return { level: 'bad', code: 'noresult', message: 'The test produced no result.' };
  const rc = last.rc;
  if (rc === 7) return { level: 'bad', code: 'refused', message: 'Nothing is listening on this port on the server (connection refused). The container is not publishing it, or Docker has not set it up.' };
  if (rc === 28) return { level: 'bad', code: 'timeout', message: 'The port did not answer within 6 seconds. The app may be overloaded or hanging.' };
  if (rc === 52 || rc === 56) return { level: 'bad', code: 'noreply', message: 'The port accepts connections but the app inside the container sends no HTTP answer. It may not be listening on the container port you mapped, may still be starting, or may not speak HTTP.' };
  if (rc === 35 || rc === 60) return { level: 'warn', code: 'tls', message: 'The port speaks TLS but the certificate or handshake failed from the server itself.' };
  return { level: 'bad', code: 'error', message: `The connection test failed (curl exit ${rc}).` };
}

/**
 * Listening TCP sockets from /proc/<pid>/net/tcp(6) (state 0A). Reading these for a container's main process shows what the app really
 * listens on INSIDE the container, with no tools needed in the image. -> [{port, loopback}] (a port bound on any interface wins over loopback).
 */
function parseProcNetTcp(text) {
  const by = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*\d+:\s+([0-9A-Fa-f]{8}|[0-9A-Fa-f]{32}):([0-9A-Fa-f]{4})\s+[0-9A-Fa-f:]+\s+0A\b/.exec(line);
    if (!m) continue;
    const addr = m[1].toUpperCase();
    const port = parseInt(m[2], 16);
    const loopback = addr.length === 8 ? addr.endsWith('7F') : (addr === '00000000000000000000000001000000' || /^0000000000000000FFFF0000.*7F$/.test(addr));
    const prev = by.get(port);
    by.set(port, { port, loopback: prev ? prev.loopback && loopback : loopback });
  }
  return [...by.values()].sort((a, b) => a.port - b.port);
}

/** What to tell the user, given what the app listens on inside the container and the container port that was mapped. */
function listenAdvice(listeners, hostPort, containerPort) {
  const open = listeners.filter((l) => !l.loopback).map((l) => l.port);
  const loop = listeners.filter((l) => l.loopback).map((l) => l.port);
  const here = listeners.find((l) => l.port === containerPort);
  if (!listeners.length) return { kind: 'none', text: 'Nothing is listening on any TCP port inside the container. The app is still starting, has crashed, or is not a network service. Read the logs below.' };
  if (here && here.loopback) return { kind: 'loopback', text: `The app listens on 127.0.0.1:${containerPort} inside the container, so Docker cannot reach it. Make it listen on 0.0.0.0 (often a HOST, BIND or listen-address setting), then run it again.` };
  if (here) return { kind: 'nothttp', text: `The app listens on port ${containerPort} but does not answer HTTP. It is probably not a web service (a database, cache or SSH, for example) or expects another protocol such as TLS. The port itself is working; this test cannot go further.` };
  if (open.length) return { kind: 'otherport', text: `The app listens on port ${open.join(', ')} inside the container, not ${containerPort}. Run it again with ${hostPort}:${open[0]} (hostPort:containerPort) in Create container.` };
  return { kind: 'loopback', text: `The app listens only on 127.0.0.1 (port ${loop.join(', ')}) inside the container, so Docker cannot reach it. Make it listen on 0.0.0.0, then run it again.` };
}

async function dockerProbe(host, id, port) {
  if (!DOCKER_ID_RE.test(id)) throw httpError(400, 'Invalid container id');
  const hostPort = Number(port);
  if (!Number.isInteger(hostPort) || hostPort < 1 || hostPort > 65535) throw httpError(400, 'Invalid port');
  const insp = await host.runPriv('docker', ['inspect', '--format', '{{json .}}', id], { timeout: 20000 });
  if (!insp.ok) throw httpError(404, 'No such container');
  const o = jsonLines(insp.stdout)[0] || {};
  const st = o.State || {};
  const bindings = (o.HostConfig || {}).PortBindings || {};
  const publishes = Object.entries(bindings).flatMap(([cport, list]) => (list || []).map((b) => ({ hostPort: Number(b.HostPort), containerPort: cport })));
  const checks = [];
  const running = !!st.Running && !st.Restarting;
  checks.push({ ok: running, label: 'Container is running', detail: running ? `Up since ${String(st.StartedAt || '').slice(0, 19).replace('T', ' ')}` : st.Restarting ? 'It keeps restarting (crash loop)' : `Status "${st.Status || 'unknown'}"${st.ExitCode !== undefined ? `, exit code ${st.ExitCode}` : ''}${st.OOMKilled ? ', killed for using too much memory' : ''}` });
  const mapped = publishes.find((p) => p.hostPort === hostPort);
  checks.push({ ok: !!mapped, label: `Port ${hostPort} is published by the container`, detail: mapped ? `${hostPort} → ${mapped.containerPort}` : (publishes.length ? `It publishes: ${publishes.map((p) => `${p.hostPort} → ${p.containerPort}`).join(', ')}` : 'It publishes no ports') });
  let verdict;
  let probeRaw = '';
  if (!running) verdict = { level: 'bad', code: 'notrunning', message: st.Restarting ? 'The container keeps restarting, so the port is only up for moments. Read the logs below.' : 'The container is not running. Start it, and read the logs below if it stops again.' };
  else if (!mapped) verdict = { level: 'bad', code: 'notpublished', message: `This container does not publish port ${hostPort}. Run it again with a port mapping (hostPort:containerPort).` };
  else {
    const r = await host.run('bash', ['-s'], { stdin: PROBE_SCRIPT(hostPort), timeout: 25000 });
    probeRaw = r.stdout;
    verdict = classifyProbe(r.stdout.split('\n').filter(Boolean));
    checks.push({ ok: verdict.level === 'ok', label: 'HTTP request from the server to 127.0.0.1:' + hostPort, detail: verdict.message });
  }
  let logs = '';
  if (verdict.level !== 'ok') {
    const l = await host.runPriv('docker', ['logs', '--tail', '15', id], { timeout: 15000 });
    logs = (l.stdout + l.stderr).trim().slice(-4000);
  }
  // the image's declared ports (EXPOSE): if the mapping points elsewhere, that is the most likely mistake
  // (read from the IMAGE: publishing a port also adds it to the container's own exposed list)
  let exposed = [];
  if (verdict.level !== 'ok' && /^sha256:[0-9a-f]{64}$/.test(String(o.Image || ''))) {
    const im = await host.runPriv('docker', ['image', 'inspect', '--format', '{{json .Config.ExposedPorts}}', o.Image], { timeout: 15000 });
    try { exposed = Object.keys(JSON.parse(im.stdout.trim()) || {}).filter((x) => /\/tcp$/.test(x)).map((x) => Number(x.split('/')[0])); } catch { exposed = []; }
  }
  const mappedC = mapped ? Number(String(mapped.containerPort).split('/')[0]) : null;
  // what the app really listens on inside the container (kernel socket table of its network namespace)
  let inside = null;
  const pid = Number(st.Pid);
  if (running && mapped && verdict.level !== 'ok' && Number.isInteger(pid) && pid > 0) {
    const t = await host.runPriv('cat', [`/proc/${pid}/net/tcp`, `/proc/${pid}/net/tcp6`], { timeout: 10000 });
    if (t.stdout) inside = parseProcNetTcp(t.stdout);
  }
  let insideAdvice = null;
  if (inside) {
    insideAdvice = listenAdvice(inside, hostPort, mappedC);
    checks.push({ ok: insideAdvice.kind === 'nothttp', label: 'Ports the app listens on inside the container', detail: inside.length ? inside.map((l) => `${l.port} (${l.loopback ? 'only 127.0.0.1, unreachable from outside' : 'all interfaces'})`).join(', ') : 'none' });
    if (insideAdvice.kind === 'nothttp') verdict = { level: 'warn', code: 'nothttp', message: `The app listens on port ${mappedC} but does not answer HTTP, so it is probably not a web service.` };
  }
  const portHint = insideAdvice ? insideAdvice.text : (verdict.code === 'noreply' || verdict.code === 'refused') && mapped && exposed.length && !exposed.includes(mappedC)
    ? `The image declares port ${exposed.join(', ')} but this container maps ${hostPort} to ${mappedC}. Try ${hostPort}:${exposed[0]} (hostPort:containerPort) in Create container.` : '';
  const advice = portHint || (verdict.level === 'ok'
    ? `It works on the server. If your browser still cannot open it, allow inbound TCP port ${hostPort} in the server's security group / firewall${mapped && /^127\./.test(String(((bindings[mapped.containerPort] || [])[0] || {}).HostIp || '')) ? ' and publish it on 0.0.0.0 instead of 127.0.0.1' : ''}.`
    : '');
  return { verdict, checks, logs, advice, raw: probeRaw.trim() };
}

// ======================= Files =======================

class FileManager {
  constructor(host, root) {
    this.host = host;
    this.fs = host.fs;
    this.root = path.posix.resolve('/', root || '/');
    this.rootSep = this.root.endsWith('/') ? this.root : this.root + '/';
  }

  inside(abs) { return abs === this.root || abs.startsWith(this.rootSep); }

  /** Resolve a client-supplied path under the root, rejecting traversal and symlink escapes. */
  async resolve(rel, { mustExist = true } = {}) {
    const clean = String(rel || '').replace(/\0/g, '');
    const abs = path.posix.resolve(this.root, '.' + '/' + clean);
    if (!this.inside(abs)) throw httpError(400, 'Path is outside the allowed root');
    let realRoot;
    try { realRoot = await this.fs.realpath(this.root); } catch { throw httpError(404, `File manager root ${this.root} does not exist on this server`); }
    let real;
    try { real = await this.fs.realpath(mustExist ? abs : path.posix.dirname(abs)); } catch (e) {
      throw httpError(e.code === 'EACCES' ? 403 : 404, e.code === 'EACCES' ? 'Permission denied' : 'Not found');
    }
    const rr = realRoot.endsWith('/') ? realRoot : realRoot + '/';
    if (real !== realRoot && !real.startsWith(rr)) throw httpError(400, 'Path escapes the allowed root');
    return abs;
  }

  rel(abs) { return abs === this.root ? '/' : '/' + path.posix.relative(this.root, abs); }

  async list(rel) {
    const abs = await this.resolve(rel);
    const st = await this.fs.stat(abs);
    if (st.type !== 'dir') throw httpError(400, 'Not a directory');
    const entries = await this.fs.readdir(abs);
    entries.sort((a, b) => (a.type === 'dir') === (b.type === 'dir') ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1);
    return { path: this.rel(abs), root: this.root, entries };
  }

  async read(rel, maxBytes = 2 * 1024 * 1024) {
    const abs = await this.resolve(rel);
    const st = await this.fs.stat(abs);
    if (st.type !== 'file') throw httpError(400, 'Not a file');
    if (st.size > maxBytes) throw httpError(413, `File is larger than ${maxBytes / 1024 / 1024} MB; download it instead`);
    const buf = await this.fs.readFile(abs);
    if (buf.includes(0)) throw httpError(415, 'Binary file; download it instead');
    return { path: this.rel(abs), size: st.size, content: buf.toString('utf8') };
  }

  async write(rel, content) {
    if (typeof content !== 'string') throw httpError(400, 'content must be a string');
    const abs = await this.resolve(rel, { mustExist: false });
    await this.fs.writeFile(abs, content);
    return { ok: true };
  }

  async mkdir(rel) {
    const abs = await this.resolve(rel, { mustExist: false });
    await this.fs.mkdir(abs);
    return { ok: true };
  }

  async rename(from, to) {
    const a = await this.resolve(from);
    const b = await this.resolve(to, { mustExist: false });
    if (a === this.root) throw httpError(400, 'Cannot move the root');
    await this.fs.rename(a, b);
    return { ok: true };
  }

  async remove(rel) {
    const abs = await this.resolve(rel);
    if (abs === this.root) throw httpError(400, 'Cannot delete the root');
    await this.fs.rm(abs);
    return { ok: true };
  }

  async chmod(rel, mode) {
    if (!/^[0-7]{3,4}$/.test(String(mode))) throw httpError(400, 'Invalid mode');
    const abs = await this.resolve(rel);
    await this.fs.chmod(abs, parseInt(mode, 8));
    return { ok: true };
  }

  async downloadStream(rel) {
    const abs = await this.resolve(rel);
    const st = await this.fs.stat(abs);
    if (st.type !== 'file') throw httpError(400, 'Not a file');
    return { abs, size: st.size, name: path.posix.basename(abs), stream: this.fs.createReadStream(abs) };
  }

  async upload(dirRel, name, req, limit) {
    if (!name || /[\\/\0]/.test(name) || name === '.' || name === '..') throw httpError(400, 'Invalid file name');
    const dir = await this.resolve(dirRel);
    if ((await this.fs.stat(dir)).type !== 'dir') throw httpError(400, 'Target is not a directory');
    const target = path.posix.join(dir, name);
    const tmp = `${target}.upload-${process.pid}-${Date.now()}`;
    let size = 0;
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        if (size > limit) cb(httpError(413, 'Upload too large')); else cb(null, chunk);
      },
    });
    req.on('error', (e) => counter.destroy(e));
    try {
      await this.fs.writeFrom(tmp, req.pipe(counter));
    } catch (e) {
      await this.fs.rm(tmp).catch(() => {});
      throw e;
    }
    await this.fs.rename(tmp, target);
    return { ok: true, size };
  }
}

// ======================= Logs =======================

const UNIT_FILTER_RE = /^[a-zA-Z0-9@._:\\-]{1,200}$/;
const PRIORITIES = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug', '0', '1', '2', '3', '4', '5', '6', '7'];

function filterLines(text, q) {
  if (!q) return text;
  const needle = String(q).toLowerCase();
  return text.split('\n').filter((l) => l.toLowerCase().includes(needle)).join('\n');
}

class LogReader {
  constructor(host, dirs) {
    this.host = host;
    this.dirs = dirs.map((d) => path.posix.resolve(d));
  }

  async sources() {
    const files = [];
    for (const dir of this.dirs) {
      const r = await this.host.runPriv('find', [dir, '-maxdepth', '2', '-type', 'f', '-printf', '%p\t%s\t%T@\n'], { timeout: 15000 });
      for (const line of r.stdout.split('\n')) {
        const [p, size, mtime] = line.split('\t');
        if (p && /^\d+$/.test(size)) files.push({ path: p, size: +size, mtime: Math.round(parseFloat(mtime) * 1000) });
      }
    }
    files.sort((a, b) => b.mtime - a.mtime);
    const j = await this.host.run('journalctl', ['--version']);
    return { journal: !j.missing && j.ok, files: files.slice(0, 500) };
  }

  async file(p, lines = 300, q = '') {
    const rp = await this.host.runPriv('realpath', ['-e', '--', String(p || '')]);
    const real = rp.stdout.trim();
    if (!rp.ok || !real) throw httpError(404, 'Not found');
    if (!this.dirs.some((d) => real.startsWith(d + '/'))) throw httpError(403, 'File is outside the allowed log directories');
    if (/\.(gz|xz|bz2|zip|zst)$/.test(real)) throw httpError(415, 'Compressed logs are not supported');
    const n = Math.max(1, Math.min(5000, Number(lines) || 300));
    const r = await this.host.runPriv('tail', ['-c', String(2 * 1024 * 1024), '--', real], { timeout: 20000, maxBuffer: 4 * 1024 * 1024 });
    if (!r.ok) throw httpError(/denied/i.test(r.stderr) ? 403 : 500, r.stderr.trim() || 'Could not read log file');
    return { output: filterLines(r.stdout, q).replace(/\n+$/, '').split('\n').slice(-n).join('\n') };
  }

  async journal({ unit, lines = 300, priority, q, since } = {}) {
    const n = Math.max(1, Math.min(5000, Number(lines) || 300));
    const args = ['--no-pager', '-o', 'short-iso', '-n', String(n)];
    if (unit) {
      if (!UNIT_FILTER_RE.test(unit)) throw httpError(400, 'Invalid unit');
      args.push('-u', unit);
    }
    if (priority) {
      if (!PRIORITIES.includes(String(priority))) throw httpError(400, 'Invalid priority');
      args.push('-p', String(priority));
    }
    if (since) {
      const SINCE = { '1h': '1 hour ago', '24h': '24 hours ago', '7d': '7 days ago' };
      if (!SINCE[since]) throw httpError(400, 'since must be 1h, 24h or 7d');
      args.push('--since', SINCE[since]);
    }
    const r = await this.host.runPriv('journalctl', args, { timeout: 20000 });
    if (r.missing) throw httpError(501, 'journalctl is not available on this server');
    return { output: filterLines(r.stdout || r.stderr, q) };
  }
}

// ======================= Cron =======================

const CRON_HINT = 'cronie is not installed (Amazon Linux 2023 does not ship it). Install it: sudo dnf install -y cronie && sudo systemctl enable --now crond';

async function readCrontab(host) {
  const r = await host.run('crontab', ['-l']);
  if (r.missing) return { available: false, content: '', hint: CRON_HINT };
  // the server's own clock and time zone: cron runs on it, so "next run" must be worked out on it
  const d = await host.run('date', ['+%Y-%m-%dT%H:%M:%S|%Z|%z']).catch(() => null);
  const m = d && d.ok ? /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\|([^|]*)\|([+-]\d{4})$/.exec(d.stdout.trim()) : null;
  return { available: true, content: r.ok ? r.stdout : '', now: m ? { wall: m[1], zone: m[2], offset: m[3] } : null };
}

function validateCrontab(content) {
  const errors = [];
  String(content).split('\n').forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return;
    if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(t)) return;
    if (/^@(reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)\s+\S+/.test(t)) return;
    const parts = t.split(/\s+/);
    if (parts.length < 6 || !parts.slice(0, 5).every((f) => /^[\d*,/\-A-Za-z?LW#]+$/.test(f))) {
      errors.push(`Line ${i + 1}: expected "m h dom mon dow command"`);
    }
  });
  return errors;
}

async function writeCrontab(host, content) {
  const errors = validateCrontab(content);
  if (errors.length) throw httpError(400, errors.join('\n'));
  const body = String(content).replace(/\r\n/g, '\n').replace(/\n*$/, '\n');
  const r = await host.run('crontab', ['-'], { stdin: body });
  if (r.missing) throw httpError(501, 'crontab is not available');
  if (!r.ok) throw httpError(400, r.stderr.trim() || 'crontab rejected the file');
  return { ok: true };
}

module.exports = {
  listServices, serviceAction, serviceStatus, parseUnits, UNIT_RE,
  dockerOverview, dockerAction, dockerLogs, dockerRun, dockerRunArgs, dockerRemoveImage, dockerImageScript, dockerVolumes, dockerVolumeSizes, parseMountUsers, dockerNetworks, dockerStats, dockerExec, dockerDiskUsage, dockerPrune, dockerPruneArgs, dockerLimits, dockerUpdate, dockerUpdateArgs, parseMemory, dockerProbe, classifyProbe, parseProcNetTcp, listenAdvice, dockerInspect, dockerVolumeAction, dockerNetworkAction,
  FileManager, LogReader, filterLines,
  readCrontab, writeCrontab, validateCrontab,
};
