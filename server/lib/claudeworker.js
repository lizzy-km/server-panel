'use strict';
/**
 * A queue for a backend: it inserts a prompt into claude_jobs (MariaDB / MySQL on the managed server), a small systemd service on that
 * server runs it with Claude Code and writes the answer back to the row. One job at a time.
 *
 * The worker signs in one of two ways:
 *  - 'key': an Anthropic API key, written to a root-only file on the server and not kept by the panel. Needed when the prompts come
 *    from an app's users (Anthropic's terms do not allow serving them from a Pro / Max plan).
 *  - 'plan': the sign-in already made on the server with `claude auth login`, for the plan owner's own jobs. The panel never sees it.
 * The worker's database user can only read and update claude_jobs.
 */
const crypto = require('crypto');
const { httpError } = require('./auth');
const { PRIV } = require('./scripts');
const { FLAGS } = require('./claude');

const UNIT = 'panel-claude-worker.service';
const PATHS = { unit: `/etc/systemd/system/${UNIT}`, env: '/etc/panel-claude-worker.env', bin: '/usr/local/lib/panel-claude-worker.sh' };
const DB_USER = 'claude_worker';
const DB_RE = /^[A-Za-z0-9_][A-Za-z0-9_$-]{0,62}$/;
const KEY_RE = /^sk-ant-api[A-Za-z0-9_-]{10,300}$/;
const SYSTEM_DBS = ['mysql', 'information_schema', 'performance_schema', 'sys'];

const TABLE_SQL = `CREATE TABLE IF NOT EXISTS claude_jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  prompt MEDIUMTEXT NOT NULL,
  status ENUM('pending','running','done','failed') NOT NULL DEFAULT 'pending',
  result MEDIUMTEXT,
  error TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY pending (status, id)
) CHARACTER SET utf8mb4;`;

/** The service's program. No secrets in it: they come from the environment file. Text goes back to the database as hex. */
const WORKER_SCRIPT = `#!/usr/bin/env bash
# Installed by Server Panel: runs the prompts in claude_jobs, one at a time.
set -u
db() { mysql -u ${DB_USER} -D "$DB_NAME" -N -B --raw --default-character-set=utf8mb4 "$@"; }
hex() { head -c "$2" "$1" | od -An -v -tx1 | tr -d ' \\n'; }
work="$(mktemp -d)" || exit 1
trap 'rm -rf "$work"' EXIT
cd "$work" || exit 1
# a job left "running" was cut off by a restart: say so instead of leaving the backend waiting
until db -e "UPDATE claude_jobs SET status='failed', error='The worker restarted while running this job' WHERE status='running'"; do sleep 5; done
while true; do
  id="$(db -e "SELECT id FROM claude_jobs WHERE status='pending' ORDER BY id LIMIT 1")" || { sleep 5; continue; }
  case "$id" in ''|*[!0-9]*) sleep "\${POLL_SECONDS:-3}"; continue;; esac
  claimed="$(db -e "UPDATE claude_jobs SET status='running' WHERE id=$id AND status='pending'; SELECT ROW_COUNT()")"
  [ "$claimed" = 1 ] || continue
  db -e "SELECT prompt FROM claude_jobs WHERE id=$id" >prompt || { sleep 5; continue; }
  env -u MYSQL_PWD timeout -k 10 600 "$CLAUDE_BIN" ${FLAGS} <prompt >out 2>err
  code=$?
  if [ $code = 0 ] && [ -s out ]; then
    printf "UPDATE claude_jobs SET status='done', error=NULL, result=CONVERT(X'%s' USING utf8mb4) WHERE id=%s;\\n" "$(hex out 1000000)" "$id" >sql
  else
    cat out err >why; [ -s why ] || echo "Claude failed (exit $code)" >why
    printf "UPDATE claude_jobs SET status='failed', error=CONVERT(X'%s' USING utf8mb4) WHERE id=%s;\\n" "$(hex why 4000)" "$id" >sql
  fi
  db <sql || echo "could not save the result of job $id" >&2
done
`;

function checkDatabase(v) {
  const db = String(v || '');
  if (!DB_RE.test(db) || SYSTEM_DBS.includes(db.toLowerCase())) throw httpError(400, 'Choose one of your own databases');
  return db;
}

/** Live-job script. Secrets are inside it, and it travels on stdin: they never appear in a process list or in the job log. */
function installScript({ useSudo }, { database, apiKey, auth = 'key' }, paths = PATHS) {
  const db = checkDatabase(database);
  if (auth !== 'key' && auth !== 'plan') throw httpError(400, 'Choose the API key or the plan sign-in');
  const plan = auth === 'plan';
  const key = plan ? '' : String(apiKey || '').trim();
  if (key && !KEY_RE.test(key)) throw httpError(400, 'That is not an Anthropic API key (it starts with sk-ant-api). To use a Pro or Max plan, choose that sign-in instead: do not paste a token.');
  const password = crypto.randomBytes(24).toString('base64url');
  const end = `PANEL_EOF_${crypto.randomBytes(12).toString('hex')}`;
  return `set -euo pipefail
USE_SUDO=${useSudo ? 1 : 0}
${PRIV}
export PATH="$HOME/.local/bin:$PATH"
CLAUDE_BIN="$(command -v claude)" || { echo "!! Claude Code is not installed for this user. Install it first."; exit 1; }
command -v mysql >/dev/null 2>&1 || { echo "!! MariaDB / MySQL is not installed on this server."; exit 1; }
RUN_AS="$(id -un)"
${plan
    ? `AUTH="$(claude auth status 2>/dev/null | tr -d ' \\n' || true)"
case "$AUTH" in *'"loggedIn":true'*'"authMethod":"claude.ai"'*|*'"authMethod":"claude.ai"'*'"loggedIn":true'*) ;; *) echo "!! $RUN_AS is not signed in with a Claude plan. Sign in first (see Setup on the Claude page)."; exit 1;; esac
KEY_LINE=''`
    : `KEY='${key}'
