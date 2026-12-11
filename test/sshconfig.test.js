'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { canTarget, makeStack, tmp } = require('./helpers');
const { cleanValue, BY_KEY } = require('../server/lib/sshconfig');

const skip = !canTarget();
let st; let state; const AK = '/root/.ssh/authorized_keys'; let hadKeys = null;
const api = (m, p, b) => st.call(m, p, b);
const rd = (f) => { try { return fs.readFileSync(path.join(state, f), 'utf8'); } catch { return null; } };

before(async () => {
  if (skip) return;
  st = await makeStack(); state = st.target.state;
  fs.writeFileSync(path.join(state, 'sshd_config'), '# main sshd_config\nPort 22\nSubsystem sftp internal-sftp\n');
  fs.mkdirSync('/root/.ssh', { recursive: true, mode: 0o700 });
  hadKeys = fs.existsSync(AK) ? fs.readFileSync(AK) : null;
});
after(() => { if (skip) return; st.stop(); if (hadKeys) fs.writeFileSync(AK, hadKeys); else fs.rmSync(AK, { force: true }); });

test('values are validated before anything is written', () => {
  assert.equal(cleanValue(BY_KEY.MaxAuthTries, '3'), '3');
  assert.throws(() => cleanValue(BY_KEY.MaxAuthTries, '99'), /number from 1 to 20/);
  assert.throws(() => cleanValue(BY_KEY.MaxAuthTries, '3; rm -rf /'), /number from/);
  assert.throws(() => cleanValue(BY_KEY.PermitRootLogin, 'maybe'), /choose one of/);
  assert.equal(cleanValue(BY_KEY.AllowUsers, 'ec2-user, deploy'), 'ec2-user deploy');
  assert.throws(() => cleanValue(BY_KEY.AllowUsers, 'a;b'), /space-separated names/);
  assert.throws(() => cleanValue(BY_KEY.AllowUsers, 'ok\nPermitRootLogin yes'), /one line/, 'no new lines: no directive injection');
  assert.equal(cleanValue(BY_KEY.Banner, '/etc/issue.net'), '/etc/issue.net');
  assert.throws(() => cleanValue(BY_KEY.Banner, '/etc/../x y'), /invalid/);
  assert.equal(cleanValue(BY_KEY.MaxStartups, '10:30:60'), '10:30:60');
});

test('overview: every setting with its current value, and the files', { skip }, async () => {
  const r = await api('GET', '/api/ssh/config');
  assert.equal(r.status, 200, r.raw);
  assert.ok(r.json.settings.length >= 20 && r.json.settings.every((s) => s.key && s.label && s.group && s.type));
  assert.ok(!JSON.stringify(r.json.settings).includes('"re"'));
  assert.equal(r.json.effective.PermitRootLogin, 'yes'); assert.equal(r.json.port, 22); assert.equal(r.json.readable, true);
  assert.deepEqual(r.json.files.map((f) => f.name), ['sshd_config']);
});

test('settings form: writes one managed file, reflects in the effective values, unsets cleanly', { skip }, async () => {
  const ok = await api('POST', '/api/ssh/settings', { set: { MaxAuthTries: 3, LogLevel: 'VERBOSE', ClientAliveInterval: 300, X11Forwarding: 'no' } });
  assert.equal(ok.status, 200, ok.raw);
  const file = rd('sshd.d/00-panel-hardening.conf');
  for (const l of ['MaxAuthTries 3', 'LogLevel VERBOSE', 'ClientAliveInterval 300', 'X11Forwarding no']) assert.ok(file.includes(l), l);
  const ov = (await api('GET', '/api/ssh/config')).json;
  assert.equal(ov.effective.MaxAuthTries, '3'); assert.equal(ov.managed.LogLevel, 'VERBOSE');
  assert.ok(ov.files.some((f) => f.managed));
  // changing one keeps the others
  assert.equal((await api('POST', '/api/ssh/settings', { set: { MaxAuthTries: 5 } })).status, 200);
  assert.match(rd('sshd.d/00-panel-hardening.conf'), /MaxAuthTries 5/); assert.match(rd('sshd.d/00-panel-hardening.conf'), /LogLevel VERBOSE/);
  assert.equal((await api('POST', '/api/ssh/settings', { unset: ['MaxAuthTries', 'LogLevel', 'ClientAliveInterval', 'X11Forwarding'] })).status, 200);
  assert.equal(rd('sshd.d/00-panel-hardening.conf'), null, 'the file goes away when nothing is managed');
  // bad input
  for (const body of [{ set: { Nope: 1 } }, { set: { MaxAuthTries: 'x' } }, { unset: ['Nope'] }, { set: { AllowUsers: 'a\nPermitRootLogin yes' } }]) assert.equal((await api('POST', '/api/ssh/settings', body)).status, 400, JSON.stringify(body));
});

