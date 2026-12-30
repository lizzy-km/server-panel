'use strict';
/**
 * Content generation with Claude Code on a managed server: a prompt goes in, text comes back. It is saved as a file on that server
 * (~/claude-content/), in the panel's records and, when one is chosen, in a database on that server. Claude gets no tools, so it cannot read, change or run anything.
 *
 * The panel never sees or stores a Claude credential: Anthropic does not allow third-party apps to collect claude.ai tokens. The person
 * signs in on the server with Claude Code's own `claude auth login`, and Claude Code keeps that sign-in there, for that SSH user.
 */
const crypto = require('crypto');
const { httpError } = require('./auth');

const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
const FOLDER = 'claude-content';
const SYSTEM = 'You write content. Reply with only the requested content, with no preamble or closing remarks.';
const FLAGS = `-p --output-format text --system-prompt '${SYSTEM}' --tools "" --strict-mcp-config --setting-sources user --disallowedTools "mcp__*"`;
const TIMEOUT_S = 10 * 60;
const MAX_CONTENT = 512 * 1024;
const KEEP = 100;

// no leading "-" and no "=", so the name can never be read as an option or a connection string by mysql / psql
const DB_RE = /^[A-Za-z0-9_][A-Za-z0-9_$-]{0,62}$/;
const TABLE = 'claude_content';

/** Where else to save, or null for nowhere. */
function dbTarget(input) {
  if (!input || (!input.engine && !input.database)) return null;
  const engine = String(input.engine); const database = String(input.database || '');
  if (engine !== 'mysql' && engine !== 'postgres') throw httpError(400, 'engine must be mysql or postgres');
  if (!DB_RE.test(database) || ['mysql', 'information_schema', 'performance_schema', 'sys', 'postgres', 'template0', 'template1'].includes(database.toLowerCase())) throw httpError(400, 'Choose one of your own databases');
  return { engine, database };
}

/** Create the panel's own table if needed and add one row. Text goes in as hex, so nothing in it can act as SQL. */
function insertSql(engine, rec) {
  const hex = (s) => Buffer.from(String(s).replace(/\0/g, ''), 'utf8').toString('hex');
  const values = [rec.id, rec.title, rec.prompt, rec.content, rec.user];
  const when = new Date(rec.createdAt).toISOString();
  if (engine === 'mysql') {
    const v = values.map((x) => `CONVERT(X'${hex(x)}' USING utf8mb4)`);
    return `SET NAMES utf8mb4;
CREATE TABLE IF NOT EXISTS ${TABLE} (id CHAR(36) NOT NULL PRIMARY KEY, title VARCHAR(255) NOT NULL, prompt MEDIUMTEXT NOT NULL, content MEDIUMTEXT NOT NULL, created_by VARCHAR(255) NOT NULL, created_at DATETIME NOT NULL) CHARACTER SET utf8mb4;
INSERT IGNORE INTO ${TABLE} (id, title, prompt, content, created_by, created_at) VALUES (${v.join(', ')}, '${when.slice(0, 19).replace('T', ' ')}');
`;
  }
  const v = values.slice(1).map((x) => `convert_from(decode('${hex(x)}', 'hex'), 'UTF8')`);
  // a new table is handed to the database's owner, so the app that uses the database can read it
  return `SET client_min_messages TO warning;
DO $$ BEGIN IF to_regclass('public.${TABLE}') IS NULL THEN
  CREATE TABLE public.${TABLE} (id uuid PRIMARY KEY, title text NOT NULL, prompt text NOT NULL, content text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL);
  EXECUTE format('ALTER TABLE public.${TABLE} OWNER TO %I', (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()));
END IF; END $$;
INSERT INTO public.${TABLE} (id, title, prompt, content, created_by, created_at) VALUES ('${rec.id}', ${v.join(', ')}, '${when}') ON CONFLICT (id) DO NOTHING;
`;
}

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'content';

