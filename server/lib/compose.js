'use strict';
/**
 * Docker Compose projects on a managed server.
 * Panel-managed projects live in <composeDir>/<name>/ as compose.yaml (+ .env, mode 0600). Other compose projects that are
 * already running on the server are listed too and can be stopped / started / restarted / taken down (via their labels).
 * Every value is validated, and anything that reaches a shell goes through shq().
 */
const { httpError } = require('./auth');
const { shq } = require('./host');

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const SERVICE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
const MAX_YAML = 256 * 1024;
const MAX_ENV = 64 * 1024;
// actions on panel-managed projects / on foreign (already running) projects
const MANAGED_ACTIONS = ['up', 'recreate', 'pull', 'build', 'down', 'stop', 'start', 'restart', 'delete'];
const FOREIGN_ACTIONS = ['down', 'stop', 'start', 'restart'];

const jsonRows = (text) => {
  const t = String(text || '').trim();
  if (!t) return [];
  if (t.startsWith('[')) { try { return JSON.parse(t); } catch { return []; } }
  return t.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
};

function projectName(v) {
  const n = String(v || '').trim();
  if (!NAME_RE.test(n)) throw httpError(400, 'Project name: lowercase letters, digits, - and _ (start with a letter or digit, max 63)');
  return n;
}
function serviceName(v) {
  if (v === undefined || v === null || v === '') return '';
  const s = String(v);
  if (!SERVICE_RE.test(s)) throw httpError(400, 'Invalid service name');
  return s;
}

class ComposeManager {
  constructor({ config }) { this.config = config; }

  dir(name) { return `${this.config.composeDir.replace(/\/+$/, '')}/${projectName(name)}`; }

  async status(host) {
    const v = await host.runPriv('docker', ['compose', 'version', '--short'], { timeout: 20000 });
    if (v.ok) return { docker: true, compose: true, version: v.stdout.trim() };
    const d = await host.runPriv('docker', ['--version'], { timeout: 20000 });
    return { docker: d.ok, compose: false, version: '' };
  }

  async isManaged(host, name) {
    const r = await host.runPriv('test', ['-f', `${this.dir(name)}/compose.yaml`], { timeout: 15000 });
    return r.ok;
  }

  async list(host) {
    const st = await this.status(host);
    if (!st.compose) return { ...st, projects: [] };
    const [ls, managed] = await Promise.all([
      host.runPriv('docker', ['compose', 'ls', '--all', '--format', 'json'], { timeout: 30000 }),
      host.runPriv('bash', ['-c', `d=${shq(this.config.composeDir)}; for p in "$d"/*/; do [ -f "$p/compose.yaml" ] && basename "$p"; done; true`], { timeout: 15000 }),
    ]);
    const map = new Map();
    for (const m of managed.stdout.split('\n').map((x) => x.trim()).filter((x) => NAME_RE.test(x))) map.set(m, { name: m, status: 'not created', managed: true });
    for (const p of jsonRows(ls.stdout)) {
      const name = p.Name;
      if (!name) continue;
      const cur = map.get(name);
      map.set(name, { name, status: p.Status || '', managed: !!cur, files: p.ConfigFiles || '' });
    }
    return { ...st, projects: [...map.values()].sort((a, b) => a.name.localeCompare(b.name)) };
  }

  async ps(host, name) {
    const r = await host.runPriv('docker', ['compose', '-p', projectName(name), 'ps', '-a', '--format', 'json'], { timeout: 30000 });
    if (!r.ok) throw httpError(400, (r.stderr || 'docker compose failed').trim().slice(-500));
    return {
      services: jsonRows(r.stdout).map((o) => ({
        name: o.Name, service: o.Service, image: o.Image, state: o.State, health: o.Health || '', status: o.Status || '',
        ports: typeof o.Ports === 'string' ? o.Ports : (o.Publishers || []).filter((p) => p.PublishedPort).map((p) => `${p.URL ? p.URL + ':' : ''}${p.PublishedPort}->${p.TargetPort}/${p.Protocol}`).join(', '),
      })),
    };
  }

  async readFiles(host, name) {
    const dir = this.dir(name);
    const y = await host.runPriv('cat', [`${dir}/compose.yaml`], { timeout: 15000 });
    if (!y.ok) throw httpError(404, 'This project is not managed by the panel (no compose.yaml in its folder)');
    const e = await host.runPriv('cat', [`${dir}/.env`], { timeout: 15000 });
    return { name, dir, yaml: y.stdout, env: e.ok ? e.stdout : '' };
  }

