'use strict';
/** The MySQL panel against a real MariaDB over TCP (what WAMP / XAMPP look like to the panel). */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { canTarget, makeStack } = require('./helpers');
const { quote, ident, splitStatements, scrambleNative, scrambleSha2 } = require('../server/lib/mysqlclient');

const sh = (c, a) => spawnSync(c, a, { encoding: 'utf8' });
const up = sh('mysql', ['-N', '-B', '-e', 'select 1']).status === 0;
const skip = !canTarget() || !up;
const PW = 'Passw0rd!x';
let st; let cid;
const api = (m, p, b) => st.call(m, p, b);
const sql = async (s, db, extra = {}) => (await api('POST', '/api/mysql/console', { id: cid, sql: s, db, ...extra })).json;
const DBS = ['pt_main', 'pt_copy', 'pt_tmp', 'pt_users'];

before(async () => {
  if (skip) return;
  sh('mysql', ['-e', "DROP USER IF EXISTS 'pt_app'@'%'; " + `CREATE USER IF NOT EXISTS 'ptest'@'127.0.0.1' IDENTIFIED BY '${PW}'; GRANT ALL ON *.* TO 'ptest'@'127.0.0.1' WITH GRANT OPTION; FLUSH PRIVILEGES;`]);
  st = await makeStack();
});
after(() => {
  if (skip) return;
  st.stop();
  sh('mysql', ['-e', `${DBS.map((d) => `DROP DATABASE IF EXISTS ${d};`).join(' ')} DROP USER IF EXISTS 'ptest'@'127.0.0.1'; DROP USER IF EXISTS 'pt_app'@'%'; DROP USER IF EXISTS 'pt_app2'@'localhost'; FLUSH PRIVILEGES;`]);
});

test('quoting, identifiers and the statement splitter', () => {
  assert.equal(quote(null), 'NULL'); assert.equal(quote(5), '5'); assert.equal(quote("it's"), "'it\\'s'"); assert.equal(quote('a\\b\nc\0'), "'a\\\\b\\nc\\0'");
  assert.equal(quote('x"y'), "'x\\\"y'");
  assert.equal(ident('a`b'), '`a``b`'); assert.throws(() => ident('a\nb'), /Invalid name/); assert.throws(() => ident(''), /Invalid name/);
  assert.deepEqual(splitStatements("SELECT 'a;b'; -- comment; here\nSELECT \"c;d\" /* x; */; # note\nSELECT `e;f`;"), ["SELECT 'a;b'", 'SELECT "c;d"', 'SELECT `e;f`']);
  assert.deepEqual(splitStatements("INSERT INTO t VALUES ('it''s; ok', 'back\\'slash;');SELECT 1"), ["INSERT INTO t VALUES ('it''s; ok', 'back\\'slash;')", 'SELECT 1']);
  const proc = "DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END$$\nDELIMITER ;\nCALL p();";
  assert.deepEqual(splitStatements(proc), ['CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END', 'CALL p()']);
  assert.deepEqual(splitStatements("/*!40101 SET NAMES utf8 */;\nSELECT 1;"), ['/*!40101 SET NAMES utf8 */', 'SELECT 1']);
  // login scrambles: fixed length, empty password sends nothing, deterministic
  const nonce = Buffer.from('0123456789abcdefghij');
  assert.equal(scrambleNative('pw', nonce).length, 20); assert.equal(scrambleSha2('pw', nonce).length, 32);
  assert.equal(scrambleNative('', nonce).length, 0); assert.equal(scrambleSha2('', nonce).length, 0);
  assert.deepEqual(scrambleNative('pw', nonce), scrambleNative('pw', nonce)); assert.notDeepEqual(scrambleNative('pw', nonce), scrambleNative('px', nonce));
  // mysql_native_password test vector (computed from the algorithm in the MySQL docs): SHA1(pw) XOR SHA1(nonce + SHA1(SHA1(pw)))
  const c = require('crypto'); const s1 = (...b) => { const h = c.createHash('sha1'); b.forEach((x) => h.update(x)); return h.digest(); };
  const p1 = s1(Buffer.from('secret')); const expect = Buffer.from(p1.map((b, i) => b ^ s1(nonce, s1(p1))[i]));
  assert.deepEqual(scrambleNative('secret', nonce), expect);
});