/** The script sent over stdin. It prints only the content when it works, and only the error when it does not. */
function generateScript({ file, prompt }) {
  const end = `PANEL_PROMPT_${crypto.randomBytes(12).toString('hex')}`;
  return `${PATH_LINE}
command -v claude >/dev/null 2>&1 || { echo "Claude Code is not installed for this user"; exit 127; }
umask 077
work="$(mktemp -d)" || exit 1
trap 'rm -rf "$work"' EXIT
cd "$work" || exit 1
timeout -k 10 ${TIMEOUT_S} claude ${FLAGS} >out 2>err <<'${end}'
${prompt}
${end}
code=$?
if [ $code != 0 ] || [ ! -s out ]; then cat out err; [ $code != 0 ] || code=1; exit $code; fi
${file ? `mkdir -p "$HOME/${FOLDER}" && cp out "$HOME/${FOLDER}/${file}" || { echo "Could not save the file on the server"; exit 1; }\n` : ''}cat out
`;
}

const installScript = () => `set -e
f="$(mktemp)"
trap 'rm -f "$f"' EXIT
echo "==> Downloading the official Claude Code installer"
curl -fsSL https://claude.ai/install.sh -o "$f"
bash "$f"
${PATH_LINE}
echo "==> Installed: $(claude --version)"
`;

const STATUS_SCRIPT = `${PATH_LINE}
echo "user=$(id -un)"
echo "mem=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null)"
if command -v claude >/dev/null 2>&1; then
  echo "version=$(claude --version 2>/dev/null | head -n 1)"
  echo "auth=$(claude auth status 2>/dev/null | tr -d '\\n')"
fi
`;

class ClaudeManager {
  constructor({ store, servers, runner, databases }) {
    this.store = store;
    this.databases = databases;
    this.servers = servers;
    this.runner = runner;
    this.running = new Set(); // ids of generations in progress
    this.installs = new Map(); // install job id -> status
  }

  get items() { return this.store.data.claudeContent; }

  list(serverId) {
    for (const r of this.items) if (r.status === 'running' && !this.running.has(r.id)) { r.status = 'failed'; r.content = 'The panel restarted before this finished.'; }
    return this.items.filter((r) => r.serverId === serverId);
  }

  async status(host) {
    const r = await host.run('bash', ['-c', STATUS_SCRIPT], { timeout: 30000 });
    if (!r.ok) throw httpError(502, `Could not check Claude Code: ${clip(r.stderr || r.stdout, 200)}`);
    const v = Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    let auth = {};
    try { auth = JSON.parse(v.auth || '{}'); } catch { /* an older version without JSON output */ }
    return { installed: v.version !== undefined, version: v.version || null, user: v.user || null, memoryMb: Number(v.mem) || null, signedIn: auth.loggedIn === true, authMethod: auth.authMethod || null, plan: auth.subscriptionType || null };
  }

  async install(serverId) {
    const host = this.servers.entry(serverId).host;
    await host.connect();
    const id = crypto.randomUUID();
    this.installs.set(id, 'running');
    this.runner.run({ id, host, script: installScript(), timeout: 15 * 60 * 1000 })
      .then((r) => this.installs.set(id, r.code === 0 ? 'success' : 'failed'), (e) => { this.runner.append(id, `\n!! ${e.message}\n`); this.installs.set(id, 'failed'); });
    return { id };
  }

