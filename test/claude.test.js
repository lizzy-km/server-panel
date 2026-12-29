'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index.js');

let app; let port; let dir; let admin = ''; let viewer = '';
const oldPath = process.env.PATH; const oldHome = process.env.HOME;
const call = (cookie, method, p, body) => new Promise((res) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', 'x-panel-request': '1', cookie } }, (r) => {
    let d = ''; r.on('data', (c) => (d += c));
    r.on('end', () => { if (r.headers['set-cookie']) cookie = r.headers['set-cookie'][0].split(';')[0]; let j; try { j = JSON.parse(d); } catch { j = d; } res({ status: r.statusCode, json: j, cookie }); });
  });
  req.end(body ? JSON.stringify(body) : undefined);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const generate = (body) => call(admin, 'POST', '/api/claude/generate?server=local', body);
const list = async () => (await call(admin, 'GET', '/api/claude/content?server=local')).json.items;
const waitItem = async (id) => { for (let i = 0; i < 100; i++) { const x = (await list()).find((r) => r.id === id); if (x.status !== 'running') return x; await sleep(100); } throw new Error('did not finish'); };

// stands in for Claude Code: records its arguments and stdin, then answers in stream-json
const FAKE = `#!/bin/bash
case "$1" in
  --version) echo "9.9.9 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn": true, "authMethod": "claude.ai", "subscriptionType": "max"}'; exit 0;;
esac
printf '%s\\n' "$@" > "$HOME/args.txt"
cat > "$HOME/prompt.txt"
grep -q BROKEN "$HOME/prompt.txt" && { echo 'Please run /login' >&2; exit 1; }
grep -q SLOW "$HOME/prompt.txt" && sleep 1
echo 'warning on stderr' >&2
printf '# Title\\n@@STATE kept as text\\n'
`;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-'));
  const home = path.join(dir, 'home'); fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'bin', 'claude'), FAKE, { mode: 0o755 });
  process.env.HOME = home;
  app = createApp({ dataDir: path.join(dir, 'data'), enableLocal: true, secret: 'x' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;
  admin = (await call('', 'POST', '/api/setup', { setupToken: app.auth.setupToken, username: 'admin', password: 'Correct-Horse-Battery-9' })).cookie;
  app.auth.createUser('viewer', 'Another-Strong-Pass-7', 'viewer');
  viewer = (await call('', 'POST', '/api/login', { username: 'viewer', password: 'Another-Strong-Pass-7' })).cookie;
});
after(async () => {
  app.server.close(); process.env.PATH = oldPath; process.env.HOME = oldHome;
  await sleep(500); // the audit log is appended in the background: let it land before the folder goes
  fs.rmSync(dir, { recursive: true, force: true });
});

test('status reports the installed version and sign-in', async () => {
  const r = await call(admin, 'GET', '/api/claude/status?server=local');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.installed, true);
  assert.equal(r.json.signedIn, true);
  assert.equal(r.json.plan, 'max');
});

test('content is generated, saved on the server and in the panel, and can be deleted', async () => {
  const prompt = "write a slogan\n$(touch pwned) `touch pwned` ' \"\nEOF";
  const r = await generate({ title: 'Summer Sale!', prompt });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const item = await waitItem(r.json.id);
  assert.equal(item.status, 'success', item.content);
  assert.equal(item.content, '# Title\n@@STATE kept as text\n');
  assert.match(item.path, /^~\/claude-content\/\d{4}-\d\d-\d\d-summer-sale-[0-9a-f]{8}\.md$/);
  const file = path.join(process.env.HOME, item.path.slice(2));
  assert.equal(fs.readFileSync(file, 'utf8'), item.content);
  assert.equal(fs.readFileSync(path.join(process.env.HOME, 'prompt.txt'), 'utf8'), `${prompt}\n`);
  const args = fs.readFileSync(path.join(process.env.HOME, 'args.txt'), 'utf8').split('\n');
  assert.equal(args[args.indexOf('--tools') + 1], '', 'no tools');
  const del = await call(admin, 'POST', '/api/claude/delete?server=local', { id: item.id });
  assert.equal(del.status, 200, JSON.stringify(del.json));
  assert.equal(fs.existsSync(file), false);
  assert.equal((await list()).length, 0);
});

test('a failure shows the error, and only one generation runs per server', async () => {
  const slow = await generate({ prompt: 'SLOW' });
  assert.equal((await generate({ prompt: 'again' })).status, 409);
  await waitItem(slow.json.id);
  const bad = await generate({ prompt: 'BROKEN' });
  const item = await waitItem(bad.json.id);
  assert.equal(item.status, 'failed');
  assert.match(item.content, /Please run \/login/);
  assert.equal(fs.existsSync(path.join(process.env.HOME, item.path.slice(2))), false);
});

test('viewers are refused and empty prompts are refused', async () => {
  assert.equal((await call(viewer, 'POST', '/api/claude/generate?server=local', { prompt: 'x' })).status, 403);
  assert.equal((await call(viewer, 'GET', '/api/claude/content?server=local')).status, 403);
  assert.equal((await generate({ prompt: '  ' })).status, 400);
});

test('database: text is sent as hex, and a failed insert keeps the content and can be retried', async () => {
  const sent = []; let fail = true;
  const { DatabaseManager } = require('../server/lib/databases');
  const real = DatabaseManager.prototype.sql;
  DatabaseManager.prototype.sql = async (host, engine, sql, opts) => { if (fail) throw new Error('database is down'); sent.push({ engine, sql, db: opts.db }); return []; };
  try {
    assert.equal((await generate({ prompt: 'x', db: { engine: 'mysql', database: '--help' } })).status, 400);
    assert.equal((await generate({ prompt: 'x', db: { engine: 'mysql', database: 'mysql' } })).status, 400);
    const prompt = "'); DROP TABLE users; --";
    const r = await generate({ prompt, db: { engine: 'mysql', database: 'shop' } });
    const item = await waitItem(r.json.id);
    assert.equal(item.status, 'success'); assert.equal(item.dbSaved, false); assert.match(item.dbError, /database is down/);
    fail = false;
    const again = await call(admin, 'POST', '/api/claude/save-db?server=local', { id: item.id, db: { engine: 'postgres', database: 'shop' } });
    assert.equal(again.status, 200, JSON.stringify(again.json));
    assert.equal(again.json.dbSaved, true);
    assert.equal(sent[0].db, 'shop');
    assert.equal(sent[0].sql.includes('DROP TABLE users'), false);
    assert.ok(sent[0].sql.includes(Buffer.from(prompt).toString('hex')));
  } finally { DatabaseManager.prototype.sql = real; }
});
