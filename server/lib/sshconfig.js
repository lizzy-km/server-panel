'use strict';
/**
 * SSH server configuration, edited safely.
 *
 * Every change goes through ONE transaction:
 *   1. the file is backed up and written;
 *   2. `sshd -t` must accept it and `sshd -T` must show what was asked for (and must not show anything that would cut the
 *      panel off: another port, no key login, an AllowUsers list without the panel's user, root login off for root);
 *   3. sshd is reloaded (running sessions stay);
 *   4. the panel opens a brand-new connection to prove it still works;
 *   5. only then is a server-side timer cancelled. Without that confirmation the SERVER restores the old file by itself.
 * The port is never changed from here: the panel could not reach the server afterwards.
 */
const crypto = require('crypto');
const { httpError } = require('./auth');
const { shq } = require('./host');
const { fingerprintOf } = require('./keys');

const DROPIN = '00-panel-hardening.conf';
const PRIV = 'priv() { if [ "$USE_SUDO" = 1 ] && [ "$(id -u)" != 0 ]; then sudo -n "$@"; else "$@"; fi; }';

const B = ['yes', 'no'];
/** What the form offers. Anything else is refused: this list is also the whitelist for the generated file. */
const SETTINGS = [
  { key: 'PermitRootLogin', label: 'Root login', group: 'Who can log in', type: 'enum', values: ['yes', 'prohibit-password', 'forced-commands-only', 'no'], help: '“prohibit-password”: root only with a key. “no”: nobody logs in as root.' },
  { key: 'PasswordAuthentication', label: 'Password login', group: 'Who can log in', type: 'enum', values: B, help: 'Turn off once keys work: passwords can be guessed.' },
  { key: 'PubkeyAuthentication', label: 'Key login', group: 'Who can log in', type: 'enum', values: B, help: 'The panel itself needs this on.' },
  { key: 'KbdInteractiveAuthentication', label: 'Keyboard-interactive login', group: 'Who can log in', type: 'enum', values: B, help: 'Used for one-time-password prompts; off is normal.' },
  { key: 'PermitEmptyPasswords', label: 'Accounts with an empty password', group: 'Who can log in', type: 'enum', values: B, help: 'Should always be “no”.', danger: 'yes' },
  { key: 'AllowUsers', label: 'Only these users (AllowUsers)', group: 'Who can log in', type: 'list', help: 'Space-separated. Empty = everyone allowed. Must include the user the panel connects as.' },
  { key: 'AllowGroups', label: 'Only these groups (AllowGroups)', group: 'Who can log in', type: 'list', help: 'Space-separated. Empty = no group limit.' },
  { key: 'DenyUsers', label: 'Never these users (DenyUsers)', group: 'Who can log in', type: 'list', help: 'Space-separated.' },
  { key: 'MaxAuthTries', label: 'Login attempts per connection', group: 'Limits', type: 'int', min: 1, max: 20, help: 'Default 6.' },
  { key: 'MaxSessions', label: 'Sessions per connection', group: 'Limits', type: 'int', min: 1, max: 100, help: 'Default 10.' },
  { key: 'LoginGraceTime', label: 'Seconds to log in before disconnect', group: 'Limits', type: 'int', min: 10, max: 600, help: 'Default 120.' },
  { key: 'MaxStartups', label: 'Unauthenticated connections (MaxStartups)', group: 'Limits', type: 'pattern', re: /^\d{1,3}(:\d{1,3}:\d{1,3})?$/, help: 'For example 10:30:60. Lower values blunt connection floods.' },
  { key: 'ClientAliveInterval', label: 'Keep-alive interval (seconds)', group: 'Idle connections', type: 'int', min: 0, max: 3600, help: '0 = off. With the count below, idle sessions are closed after interval × count.' },
  { key: 'ClientAliveCountMax', label: 'Keep-alive misses before closing', group: 'Idle connections', type: 'int', min: 0, max: 20, help: 'Default 3.' },
  { key: 'TCPKeepAlive', label: 'TCP keep-alive', group: 'Idle connections', type: 'enum', values: B },
  { key: 'X11Forwarding', label: 'X11 forwarding', group: 'Forwarding', type: 'enum', values: B, help: 'Graphical programs over SSH. Off on servers.' },
  { key: 'AllowTcpForwarding', label: 'TCP forwarding (tunnels)', group: 'Forwarding', type: 'enum', values: ['yes', 'no', 'local', 'remote'], help: '“no” blocks ssh -L / -R tunnels, including database tunnels.' },
  { key: 'AllowAgentForwarding', label: 'Agent forwarding', group: 'Forwarding', type: 'enum', values: B },
  { key: 'StrictModes', label: 'Check file permissions of ~/.ssh', group: 'Other', type: 'enum', values: B, help: 'Keep “yes”: refuses keys in group-writable folders.' },
  { key: 'UseDNS', label: 'Reverse-DNS lookup of clients', group: 'Other', type: 'enum', values: B, help: 'Off speeds up logins.' },
  { key: 'LogLevel', label: 'Log detail', group: 'Other', type: 'enum', values: ['QUIET', 'FATAL', 'ERROR', 'INFO', 'VERBOSE', 'DEBUG'], help: 'VERBOSE also logs which key logged in.' },
  { key: 'PrintMotd', label: 'Show the message of the day', group: 'Other', type: 'enum', values: B },
  { key: 'Banner', label: 'Warning banner file', group: 'Other', type: 'pattern', re: /^(none|\/[A-Za-z0-9._\/-]{1,100})$/, help: 'A file shown before login, e.g. /etc/issue.net. “none” = off.' },
];
const BY_KEY = Object.fromEntries(SETTINGS.map((s) => [s.key, s]));
const NAME_RE = /^[A-Za-z0-9._@+-]{1,64}$/;