  async generate(serverId, input, user) {
    const prompt = String(input.prompt || '').replace(/\r\n?/g, '\n').trim();
    if (!prompt || prompt.length > 20000 || prompt.includes('\0')) throw httpError(400, 'Write a prompt (up to 20,000 characters)');
    const title = clip(input.title || prompt, 80);
    const target = dbTarget(input.db);
    if (this.items.some((r) => r.serverId === serverId && this.running.has(r.id))) throw httpError(409, 'Claude is already writing on this server');
    const host = this.servers.entry(serverId).host;
    const id = crypto.randomUUID();
    const file = `${new Date().toISOString().slice(0, 10)}-${slug(title)}-${id.slice(0, 8)}.md`;
    const rec = { id, serverId, title, prompt, file, path: `~/${FOLDER}/${file}`, content: '', db: target, dbSaved: false, dbError: null, user, status: 'running', createdAt: new Date().toISOString() };
    this.running.add(id);
    this.items.unshift(rec);
    this.items.length = Math.min(this.items.length, KEEP); // the files stay on the server
    try { await host.connect(); } catch (e) {
      this.running.delete(id);
      this.store.data.claudeContent = this.items.filter((r) => r.id !== id);
      throw e;
    }
    this.store.save();
    let out = '';
    const done = async (ok, text) => {
      rec.content = text.slice(0, MAX_CONTENT);
      if (ok && rec.db) await this.insert(rec); // still "running" until the row is in, so the page does not show a half result
      this.running.delete(id);
      rec.status = ok ? 'success' : 'failed';
      this.store.save();
    };
    host.stream('bash -s', { stdin: generateScript({ file, prompt }), timeout: (TIMEOUT_S + 60) * 1000, onData: (d) => { if (out.length < MAX_CONTENT) out += d; } })
      .then((r) => {
        if (r.code === 0 && !r.timedOut) done(true, out);
        else done(false, out.trim() || r.error || (r.timedOut || r.code === 124 ? 'Timed out' : `Failed (exit ${r.code})`));
      }, (e) => done(false, e.message));
    return rec;
  }

  /** Text for the person to look over: nothing is saved. */
  async draft(serverId, prompt) {
    const host = this.servers.entry(serverId).host;
    const r = await host.run('bash', ['-s'], { stdin: generateScript({ prompt }), timeout: 5 * 60 * 1000 });
    if (!r.ok) throw httpError(400, clip(r.stdout || r.stderr, 300) || 'Claude did not answer');
    return r.stdout.trim();
  }

  /** A database failure is recorded on the entry: the content itself is already saved and can be sent again. */
  async insert(rec) {
    try {
      await this.databases.sql(this.servers.entry(rec.serverId).host, rec.db.engine, insertSql(rec.db.engine, rec), { db: rec.db.database });
      rec.dbSaved = true; rec.dbError = null;
    } catch (e) { rec.dbSaved = false; rec.dbError = clip(e.message, 300); }
  }

  /** Put an already generated entry into a database. */
  async saveToDb(serverId, id, input) {
    const rec = this.items.find((r) => r.id === id && r.serverId === serverId);
    if (!rec) throw httpError(404, 'Not found');
    if (rec.status !== 'success') throw httpError(409, 'There is no finished content to save');
    const target = dbTarget(input);
    if (!target) throw httpError(400, 'Choose a database');
    rec.db = target;
    await this.insert(rec);
    this.store.save();
    if (!rec.dbSaved) throw httpError(400, rec.dbError);
    return rec;
  }

  async remove(serverId, id) {
    const rec = this.items.find((r) => r.id === id && r.serverId === serverId);
    if (!rec) throw httpError(404, 'Not found');
    if (this.running.has(id)) throw httpError(409, 'It is still being written');
    const host = this.servers.entry(serverId).host;
    const r = await host.run('bash', ['-c', `rm -f -- "$HOME/${FOLDER}/$1"`, 'bash', rec.file], { timeout: 15000 });
    if (!r.ok) throw httpError(502, `Could not delete the file: ${clip(r.stderr, 200)}`);
    this.store.data.claudeContent = this.items.filter((x) => x.id !== id);
    this.store.save();
  }

  async signOut(host) {
    const r = await host.run('bash', ['-c', `${PATH_LINE}\nclaude auth logout`], { timeout: 30000 });
    if (!r.ok) throw httpError(502, clip(r.stderr || r.stdout, 200) || 'Could not sign out');
  }

  forgetServer(serverId) {
    this.store.data.claudeContent = this.items.filter((x) => x.serverId !== serverId);
    this.store.save();
  }
}

module.exports = { ClaudeManager, insertSql, FLAGS };