test('saved connections: validation, encrypted password, never shown again', { skip }, async () => {
  for (const bad of [{ name: '', host: '127.0.0.1' }, { name: 'x', host: 'bad host!' }, { name: 'x', host: '127.0.0.1', port: 70000 }, { name: 'x', user: '' }, { name: 'x', database: 'a;b' }, { name: 'x', via: 'nope' }]) {
    assert.equal((await api('POST', '/api/mysql/connections', bad)).status, 400, JSON.stringify(bad));
  }
  const r = await api('POST', '/api/mysql/connections', { name: 'Test MariaDB', host: '127.0.0.1', port: 3306, user: 'ptest', password: PW });
  assert.equal(r.status, 200, r.raw); cid = r.json.connection.id;
  assert.equal(r.json.connection.hasPassword, true); assert.ok(!r.raw.includes(PW));
  assert.ok(!JSON.stringify(st.app.store.data).includes(PW), 'stored encrypted');
  assert.ok(!(await api('GET', '/api/mysql/connections')).raw.includes(PW));
  assert.equal((await api('POST', '/api/mysql/connections', { name: 'test mariadb' })).status, 409, 'names are unique');
  // editing without a password keeps the old one
  assert.equal((await api('PUT', '/api/mysql/connections', { id: cid, name: 'Test MariaDB', database: '' })).status, 200);
  assert.equal((await api('GET', `/api/mysql/info?id=${cid}`)).status, 200);
});

test('connection test: success, wrong password, nothing listening', { skip }, async () => {
  const ok = await api('POST', '/api/mysql/test', { host: '127.0.0.1', port: 3306, user: 'ptest', password: PW });
  assert.equal(ok.status, 200, ok.raw); assert.match(ok.json.version, /MariaDB|\d+\.\d+/); assert.match(ok.json.currentUser, /^ptest@/);
  const saved = await api('POST', '/api/mysql/test', { id: cid, host: '127.0.0.1', port: 3306, user: 'ptest', password: '__keep__' });
  assert.equal(saved.status, 200, 'a saved password can be reused without sending it again');
  const bad = await api('POST', '/api/mysql/test', { host: '127.0.0.1', port: 3306, user: 'ptest', password: 'wrong' });
  assert.equal(bad.status, 400); assert.match(bad.json.error, /Access denied for user 'ptest'/);
  const none = await api('POST', '/api/mysql/test', { host: '127.0.0.1', port: 3399, user: 'root' });
  assert.equal(none.status, 502); assert.match(none.json.error, /Nothing is listening on 127\.0\.0\.1:3399/);
  const found = (await api('GET', '/api/mysql/detect-local')).json.found;
  assert.ok(found.some((f) => f.port === 3306), 'the local server on 3306 is found');
});

test('server info, variables and processes', { skip }, async () => {
  const i = (await api('GET', `/api/mysql/info?id=${cid}`)).json;
  assert.ok(i.version && i.hostname && i.maxConnections > 0); assert.ok(Number(i.status.Uptime) >= 0);
  const v = (await api('GET', `/api/mysql/variables?id=${cid}&like=max_connections`)).json.variables;
  assert.equal(v[0].name, 'max_connections');
  assert.equal((await api('GET', `/api/mysql/variables?id=${cid}&like=${encodeURIComponent("x'; DROP")}`)).status, 400);
  const p = (await api('GET', `/api/mysql/processes?id=${cid}`)).json.processes;
  assert.ok(p.length >= 1);
});

