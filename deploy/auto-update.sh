#!/usr/bin/env bash
# Server Panel: update itself from Git when the branch has new commits. Meant for cron (see the bottom of this file).
#
#   sudo install -m 755 deploy/auto-update.sh /usr/local/bin/server-panel-update
#   echo '*/5 * * * * root /usr/local/bin/server-panel-update >> /var/log/server-panel-update.log 2>&1' | sudo tee /etc/cron.d/server-panel-update
#
# What it does, every run:
#   1. does nothing (and prints nothing) when origin/<branch> has no new commits
#   2. fast-forwards only: a checkout with local edits or a diverged branch is left alone and reported
#   3. applies the new code (restarts the service, or re-runs the installer, see PANEL_REINSTALL) and waits until the panel answers;
#      if it does not, it goes back to the previous commit and applies that again
# node_modules/ is committed in this repository, so no npm install is needed (or wanted: it would replace the vendored copies).
# Settings (environment variables, or edit the defaults):
set -uo pipefail
APP_DIR="${PANEL_APP_DIR:-/opt/server-panel}"      # the git checkout the service runs from
BRANCH="${PANEL_UPDATE_BRANCH:-main}"
SERVICE="${PANEL_SERVICE:-server-panel}"
URL="${PANEL_HEALTH_URL:-http://127.0.0.1:8080/api/session}"
WAIT="${PANEL_HEALTH_WAIT:-30}"                    # seconds to wait for the panel after a restart
OWNER="${PANEL_GIT_USER:-}"                        # run git as this user (default: whoever owns the checkout)
REINSTALL="${PANEL_REINSTALL:-0}"                  # 1: the service runs from a copy made by deploy/install-al2023.sh (/opt/server-panel):
                                                   #    APP_DIR is then your clone, and an update re-runs that installer (needs root)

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

up() { for _ in $(seq 1 "$WAIT"); do curl -fs -o /dev/null --max-time 3 "$URL" && return 0; sleep 1; done; return 1; }
restart() {
  if [ "$REINSTALL" = 1 ]; then ( cd "$APP_DIR" && ./deploy/install-al2023.sh ) >/dev/null
  elif [ "$(id -u)" = 0 ]; then systemctl restart "$SERVICE"; else sudo -n systemctl restart "$SERVICE"; fi
}

restart && up && { log "updated and healthy"; exit 0; }

log "the panel did not come up: going back to $(echo "$OLD" | cut -c1-7)"
g reset --hard --quiet "$OLD"
restart; up && die "rolled back to $OLD (the new version does not start)" || die "rolled back but the panel is still down: check journalctl -u $SERVICE"
