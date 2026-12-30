'use strict';
/**
 * Lets other apps send prompts over HTTP: installs claude_api.py on the managed server in front of the worker's claude_jobs table.
 * Each app has its own token and daily limit. Only the SHA-256 of a token is kept on the server, and the panel keeps nothing: the
 * token is shown once. The service listens on 127.0.0.1; HTTPS comes from a site on the Domains page.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { httpError } = require('./auth');
const { PRIV } = require('./scripts');
const worker = require('./claudeworker');

const UNIT = 'panel-claude-api.service';
const PATHS = { unit: `/etc/systemd/system/${UNIT}`, env: '/etc/panel-claude-api.env', apps: '/etc/panel-claude-api.apps', bin: '/usr/local/lib/panel-claude-api.py', workerUnit: worker.PATHS.unit };
const NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;
const PROGRAM = fs.readFileSync(path.join(__dirname, 'claude_api.py'), 'utf8');

function checkPort(v) {
  const p = Number(v === undefined || v === '' ? 8790 : v);
  if (!Number.isInteger(p) || p < 1024 || p > 65535) throw httpError(400, 'The port is a number from 1024 to 65535');
  return p;
}

function installScript({ useSudo }, input, paths = PATHS) {
  const port = checkPort(input.port);
  const password = crypto.randomBytes(24).toString('base64url');
  const end = `PANEL_EOF_${crypto.randomBytes(12).toString('hex')}`;
  return `set -euo pipefail
USE_SUDO=${useSudo ? 1 : 0}
${PRIV}
command -v python3 >/dev/null 2>&1 || { echo "!! python3 is not installed on this server."; exit 1; }
DB="$(sed -n 's/^# database=//p' ${paths.workerUnit} 2>/dev/null || true)"
[ -n "$DB" ] || { echo "!! Install the worker first (Worker for your backend)."; exit 1; }
if grep -q '^# port=' ${paths.workerUnit}; then echo "!! The worker uses the database on your own computer. The API needs it on this server: change the worker first."; exit 1; fi
if grep -q '^# auth=plan' ${paths.workerUnit}; then echo "Note: the worker signs in with a Pro / Max plan. Use that only to test with your own prompts; switch to an API key before other apps or users connect."; fi
priv mysql -N -D "$DB" -e "SHOW TABLES LIKE 'claude_skills'" | grep -q claude_skills || { echo "!! Update the worker first (Worker for your backend), then install the API."; exit 1; }
priv mysql -N -D "$DB" -e "SHOW TABLES LIKE 'claude_job_images'" | grep -q claude_job_images || { echo "!! Update the worker first (Worker tab), then the API."; exit 1; }
step "Creating the database user for the API"
priv mysql -D "$DB" <<'${end}'
CREATE TABLE IF NOT EXISTS claude_api_jobs (
  job_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  app VARCHAR(40) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY by_app (app, created_at)
) CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'claude_api'@'localhost' IDENTIFIED BY '${password}';
ALTER USER 'claude_api'@'localhost' IDENTIFIED BY '${password}';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'claude_api'@'localhost';
${end}
priv mysql -e "GRANT SELECT, INSERT ON \\\`$DB\\\`.claude_jobs TO 'claude_api'@'localhost'; GRANT SELECT, INSERT ON \\\`$DB\\\`.claude_api_jobs TO 'claude_api'@'localhost'; GRANT SELECT ON \\\`$DB\\\`.claude_skills TO 'claude_api'@'localhost'; GRANT INSERT ON \\\`$DB\\\`.claude_job_images TO 'claude_api'@'localhost';"
step "Installing the API service on 127.0.0.1:${port}"
priv install -m 600 /dev/null ${paths.env}
priv tee ${paths.env} >/dev/null <<ENV
MYSQL_PWD=${password}
DB_NAME=$DB
PORT=${port}
TOKENS_FILE=${paths.apps}
ENV
[ -e ${paths.apps} ] || priv install -m 644 /dev/null ${paths.apps}
priv tee ${paths.bin} >/dev/null <<'${end}'
${PROGRAM}${end}
priv chmod 755 ${paths.bin}
priv tee ${paths.unit} >/dev/null <<UNIT
# port=${port}
[Unit]
Description=Claude prompt API (Server Panel)
After=network-online.target mariadb.service mysqld.service

[Service]
DynamicUser=yes
EnvironmentFile=${paths.env}
ExecStart=/usr/bin/env python3 ${paths.bin}
Restart=always
RestartSec=5
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
UNIT
priv systemctl daemon-reload
priv systemctl enable ${UNIT}
priv systemctl restart ${UNIT}
sleep 2
priv systemctl is-active --quiet ${UNIT} || { echo "!! The API did not stay up:"; priv journalctl -u ${UNIT} -n 20 --no-pager; exit 1; }
echo "Done. The API listens on 127.0.0.1:${port}. Add a site on the Domains page that forwards to it, then issue a certificate."
`;
}

function removeScript({ useSudo }, paths = PATHS) {
  return `set -euo pipefail
USE_SUDO=${useSudo ? 1 : 0}
${PRIV}
step "Removing the API"
priv systemctl disable --now ${UNIT} 2>/dev/null || true
priv rm -f ${paths.unit} ${paths.env} ${paths.apps} ${paths.bin}
priv systemctl daemon-reload
priv mysql -e "DROP USER IF EXISTS 'claude_api'@'localhost';" || true
echo "Done. All app tokens are gone. The jobs in the database are kept."
`;
}

/** Replace (limit given) or drop an app's line "name sha256 limit". Nothing here comes from the request unchecked. */
function appScript({ useSudo }, name, hash, limit, paths = PATHS) {
  if (!NAME_RE.test(String(name))) throw httpError(400, 'App name: 1-40 letters, digits, - and _');
  return `set -euo pipefail
USE_SUDO=${useSudo ? 1 : 0}
${PRIV}
[ -e ${paths.apps} ] || { echo "Install the API first" >&2; exit 1; }
priv sed -i '/^${name} /d' ${paths.apps}
${hash ? `echo '${name} ${hash} ${limit}' | priv tee -a ${paths.apps} >/dev/null` : ''}
`;
}

