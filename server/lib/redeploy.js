'use strict';
/**
 * Re-deploy an existing (adopted) Laravel app IN PLACE: pull the new code, install dependencies, run migrations,
 * rebuild caches and reload PHP-FPM. Plain bash scripts, run on the server with live output.
 *
 * Rules baked in:
 *  - git, composer and npm run as the owner of the app's .git folder (the user who cloned it: it has the credentials and
 *    the files stay theirs); artisan runs as the owner of storage/ (the PHP-FPM user), so caches and logs keep the right owner.
 *  - nothing is overwritten silently: tracked files edited on the server stop the run unless "discard" is chosen.
 *  - only a fast-forward is ever merged. A branch that diverged from origin stops the run.
 *  - maintenance mode is switched on for the run and off at the end. If the run fails after the code changed, the app is left in
 *    maintenance mode on purpose (half-installed vendor/ is worse than a short maintenance page) and the log says how to go live.
 */
const { shq } = require('./host');

const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
const HOST_RE = /^[A-Za-z0-9.-]{1,253}$/;

/** Check a branch / tag / commit name. Returns '' for "none". */
function cleanRef(ref) {
  const r = String(ref || '').trim();
  if (!r) return '';
  if (!REF_RE.test(r) || r.includes('..') || r.endsWith('/') || r.endsWith('.lock')) throw new Error('That is not a valid branch, tag or commit name');
  return r;
}

const PRELUDE = (c) => `set -eo pipefail
export LC_ALL=C GIT_TERMINAL_PROMPT=0
USE_SUDO=${c.useSudo ? 1 : 0}
priv() { if [ "\${USE_SUDO:-0}" = 1 ] && [ "$(id -u)" != 0 ]; then sudo -n "$@"; else "$@"; fi; }
step() { echo; echo "==> $*"; }
APP=${shq(c.path)}
GIT_USER=${shq(c.gitUser || '')}
RUN_USER=${shq(c.runUser || '')}
ME=$(id -un)
[ -n "$GIT_USER" ] || GIT_USER="$ME"
# run a command as another user (nothing special when it is the SSH user already)
as() { local u="$1"; shift; if [ -n "$u" ] && [ "$u" != "$ME" ]; then sudo -n -u "$u" "$@"; else "$@"; fi; }
BHOME=$(getent passwd "$GIT_USER" 2>/dev/null | cut -d: -f6 || true)
if [ -z "$BHOME" ] || ! as "$GIT_USER" test -w "$BHOME" 2>/dev/null; then BHOME="/tmp/panel-home-$GIT_USER"; as "$GIT_USER" mkdir -p "$BHOME"; fi
LOW=""; command -v nice >/dev/null 2>&1 && LOW="nice -n 10"
# build commands: as the git owner, with its own HOME, at low priority (a small server must stay answering)
bld() { as "$GIT_USER" $LOW env HOME="$BHOME" "$@"; }
# file permissions are not content: a chmod / chown of the folder must not look like an edit (and must not block a deploy)
g() { bld git -c safe.directory='*' -c core.fileMode=false -C "$APP" "$@"; }
art() { as "$RUN_USER" sh -c 'cd "$1" && shift && php artisan "$@" --no-interaction' _ "$APP" "$@"; }
`;

/** Work out what the target is: a remote branch, a tag or a commit. Sets KIND and T. */
const RESOLVE = `resolve_target() {
  if g show-ref --verify --quiet "refs/remotes/origin/$T"; then KIND=branch
  elif g show-ref --verify --quiet "refs/tags/$T"; then KIND=tag
  elif g cat-file -e "$T^{commit}" 2>/dev/null; then KIND=commit
  else echo "!! \\"$T\\" is not a branch, tag or commit of this repository (after fetching from origin)."; return 1; fi
}
`;