test('databases and tables: create, list, structure, drop with confirmation', { skip }, async () => {
  for (const name of ['pt_main', 'pt_copy']) { sh('mysql', ['-e', `DROP DATABASE IF EXISTS ${name}`]); assert.equal((await api('POST', '/api/mysql/databases', { id: cid, name, charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci' })).status, 200); }
  assert.equal((await api('POST', '/api/mysql/databases', { id: cid, name: 'bad name' })).status, 400);
  assert.equal((await api('POST', '/api/mysql/databases', { id: cid, name: 'mysql' })).status, 400);
  assert.equal((await api('POST', '/api/mysql/databases', { id: cid, name: 'pt_main' })).status, 400, 'already exists');
  const dbs = (await api('GET', `/api/mysql/databases?id=${cid}`)).json.databases;
  const m = dbs.find((d) => d.name === 'pt_main'); assert.equal(m.collation, 'utf8mb4_unicode_ci'); assert.equal(m.system, false);
  assert.equal(dbs.find((d) => d.name === 'mysql').system, true);
  const r = await sql("CREATE TABLE people (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL, note TEXT, score DECIMAL(6,2), photo BLOB, born DATE, UNIQUE KEY uq_name (name)); CREATE TABLE nopk (a INT, b VARCHAR(10)); CREATE TABLE child (id INT PRIMARY KEY, person_id INT, FOREIGN KEY (person_id) REFERENCES people(id)); CREATE VIEW v_people AS SELECT name FROM people;", 'pt_main');
  assert.equal(r.stoppedAt, null, JSON.stringify(r));
  const t = (await api('GET', `/api/mysql/tables?id=${cid}&db=pt_main`)).json.tables;
  assert.deepEqual(t.map((x) => x.name), ['child', 'nopk', 'people', 'v_people']); assert.equal(t.find((x) => x.name === 'v_people').view, true); assert.equal(t.find((x) => x.name === 'people').engine, 'InnoDB');
  const s = (await api('GET', `/api/mysql/structure?id=${cid}&db=pt_main&table=people`)).json;
  assert.deepEqual(s.columns.map((c) => c.name), ['id', 'name', 'note', 'score', 'photo', 'born']);
  assert.equal(s.columns[0].key, 'PRI'); assert.match(s.columns[0].extra, /auto_increment/); assert.equal(s.columns[1].nullable, false);
  assert.ok(s.indexes.some((i) => i.name === 'PRIMARY') && s.indexes.some((i) => i.name === 'uq_name' && i.unique));
  assert.match(s.createSql, /CREATE TABLE `people`/);
  const fk = (await api('GET', `/api/mysql/structure?id=${cid}&db=pt_main&table=child`)).json.foreignKeys;
  assert.equal(fk[0].ref_table, 'people');
  assert.equal((await api('GET', `/api/mysql/structure?id=${cid}&db=pt_main&table=${encodeURIComponent('x`; DROP')}`)).status, 400);
});

test('browsing and editing rows: pages, sort, filters, NULL, binary, primary keys', { skip }, async () => {
  const rows = Array.from({ length: 120 }, (_, i) => `('person ${String(i).padStart(3, '0')}', ${i % 5 === 0 ? 'NULL' : `'note ${i}'`}, ${i}.5)`).join(',');
  assert.equal((await sql(`INSERT INTO people (name, note, score) VALUES ${rows}`, 'pt_main')).results[0].affectedRows, 120);
  const b = async (over) => (await api('POST', '/api/mysql/browse', { id: cid, db: 'pt_main', table: 'people', ...over })).json;
  let r = await b({});
  assert.equal(r.total, 120); assert.equal(r.rows.length, 50); assert.deepEqual(r.primaryKey, ['id']); assert.equal(r.editable, true); assert.equal(r.page, 1);
  r = await b({ page: 3, pageSize: 50 }); assert.equal(r.rows.length, 20);
  r = await b({ sort: 'score', dir: 'desc', pageSize: 3 }); assert.deepEqual(r.rows.map((x) => x[1]), ['person 119', 'person 118', 'person 117']);
  r = await b({ filters: [{ col: 'name', op: 'like', value: 'person 01%' }] }); assert.equal(r.total, 10);
  r = await b({ filters: [{ col: 'note', op: 'null' }] }); assert.equal(r.total, 24); assert.equal(r.rows[0][2], null);
  assert.equal((await b({ filters: [{ col: 'nope', op: '=', value: 1 }] })).error !== undefined, true);
  assert.equal((await api('POST', '/api/mysql/browse', { id: cid, db: 'pt_main', table: 'people', sort: 'x`y' })).status, 400);
  assert.equal((await api('POST', '/api/mysql/browse', { id: cid, db: 'pt_main', table: 'people', filters: [{ col: 'name', op: 'DROP', value: 1 }] })).status, 400);
  // quotes and special characters survive a round trip, binary data too
  const ins = await api('POST', '/api/mysql/row', { id: cid, db: 'pt_main', table: 'people', values: { name: "O'Brien \"the\" \\ ünï 😀", note: { null: true }, score: '7.25', photo: '0x00ff10', born: '2020-02-29' } });
  assert.equal(ins.status, 200, ins.raw); assert.ok(Number(ins.json.insertId) > 120);
  r = await b({ filters: [{ col: 'name', op: '=', value: "O'Brien \"the\" \\ ünï 😀" }] });
  assert.equal(r.total, 1); assert.equal(r.rows[0][2], null); assert.equal(r.rows[0][3], '7.25'); assert.equal(r.rows[0][4], '0x00ff10'); assert.equal(r.rows[0][5], '2020-02-29');
  const id = r.rows[0][0];
  const up1 = await api('PUT', '/api/mysql/row', { id: cid, db: 'pt_main', table: 'people', key: { id }, values: { note: 'changed; DROP TABLE people;--', score: { null: true }, photo: '0x00ff10' } });
  assert.equal(up1.status, 200, up1.raw); assert.equal(up1.json.affectedRows, 1);
  r = await b({ filters: [{ col: 'id', op: '=', value: id }] });
  assert.equal(r.rows[0][2], 'changed; DROP TABLE people;--'); assert.equal(r.rows[0][3], null); assert.equal(r.rows[0][4], '0x00ff10', 'binary kept as it was');
  assert.equal((await b({})).total, 121, 'nothing was dropped');
  // identity must be the primary key; tables without one cannot be edited per row
  assert.equal((await api('PUT', '/api/mysql/row', { id: cid, db: 'pt_main', table: 'people', key: { name: 'x' }, values: { note: 'y' } })).status, 400);
  assert.equal((await api('PUT', '/api/mysql/row', { id: cid, db: 'pt_main', table: 'nopk', key: { a: 1 }, values: { b: 'y' } })).status, 400);
  assert.equal((await api('PUT', '/api/mysql/row', { id: cid, db: 'pt_main', table: 'people', key: { id }, values: { nope: 'y' } })).status, 400);
  assert.equal((await api('POST', '/api/mysql/browse', { id: cid, db: 'pt_main', table: 'nopk' })).json.editable, false);
  assert.equal((await api('POST', '/api/mysql/browse', { id: cid, db: 'pt_main', table: 'v_people' })).json.editable, false, 'views are read-only');
  const del = await api('POST', '/api/mysql/row/delete', { id: cid, db: 'pt_main', table: 'people', key: { id } });
  assert.equal(del.status, 200); assert.equal(del.json.affectedRows, 1);
  assert.equal((await b({})).total, 120);
  assert.equal((await api('POST', '/api/mysql/row/delete', { id: cid, db: 'pt_main', table: 'people', key: { id, name: 'x' } })).status, 400);
});

test('SQL console: several statements, result limits, errors stop and report, procedures', { skip }, async () => {
  let r = await sql('SELECT 1 AS a; SELECT name FROM people ORDER BY id LIMIT 3; UPDATE people SET score = IFNULL(score, 0) + 1 WHERE id = 1', 'pt_main');
  assert.equal(r.results.length, 3); assert.equal(r.results[0].rows[0][0], '1'); assert.equal(r.results[1].rows.length, 3); assert.equal(r.results[2].affectedRows, 1);
  r = await sql('SELECT * FROM people', 'pt_main', { maxRows: 5 });
  assert.equal(r.results[0].rows.length, 5); assert.equal(r.results[0].truncated, true);
  r = await sql('SELECT 1; SELECT * FROM does_not_exist; SELECT 2', 'pt_main');
  assert.equal(r.results.length, 2); assert.equal(r.stoppedAt, 2); assert.match(r.results[1].error, /doesn't exist/); assert.equal(r.results[1].errorCode, 1146);
  r = await sql('DELIMITER $$\nCREATE PROCEDURE pt_two() BEGIN SELECT 11 AS x; SELECT 22 AS y; END$$\nDELIMITER ;\nDROP PROCEDURE pt_two', 'pt_main');
  assert.equal(r.stoppedAt, null, JSON.stringify(r));
  assert.equal((await api('POST', '/api/mysql/console', { id: cid, sql: '   ' })).status, 400);
  assert.equal((await api('POST', '/api/mysql/console', { id: cid, sql: 'SELECT 1', db: 'bad name' })).status, 400);
  // the session survives an error
  assert.equal((await sql('SELECT 5', 'pt_main')).results[0].rows[0][0], '5');
});

test('export and import round trip every kind of value, with a safety export first', { skip }, async () => {
  await sql("INSERT INTO people (name, note, score, photo, born) VALUES ('edge', 'line1\nline2\ttab \\\\ \\' \" ; -- not a comment', -3.10, 0xDEADBEEF, '1999-12-31'), ('nullrow', NULL, NULL, NULL, NULL), ('emoji 😀', 'ünïcödé', 1e3, 0x, NULL)", 'pt_main');
  await sql("CREATE PROCEDURE pt_proc() BEGIN SELECT 1; SELECT 2; END; CREATE TRIGGER pt_trg BEFORE INSERT ON nopk FOR EACH ROW SET NEW.b = UPPER(NEW.b)", 'pt_main').catch(() => {});
  await sql('DELIMITER $$\nCREATE PROCEDURE pt_proc() BEGIN SELECT 1; SELECT 2; END$$\nCREATE TRIGGER pt_trg BEFORE INSERT ON nopk FOR EACH ROW SET NEW.b = UPPER(NEW.b)$$', 'pt_main');
  const res = await fetch(`${st.base}/api/mysql/export?id=${cid}&db=pt_main`, { headers: { Cookie: st.cookie } });
  assert.equal(res.status, 200); assert.match(res.headers.get('content-disposition'), /pt_main-\d{14}\.sql\.gz/);
  const text = zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8');
  assert.match(text, /CREATE TABLE `people`/); assert.match(text, /INSERT INTO `people`/); assert.match(text, /CREATE.*VIEW.*v_people/s); assert.match(text, /DELIMITER \$\$/);
  assert.ok(!/CREATE USER|IDENTIFIED BY/i.test(text));
  // plain SQL and only structure
  const plain = await (await fetch(`${st.base}/api/mysql/export?id=${cid}&db=pt_main&gzip=0&data=0&tables=people`, { headers: { Cookie: st.cookie } })).text();
  assert.match(plain, /CREATE TABLE `people`/); assert.ok(!plain.includes('INSERT INTO'), 'structure only'); assert.ok(!plain.includes('nopk'), 'only the chosen table');
  // import into another database
  const imp = async (db, body, extra = '') => fetch(`${st.base}/api/mysql/import?id=${cid}&db=${db}&filename=dump.sql.gz&confirm=${extra || db}`, { method: 'POST', headers: { 'X-Panel-Request': '1', Cookie: st.cookie }, body });
  const gz = zlib.gzipSync(text);
  assert.equal((await imp('pt_copy', gz, 'wrong')).status, 400, 'confirmation is required');
  const ok = await imp('pt_copy', gz);
  assert.equal(ok.status, 200, await ok.clone().text());
  const body = await ok.json(); assert.ok(body.statements > 5); assert.equal(body.safetyFile, null, 'empty target: nothing to save');
  const dump = (db) => sh('mysql', ['-N', '-B', '-e', `SELECT id, name, IFNULL(note,'<NULL>'), IFNULL(score,'<NULL>'), IFNULL(HEX(photo),'<NULL>'), IFNULL(born,'<NULL>') FROM ${db}.people ORDER BY id`]).stdout;
  assert.equal(dump('pt_copy'), dump('pt_main'), 'every value arrives exactly as it was');
  assert.match(sh('mysql', ['-N', '-B', '-e', 'SHOW PROCEDURE STATUS WHERE Db = "pt_copy"']).stdout, /pt_proc/);
  assert.match(sh('mysql', ['-N', '-B', '-e', 'SHOW TRIGGERS FROM pt_copy']).stdout, /pt_trg/);
  // importing again into a database that has tables saves it first; a broken file stops and says where
  const bad = await imp('pt_copy', Buffer.from('CREATE TABLE ok_one (a INT);\nINSERT INTO nope_table VALUES (1);\nCREATE TABLE never (a INT);'), 'pt_copy');
  const badName = 'dump.sql.gz';
  void badName;
  const again = await fetch(`${st.base}/api/mysql/import?id=${cid}&db=pt_copy&filename=x.sql&confirm=pt_copy`, { method: 'POST', headers: { 'X-Panel-Request': '1', Cookie: st.cookie }, body: 'CREATE TABLE ok_one (a INT);\nINSERT INTO nope_table VALUES (1);\nCREATE TABLE never (a INT);' });
  assert.equal(again.status, 400); const e = (await again.json()).error;
  assert.match(e, /stopped at statement 2 of 3/); assert.match(e, /nope_table/); assert.match(e, /saved first as .*pt_copy-\d{14}\.sql\.gz/);
  void bad;
  const saved = fs.readdirSync(path.join(st.dataDir, 'db-safety')).filter((f) => f.includes('pt_copy'));
  assert.ok(saved.length >= 1, 'a safety export exists');
  assert.match(zlib.gunzipSync(fs.readFileSync(path.join(st.dataDir, 'db-safety', saved[0]))).toString(), /CREATE TABLE `people`/);
  assert.equal(sh('mysql', ['-N', '-B', '-e', 'SHOW TABLES FROM pt_copy LIKE "never"']).stdout.trim(), '', 'statements after the error did not run');
  assert.equal((await fetch(`${st.base}/api/mysql/import?id=${cid}&db=pt_copy&filename=x.txt&confirm=pt_copy`, { method: 'POST', headers: { 'X-Panel-Request': '1', Cookie: st.cookie }, body: 'x' })).status, 400);
});

test('table actions need the name typed; databases need confirmation; system databases are protected', { skip }, async () => {
  const act = (b) => api('POST', '/api/mysql/table-action', { id: cid, db: 'pt_main', ...b });
  assert.equal((await act({ table: 'nopk', action: 'truncate', confirm: 'wrong' })).status, 400);
  assert.equal((await act({ table: 'people', action: 'optimize' })).status, 200);
  assert.equal((await act({ table: 'nopk', action: 'rename', newName: 'nopk2' })).status, 200);
  assert.equal((await act({ table: 'nopk2', action: 'truncate', confirm: 'nopk2' })).status, 200);
  assert.equal((await act({ table: 'nopk2', action: 'drop', confirm: 'nopk2' })).status, 200);
  assert.equal((await act({ table: 'x', action: 'explode' })).status, 400);
  assert.equal((await api('POST', '/api/mysql/table-action', { id: cid, db: 'mysql', table: 'user', action: 'drop', confirm: 'user' })).status, 400);
  assert.equal((await api('DELETE', `/api/mysql/databases?id=${cid}&name=pt_copy&confirm=nope`)).status, 400);
  assert.equal((await api('DELETE', `/api/mysql/databases?id=${cid}&name=mysql&confirm=mysql`)).status, 400);
  assert.equal((await api('DELETE', `/api/mysql/databases?id=${cid}&name=pt_copy&confirm=pt_copy`)).status, 200);
});

test('users and privileges', { skip }, async () => {
  const u = async (m, p, b) => api(m, p, { id: cid, ...b });
  assert.equal((await u('POST', '/api/mysql/users', { user: 'pt_app', host: '%', password: '' })).status, 400, 'a password is required');
  assert.equal((await u('POST', '/api/mysql/users', { user: "x'; DROP", host: '%', password: 'abcdefghij1' })).status, 400);
  assert.equal((await u('POST', '/api/mysql/users', { user: 'pt_app', host: '%', password: 'Sup3r-secret' })).status, 200);
  const users = (await api('GET', `/api/mysql/users?id=${cid}`)).json.users;
  assert.ok(users.some((x) => x.user === 'pt_app' && x.host === '%'));
  await sql('CREATE DATABASE IF NOT EXISTS pt_users');
  assert.equal((await u('POST', '/api/mysql/grant', { user: 'pt_app', host: '%', database: 'pt_users', privileges: ['SELECT', 'INSERT'] })).status, 200);
  const g = (await api('GET', `/api/mysql/grants?id=${cid}&user=pt_app&host=%25`)).json.grants.join('\n');
  assert.match(g, /GRANT SELECT, INSERT ON `pt_users`\.\* TO `pt_app`@`%`/);
  assert.equal((await u('POST', '/api/mysql/grant', { user: 'pt_app', host: '%', database: 'pt_users', privileges: ['SELECT; DROP'] })).status, 400);
  assert.equal((await u('POST', '/api/mysql/grant', { user: 'pt_app', host: '%', database: 'pt_users', privileges: ['INSERT'], revoke: true })).status, 200);
  assert.doesNotMatch((await api('GET', `/api/mysql/grants?id=${cid}&user=pt_app&host=%25`)).json.grants.join('\n'), /INSERT/);
  // the new account can log in, and a password change takes effect
  const login = (pw) => api('POST', '/api/mysql/test', { host: '127.0.0.1', port: 3306, user: 'pt_app', password: pw });
  assert.equal((await login('Sup3r-secret')).status, 200);
  assert.equal((await u('POST', '/api/mysql/users/password', { user: 'pt_app', host: '%', password: 'N3w-password' })).status, 200);
  assert.equal((await login('Sup3r-secret')).status, 400); assert.equal((await login('N3w-password')).status, 200);
  // guards
  assert.equal((await u('POST', '/api/mysql/users/delete', { user: 'pt_app', host: '%', confirm: 'wrong' })).status, 400);
  assert.equal((await u('POST', '/api/mysql/users/delete', { user: 'ptest', host: '127.0.0.1', confirm: 'ptest' })).status, 400, 'not the account the panel uses');
  assert.equal((await u('POST', '/api/mysql/users/delete', { user: 'root', host: 'localhost', confirm: 'root' })).status, 400);
  assert.equal((await u('POST', '/api/mysql/users/delete', { user: 'pt_app', host: '%', confirm: 'pt_app' })).status, 200);
  assert.ok(!(await api('GET', `/api/mysql/users?id=${cid}`)).json.users.some((x) => x.user === 'pt_app'));
});

test('through an SSH tunnel: the database of a managed server, port never exposed', { skip }, async () => {
  const via = st.serverId;
  const t = await api('POST', '/api/mysql/test', { host: '127.0.0.1', port: 3306, user: 'ptest', password: PW, via });
  assert.equal(t.status, 200, t.raw); assert.match(t.json.currentUser, /^ptest@/);
  const c = await api('POST', '/api/mysql/connections', { name: 'Through SSH', host: '127.0.0.1', port: 3306, user: 'ptest', password: PW, via });
  assert.equal(c.status, 200, c.raw); assert.equal(c.json.connection.via, via);
  const dbs = await api('GET', `/api/mysql/databases?id=${c.json.connection.id}`);
  assert.equal(dbs.status, 200, dbs.raw); assert.ok(dbs.json.databases.some((d) => d.name === 'pt_main'));
  const closed = await api('POST', '/api/mysql/test', { host: '127.0.0.1', port: 3399, user: 'x', via });
  assert.equal(closed.status, 502); assert.match(closed.json.error, /refused the tunnel|Nothing is listening/);
});

test('admin only, and the audit log never holds passwords or SQL text', { skip }, async () => {
  await api('POST', '/api/users', { username: 'viewermy', password: 'viewerpassword1', role: 'viewer' });
  const login = await fetch(`${st.base}/api/login`, { method: 'POST', headers: { 'X-Panel-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'viewermy', password: 'viewerpassword1' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  for (const [m, p] of [['GET', '/api/mysql/connections'], ['POST', '/api/mysql/console'], ['GET', `/api/mysql/export?id=${cid}&db=pt_main`], ['POST', '/api/mysql/test']]) {
    const r = await fetch(`${st.base}${p}`, { method: m, headers: { 'X-Panel-Request': '1', 'Content-Type': 'application/json', Cookie: cookie }, body: m === 'POST' ? '{}' : undefined });
    assert.equal(r.status, 403, p);
  }
  const audit = fs.readFileSync(path.join(st.dataDir, 'audit.log'), 'utf8');
  assert.match(audit, /mysql_sql/); assert.match(audit, /mysql_import/);
  for (const secret of [PW, 'Sup3r-secret', 'N3w-password', 'DROP TABLE people', 'nope_table']) assert.ok(!audit.includes(secret), `audit contains ${secret}`);
});
