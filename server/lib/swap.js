'use strict';
/**
 * Memory and swap on a managed server. Small instances (about 1 GB) freeze when `npm ci` or a bundler needs more memory than the
 * machine has and there is no swap to spill into; a swap file turns that freeze into a slow but finishing install.
 * The panel only ever creates / removes ONE file, /swapfile; swap that exists for other reasons is never touched.
 */
const { httpError } = require('./auth');
const { PRIV } = require('./scripts');

const SWAP_FILE = '/swapfile';
const MIN_MB = 256, MAX_MB = 16384;
const KEEP_FREE_MB = 1024; // never fill the disk: this much must stay free after the swap file exists

/** Facts from /proc/meminfo, `swapon --show` and df, one line per fact (see statusScript). */
function parseStatus(text) {
  const kv = {}; const swaps = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^([a-z_]+)=(.*)$/.exec(line.trim());
    if (m) kv[m[1]] = m[2];
    else if (line.startsWith('/')) { const [name, type, size, used] = line.trim().split(/\s+/); if (name) swaps.push({ name, type, sizeMb: Math.round(Number(size) / 1048576) || 0, usedMb: Math.round(Number(used) / 1048576) || 0 }); }
  }
  const n = (k) => Math.max(0, Math.round(Number(kv[k]) / 1024) || 0); // kB -> MB
  const memTotalMb = n('memtotal'), swapTotalMb = n('swaptotal');
  const file = swaps.find((s) => s.name === SWAP_FILE);
  return {
    memTotalMb, memAvailableMb: n('memavailable'), swapTotalMb, swapUsedMb: Math.max(0, swapTotalMb - n('swapfree')),
    swaps, swapFile: { exists: kv.swapfile_exists === '1', active: !!file, sizeMb: file ? file.sizeMb : 0 },
    diskFreeMb: Math.max(0, Math.round(Number(kv.disk_free_mb) || 0)),
    swappiness: kv.swappiness === undefined || kv.swappiness === '' ? null : Number(kv.swappiness),
    recommendedMb: recommendedSwapMb(memTotalMb),
    atRisk: memTotalMb > 0 && memTotalMb < 2048 && swapTotalMb < 512, // small server without a safety net
  };
}

/** About twice the RAM for very small servers, 2 GB up to 8 GB of RAM, 1 GB beyond; never more than 4 GB. */
function recommendedSwapMb(memMb) {
  if (memMb <= 0) return 2048;
  if (memMb <= 2048) return Math.min(4096, Math.max(1024, Math.ceil((memMb * 2) / 512) * 512));
  return memMb <= 8192 ? 2048 : 1024;
}

const STATUS_SCRIPT = `grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo | tr -d ' kB' | awk -F: '{print tolower($1)"="$2}'
[ -e ${SWAP_FILE} ] && echo swapfile_exists=1 || echo swapfile_exists=0
echo "swappiness=$(cat /proc/sys/vm/swappiness 2>/dev/null)"
echo "disk_free_mb=$(df -Pm / | awk 'NR==2{print $4}')"
swapon --show --noheadings --bytes 2>/dev/null || true
`;

function checkSize(v) {
  const mb = Number(v);
  if (!Number.isInteger(mb) || mb < MIN_MB || mb > MAX_MB) throw httpError(400, `Swap size must be a whole number of MB between ${MIN_MB} and ${MAX_MB}`);
  return mb;
}

/** Script for the live job runner: creates, activates and persists /swapfile. dd (not fallocate): swap files must have no holes (XFS). */
function createScript({ useSudo }, sizeMb) {
  const mb = checkSize(sizeMb);
  return `set -euo pipefail
USE_SUDO=${useSudo ? 1 : 0}
${PRIV}
F=${SWAP_FILE}
if [ -e "$F" ]; then echo "!! $F already exists. Remove it first (or keep it: it is the panel's swap file)."; exit 1; fi
FREE=$(df -Pm / | awk 'NR==2{print $4}')
if [ "$FREE" -lt $(( ${mb} + ${KEEP_FREE_MB} )) ]; then echo "!! Not enough disk space: ${mb} MB of swap needs at least $(( ${mb} + ${KEEP_FREE_MB} )) MB free, only $FREE MB is."; exit 1; fi
step "Creating a ${mb} MB swap file (this can take a minute on a small disk)"
if ! priv dd if=/dev/zero of="$F" bs=1M count=${mb} status=none; then priv rm -f "$F"; echo "!! Could not write the swap file (disk full?). Nothing was changed."; exit 1; fi
trap 'priv rm -f "$F"; echo "!! Setting up swap failed; the partly created swap file was removed."' ERR
priv chmod 600 "$F"
priv mkswap "$F"
priv swapon "$F"
trap - ERR
step "Making it permanent"
grep -qs "^$F " /etc/fstab || echo "$F none swap sw 0 0" | priv tee -a /etc/fstab >/dev/null
echo "vm.swappiness=10" | priv tee /etc/sysctl.d/99-panel-swap.conf >/dev/null
priv sysctl -q -w vm.swappiness=10 || true
echo
priv swapon --show
echo "Done. Swap is on and starts again after a reboot. vm.swappiness=10 keeps the server using real memory first."
`;
}

