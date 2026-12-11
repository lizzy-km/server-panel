'use strict';
const os = require('os');
const path = require('path');

const bool = (v, d) => (v === undefined ? d : /^(1|true|yes|on)$/i.test(String(v)));

/**
 * Where the panel keeps its data (panel.json, keys, job logs) when PANEL_DATA_DIR is not set: <project>/data, except when the
 * project runs from a release folder of the Deploy page (<app>/releases/<id>): then <app>/shared/data, which every new
 * release shares. Otherwise each deploy would start the panel with an empty data folder and lose every user, server and key.
 */
function defaultDataDir(root = path.join(__dirname, '..')) {
  const resolved = path.resolve(root);
  const m = /^(.*)\/releases\/[^/]+$/.exec(resolved.split(path.sep).join('/'));
  if (m) return path.join(m[1], 'shared', 'data');
  return path.join(resolved, 'data');
}

function loadConfig(env = process.env) {
  return {
    host: env.PANEL_HOST || '127.0.0.1',
    // PORT is what hosting platforms (including this panel's own Deploy page) hand to an app
    port: Number(env.PANEL_PORT || env.PORT || 8080),
    dataDir: path.resolve(env.PANEL_DATA_DIR || defaultDataDir()),
    filesRoot: path.resolve(env.PANEL_FILES_ROOT || os.homedir()),
    logDirs: (env.PANEL_LOG_DIRS || '/var/log').split(',').map((s) => s.trim()).filter(Boolean),
    enableExec: bool(env.PANEL_ENABLE_EXEC, true),
    // the Cloudflare Pages page is hidden unless PANEL_CF_PAGES=true (menu entry and API)
    cloudflarePages: bool(env.PANEL_CF_PAGES, false),
    // manage the machine the panel itself runs on (off by default: the panel is meant to manage remote servers)
    enableLocal: bool(env.PANEL_ENABLE_LOCAL, false),
    // choose the first-run setup token yourself instead of reading a random one from the console (handy when the panel runs as a service you cannot watch)
    setupToken: /^[A-Za-z0-9._~-]{10,128}$/.test(env.PANEL_SETUP_TOKEN || '') ? env.PANEL_SETUP_TOKEN : '',
    setupTokenInvalid: !!env.PANEL_SETUP_TOKEN && !/^[A-Za-z0-9._~-]{10,128}$/.test(env.PANEL_SETUP_TOKEN),
    // encrypts stored SSH keys; if unset a random key is kept in <dataDir>/master.key
    secret: env.PANEL_SECRET || '',
    secureCookies: bool(env.PANEL_SECURE_COOKIES, false),
    sessionHours: Number(env.PANEL_SESSION_HOURS || 12),
    // stateless: no data folder at all. Configuration lives encrypted in the browser and is held in memory (see server/lib/state.js)
    stateless: bool(env.PANEL_STATELESS, false),
    adminUser: env.PANEL_ADMIN_USER || '',
    adminPassword: env.PANEL_ADMIN_PASSWORD || '',
    privateIdleMinutes: Number(env.PANEL_PRIVATE_SERVER_IDLE_MINUTES || 240),
    sampleIntervalMs: Number(env.PANEL_SAMPLE_MS || 3000),
    historyLength: Number(env.PANEL_HISTORY || 200),
    maxUploadBytes: Number(env.PANEL_MAX_UPLOAD_MB || 200) * 1024 * 1024,
    // where things live on the MANAGED servers (defaults suit Amazon Linux 2023; overridable mainly for tests)
    appsBaseDir: env.PANEL_APPS_DIR || '/srv/apps',
    unitDir: env.PANEL_UNIT_DIR || '/etc/systemd/system',
    nginxConfDir: env.PANEL_NGINX_CONF_DIR || '/etc/nginx/conf.d',
    nginxLogDir: env.PANEL_NGINX_LOG_DIR || '/var/log/nginx',
    nginxConf: env.PANEL_NGINX_CONF || '', // pass `-c <file>` to nginx (tests)
    letsencryptDir: env.PANEL_LETSENCRYPT_DIR || '/etc/letsencrypt',
    phpSocket: env.PANEL_PHP_SOCKET || 'unix:/run/php-fpm/www.sock', // PHP-FPM socket nginx talks to
    phpSocketAuto: !env.PANEL_PHP_SOCKET, // read the real address from the server's PHP-FPM pool instead of assuming this one
    phpFpmPool: env.PANEL_PHP_FPM_POOL || '/etc/php-fpm.d/www.conf',
    backupRoot: env.PANEL_BACKUP_DIR || '/var/backups/panel/jobs',
    backupScriptDir: env.PANEL_BACKUP_SCRIPT_DIR || '/opt/panel-backups',
    sshdMainFile: env.PANEL_SSHD_MAIN_FILE || '/etc/ssh/sshd_config',
    sshdDropinDir: env.PANEL_SSHD_DROPIN_DIR || '/etc/ssh/sshd_config.d',
    fail2banJailDir: env.PANEL_FAIL2BAN_JAIL_DIR || '/etc/fail2ban/jail.d',
    dnfAutomaticConf: env.PANEL_DNF_AUTOMATIC_CONF || '/etc/dnf/automatic.conf',
    sshRollbackSeconds: Number(env.PANEL_SSH_ROLLBACK_SECONDS) || 90, // the server undoes an SSH hardening change by itself if the panel does not confirm it
    webUser: env.PANEL_WEB_USER || 'nginx', // the user nginx runs as (folder access checks)
    exportDir: env.PANEL_EXPORT_DIR || '/var/backups/panel/exports', // database exports / import safety dumps on the managed server
    composeDir: env.PANEL_COMPOSE_DIR || '/srv/compose', // panel-managed Docker Compose projects on the managed servers
    acmeRoot: env.PANEL_ACME_ROOT || '/var/www/letsencrypt',
    allowLocalRepos: bool(env.PANEL_ALLOW_LOCAL_REPOS, false), // file:// repositories (tests only)
    publicUrl: (env.PANEL_PUBLIC_URL || '').replace(/\/+$/, ''), // used to display webhook URLs
    publicDir: path.join(__dirname, '..', 'public'),
  };
}

module.exports = { loadConfig, defaultDataDir };