function cleanValue(spec, raw) {
  const v = String(raw ?? '').trim();
  if (/[\r\n\0]/.test(v)) throw httpError(400, `${spec.key}: must be on one line`);
  if (spec.type === 'enum') { if (!spec.values.includes(v)) throw httpError(400, `${spec.key}: choose one of ${spec.values.join(', ')}`); return v; }
  if (spec.type === 'int') { const n = Number(v); if (!/^\d+$/.test(v) || n < spec.min || n > spec.max) throw httpError(400, `${spec.key}: a number from ${spec.min} to ${spec.max}`); return String(n); }
  if (spec.type === 'pattern') { if (!spec.re.test(v)) throw httpError(400, `${spec.key}: invalid value`); return v; }
  if (spec.type === 'list') { const items = v.split(/[\s,]+/).filter(Boolean); if (!items.length || items.length > 50 || !items.every((x) => NAME_RE.test(x.replace(/^!/, '')))) throw httpError(400, `${spec.key}: space-separated names (letters, digits . _ - @ +)`); return items.join(' '); }
  throw httpError(400, `${spec.key}: unsupported`);
}

class SshConfigManager {
  constructor({ servers, config }) { Object.assign(this, { servers, config }); }
  hostOf(id) { return this.servers.entry(id).host; }
  dir() { return this.config.sshdDropinDir; }
  mainFile() { return this.config.sshdMainFile; }

  async facts(host) {
    const script = `USE_SUDO=${host.useSudo ? 1 : 0}\n${PRIV}
SSHD_BIN=$(command -v sshd 2>/dev/null || echo /usr/sbin/sshd)
priv "$SSHD_BIN" -T 2>/dev/null || true
`;
    const r = await host.run('bash', ['-s'], { stdin: script, timeout: 30000 });
    const eff = {};
    for (const line of r.stdout.split('\n')) { const m = line.match(/^(\S+)\s+(.*)$/); if (m && !(m[1] in eff)) eff[m[1].toLowerCase()] = m[2].trim(); }
    return eff;
  }