/** Before anything changes: can this server's PHP run the packages the NEW composer.lock asks for? Reads the lock from git, installs nothing. */
const PREFLIGHT = `if [ "$COMPOSER" = 1 ] && command -v composer >/dev/null 2>&1 && command -v php >/dev/null 2>&1; then
  PF=$(mktemp -d)
  if g show "$DEST:composer.lock" > "$PF/composer.lock" 2>/dev/null && g show "$DEST:composer.json" > "$PF/composer.json" 2>/dev/null; then
    step "Checking that this server's PHP can run the new packages"
    PHPCHECK=$(cd "$PF" && COMPOSER_HOME="$PF/home" COMPOSER_ALLOW_SUPERUSER=1 composer check-platform-reqs --lock --no-dev --format=json 2>/dev/null || true)
    SUMMARY=$(printf '%s' "$PHPCHECK" | php -r '$j = json_decode(stream_get_contents(STDIN), true); if (!is_array($j)) exit(0); $n = 0; foreach ($j as $r) { $st = $r["status"] ?? ""; if ($st !== "failed" && $st !== "missing") continue; if (++$n > 8) break; $name = $r["name"] ?? "?"; $c = $r["failed_requirement"]["constraint"] ?? ""; $src = $r["failed_requirement"]["source"] ?? "the app"; echo ($name === "php" ? "PHP " . $c . " is required by " . $src . " (this server has PHP " . PHP_VERSION . ")" : $name . " " . $c . " is required by " . $src . " but is " . $st) . PHP_EOL; }' 2>/dev/null || true)
    rm -rf "$PF"
    if [ -n "$SUMMARY" ]; then
      NEED=$(printf '%s' "$PHPCHECK" | php -r '$j = json_decode(stream_get_contents(STDIN), true); foreach ((array)$j as $r) if (($r["name"] ?? "") === "php" && ($r["status"] ?? "") === "failed" && preg_match("/([0-9]+[.][0-9]+)/", $r["failed_requirement"]["constraint"] ?? "", $m)) { echo $m[1]; break; }' 2>/dev/null || true)
      HAVE=$(php -r 'echo PHP_MAJOR_VERSION . "." . PHP_MINOR_VERSION;' 2>/dev/null || true)
      echo "!! The new code needs more than this server has. NOTHING was changed: the app is still running the old version."
      printf '%s\\n' "$SUMMARY" | sed 's/^/   - /'
      echo
      echo "   Fix it in one of two ways, then re-deploy:"
      echo "   1) On the server: install the PHP version the app needs (a button appears below this log)."
      echo "   2) In your code: add  \\"config\\": { \\"platform\\": { \\"php\\": \\"\${HAVE:-8.3}.0\\" } }  to composer.json, run  composer update  on your computer"
      echo "      and commit the new composer.lock, so it only locks packages that work on this server's PHP."
      echo "@@HINT php:\${NEED:-}"
      exit 1
    fi
    echo "PHP $(php -r 'echo PHP_VERSION;') can run the new packages"
  else rm -rf "$PF"; fi
fi
`;