test('settings that would lock the panel out are refused and rolled back', { skip }, async () => {
  const refused = async (set, re) => {
    const r = await api('POST', '/api/ssh/settings', { set });
    assert.equal(r.status, 400, JSON.stringify(set)); assert.match(r.json.error, re, r.json.error);
    assert.equal(rd('sshd.d/00-panel-hardening.conf'), null, 'rolled back');
  };
  await refused({ AllowUsers: 'someoneelse' }, /AllowUsers would not include root/);
  await refused({ DenyUsers: 'root' }, /DenyUsers would block root/);
  await refused({ PubkeyAuthentication: 'no' }, /Key login must stay on/);
  await refused({ PermitRootLogin: 'no' }, /connects as root/);
  assert.equal((await api('POST', '/api/ssh/settings', { set: { AllowUsers: 'root deploy' } })).status, 200, 'including the panel user is fine');
  assert.equal((await api('POST', '/api/ssh/settings', { unset: ['AllowUsers'] })).status, 200);
});

test('raw files: read, validate with sshd -t, never change the port, delete drop-ins', { skip }, async () => {
  const main = await api('GET', '/api/ssh/file?name=sshd_config');
  assert.equal(main.status, 200); assert.match(main.json.content, /Subsystem sftp/);
  // a new drop-in
  const ok = await api('PUT', '/api/ssh/file', { name: 'sshd_config.d/10-extra.conf', content: 'MaxSessions 5\r\n' });
  assert.equal(ok.status, 200, ok.raw);
  assert.equal(rd('sshd.d/10-extra.conf'), 'MaxSessions 5\n');
  assert.ok((await api('GET', '/api/ssh/config')).json.files.some((f) => f.name === 'sshd_config.d/10-extra.conf'));
  // sshd -t rejects: nothing is left behind
  const bad = await api('PUT', '/api/ssh/file', { name: 'sshd_config.d/20-bad.conf', content: 'Bogus yes\n' });
  assert.equal(bad.status, 400); assert.match(bad.json.error, /Bad configuration option/);
  assert.equal(rd('sshd.d/20-bad.conf'), null);
  // editing the main file keeps the old one on failure
  const before = rd('sshd_config');
  assert.equal((await api('PUT', '/api/ssh/file', { name: 'sshd_config', content: before + 'Bogus yes\n' })).status, 400);
  assert.equal(rd('sshd_config'), before, 'main file restored');
  assert.equal((await api('PUT', '/api/ssh/file', { name: 'sshd_config', content: before + '# edited from the panel\n' })).status, 200);
  assert.match(rd('sshd_config'), /edited from the panel/);
  // the port can never be changed from the panel
  const port = await api('PUT', '/api/ssh/file', { name: 'sshd_config.d/30-port.conf', content: 'Port 2222\n' });
  assert.equal(port.status, 400); assert.match(port.json.error, /change the SSH port/);
  assert.equal(rd('sshd.d/30-port.conf'), null);
  // names are whitelisted
  for (const name of ['../etc/passwd', 'sshd_config.d/../x.conf', 'sshd_config.d/x.txt', '/etc/passwd']) assert.equal((await api('GET', `/api/ssh/file?name=${encodeURIComponent(name)}`)).status, 400, name);
  assert.equal((await api('DELETE', '/api/ssh/file?name=sshd_config')).status, 400);
  assert.equal((await api('DELETE', '/api/ssh/file?name=sshd_config.d/10-extra.conf')).status, 200);
  assert.equal(rd('sshd.d/10-extra.conf'), null);
});