  /** The one place that changes SSH files: back up, write, validate, verify, reload, prove a new connection works, or roll back. */
  async transaction(serverId, { file, content, expect = [] }) {
    const host = this.hostOf(serverId);
    const eff = await this.facts(host);
    if (!Object.keys(eff).length) throw httpError(400, 'Could not read the SSH settings: the SSH user needs passwordless sudo (and sshd must be installed).');
    const dir = this.dir(); const confirm = `${dir}/.panel-ssh-confirm`;
    const base = file.split('/').pop(); const bak = `${file.slice(0, file.length - base.length)}.${base}.panel-bak`;
    const user = host.username || '';
    const port = eff.port || String(host.port || 22);
    const checks = [`grep -qix ${shq(`port ${port}`)} <<< "$EFF" || { restore; echo "@@STATE port"; echo "This would change the SSH port. The panel could not reach the server afterwards, so the change was undone. Change the port in a shell, then update the server's port in the panel."; exit 1; }`];
    if (host.kind === 'ssh') {
      checks.push(`grep -qix 'pubkeyauthentication yes' <<< "$EFF" || { restore; echo "@@STATE nokey"; echo "Key login must stay on: the panel connects with a key."; exit 1; }`);
      if (user === 'root') checks.push(`grep -qixE 'permitrootlogin (no)' <<< "$EFF" && { restore; echo "@@STATE root"; echo "The panel connects as root, so root login must stay allowed."; exit 1; } || true`);
      if (user) checks.push(`AU=$(grep -iE '^allowusers ' <<< "$EFF" | head -1); if [ -n "$AU" ] && ! tr ' ' '\\n' <<< "$AU" | tail -n +2 | grep -qxE ${shq(`(${user.replace(/[.+]/g, '\\$&')}|${user.replace(/[.+]/g, '\\$&')}@.*|\\*)`)}; then restore; echo "@@STATE allowusers"; echo "AllowUsers would not include ${user}, the user the panel connects as."; exit 1; fi`);
      if (user) checks.push(`DU=$(grep -iE '^denyusers ' <<< "$EFF" | head -1); if [ -n "$DU" ] && tr ' ' '\\n' <<< "$DU" | tail -n +2 | grep -qxF ${shq(user)}; then restore; echo "@@STATE denyusers"; echo "DenyUsers would block ${user}, the user the panel connects as."; exit 1; fi`);
    }
    for (const [k, v] of expect) checks.push(`grep -qix ${shq(`${k.toLowerCase()} ${v}`)} <<< "$EFF" || { restore; echo "@@STATE overridden"; echo "${k} is overridden by another SSH config file (or not accepted by this sshd)"; exit 1; }`);
    const delay = this.config.sshRollbackSeconds;
    const script = `set -u
${PRIV}
USE_SUDO=${host.useSudo ? 1 : 0}
F=${shq(file)}; BAK=${shq(bak)}; CONFIRM=${shq(confirm)}; DIR=${shq(dir)}
priv mkdir -p "$DIR"
priv rm -f "$CONFIRM"
if [ -f "$F" ]; then priv cp -p "$F" "$BAK"; else priv rm -f "$BAK"; fi
restore() { if [ -f "$BAK" ]; then priv cp -p "$BAK" "$F"; else priv rm -f "$F"; fi; }
${content === null ? 'priv rm -f "$F"' : `printf '%s' ${shq(content)} | priv tee "$F" >/dev/null\npriv chmod ${file === this.mainFile() ? '644' : '600'} "$F"`}
SSHD_BIN=$(command -v sshd 2>/dev/null || echo /usr/sbin/sshd)
if ! OUT=$(priv "$SSHD_BIN" -t 2>&1); then restore; echo "@@STATE invalid"; echo "$OUT"; exit 1; fi
EFF=$(priv "$SSHD_BIN" -T 2>/dev/null)
${checks.join('\n')}
nohup setsid bash -c 'sleep ${delay}; if [ ! -e "'"$CONFIRM"'" ]; then if [ -f "'"$BAK"'" ]; then cp -p "'"$BAK"'" "'"$F"'"; else rm -f "'"$F"'"; fi; systemctl reload sshd 2>/dev/null || systemctl reload ssh 2>/dev/null; fi; rm -f "'"$CONFIRM"'" "'"$BAK"'"' >/dev/null 2>&1 < /dev/null &
priv systemctl reload sshd 2>/dev/null || priv systemctl reload ssh
echo "@@STATE applied"
`;
    const r = await host.run('bash', ['-s'], { stdin: script, timeout: 60000 });
    const state = (r.stdout.match(/@@STATE (\w+)/) || [])[1];
    if (state !== 'applied') throw httpError(400, `SSH settings were NOT changed: ${(r.stdout.replace(/@@STATE \w+\n?/, '') || r.stderr).trim().split('\n').slice(-2).join(' ') || 'sshd rejected them'}`);
    let verified = true;
    if (host.kind === 'ssh') { try { host.disconnect(); await host.connect(); } catch { verified = false; } }
    if (verified) { const c = await host.runPriv('touch', [confirm]); if (!c.ok) verified = false; }
    if (!verified) throw httpError(502, `After the change the panel could not open a new SSH connection. The server will undo the change by itself within ${delay} seconds; reconnect then.`);
    return { ok: true };
  }

  // ------------------------------------------------------------------ settings form (one managed drop-in)