function redeployScript(c) {
  const ref = cleanRef(c.ref) || cleanRef(c.branch);
  if (!ref) throw new Error('Choose the branch to deploy');
  const flag = (b) => (b ? 1 : 0);
  return `${PRELUDE(c)}
T=${shq(ref)}
MAINT=${flag(c.maintenance)}; COMPOSER=${flag(c.composer)}; NODEBUILD=${flag(c.npm)}; MIGRATE=${flag(c.migrate)}; RECACHE=${flag(c.recache)}; DISCARD=${flag(c.discard)}; RESUME=${flag(c.resume)}; NODEV=${flag(c.noDev !== false)}
FPM_UNIT=${shq(c.fpmUnit || 'php-fpm.service')}
HEALTH_HOST=${shq(HOST_RE.test(c.healthHost || '') ? c.healthHost : '')}
HEALTH_PATH=${shq(/^\/[a-z0-9._~/-]{1,100}$/.test(c.healthPath || '') ? c.healthPath + '/' : '/')}
DOWN_BY_US=0; CODE_CHANGED=0; FROM=""
${RESOLVE}
on_exit() {
  rc=$?
  if [ "$rc" -ne 0 ]; then
    echo; echo "!! The re-deploy stopped (exit $rc)."
    echo "@@STATE failed"
    if [ "$DOWN_BY_US" = 1 ]; then
      if [ "$CODE_CHANGED" = 0 ]; then art up >/dev/null 2>&1 && echo "The app is live again: nothing was changed on the server." || echo "Could not switch maintenance mode off: use 'Go live' in the panel."
      else echo "The app was LEFT IN MAINTENANCE MODE because the code had already changed. Fix the problem above and re-deploy, or roll back to the previous version, then use 'Go live'."; fi
    fi
  fi
}
trap on_exit EXIT

step "Checking the app folder"
cd "$APP"
[ -d .git ] || { echo "!! $APP is not a git checkout, so there is nothing to pull."; exit 1; }
[ -f artisan ] || { echo "!! No artisan file in $APP."; exit 1; }
FROM=$(g rev-parse HEAD)
echo "@@FROM $FROM"
echo "Now at \${FROM:0:7}: $(g log -1 --pretty=%s | head -c 120)"
DIRTY=$(g status --porcelain --untracked-files=no)
if [ -n "$DIRTY" ]; then
  echo "Files with different content on the server (not committed):"; echo "$DIRTY" | head -15 | sed 's/^/   /'
  if g diff --ignore-cr-at-eol --quiet 2>/dev/null; then echo "   (the only difference is line endings, CRLF vs LF: safe to discard)"; fi
  if [ "$DISCARD" = 1 ]; then echo "These changes will be thrown away (you chose to discard them)."; g reset --hard -q
  else echo "!! Stopped so nothing is lost. Commit or restore these files, or tick 'Discard changes made on the server' and re-deploy."; exit 1; fi
fi
MEM=$(( $(grep -m1 MemTotal /proc/meminfo | tr -dc 0-9) / 1024 )); SWAP=$(( $(grep -m1 SwapTotal /proc/meminfo | tr -dc 0-9) / 1024 ))
if [ "$MEM" -lt 1800 ] && [ "$SWAP" -lt 256 ]; then
  echo "Note: this server has only \${MEM} MB of memory and no swap. composer or npm can run out of memory and freeze it. Add swap first (Deploy page, 'Memory') if the next steps hang."
fi

step "Fetching from origin"
g fetch --prune --tags origin || { echo "!! git fetch failed. If the repository is private, the user '$GIT_USER' needs credentials for it (deploy key or token)."; exit 1; }
resolve_target
if [ "$KIND" = branch ]; then DEST="origin/$T"; else DEST="$T"; fi
${PREFLIGHT}
if [ "$MAINT" = 1 ]; then
  if [ -f storage/framework/down ]; then
    if [ "$RESUME" = 1 ]; then echo "(the previous re-deploy stopped and left the app in maintenance mode: it goes live again when this one succeeds)"; DOWN_BY_US=1
    else echo "(already in maintenance mode: it stays that way until you go live)"; fi
  else step "Maintenance mode on"; art down --retry=60; DOWN_BY_US=1; fi
fi
case "$KIND" in
  branch)
    CUR=$(g rev-parse --abbrev-ref HEAD)
    [ "$CUR" = "$T" ] || { echo "Switching from $CUR to $T"; g checkout -q "$T"; }
    g merge --ff-only -q "origin/$T" || { echo "!! Cannot fast-forward $T to origin/$T: the server has commits that are not in the repository. Resolve it on the server (git status / git log) first."; exit 1; } ;;
  tag) echo "Checking out tag $T (detached)"; g checkout -q --detach "refs/tags/$T" ;;
  commit) echo "Checking out commit $T (detached)"; g checkout -q --detach "$T" ;;
esac
TO=$(g rev-parse HEAD)
echo "@@TO $TO"
echo "@@KIND $KIND"
if [ "$TO" = "$FROM" ]; then echo "No new commits: the code is already at \${TO:0:7}. The remaining steps still run."
else
  CODE_CHANGED=1
  echo "Updated \${FROM:0:7} -> \${TO:0:7}:"; g log --pretty='   %h %s' "$FROM..$TO" 2>/dev/null | head -20 || true
fi

if [ "$COMPOSER" = 1 ] && [ -f composer.json ]; then
  command -v composer >/dev/null 2>&1 || { echo "!! composer is not installed on this server (Deploy page, 'Install tools')."; exit 1; }
  step "Installing PHP packages (composer)"
  OPT="--no-interaction --prefer-dist --no-progress --optimize-autoloader"; [ "$NODEV" = 1 ] && OPT="$OPT --no-dev"
  bld sh -c 'cd "$1" && COMPOSER_MEMORY_LIMIT=-1 composer install $2' _ "$APP" "$OPT"
fi

if [ "$NODEBUILD" = 1 ] && [ -f package.json ]; then
  command -v npm >/dev/null 2>&1 || { echo "!! npm is not installed on this server."; exit 1; }
  step "Building front-end assets (npm)"
  # a small server freezes when a bundler uses more memory than it has: cap Node's heap
  NODEOPT=""; if [ "$MEM" -lt 3000 ]; then H=$(( MEM * 60 / 100 )); [ "$H" -gt 1536 ] && H=1536; NODEOPT="--max-old-space-size=$H"; fi
  bld sh -c 'cd "$1" && export NODE_OPTIONS="\${NODE_OPTIONS:-$2}" && if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi && npm run build' _ "$APP" "$NODEOPT"
fi

if [ "$MIGRATE" = 1 ]; then step "Running database migrations"; art migrate --force; fi

step "Rebuilding caches"
art optimize:clear
if [ "$RECACHE" = 1 ]; then art optimize; fi
art queue:restart 2>&1 || echo "(queue:restart failed: workers keep running the old code until restarted)"
priv systemctl reload "$FPM_UNIT" 2>/dev/null && echo "PHP-FPM reloaded" || echo "(could not reload PHP-FPM: OPcache may serve old code for a moment)"

if [ "$DOWN_BY_US" = 1 ]; then step "Maintenance mode off"; art up; DOWN_BY_US=0; fi

if [ -n "$HEALTH_HOST" ] && command -v curl >/dev/null 2>&1; then
  step "Checking the site ($HEALTH_HOST)"
  sleep 1
  CODE=$(curl -s -o /dev/null -m 15 -w '%{http_code}' -H "Host: $HEALTH_HOST" "http://127.0.0.1$HEALTH_PATH" || true)
  echo "@@HEALTH $CODE"
  case "$CODE" in 000|5*) echo "!! The site answers with HTTP $CODE. Open the Logs tab to see why (a migration or a missing .env value is the usual cause)." ;; *) echo "The site answers with HTTP $CODE" ;; esac
fi
echo; echo "==> Re-deploy finished: \${FROM:0:7} -> \${TO:0:7}"
echo "@@STATE ok"
`;
}