  /** Write compose.yaml / .env after `docker compose config` accepts them; the old files stay if validation fails. */
  async saveFiles(host, name, { yaml, env = '', create = false }) {
    const dir = this.dir(name);
    yaml = String(yaml || ''); env = String(env || '');
    if (!yaml.trim()) throw httpError(400, 'compose.yaml is empty');
    if (yaml.length > MAX_YAML) throw httpError(400, 'compose.yaml is too large (256 KB max)');
    if (env.length > MAX_ENV) throw httpError(400, '.env is too large (64 KB max)');
    if (/\0/.test(yaml + env)) throw httpError(400, 'Files must be text');
    const b64 = (t) => Buffer.from(t, 'utf8').toString('base64');
    const script = `set -e
D=${shq(dir)}
${create ? '[ ! -e "$D" ] || { echo "A project with this name already exists"; exit 9; }' : '[ -f "$D/compose.yaml" ] || { echo "Project not found"; exit 9; }'}
mkdir -p "$D"
umask 077
# validate in a staging folder that holds the files under their REAL names, so ./.env, env_file: .env and variable references resolve against the NEW contents
STAGE=$(mktemp -d "$D/.stage.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT
printf %s ${shq(b64(yaml))} | base64 -d > "$STAGE/compose.yaml"
printf %s ${shq(b64(env))} | base64 -d > "$STAGE/.env"
VALID=skipped
if docker compose version >/dev/null 2>&1; then
  if ! OUT=$(cd "$STAGE" && docker compose -p ${shq(name)} config -q 2>&1); then
    rm -rf "$STAGE"; ${create ? 'rmdir "$D" 2>/dev/null || true;' : ''}
    printf '%s\\n' "$OUT" | sed "s#$STAGE/##g"; exit 8
  fi
  VALID=ok
fi
mv "$STAGE/compose.yaml" "$D/compose.yaml"
mv "$STAGE/.env" "$D/.env"
chmod 644 "$D/compose.yaml"; chmod 600 "$D/.env"
echo "validated=$VALID"
`;
    const r = await host.runPriv('bash', ['-s'], { stdin: script, timeout: 60000 });
    if (r.ok) return { ok: true, validated: /validated=ok/.test(r.stdout) };
    const msg = (r.stdout + r.stderr).trim().slice(-800);
    throw httpError(r.code === 9 ? 409 : 400, r.code === 8 ? `Compose rejected the files, nothing was changed:\n${msg}` : msg || 'Could not save the project');
  }

  /** Script for the live job runner. */
  actionScript({ useSudo }, name, action, { managed, service = '', removeVolumes = false } = {}) {
    name = projectName(name);
    service = serviceName(service);
    const allowed = managed ? MANAGED_ACTIONS : FOREIGN_ACTIONS;
    if (!allowed.includes(action)) throw httpError(400, managed ? 'Unknown action' : `Only ${FOREIGN_ACTIONS.join(', ')} are available for projects the panel does not manage`);
    const sudo = useSudo ? 'sudo -n ' : '';
    const dc = `${sudo}docker compose --ansi never -p ${shq(name)}`;
    const svc = service ? ` ${shq(service)}` : '';
    const dir = this.dir(name);
    const head = `set -e
command -v docker >/dev/null 2>&1 || { echo "!! Docker is not installed on this server"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "!! Docker Compose is not installed on this server"; exit 1; }
${managed ? `cd ${shq(dir)}\n` : ''}`;
    const body = {
      up: `${dc} up -d --remove-orphans${svc}`,
      recreate: `${dc} up -d --force-recreate --remove-orphans${svc}`,
      pull: `${dc} pull${svc}`,
      build: `${dc} build${svc}`,
      down: `${dc} down --remove-orphans${removeVolumes ? ' -v' : ''}`,
      stop: `${dc} stop${svc}`,
      start: `${dc} start${svc}`,
      restart: `${dc} restart${svc}`,
      delete: `${dc} down --remove-orphans${removeVolumes ? ' -v' : ''}\ncd /\n${sudo}rm -rf -- ${shq(dir)}`,
    }[action];
    return `${head}${body}\necho\necho "Done."\n`;
  }

  async logs(host, name, { service = '', lines = 200 } = {}) {
    const n = Math.max(1, Math.min(2000, Number(lines) || 200));
    const args = ['compose', '--ansi', 'never', '-p', projectName(name), 'logs', '--no-color', '--timestamps', '--tail', String(n)];
    const s = serviceName(service);
    if (s) args.push(s);
    const r = await host.runPriv('docker', args, { timeout: 30000 });
    return { output: (r.stdout + r.stderr).slice(-500_000) };
  }
}

module.exports = { ComposeManager, NAME_RE, MANAGED_ACTIONS, FOREIGN_ACTIONS, jsonRows };