async function runApp(host, script) {
  const r = await host.run('bash', ['-s'], { stdin: script, timeout: 20000 });
  if (!r.ok) throw httpError(400, (r.stderr || r.stdout).trim().split('\n').pop() || 'Could not change the app list');
}

async function addApp(host, input) {
  const limit = Number(input.limit === undefined || input.limit === '' ? 100 : input.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100000) throw httpError(400, 'Prompts per day: a whole number from 1 to 100000');
  const token = `cj_${crypto.randomBytes(32).toString('base64url')}`;
  await runApp(host, appScript(host, input.name, crypto.createHash('sha256').update(token).digest('hex'), limit));
  return { name: input.name, limit, token };
}

const revokeApp = (host, name) => runApp(host, appScript(host, name, null, null));

async function status(host) {
  const r = await host.run('bash', ['-c', `sed -n 's/^# port=//p' ${PATHS.unit} 2>/dev/null; echo "state=$(systemctl is-active ${UNIT} 2>/dev/null)"; awk '{print "app="$1" "$3}' ${PATHS.apps} 2>/dev/null`], { timeout: 20000 });
  const lines = r.stdout.split('\n');
  const port = /^\d{4,5}$/.test(lines[0]) ? Number(lines[0]) : null;
  return {
    installed: port !== null, port, active: lines.includes('state=active'),
    apps: lines.filter((l) => l.startsWith('app=')).map((l) => { const [name, limit] = l.slice(4).split(' '); return { name, limit: Number(limit) }; }),
  };
}

module.exports = { installScript, removeScript, appScript, addApp, revokeApp, status, PATHS };
