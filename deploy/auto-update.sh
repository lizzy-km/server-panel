#!/usr/bin/env bash
# Server Panel: update itself from Git when the branch has new commits. Meant for cron (see the bottom of this file).
#
#   sudo install -m 755 deploy/auto-update.sh /usr/local/bin/server-panel-update
#   echo '*/5 * * * * root /usr/local/bin/server-panel-update >> /var/log/server-panel-update.log 2>&1' | sudo tee /etc/cron.d/server-panel-update
#
# What it does, every run:
#   1. does nothing (and prints nothing) when origin/<branch> has no new commits
#   2. fast-forwards only: a checkout with local edits or a diverged branch is left alone and reported
#   3. runs `npm ci --omit=dev` when package-lock.json / package.json changed
#   4. restarts the service and waits until the panel answers; if it does not, it goes back to the previous commit and restarts again
# Settings (environment variables, or edit the defaults):
set -uo pipefail
APP_DIR="${PANEL_APP_DIR:-/opt/server-panel}"      # the git checkout the service runs from
BRANCH="${PANEL_UPDATE_BRANCH:-main}"
SERVICE="${PANEL_SERVICE:-server-panel}"
URL="${PANEL_HEALTH_URL:-http://127.0.0.1:8080/api/session}"
WAIT="${PANEL_HEALTH_WAIT:-30}"                    # seconds to wait for the panel after a restart
OWNER="${PANEL_GIT_USER:-}"                        # run git / npm as this user (default: whoever owns the checkout)

log() { echo "$(date '+%F %T') $*"; }
die() { log "ERROR: $*"; exit 1; }

[ -d "$APP_DIR/.git" ] || die "$APP_DIR is not a git checkout (clone the repository there, or set PANEL_APP_DIR)"
exec 9>"/tmp/server-panel-update.lock"; flock -n 9 || exit 0   # a previous run is still going

[ -n "$OWNER" ] || OWNER="$(stat -c %U "$APP_DIR/.git")"
as() { if [ "$(id -un)" = "$OWNER" ]; then "$@"; else sudo -n -u "$OWNER" "$@"; fi; }
g() { as git -C "$APP_DIR" "$@"; }
export GIT_TERMINAL_PROMPT=0

g fetch --quiet origin "$BRANCH" || die "git fetch failed"
OLD="$(g rev-parse HEAD)"; NEW="$(g rev-parse "origin/$BRANCH")"
[ "$OLD" = "$NEW" ] && exit 0
g merge-base --is-ancestor "$OLD" "$NEW" || die "local $OLD is not behind origin/$BRANCH (diverged or ahead): not touching it"
[ -z "$(g status --porcelain --untracked-files=no)" ] || die "tracked files are edited on this machine: commit or discard them, then it updates"

log "updating $(echo "$OLD" | cut -c1-7) -> $(echo "$NEW" | cut -c1-7) ($(g log -1 --pretty=%s "$NEW" | cut -c1-80))"
g merge --ff-only --quiet "origin/$BRANCH" || die "fast-forward failed"

if ! g diff --quiet "$OLD" "$NEW" -- package.json package-lock.json; then
  log "dependencies changed: npm ci"
  ( cd "$APP_DIR" && as npm ci --omit=dev --no-audit --no-fund ) || { log "npm ci failed: going back"; g reset --hard --quiet "$OLD"; die "update aborted, still on $OLD"; }
fi

up() { for _ in $(seq 1 "$WAIT"); do curl -fs -o /dev/null --max-time 3 "$URL" && return 0; sleep 1; done; return 1; }
restart() { if [ "$(id -u)" = 0 ]; then systemctl restart "$SERVICE"; else sudo -n systemctl restart "$SERVICE"; fi; }

restart && up && { log "updated and healthy"; exit 0; }

log "the panel did not come up: going back to $(echo "$OLD" | cut -c1-7)"
g reset --hard --quiet "$OLD"
( cd "$APP_DIR" && as npm ci --omit=dev --no-audit --no-fund ) >/dev/null 2>&1
restart; up && die "rolled back to $OLD (the new version does not start)" || die "rolled back but the panel is still down: check journalctl -u $SERVICE"