test('authorised keys: list, add, refuse duplicates and bad keys, never remove the panel key or the last key', { skip }, async () => {
  const panelPub = st.target.key.pub.trim();
  const tmpd = tmp('ak-'); execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'laptop', '-f', path.join(tmpd, 'k')]);
  const other = fs.readFileSync(path.join(tmpd, 'k.pub'), 'utf8').trim();
  fs.writeFileSync(AK, panelPub + '\n', { mode: 0o600 });
  let r = (await api('GET', '/api/ssh/keys')).json;
  assert.equal(r.keys.length, 1); assert.equal(r.keys[0].panel, true); assert.match(r.keys[0].fingerprint, /^SHA256:/);
  // the panel key alone: cannot be removed (it is the panel's connection AND the last key)
  const rm0 = await api('DELETE', `/api/ssh/keys?fingerprint=${encodeURIComponent(r.keys[0].fingerprint)}`);
  assert.equal(rm0.status, 400); assert.match(rm0.json.error, /key the panel itself uses/);
  const add = await api('POST', '/api/ssh/keys', { key: other });
  assert.equal(add.status, 200, add.raw);
  assert.equal(fs.readFileSync(AK, 'utf8').trim().split('\n').length, 2);
  assert.equal((fs.statSync(AK).mode & 0o777).toString(8), '600');
  assert.equal((await api('POST', '/api/ssh/keys', { key: other })).status, 409, 'duplicate');
  for (const key of ['not a key', 'ssh-ed25519', `command="rm -rf /" ${other}`, `${other}\nssh-rsa AAAA evil`, '-----BEGIN OPENSSH PRIVATE KEY-----']) assert.equal((await api('POST', '/api/ssh/keys', { key })).status, 400, key.slice(0, 30));
  r = (await api('GET', '/api/ssh/keys')).json;
  const mine = r.keys.find((k) => k.comment === 'laptop');
  assert.equal(mine.panel, false);
  assert.equal((await api('DELETE', `/api/ssh/keys?fingerprint=${encodeURIComponent(mine.fingerprint)}`)).status, 200);
  assert.equal(fs.readFileSync(AK, 'utf8').trim(), panelPub);
  assert.ok(fs.existsSync(`${AK}.panel-bak`), 'a backup of the previous file');
  assert.equal((await api('DELETE', '/api/ssh/keys?fingerprint=SHA256:nope')).status, 404);
});

test('only admins reach the SSH editor', { skip }, async () => {
  await api('POST', '/api/users', { username: 'viewers', password: 'viewerpassword1', role: 'viewer' });
  const login = await fetch(`${st.base}/api/login`, { method: 'POST', headers: { 'X-Panel-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'viewers', password: 'viewerpassword1' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  for (const [m, p] of [['GET', '/api/ssh/config'], ['GET', '/api/ssh/file?name=sshd_config'], ['GET', '/api/ssh/keys'], ['POST', '/api/ssh/settings'], ['PUT', '/api/ssh/file']]) {
    const r = await fetch(`${st.base}${p}${p.includes('?') ? '&' : '?'}server=${st.serverId}`, { method: m, headers: { 'X-Panel-Request': '1', 'Content-Type': 'application/json', Cookie: cookie }, body: m === 'GET' ? undefined : '{}' });
    assert.equal(r.status, 403, p);
  }
});

test('writing authorized_keys never replaces the file when the new copy could not be written', async () => {
  const { SshConfigManager } = require('../server/lib/sshconfig');
  const { spawn } = require('child_process');
  const host = { run: (cmd, args, { stdin = '' } = {}) => new Promise((resolve) => {
    const c = spawn(cmd, args); let err = '';
    c.stderr.on('data', (d) => { err += d; }); c.stdin.on('error', () => {}); c.stdin.end(stdinText(stdin));
    c.on('close', (code) => resolve({ ok: code === 0, stderr: err, code }));
  }) };
  const stdinText = (s) => s;
  const dir = tmp('akw-'); const p = path.join(dir, '.ssh', 'authorized_keys');
  const m = new SshConfigManager({ servers: {}, config: {} });
  await m.writeKeys(host, p, ['ssh-ed25519 AAAA one']);
  assert.equal(fs.readFileSync(p, 'utf8'), 'ssh-ed25519 AAAA one\n');
  assert.equal(fs.statSync(p).mode & 0o777, 0o600);
  // writing the new copy fails half way (like a full disk: the temporary name points at /dev/full): the old keys must stay exactly as they
  // were. The old command still ran its final `mv` after the failed write and put the broken copy in place of the keys.
  if (!fs.existsSync('/dev/full')) return;
  fs.symlinkSync('/dev/full', p + '.panel-new');
  await assert.rejects(() => m.writeKeys(host, p, ['ssh-ed25519 BBBB two']), /Could not write/);
  assert.equal(fs.readFileSync(p, 'utf8'), 'ssh-ed25519 AAAA one\n');
  assert.equal(fs.existsSync(p + '.panel-new'), false, 'the temporary copy is cleaned up');
  fs.rmSync(dir, { recursive: true, force: true });
});
