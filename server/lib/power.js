'use strict';
/** Restart / power actions for a managed server. The command is started detached with a short delay, so the answer reaches the panel before the SSH connection goes away. */
const { httpError } = require('./auth');

const DELAY_SECONDS = 3;

async function reboot(host) {
  if (host.kind === 'local') throw httpError(400, 'This is the computer the panel itself runs on. Rebooting it would stop the panel, so it is not offered here: restart it from the operating system.');
  const priv = host.useSudo && host.username !== 'root' ? 'sudo -n ' : '';
  const script = `${priv}true || { echo "sudo is required to reboot" >&2; exit 1; }
nohup setsid ${priv}bash -c 'sleep ${DELAY_SECONDS}; systemctl reboot || /sbin/reboot' >/dev/null 2>&1 < /dev/null &
echo scheduled
`;
  const r = await host.run('bash', ['-s'], { stdin: script, timeout: 20000 });
  if (!/scheduled/.test(r.stdout)) throw httpError(400, `The reboot could not be started: ${(r.stderr || r.stdout).trim().split('\n').pop() || 'needs passwordless sudo'}`);
  // the old connection will die with the server: drop it so the next request opens a fresh one
  setTimeout(() => { try { host.disconnect(); } catch { /* gone */ } }, (DELAY_SECONDS + 1) * 1000).unref();
  return { ok: true, in: DELAY_SECONDS };
}

module.exports = { reboot, DELAY_SECONDS };
