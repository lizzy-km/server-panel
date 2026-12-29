'use strict';
/**
 * Disks on a managed server: space and inodes, what is using them, a fixed list of safe cleanups and growing the root filesystem after
 * its volume was enlarged. Nothing here takes a path to delete: every cleanup is one of the fixed targets below.
 */
const { httpError } = require('./auth');
const { PRIV } = require('./scripts');
const sys = require('./sys');

const DIR_RE = /^\/[^\0\r\n]{0,500}$/;
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const head = (useSudo) => `USE_SUDO=${useSudo ? 1 : 0}\n${PRIV}\n`;

// what counts as a rotated log and as an old temporary file: used both to measure and to delete
const OLD_LOGS = `/var/log -xdev -type f \\( -name '*.gz' -o -name '*.[0-9]' -o -name '*-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]' \\)`;
const OLD_TMP = '/tmp /var/tmp -xdev -type f -mtime +10 -atime +10';
const sum = (find) => `priv find ${find} -printf '%s\\n' 2>/dev/null | awk '{s+=$1} END{print s+0}'`;
const dirSize = (dirs) => `priv du -sxcb ${dirs} 2>/dev/null | awk 'END{print $1+0}'`;

const CLEANUPS = {
  packages: { size: dirSize('/var/cache/dnf /var/cache/apt/archives'), run: 'if command -v dnf >/dev/null 2>&1; then priv dnf clean all; else priv apt-get clean; fi' },
  journal: { size: dirSize('/var/log/journal /run/log/journal'), run: 'priv journalctl --vacuum-size=200M' },
  logs: { size: sum(OLD_LOGS), run: `priv find ${OLD_LOGS} -print -delete` },
  tmp: { size: sum(OLD_TMP), run: `priv find ${OLD_TMP} -print -delete` },
};

function parseInodes(text) {
  const out = {};
  for (const line of String(text || '').split('\n').slice(1)) {
    const m = line.match(/^\S+\s+\d+\s+\d+\s+\d+\s+(\d+)%\s+(.+)$/);
    if (m) out[m[2]] = Number(m[1]);
  }
  return out;
}

async function overview(host) {
  const [disks, i] = await Promise.all([sys.disks(host), host.run('df', ['-P', '-i'])]);
  const inodes = parseInodes(i.stdout);
  return { disks: disks.map((d) => ({ ...d, inodePercent: inodes[d.mount] ?? null })) };
}

/** The folders and large files directly under one folder, staying on its filesystem. */
async function usage(host, dir) {
  if (!DIR_RE.test(String(dir))) throw httpError(400, 'Give the full path of a folder');
  const d = shq(dir);
  const script = `${head(host.useSudo)}[ -d ${d} ] || priv test -d ${d} || { echo missing; exit 0; }
priv timeout 60 du -xk --max-depth=1 -- ${d} 2>/dev/null | sort -rn | head -n 26 | sed 's/^/D\\t/'
[ "\${PIPESTATUS[0]}" = 124 ] && echo timeout
priv timeout 60 find ${d} -xdev -type f -size +50M -printf '%s\\t%p\\n' 2>/dev/null | sort -rn | head -n 20 | sed 's/^/F\\t/'
`;
  const r = await host.run('bash', ['-s'], { stdin: script, timeout: 150000 });
  const lines = r.stdout.split('\n');
  if (lines[0] === 'missing') throw httpError(404, 'No such folder');
  const out = { path: dir, total: null, folders: [], files: [], partial: lines.includes('timeout') || r.timedOut };
  for (const line of lines) {
    const [kind, size, ...rest] = line.split('\t'); const p = rest.join('\t');
    if (kind === 'D' && p === dir) out.total = Number(size) * 1024;
    else if (kind === 'D') out.folders.push({ path: p, size: Number(size) * 1024 });
    else if (kind === 'F') out.files.push({ path: p, size: Number(size) });
  }
  return out;
}

async function cleanupSizes(host) {
  const script = head(host.useSudo) + Object.entries(CLEANUPS).map(([k, c]) => `echo "${k}=$(${c.size})"`).join('\n') + '\n';
  const r = await host.run('bash', ['-s'], { stdin: script, timeout: 90000 });
  const sizes = {};
  for (const line of r.stdout.split('\n')) { const m = /^([a-z]+)=(\d+)$/.exec(line); if (m && CLEANUPS[m[1]]) sizes[m[1]] = Number(m[2]); }
  return sizes;
}

function cleanupScript({ useSudo }, target) {
  if (!Object.hasOwn(CLEANUPS, target)) throw httpError(400, 'Invalid cleanup target');
  return `set -euo pipefail\n${head(useSudo)}step "Cleaning up"\n${CLEANUPS[target].run}\necho\ndf -h /\necho "Done."\n`;
}

/** Ask the kernel to let go of file cache it would give back anyway. It frees no memory that programs hold. */
function dropCacheScript({ useSudo }) {
  return `set -euo pipefail\n${head(useSudo)}free -h\nstep "Writing to disk and dropping the file cache"\nsync\necho 3 | priv tee /proc/sys/vm/drop_caches >/dev/null\nfree -h\necho "Done."\n`;
}

/** After the volume was enlarged (EBS "Modify volume"): grow the partition, then the filesystem, of / only. */
function growScript({ useSudo }) {
  return `set -euo pipefail\n${head(useSudo)}SRC=$(findmnt -no SOURCE /)
TYPE=$(findmnt -no FSTYPE /)
case "$TYPE" in xfs|ext2|ext3|ext4) ;; *) echo "!! / is $TYPE: only XFS and ext filesystems can be grown here."; exit 1;; esac
echo "/ is $TYPE on $SRC"; df -h /
DISK=$(lsblk -no PKNAME "$SRC" 2>/dev/null | head -n 1 || true)
PART=$(cat "/sys/class/block/$(basename "$SRC")/partition" 2>/dev/null || true)
if [ -n "$DISK" ] && [ -n "$PART" ]; then
  command -v growpart >/dev/null 2>&1 || { echo "!! growpart is not installed (package cloud-utils-growpart)."; exit 1; }
  step "Growing partition $PART of /dev/$DISK"
  if ! out=$(priv growpart "/dev/$DISK" "$PART" 2>&1); then echo "$out"; case "$out" in *NOCHANGE*) ;; *) exit 1;; esac; else echo "$out"; fi
fi
step "Growing the filesystem"
if [ "$TYPE" = xfs ]; then priv xfs_growfs /; else priv resize2fs "$SRC"; fi
echo; df -h /
echo "Done. If the size did not change, enlarge the volume first (AWS console, EC2, Volumes, Modify volume), then run this again."
`;
}

module.exports = { overview, parseInodes, usage, cleanupSizes, cleanupScript, dropCacheScript, growScript, CLEANUPS };