function removeScript({ useSudo }) {
  return `set -euo pipefail
USE_SUDO=${useSudo ? 1 : 0}
${PRIV}
F=${SWAP_FILE}
[ -e "$F" ] || { echo "No $F: nothing to remove."; exit 0; }
step "Turning swap off and deleting $F"
priv swapoff "$F" 2>/dev/null || true
priv rm -f "$F"
priv sed -i "\\#^$F #d" /etc/fstab || true
priv rm -f /etc/sysctl.d/99-panel-swap.conf
echo "Done."
`;
}

/** Replace /swapfile with one of another size. Everything that could stop it half way is checked before swap is turned off. */
function resizeScript(host, sizeMb) {
  const mb = checkSize(sizeMb);
  return `set -euo pipefail
USE_SUDO=${host.useSudo ? 1 : 0}
${PRIV}
F=${SWAP_FILE}
[ -e "$F" ] || { echo "!! No $F to resize."; exit 1; }
OLD=$(( $(stat -c %s "$F") / 1048576 ))
FREE=$(df -Pm / | awk 'NR==2{print $4}')
if [ $(( FREE + OLD )) -lt $(( ${mb} + ${KEEP_FREE_MB} )) ]; then echo "!! Not enough disk space for ${mb} MB of swap. Nothing was changed."; exit 1; fi
USED=$(swapon --show=NAME,USED --noheadings --bytes 2>/dev/null | awk -v f="$F" '$1==f{print int($2/1048576)}')
AVAIL=$(awk '/^MemAvailable:/{print int($2/1024)}' /proc/meminfo)
if [ "\${USED:-0}" -ge "$AVAIL" ]; then echo "!! \${USED} MB is in swap but only $AVAIL MB of memory is free, so swap cannot be turned off now. Stop something first. Nothing was changed."; exit 1; fi
SWAPPINESS=$(cat /proc/sys/vm/swappiness 2>/dev/null || echo 10)
step "Turning the old swap file off"
if [ -n "\${USED}" ]; then priv swapoff "$F"; fi
priv rm -f "$F"
step "Creating a ${mb} MB swap file"
priv dd if=/dev/zero of="$F" bs=1M count=${mb} status=none || { priv rm -f "$F"; echo "!! Could not write it. The server now has no swap file: add it again."; exit 1; }
priv chmod 600 "$F"
priv mkswap "$F"
priv swapon "$F"
grep -qs "^$F " /etc/fstab || echo "$F none swap sw 0 0" | priv tee -a /etc/fstab >/dev/null
echo "vm.swappiness=$SWAPPINESS" | priv tee /etc/sysctl.d/99-panel-swap.conf >/dev/null
echo; priv swapon --show
echo "Done."
`;
}

/** How eagerly the kernel moves memory to swap (0-100), now and after a reboot. */
function swappinessScript({ useSudo }, value) {
  const v = Number(value);
  if (value === '' || value === null || !Number.isInteger(v) || v < 0 || v > 100) throw httpError(400, 'Swappiness is a whole number from 0 to 100');
  return `set -euo pipefail
USE_SUDO=${useSudo ? 1 : 0}
${PRIV}
echo "vm.swappiness=${v}" | priv tee /etc/sysctl.d/99-panel-swap.conf >/dev/null
priv sysctl -w vm.swappiness=${v}
echo "Done."
`;
}

async function status(host) {
  const r = await host.run('bash', ['-s'], { stdin: STATUS_SCRIPT, timeout: 20000 });
  if (!/memtotal=/.test(r.stdout)) throw httpError(400, 'Could not read the memory information of this server');
  return parseStatus(r.stdout);
}

module.exports = { status, parseStatus, recommendedSwapMb, createScript, removeScript, resizeScript, swappinessScript, checkSize, SWAP_FILE };