  async overview(serverId) {
    const host = this.hostOf(serverId);
    const eff = await this.facts(host);
    const cur = await host.runPriv('cat', [`${this.dir()}/${DROPIN}`]);
    const managed = {};
    for (const l of (cur.ok ? cur.stdout : '').split('\n')) { const m = l.match(/^(\w+)\s+(.+)$/); if (m && BY_KEY[m[1]]) managed[m[1]] = m[2].trim(); }
    const effective = {};
    for (const s of SETTINGS) if (eff[s.key.toLowerCase()] !== undefined) effective[s.key] = eff[s.key.toLowerCase()];
    const files = await this.listFiles(serverId);
    return { settings: SETTINGS.map(({ re, ...s }) => s), effective, managed, port: Number(eff.port) || host.port || 22, user: host.username || require('os').userInfo().username, readable: Object.keys(eff).length > 0, files, sshHost: host.kind === 'ssh' };
  }

  async applySettings(serverId, { set = {}, unset = [] } = {}) {
    const host = this.hostOf(serverId);
    const cur = await host.runPriv('cat', [`${this.dir()}/${DROPIN}`]);
    const want = {};
    for (const l of (cur.ok ? cur.stdout : '').split('\n')) { const m = l.match(/^(\w+)\s+(.+)$/); if (m && BY_KEY[m[1]]) want[m[1]] = m[2].trim(); }
    for (const [k, v] of Object.entries(set || {})) { if (!BY_KEY[k]) throw httpError(400, `Unknown setting ${k}`); want[k] = cleanValue(BY_KEY[k], v); }
    for (const k of unset || []) { if (!BY_KEY[k]) throw httpError(400, `Unknown setting ${k}`); delete want[k]; }
    const body = Object.keys(want).length ? `# Written by Server Panel (Security → SSH settings). Delete this file to go back to the server defaults.\n${Object.entries(want).map(([k, v]) => `${k} ${v}`).join('\n')}\n` : null;
    const expect = Object.entries(want).filter(([k]) => !['AllowUsers', 'AllowGroups', 'DenyUsers', 'Banner'].includes(k)).map(([k, v]) => [k, v]);
    await this.transaction(serverId, { file: `${this.dir()}/${DROPIN}`, content: body, expect });
    return { ok: true, managed: want };
  }

  // ------------------------------------------------------------------ raw files

  async listFiles(serverId) {
    const host = this.hostOf(serverId);
    const r = await host.runPriv('bash', ['-c', `ls -1 ${shq(this.dir())} 2>/dev/null | grep -E '\\.conf$' || true`]);
    const names = r.ok ? r.stdout.split('\n').filter(Boolean) : [];
    return [{ name: 'sshd_config', path: this.mainFile(), main: true }, ...names.map((n) => ({ name: `sshd_config.d/${n}`, path: `${this.dir()}/${n}`, managed: n === DROPIN }))];
  }

  resolve(name) {
    if (name === 'sshd_config') return this.mainFile();
    const m = String(name).match(/^sshd_config\.d\/([A-Za-z0-9][A-Za-z0-9._-]{0,60}\.conf)$/);
    if (!m) throw httpError(400, 'Choose sshd_config or a .conf file inside sshd_config.d');
    return `${this.dir()}/${m[1]}`;
  }

  async readFile(serverId, name) {
    const host = this.hostOf(serverId);
    const r = await host.runPriv('cat', [this.resolve(name)]);
    if (!r.ok) throw httpError(404, 'That file does not exist on this server');
    return { name, content: r.stdout };
  }

  async writeFile(serverId, name, content) {
    const file = this.resolve(name);
    const text = String(content ?? '');
    if (text.length > 100000 || text.includes('\0')) throw httpError(400, 'The file is too large or contains binary data');
    await this.transaction(serverId, { file, content: text.replace(/\r\n/g, '\n').replace(/\n*$/, '\n') });
    return { ok: true };
  }

  async deleteFile(serverId, name) {
    if (name === 'sshd_config') throw httpError(400, 'The main SSH configuration file cannot be deleted');
    await this.transaction(serverId, { file: this.resolve(name), content: null });
    return { ok: true };
  }

  // ------------------------------------------------------------------ authorized_keys of the user the panel connects as

  async keysPath(host) {
    const r = await host.run('sh', ['-c', 'printf %s "$HOME"']);
    const home = r.stdout.trim();
    if (!/^\/[A-Za-z0-9._\/-]+$/.test(home)) throw httpError(400, 'Could not find the home folder of the SSH user');
    return `${home}/.ssh/authorized_keys`;
  }