[ -n "$KEY" ] || KEY="$(priv sed -n 's/^ANTHROPIC_API_KEY=//p' ${paths.env} 2>/dev/null || true)"
[ -n "$KEY" ] || { echo "!! Enter an Anthropic API key."; exit 1; }
KEY_LINE="ANTHROPIC_API_KEY=$KEY"`}
step "Creating the claude_jobs table and a database user that can only work on it"
priv mysql -D '${db}' <<'${end}'
${TABLE_SQL}
CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${password}';
ALTER USER '${DB_USER}'@'localhost' IDENTIFIED BY '${password}';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '${DB_USER}'@'localhost';
GRANT SELECT, UPDATE ON \`${db}\`.claude_jobs TO '${DB_USER}'@'localhost';
${end}
step "Saving the worker's settings in a file only root can read"
priv install -m 600 /dev/null ${paths.env}
priv tee ${paths.env} >/dev/null <<ENV
$KEY_LINE
MYSQL_PWD=${password}
DB_NAME=${db}
CLAUDE_BIN=$CLAUDE_BIN
ENV
step "Installing the worker service (runs as $RUN_AS)"
priv tee ${paths.bin} >/dev/null <<'${end}'
${WORKER_SCRIPT}${end}
priv chmod 755 ${paths.bin}
priv tee ${paths.unit} >/dev/null <<UNIT
# database=${db}
# auth=${auth}
[Unit]
Description=Claude worker (Server Panel)
After=network-online.target mariadb.service mysqld.service
Wants=network-online.target

[Service]
User=$RUN_AS
EnvironmentFile=${paths.env}
ExecStart=/usr/bin/env bash ${paths.bin}
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
priv systemctl daemon-reload
priv systemctl enable ${UNIT}
priv systemctl restart ${UNIT}
sleep 3
priv systemctl is-active --quiet ${UNIT} || { echo "!! The worker did not stay up:"; priv journalctl -u ${UNIT} -n 20 --no-pager; exit 1; }
echo "Done. Your backend can now insert prompts into ${db}.claude_jobs."
`;
}

function removeScript({ useSudo }, paths = PATHS) {
  return `set -euo pipefail
USE_SUDO=${useSudo ? 1 : 0}
${PRIV}
step "Removing the worker"
priv systemctl disable --now ${UNIT} 2>/dev/null || true
priv rm -f ${paths.unit} ${paths.env} ${paths.bin}
priv systemctl daemon-reload
priv mysql -e "DROP USER IF EXISTS '${DB_USER}'@'localhost';" || true
echo "Done. The claude_jobs table and its rows are kept."
`;
}

const unhex = (h) => (h && h !== 'NULL' ? Buffer.from(h, 'hex').toString('utf8') : '');

async function status(host, databases) {
  const r = await host.run('bash', ['-c', `sed -n 's/^# database=//p;s/^# auth=//p' ${PATHS.unit} 2>/dev/null; echo "state=$(systemctl is-active ${UNIT} 2>/dev/null)"`], { timeout: 20000 });
  const lines = r.stdout.split('\n');
  const state = (lines.find((l) => l.startsWith('state=')) || '').slice(6);
  const database = DB_RE.test(lines[0]) ? lines[0] : null;
  const out = { installed: !!database, active: state === 'active', database, auth: database ? (lines[1] === 'plan' ? 'plan' : 'key') : null, jobs: [], error: null };
  if (database) {
    try {
      const rows = await databases.sql(host, 'mysql', 'SELECT id, status, created_at, HEX(LEFT(prompt, 300)), HEX(LEFT(result, 20000)), HEX(LEFT(error, 1000)) FROM claude_jobs ORDER BY id DESC LIMIT 30;', { db: database });
      out.jobs = rows.map(([id, st, createdAt, p, result, error]) => ({ id: Number(id), status: st, createdAt, prompt: unhex(p), result: unhex(result), error: unhex(error) }));
    } catch (e) { out.error = e.message; }
  }
  return out;
}

/** A job added from the panel, the same way a backend adds one: to check that the whole path works. */
async function addJob(host, databases, prompt) {
  const text = String(prompt || '').replace(/\0/g, '').trim();
  if (!text || text.length > 20000) throw httpError(400, 'Write a prompt (up to 20,000 characters)');
  const s = await status(host, databases);
  if (!s.installed) throw httpError(409, 'Install the worker first');
  await databases.sql(host, 'mysql', `INSERT INTO claude_jobs (prompt) VALUES (CONVERT(X'${Buffer.from(text).toString('hex')}' USING utf8mb4));`, { db: s.database });
}

module.exports = { installScript, removeScript, status, addJob, WORKER_SCRIPT, TABLE_SQL, PATHS, UNIT };
