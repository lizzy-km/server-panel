#!/usr/bin/env bash
# Back up the panel's data volume (users, servers, encrypted keys, audit log) to a tar.gz in the current directory.
# Usage: ./deploy/docker/backup-data.sh            (backup)
#        ./deploy/docker/backup-data.sh restore FILE.tar.gz
set -euo pipefail
VOL=server-panel_panel-data
if [ "${1:-}" = restore ]; then
  f=${2:?usage: $0 restore FILE.tar.gz}
  docker run --rm -v "$VOL":/data -v "$(cd "$(dirname "$f")" && pwd)":/in:ro alpine \
    sh -c "rm -rf /data/* /data/.[!.]* 2>/dev/null; tar xzf /in/$(basename "$f") -C /data && chown -R 1000:1000 /data"
  echo "Restored $f - restart with: docker compose restart panel"
else
  out="panel-data-$(date +%Y%m%d-%H%M%S).tar.gz"
  docker run --rm -v "$VOL":/data:ro -v "$PWD":/out alpine tar czf "/out/$out" -C /data .
  chmod 600 "$out"
  echo "Wrote $out (keep it together with your PANEL_SECRET)"
fi