  parseKeys(text, panelFp) {
    const out = [];
    for (const raw of text.split('\n')) {
      const line = raw.trim(); if (!line || line.startsWith('#')) continue;
      const m = line.match(/^(?:(\S+=\S+|\S+,\S+)\s+)?(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+([A-Za-z0-9+/=]+)(?:\s+(.*))?$/);
      if (!m) { out.push({ line, valid: false, fingerprint: crypto.createHash('sha256').update(line).digest('hex').slice(0, 16), comment: '', type: '?' }); continue; }
      let fp = ''; try { fp = fingerprintOf(Buffer.from(m[3], 'base64')); } catch { /* bad base64 */ }
      out.push({ line, valid: true, options: m[1] || '', type: m[2], fingerprint: fp, comment: m[4] || '', panel: !!panelFp && fp === panelFp });
    }
    return out;
  }

  panelFingerprint(serverId) { const rec = (this.servers.records || []).find((r) => r.id === serverId); return rec ? rec.keyFingerprint : null; }

  async keys(serverId) {
    const host = this.hostOf(serverId);
    const p = await this.keysPath(host);
    const r = await host.run('cat', [p]);
    const keys = this.parseKeys(r.ok ? r.stdout : '', this.panelFingerprint(serverId));
    return { path: p, user: host.username || require('os').userInfo().username, keys: keys.map(({ line, ...k }) => k) };
  }

  async writeKeys(host, p, lines) {
    const dir = p.replace(/\/authorized_keys$/, '');
    await host.run('sh', ['-c', `mkdir -p ${shq(dir)} && chmod 700 ${shq(dir)}`]);
    const r = await host.run('sh', ['-c', `set -e; trap 'rm -f ${shq(p + '.panel-new')}' EXIT; cat > ${shq(p + '.panel-new')}; chmod 600 ${shq(p + '.panel-new')}; cp -p ${shq(p)} ${shq(p + '.panel-bak')} 2>/dev/null || true; mv ${shq(p + '.panel-new')} ${shq(p)}`], { stdin: lines.length ? lines.join('\n') + '\n' : '' });
    if (!r.ok) throw httpError(500, `Could not write ${p}: ${(r.stderr || '').trim()}`);
  }

  async addKey(serverId, key) {
    const host = this.hostOf(serverId);
    const line = String(key || '').trim();
    if (/[\r\n]/.test(line) || line.length > 4000) throw httpError(400, 'Paste ONE public key on one line');
    const parsed = this.parseKeys(line, null)[0];
    if (!parsed || !parsed.valid || parsed.options) throw httpError(400, 'That does not look like a public key (ssh-ed25519 AAAA… or ssh-rsa AAAA…). Paste the .pub file contents, not the private key.');
    if (/[\x00-\x1f]/.test(parsed.comment)) throw httpError(400, 'Invalid comment');
    const p = await this.keysPath(host);
    const cur = await host.run('cat', [p]);
    const existing = this.parseKeys(cur.ok ? cur.stdout : '', null);
    if (existing.some((k) => k.fingerprint === parsed.fingerprint)) throw httpError(409, 'That key is already authorised');
    const lines = (cur.ok ? cur.stdout : '').split('\n').map((l) => l.trim()).filter(Boolean); lines.push(line);
    await this.writeKeys(host, p, lines);
    return { ok: true, fingerprint: parsed.fingerprint };
  }

  async removeKey(serverId, fingerprint) {
    const host = this.hostOf(serverId);
    const p = await this.keysPath(host);
    const cur = await host.run('cat', [p]);
    const panelFp = this.panelFingerprint(serverId);
    const parsed = this.parseKeys(cur.ok ? cur.stdout : '', panelFp);
    const target = parsed.filter((k) => k.fingerprint === fingerprint);
    if (!target.length) throw httpError(404, 'That key is not in the file (it may already be removed)');
    if (target.some((k) => k.panel)) throw httpError(400, 'This is the key the panel itself uses to connect. Removing it would lock the panel out of this server.');
    const rest = parsed.filter((k) => k.fingerprint !== fingerprint);
    if (!rest.some((k) => k.valid)) throw httpError(400, 'This is the last key. Removing it would lock everyone out of this account.');
    await this.writeKeys(host, p, rest.map((k) => k.line));
    return { ok: true };
  }
}

module.exports = { SshConfigManager, SETTINGS, BY_KEY, DROPIN, cleanValue };