/** Read-only look at what a re-deploy would change (fetches from origin, touches nothing else). */
function previewScript(c) {
  const ref = cleanRef(c.ref);
  return `${PRELUDE(c)}
set +e
T=${shq(ref)}
${RESOLVE}
cd "$APP" || { echo "error=Folder not found"; exit 0; }
[ -d .git ] || { echo "error=This folder is not a git checkout"; exit 0; }
CUR=$(g rev-parse --abbrev-ref HEAD)
[ -n "$T" ] || T="$CUR"
echo "current=$CUR"
echo "sha=$(g rev-parse HEAD)"
echo "subject=$(g log -1 --pretty=%s | head -c 160)"
echo "dirty=$(g status --porcelain --untracked-files=no | wc -l | tr -d ' ')"
FE=$(g fetch --prune --tags origin 2>&1) || { echo "fetchError=$(echo "$FE" | tail -1 | head -c 200)"; }
resolve_target >/dev/null 2>&1 || { echo "error=$T was not found in the repository"; exit 0; }
echo "target=$T"; echo "kind=$KIND"
if [ "$KIND" = branch ]; then DEST="origin/$T"; else DEST="$T"; fi
echo "targetSha=$(g rev-parse "$DEST^{commit}")"
echo "behind=$(g rev-list --count "HEAD..$DEST" 2>/dev/null)"
echo "ahead=$(g rev-list --count "$DEST..HEAD" 2>/dev/null)"
F=$(g diff --name-only "HEAD..$DEST" 2>/dev/null)
echo "composerChanged=$(echo "$F" | grep -cE '^composer\\.(json|lock)$')"
echo "packageChanged=$(echo "$F" | grep -cE '^(package(-lock)?\\.json|yarn\\.lock|pnpm-lock\\.yaml)$')"
echo "frontendChanged=$(echo "$F" | grep -cE '^(resources/(js|css|sass|scss|ts|vue)/|vite\\.config|webpack\\.mix)')"
echo "migrations=$(echo "$F" | grep -cE '^database/migrations/')"
echo "files=$(echo "$F" | grep -c .)"
g log --pretty='commit=%h %s' "HEAD..$DEST" 2>/dev/null | head -15
`;
}

function parsePreview(text) {
  const o = { commits: [] };
  for (const line of String(text).split('\n')) {
    const i = line.indexOf('=');
    if (i < 1) continue;
    const k = line.slice(0, i); const v = line.slice(i + 1).trim();
    if (k === 'commit') o.commits.push(v); else o[k] = v;
  }
  if (o.error) return { error: o.error };
  const n = (k) => Number(o[k]) || 0;
  return {
    current: o.current || null, sha: o.sha || null, subject: o.subject || '', dirty: n('dirty'), fetchError: o.fetchError || null,
    target: o.target || null, kind: o.kind || null, targetSha: o.targetSha || null, behind: n('behind'), ahead: n('ahead'),
    composerChanged: n('composerChanged') > 0, packageChanged: n('packageChanged') > 0, frontendChanged: n('frontendChanged') > 0,
    newMigrations: n('migrations'), files: n('files'), commits: o.commits,
  };
}

module.exports = { redeployScript, previewScript, parsePreview, cleanRef, USER_RE };
