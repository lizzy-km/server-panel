'use strict';
/**
 * "MySQL panel": browse and manage a MySQL / MariaDB server over TCP, like phpMyAdmin but inside the panel.
 * The server can be WAMP / XAMPP on the panel's own computer, or the database of a managed server reached through an SSH tunnel
 * (so the database port never has to be opened to the internet).
 *
 * Safety: connection passwords are stored encrypted; every identifier is quoted and every value escaped by the client library;
 * destructive actions need the name typed back; imports take a safety export first; audit entries never contain SQL text.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { httpError } = require('./auth');
const { MysqlConnection, MysqlError, quote, ident, splitStatements } = require('./mysqlclient');

const HOST_RE = /^(?:[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\[[0-9a-fA-F:]+\])$/;
const NAME_RE = /^[A-Za-z0-9 _.()-]{1,48}$/;
const DB_RE = /^[A-Za-z0-9_$-]{1,64}$/;
const SYSTEM_DBS = ['mysql', 'information_schema', 'performance_schema', 'sys'];
const SYSTEM_USERS = ['mysql.sys', 'mysql.session', 'mysql.infoschema', 'mariadb.sys', 'root'];
const PRIVS = ['ALL PRIVILEGES', 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES', 'CREATE VIEW', 'SHOW VIEW', 'TRIGGER', 'EXECUTE', 'CREATE ROUTINE', 'ALTER ROUTINE', 'LOCK TABLES', 'EVENT', 'CREATE TEMPORARY TABLES'];
const OPS = { '=': '=', '!=': '<>', '>': '>', '>=': '>=', '<': '<', '<=': '<=', like: 'LIKE', notlike: 'NOT LIKE', null: 'IS NULL', notnull: 'IS NOT NULL' };

const wrap = (e) => (e instanceof MysqlError ? httpError(e.code === 'EAUTH' || typeof e.code === 'number' ? 400 : 502, e.message) : e);

class MysqlPanel {
  constructor({ store, vault, servers, config }) {
    Object.assign(this, { store, vault, servers, config });
    if (!store.data.dbconns) store.data.dbconns = [];
    this.pool = new Map(); // connection id -> {conn, timer}
  }
  get conns() { return this.store.data.dbconns; }
  find(id) { const c = this.conns.find((x) => x.id === id); if (!c) throw httpError(404, 'Unknown database connection'); return c; }

  // ------------------------------------------------------------------ saved connections

  clean(input, { partial = false, selfId = null } = {}) {
    const has = (k) => !partial || input[k] !== undefined;
    const out = {};
    if (has('name')) {
      const n = String(input.name || '').trim();
      if (!NAME_RE.test(n)) throw httpError(400, 'Name: 1-48 letters, digits, spaces and . _ ( ) -');
      if (this.conns.some((c) => c.name.toLowerCase() === n.toLowerCase() && c.id !== selfId)) throw httpError(409, 'A connection with that name already exists');
      out.name = n;
    }
    if (has('host')) { const h = String(input.host || '127.0.0.1').trim(); if (!HOST_RE.test(h)) throw httpError(400, 'Host must be a name or IP address like 127.0.0.1'); out.host = h; }
    if (has('port')) { const p = Number(input.port || 3306); if (!Number.isInteger(p) || p < 1 || p > 65535) throw httpError(400, 'Port must be 1-65535'); out.port = p; }
    if (has('user')) { const u = String(input.user ?? 'root'); if (!u || u.length > 80 || /[\0\r\n]/.test(u)) throw httpError(400, 'User name is required (max 80 characters)'); out.user = u; }
    if (has('database')) { const d = String(input.database || ''); if (d && !DB_RE.test(d)) throw httpError(400, 'Default database: letters, digits, _ $ -'); out.database = d; }
    if (has('tls')) out.tls = !!input.tls;
    if (has('via')) {
      const v = input.via ? String(input.via) : '';
      if (v) { try { this.servers.entry(v); } catch { throw httpError(400, 'Unknown server for the SSH tunnel'); } }
      out.via = v;
    }
    return out;
  }
  checkPassword(p) { if (p !== undefined && p !== null && (String(p).length > 256 || /[\0]/.test(String(p)))) throw httpError(400, 'Invalid password'); }

  publicConn(c) { return { id: c.id, name: c.name, host: c.host, port: c.port, user: c.user, database: c.database || '', tls: !!c.tls, via: c.via || '', hasPassword: !!c.passEnc, created: c.created, open: this.pool.has(c.id) }; }
  list() { return this.conns.map((c) => this.publicConn(c)); }

  create(input, user) {
    const v = this.clean(input); this.checkPassword(input.password);
    const c = { id: crypto.randomUUID(), host: '127.0.0.1', port: 3306, ...v, passEnc: input.password ? this.vault.seal(String(input.password)) : null, created: new Date().toISOString(), createdBy: user };
    this.conns.push(c); this.store.save();
    return c;
  }
  update(id, input) {
    const c = this.find(id); const v = this.clean(input, { partial: true, selfId: id }); this.checkPassword(input.password);
    Object.assign(c, v);
    if (input.password !== undefined && input.password !== null && input.password !== '__keep__') c.passEnc = input.password ? this.vault.seal(String(input.password)) : null;
    this.closeConn(id); this.store.save();
    return c;
  }
  remove(id) { const c = this.find(id); this.closeConn(id); this.conns.splice(this.conns.indexOf(c), 1); this.store.save(); }

  // ------------------------------------------------------------------ live connections

  async open(rec, password) {
    const o = { host: rec.host, port: rec.port, user: rec.user, password, database: rec.database || undefined, tls: rec.tls, timeoutMs: 15000, queryTimeoutMs: 120000 };
    if (rec.via) {
      const host = this.servers.entry(rec.via).host;
      if (host.kind === 'local') { /* the panel's own computer: connect directly */ } else {
        try { o.stream = await host.forward(rec.host, rec.port); } catch (e) {
          if (/refused/i.test(e.message || '') && /^(127\.0\.0\.1|localhost)$/.test(rec.host)) e.message += `\nNothing is listening on ${rec.host}:${rec.port} on ${host.name}. If the database is on your own computer, the reverse tunnel is not running (or ended on another server): run the ssh -R command from the MySQL page on your computer and keep it open. If the database is on ${host.name} itself, check that MySQL is running and listening on that port.`;
          throw e;
        }
      }
    }
    const conn = new MysqlConnection(o);
    try { await conn.connect(); } catch (e) { conn.close(); throw wrap(e); }
    return conn;
  }
  passwordOf(c) { return c.passEnc ? this.vault.decrypt(c.passEnc) : ''; }

  async conn(id) {
    const hit = this.pool.get(id);
    if (hit && !hit.conn.closed) { clearTimeout(hit.timer); hit.timer = setTimeout(() => this.closeConn(id), 5 * 60 * 1000); hit.timer.unref(); return hit.conn; }
    if (hit) this.closeConn(id);
    // concurrent first callers share one connect, so no duplicate (leaked) connection is opened
    if (!this.connecting) this.connecting = new Map();
    if (this.connecting.has(id)) return this.connecting.get(id);
    const c = this.find(id);
    const p = (async () => {
      const conn = await this.open(c, this.passwordOf(c));
      const timer = setTimeout(() => this.closeConn(id), 5 * 60 * 1000); timer.unref();
      this.pool.set(id, { conn, timer });
      return conn;
    })().finally(() => this.connecting.delete(id));
    this.connecting.set(id, p);
    return p;
  }
  closeConn(id) { const hit = this.pool.get(id); if (hit) { clearTimeout(hit.timer); hit.conn.close(); this.pool.delete(id); } }
  closeAll() { for (const id of [...this.pool.keys()]) this.closeConn(id); }

  /** Try a connection without saving it. Input like create(); `id` re-uses a saved connection's password. */
  async test(input) {
    const saved = input.id ? this.find(input.id) : null;
    const v = this.clean({ name: 'test', ...input }, { partial: false, selfId: input.id });
    this.checkPassword(input.password);
    const pw = input.password !== undefined && input.password !== null && input.password !== '__keep__' ? String(this.vault.reveal(String(input.password))) : saved ? this.passwordOf(saved) : '';
    const t0 = Date.now();
    const conn = await this.open({ host: '127.0.0.1', port: 3306, ...v }, pw);
    try {
      const r = await conn.query('SELECT VERSION(), CURRENT_USER(), @@hostname, @@port');
      return { ok: true, version: r.rows[0][0], currentUser: r.rows[0][1], hostname: r.rows[0][2], port: Number(r.rows[0][3]), ms: Date.now() - t0 };
    } catch (e) { throw wrap(e); } finally { conn.close(); }
  }

  /** WAMP / XAMPP / MAMP defaults on the panel's own computer. */
  async detectLocal() {
    const out = [];
    for (const port of [3306, 3307, 3308, 3309]) {
      const reachable = await new Promise((resolve) => { const s = require('net').connect({ host: '127.0.0.1', port }); s.setTimeout(800); s.once('connect', () => { s.destroy(); resolve(true); }); s.once('error', () => resolve(false)); s.once('timeout', () => { s.destroy(); resolve(false); }); });
      if (!reachable) continue;
      const item = { port, user: 'root', password: '' };
      try { const t = await this.test({ host: '127.0.0.1', port, user: 'root', password: '' }); Object.assign(item, { ok: true, version: t.version }); }
      catch (e) { Object.assign(item, { ok: false, error: e.message }); }
      out.push(item);
    }
    return out;
  }

  async q(id, sql, opts) { try { return await (await this.conn(id)).query(sql, opts); } catch (e) { throw wrap(e); } }
  rowsOf(r) { return r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c.name, row[i]]))); }

  // ------------------------------------------------------------------ server

  async info(id) {
    const r = await this.q(id, "SELECT VERSION(), CURRENT_USER(), @@hostname, @@port, @@datadir, @@character_set_server, @@collation_server, @@sql_mode, @@version_comment, @@max_connections");
    const [v, user, host, port, datadir, cs, coll, mode, comment, maxc] = r.rows[0];
    const st = await this.q(id, "SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Threads_connected','Threads_running','Questions','Slow_queries','Bytes_received','Bytes_sent','Connections','Aborted_connects','Innodb_buffer_pool_read_requests','Innodb_buffer_pool_reads','Created_tmp_disk_tables')");
    const status = Object.fromEntries(st.rows.map((x) => [x[0], x[1]]));
    return { version: v, currentUser: user, hostname: host, port: Number(port), datadir, charset: cs, collation: coll, sqlMode: mode, comment, maxConnections: Number(maxc), status };
  }
  async variables(id, like) {
    const pat = String(like || '%'); if (!/^[A-Za-z0-9_%]{1,60}$/.test(pat)) throw httpError(400, 'Invalid filter');
    const r = await this.q(id, `SHOW GLOBAL VARIABLES LIKE ${quote(pat)}`);
    return r.rows.map((x) => ({ name: x[0], value: x[1] }));
  }
  async processes(id) { return this.rowsOf(await this.q(id, 'SHOW FULL PROCESSLIST')).map((p) => ({ id: p.Id, user: p.User, host: p.Host, db: p.db, command: p.Command, time: Number(p.Time), state: p.State, info: p.Info ? String(p.Info).slice(0, 500) : null })); }
  async kill(id, pid) {
    const n = Number(pid); if (!Number.isInteger(n) || n < 1) throw httpError(400, 'Invalid process id');
    const c = await this.conn(id); if (n === c.threadId) throw httpError(400, 'That is the panel’s own connection');
    await this.q(id, `KILL ${n}`);
  }

  // ------------------------------------------------------------------ databases and tables

  async databases(id) {
    const r = await this.q(id, 'SELECT s.schema_name AS name, s.default_character_set_name AS charset, s.default_collation_name AS collation, COUNT(t.table_name) AS tables, COALESCE(SUM(t.data_length + t.index_length), 0) AS bytes FROM information_schema.schemata s LEFT JOIN information_schema.tables t ON t.table_schema = s.schema_name GROUP BY s.schema_name, s.default_character_set_name, s.default_collation_name ORDER BY s.schema_name');
    return this.rowsOf(r).map((d) => ({ name: d.name, charset: d.charset, collation: d.collation, tables: Number(d.tables), bytes: Number(d.bytes), system: SYSTEM_DBS.includes(String(d.name).toLowerCase()) }));
  }
  async charsets(id) { const r = await this.q(id, 'SELECT collation_name, character_set_name, is_default FROM information_schema.collations ORDER BY character_set_name, collation_name'); return this.rowsOf(r).map((x) => ({ collation: x.collation_name || x.COLLATION_NAME, charset: x.character_set_name || x.CHARACTER_SET_NAME, isDefault: /yes/i.test(x.is_default || x.IS_DEFAULT || '') })); }
  dbName(n) { const d = String(n || ''); if (!DB_RE.test(d)) throw httpError(400, 'Invalid database name'); return d; }
  async createDatabase(id, { name, charset, collation }) {
    const d = this.dbName(name);
    if (SYSTEM_DBS.includes(d.toLowerCase())) throw httpError(400, 'That name is reserved');
    let sql = `CREATE DATABASE ${ident(d)}`;
    if (charset) { if (!/^[a-z0-9_]{1,32}$/.test(charset)) throw httpError(400, 'Invalid character set'); sql += ` CHARACTER SET ${charset}`; }
    if (collation) { if (!/^[a-z0-9_]{1,64}$/.test(collation)) throw httpError(400, 'Invalid collation'); sql += ` COLLATE ${collation}`; }
    await this.q(id, sql);
  }
  async dropDatabase(id, { name, confirm }) {
    const d = this.dbName(name);
    if (confirm !== d) throw httpError(400, 'Type the database name to confirm');
    if (SYSTEM_DBS.includes(d.toLowerCase())) throw httpError(400, 'System databases cannot be dropped');
    await this.q(id, `DROP DATABASE ${ident(d)}`);
  }
  async tables(id, db) {
    const d = this.dbName(db);
    const r = await this.q(id, `SELECT table_name AS name, table_type AS type, engine, table_rows AS \`rows\`, data_length AS data, index_length AS idx, auto_increment, table_collation AS collation, table_comment AS comment, create_time AS created, update_time AS updated FROM information_schema.tables WHERE table_schema = ${quote(d)} ORDER BY table_name`);
    return this.rowsOf(r).map((t) => ({ name: t.name, view: /view/i.test(t.type), engine: t.engine, rows: t.rows === null ? null : Number(t.rows), bytes: Number(t.data || 0) + Number(t.idx || 0), autoIncrement: t.auto_increment, collation: t.collation, comment: t.comment, created: t.created, updated: t.updated }));
  }
  tbl(db, t) { return `${ident(this.dbName(db))}.${ident(String(t || ''))}`; }

  async structure(id, db, table) {
    const T = this.tbl(db, table);
    const [cols, idx, create, fks] = await Promise.all([
      this.q(id, `SHOW FULL COLUMNS FROM ${T}`), this.q(id, `SHOW INDEX FROM ${T}`), this.q(id, `SHOW CREATE TABLE ${T}`),
      this.q(id, `SELECT constraint_name AS name, column_name AS col, referenced_table_schema AS ref_db, referenced_table_name AS ref_table, referenced_column_name AS ref_col FROM information_schema.key_column_usage WHERE table_schema = ${quote(db)} AND table_name = ${quote(table)} AND referenced_table_name IS NOT NULL ORDER BY constraint_name, ordinal_position`),
    ]);
    const indexes = {};
    for (const x of this.rowsOf(idx)) { const e = (indexes[x.Key_name] = indexes[x.Key_name] || { name: x.Key_name, unique: x.Non_unique === '0', type: x.Index_type, columns: [] }); e.columns.push(x.Column_name); }
    return {
      columns: this.rowsOf(cols).map((c) => ({ name: c.Field, type: c.Type, collation: c.Collation, nullable: c.Null === 'YES', key: c.Key, default: c.Default, extra: c.Extra, comment: c.Comment })),
      indexes: Object.values(indexes), foreignKeys: this.rowsOf(fks), createSql: create.rows[0][1],
    };
  }

  // ------------------------------------------------------------------ rows

  async columnsOf(id, db, table) {
    const r = await this.q(id, `SHOW COLUMNS FROM ${this.tbl(db, table)}`);
    return this.rowsOf(r).map((c) => ({ name: c.Field, type: c.Type, key: c.Key, extra: c.Extra, binary: /blob|binary|bit/i.test(c.Type) }));
  }
  lit(col, v) {
    if (v === null || v === undefined || (typeof v === 'object' && v.null)) return 'NULL';
    if (typeof v === 'object' && v.default) return 'DEFAULT';
    const s = String(v);
    if (col.binary && /^0x[0-9a-fA-F]*$/.test(s)) return s.length === 2 ? "''" : s;
    return quote(s);
  }
  where(cols, filters) {
    const parts = [];
    for (const f of filters || []) {
      const c = cols.find((x) => x.name === f.col); if (!c) throw httpError(400, `Unknown column ${f.col}`);
      const op = OPS[f.op]; if (!op) throw httpError(400, 'Unknown filter operator');
      parts.push(op.startsWith('IS') ? `${ident(c.name)} ${op}` : `${ident(c.name)} ${op} ${quote(String(f.value ?? ''))}`);
    }
    return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
  }
  async browse(id, db, table, { page = 1, pageSize = 50, sort, dir = 'asc', filters = [] } = {}) {
    const cols = await this.columnsOf(id, db, table);
    const T = this.tbl(db, table);
    const size = Math.min(500, Math.max(1, Number(pageSize) || 50)); const pg = Math.max(1, Number(page) || 1);
    const where = this.where(cols, filters);
    let order = '';
    if (sort) { if (!cols.some((c) => c.name === sort)) throw httpError(400, 'Unknown sort column'); order = ` ORDER BY ${ident(sort)} ${String(dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC'}`; }
    const [rows, count, kind] = await Promise.all([
      this.q(id, `SELECT * FROM ${T}${where}${order} LIMIT ${size} OFFSET ${(pg - 1) * size}`, { maxRows: size }),
      this.q(id, `SELECT COUNT(*) FROM (SELECT 1 FROM ${T}${where} LIMIT 1000001) AS c`),
      this.q(id, `SELECT table_type FROM information_schema.tables WHERE table_schema = ${quote(db)} AND table_name = ${quote(table)}`),
    ]);
    const pk = cols.filter((c) => c.key === 'PRI').map((c) => c.name);
    const total = Number(count.rows[0][0]);
    return { columns: rows.columns.map((c) => ({ name: c.name, binary: c.binary, numeric: c.numeric, auto: c.autoIncrement })), types: Object.fromEntries(cols.map((c) => [c.name, c.type])), rows: rows.rows, total, totalIsExact: total <= 1000000, page: pg, pageSize: size, primaryKey: pk, editable: pk.length > 0 && !/view/i.test((kind.rows[0] || [''])[0]) };
  }
  keyWhere(cols, key) {
    const pk = cols.filter((c) => c.key === 'PRI');
    if (!pk.length) throw httpError(400, 'This table has no primary key, so single rows cannot be changed safely. Use the SQL console.');
    const names = Object.keys(key || {});
    if (names.length !== pk.length || !pk.every((c) => names.includes(c.name))) throw httpError(400, 'The row identity must contain exactly the primary key columns');
    return pk.map((c) => (key[c.name] === null ? `${ident(c.name)} IS NULL` : `${ident(c.name)} = ${this.lit(c, key[c.name])}`)).join(' AND ');
  }
  async insertRow(id, db, table, values) {
    const cols = await this.columnsOf(id, db, table); const names = Object.keys(values || {});
    for (const n of names) if (!cols.some((c) => c.name === n)) throw httpError(400, `Unknown column ${n}`);
    const sql = names.length ? `INSERT INTO ${this.tbl(db, table)} (${names.map(ident).join(', ')}) VALUES (${names.map((n) => this.lit(cols.find((c) => c.name === n), values[n])).join(', ')})` : `INSERT INTO ${this.tbl(db, table)} () VALUES ()`;
    const r = await this.q(id, sql);
    return { affectedRows: r.affectedRows, insertId: r.insertId };
  }
  async updateRow(id, db, table, key, values) {
    const cols = await this.columnsOf(id, db, table); const names = Object.keys(values || {});
    if (!names.length) throw httpError(400, 'Nothing to change');
    for (const n of names) if (!cols.some((c) => c.name === n)) throw httpError(400, `Unknown column ${n}`);
    const set = names.map((n) => `${ident(n)} = ${this.lit(cols.find((c) => c.name === n), values[n])}`).join(', ');
    const r = await this.q(id, `UPDATE ${this.tbl(db, table)} SET ${set} WHERE ${this.keyWhere(cols, key)} LIMIT 1`);
    return { affectedRows: r.affectedRows, info: r.info };
  }
  async deleteRow(id, db, table, key) {
    const cols = await this.columnsOf(id, db, table);
    const r = await this.q(id, `DELETE FROM ${this.tbl(db, table)} WHERE ${this.keyWhere(cols, key)} LIMIT 1`);
    return { affectedRows: r.affectedRows };
  }
  async tableAction(id, db, table, { action, confirm, newName }) {
    const T = this.tbl(db, table);
    if (SYSTEM_DBS.includes(String(db).toLowerCase()) && ['drop', 'truncate', 'rename'].includes(action)) throw httpError(400, 'System tables are not changed from here');
    if (['drop', 'truncate'].includes(action) && confirm !== table) throw httpError(400, 'Type the table name to confirm');
    const sql = { truncate: `TRUNCATE TABLE ${T}`, drop: `DROP TABLE ${T}`, optimize: `OPTIMIZE TABLE ${T}`, analyze: `ANALYZE TABLE ${T}`, check: `CHECK TABLE ${T}`, repair: `REPAIR TABLE ${T}` }[action];
    if (action === 'rename') { await this.q(id, `RENAME TABLE ${T} TO ${this.tbl(db, newName)}`); return { ok: true }; }
    if (!sql) throw httpError(400, 'Unknown table action');
    const r = await this.q(id, sql);
    return { ok: true, result: r.rows ? this.rowsOf(r) : null };
  }

  // ------------------------------------------------------------------ SQL console

  async console(id, { sql, db, maxRows = 1000 }) {
    const statements = splitStatements(String(sql || ''));
    if (!statements.length) throw httpError(400, 'Type a statement first');
    if (statements.length > 500) throw httpError(400, 'At most 500 statements at once; use Import for bigger scripts');
    const conn = await this.conn(id);
    const limit = Math.min(5000, Math.max(1, Number(maxRows) || 1000));
    const results = [];
    try { if (db) await conn.query(`USE ${ident(this.dbName(db))}`); } catch (e) { throw wrap(e); }
    for (const st of statements) {
      const t0 = Date.now(); const item = { sql: st.length > 400 ? `${st.slice(0, 400)}…` : st };
      try {
        const r = await conn.query(st, { maxRows: limit });
        if (r.columns) Object.assign(item, { columns: r.columns.map((c) => ({ name: c.name, binary: c.binary, numeric: c.numeric })), rows: r.rows, truncated: r.truncated });
        else Object.assign(item, { affectedRows: r.affectedRows, insertId: r.insertId, warnings: r.warnings, info: r.info });
      } catch (e) {
        if (!(e instanceof MysqlError) || e.code === 'ECLOSED' || e.code === 'EQTIMEOUT') { this.closeConn(id); }
        item.error = e.message; item.errorCode = e.code; item.ms = Date.now() - t0; results.push(item);
        return { results, stoppedAt: results.length };
      }
      item.ms = Date.now() - t0; results.push(item);
    }
    return { results, stoppedAt: null };
  }

  // ------------------------------------------------------------------ export / import

  /** Stream a database as SQL through write(string). Tables first, then views, triggers and routines. */
  async exportSql(id, db, { tables, structure = true, data = true, dropTable = true } = {}, write) {
    const d = this.dbName(db); const conn = await this.conn(id);
    const all = await this.tables(id, d);
    const pick = Array.isArray(tables) && tables.length ? all.filter((t) => tables.includes(t.name)) : all;
    const q1 = async (sql, o) => { try { return await conn.query(sql, o); } catch (e) { throw wrap(e); } };
    await write(`-- Server Panel SQL export\n-- Database: ${d}\n-- Time: ${new Date().toISOString()}\n\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET UNIQUE_CHECKS=0;\nSET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';\n\n`);
    for (const t of pick.filter((x) => !x.view)) {
      const T = this.tbl(d, t.name);
      if (structure) { const c = await q1(`SHOW CREATE TABLE ${T}`); await write(`-- Table ${t.name}\n${dropTable ? `DROP TABLE IF EXISTS ${ident(t.name)};\n` : ''}${c.rows[0][1]};\n\n`); }
      if (!data) continue;
      const cols = await this.columnsOf(id, d, t.name); const pk = cols.filter((c) => c.key === 'PRI').map((c) => ident(c.name)).join(', ');
      let offset = 0; const step = 500;
      for (;;) {
        const r = await q1(`SELECT * FROM ${T}${pk ? ` ORDER BY ${pk}` : ''} LIMIT ${step} OFFSET ${offset}`, { maxRows: step });
        if (!r.rows.length) break;
        const names = r.columns.map((c) => ident(c.name)).join(', ');
        let chunk = []; let size = 0;
        const flush = async () => { if (chunk.length) { await write(`INSERT INTO ${ident(t.name)} (${names}) VALUES\n${chunk.join(',\n')};\n`); chunk = []; size = 0; } };
        for (const row of r.rows) {
          const tuple = `(${row.map((v, i) => (v === null ? 'NULL' : r.columns[i].binary ? (v === '0x' ? "''" : v) : r.columns[i].numeric && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(v) ? v : quote(v))).join(', ')})`;
          chunk.push(tuple); size += tuple.length;
          if (size > 400000) await flush();
        }
        await flush();
        if (r.rows.length < step) break;
        offset += step;
      }
      await write('\n');
    }
    const subset = pick.length !== all.length;
    if (structure) {
      for (const v of pick.filter((x) => x.view)) { const c = await q1(`SHOW CREATE VIEW ${this.tbl(d, v.name)}`); await write(`-- View ${v.name}\nDROP VIEW IF EXISTS ${ident(v.name)};\n${c.rows[0][1]};\n\n`); }
      const trg = await q1(`SHOW TRIGGERS FROM ${ident(d)}`);
      for (const row of this.rowsOf(trg).filter((x) => pick.some((t) => t.name === x.Table))) { try { const c = await q1(`SHOW CREATE TRIGGER ${ident(d)}.${ident(row.Trigger)}`); const body = c.rows[0][2]; await write(`-- Trigger ${row.Trigger}\nDROP TRIGGER IF EXISTS ${ident(row.Trigger)};\nDELIMITER $$\n${body}$$\nDELIMITER ;\n\n`); } catch { /* not allowed to read it */ } }
      for (const kind of subset ? [] : ['PROCEDURE', 'FUNCTION']) { // routines belong to the whole database: only in a full export
        const rt = await q1(`SHOW ${kind} STATUS WHERE Db = ${quote(d)}`);
        for (const row of this.rowsOf(rt)) { try { const c = await q1(`SHOW CREATE ${kind} ${ident(d)}.${ident(row.Name)}`); const body = c.rows[0][2]; await write(`-- ${kind} ${row.Name}\nDROP ${kind} IF EXISTS ${ident(row.Name)};\nDELIMITER $$\n${body}$$\nDELIMITER ;\n\n`); } catch { /* not allowed */ } }
      }
    }
    await write('SET FOREIGN_KEY_CHECKS=1;\nSET UNIQUE_CHECKS=1;\n');
  }

  safetyDir() { const d = path.join(this.config.workDir || this.config.dataDir, 'db-safety'); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; }

  /** Export to a gzip file inside the panel's data folder (taken before an import replaces things). */
  async safetyExport(id, db) {
    const c = this.find(id); const dir = this.safetyDir();
    const file = `${c.name.replace(/[^A-Za-z0-9_-]/g, '_')}-${db}-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.sql.gz`;
    const gz = zlib.createGzip(); const out = fs.createWriteStream(path.join(dir, file), { mode: 0o600 });
    gz.pipe(out);
    try {
      await this.exportSql(id, db, {}, (s) => new Promise((res) => { if (gz.write(s)) res(); else gz.once('drain', res); }));
      await new Promise((res, rej) => { out.on('finish', res); out.on('error', rej); gz.end(); });
    } catch (e) { gz.destroy(); try { fs.rmSync(path.join(dir, file)); } catch { /* none */ } throw e; }
    const keep = fs.readdirSync(dir).filter((f) => f.endsWith('.sql.gz')).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const old of keep.slice(15)) { try { fs.rmSync(path.join(dir, old.f)); } catch { /* ignore */ } }
    return file;
  }

  /** Run the statements of an uploaded .sql text inside a database. Stops at the first error and says which statement it was. */
  async importSql(id, db, text, { safety = true, confirm } = {}) {
    const d = this.dbName(db);
    if (confirm !== d) throw httpError(400, `Type the database name (${d}) to confirm: the script runs inside it and can overwrite tables`);
    const statements = splitStatements(text);
    if (!statements.length) throw httpError(400, 'The file contains no SQL statements');
    const conn = await this.conn(id);
    const existing = await this.tables(id, d);
    let safetyFile = null;
    if (safety && existing.length) safetyFile = await this.safetyExport(id, d).catch(() => null);
    const t0 = Date.now();
    try { await conn.query(`USE ${ident(d)}`); await conn.query('SET FOREIGN_KEY_CHECKS=0'); await conn.query('SET NAMES utf8mb4'); } catch (e) { throw wrap(e); }
    let done = 0; let affected = 0;
    try {
      for (const st of statements) {
        const r = await conn.query(st, { maxRows: 1 });
        if (!r.columns) affected += Number(r.affectedRows || 0);
        done += 1;
      }
    } catch (e) {
      try { await conn.query('SET FOREIGN_KEY_CHECKS=1'); } catch { /* ignore */ }
      const msg = e instanceof MysqlError ? e.message : String(e.message);
      throw Object.assign(httpError(400, `Import stopped at statement ${done + 1} of ${statements.length}: ${msg}\n${statements[done].slice(0, 200)}${safetyFile ? `\nThe database was saved first as ${safetyFile} (Databases → exports) before the import started.` : ''}`), { done, safetyFile });
    }
    try { await conn.query('SET FOREIGN_KEY_CHECKS=1'); } catch { /* ignore */ }
    return { ok: true, statements: done, affectedRows: affected, ms: Date.now() - t0, safetyFile };
  }

  // ------------------------------------------------------------------ users and privileges

  acct(user, host) {
    const u = String(user || ''); const h = String(host || '%');
    if (!/^[A-Za-z0-9_.@$-]{1,80}$/.test(u)) throw httpError(400, 'User name: letters, digits and . _ @ $ -');
    if (!/^[A-Za-z0-9_.%:-]{1,60}$/.test(h)) throw httpError(400, 'Host: a name, an address or % (any)');
    return `${quote(u)}@${quote(h)}`;
  }
  async users(id) {
    const r = await this.q(id, 'SELECT user AS user, host AS host, plugin AS plugin FROM mysql.user ORDER BY 1, 2');
    return this.rowsOf(r).map((u) => ({ user: u.user, host: u.host, plugin: u.plugin, system: SYSTEM_USERS.includes(u.user) && u.user !== 'root' }));
  }
  async grants(id, user, host) { const r = await this.q(id, `SHOW GRANTS FOR ${this.acct(user, host)}`); return r.rows.map((x) => x[0]); }
  async createUser(id, { user, host, password }) {
    if (!password || String(password).length < 1) throw httpError(400, 'A password is required');
    this.checkPassword(password);
    await this.q(id, `CREATE USER ${this.acct(user, host)} IDENTIFIED BY ${quote(String(password))}`);
  }
  async setPassword(id, { user, host, password }) {
    this.checkPassword(password);
    await this.q(id, `ALTER USER ${this.acct(user, host)} IDENTIFIED BY ${quote(String(password || ''))}`);
    return {};
  }
  async dropUser(id, { user, host, confirm }) {
    if (confirm !== user) throw httpError(400, 'Type the user name to confirm');
    const me = (await this.q(id, 'SELECT CURRENT_USER()')).rows[0][0];
    if (me.toLowerCase() === `${user}@${host}`.toLowerCase()) throw httpError(400, 'That is the account this panel is connected with');
    if (SYSTEM_USERS.includes(user)) throw httpError(400, 'System accounts (root, mysql.*) cannot be dropped from the panel: losing them can lock everyone out of the database server.');
    await this.q(id, `DROP USER ${this.acct(user, host)}`);
  }
  scope(database, table) {
    if (!database || database === '*') return '*.*';
    const d = this.dbName(database);
    return `${ident(d)}.${table && table !== '*' ? ident(table) : '*'}`;
  }
  async grant(id, { user, host, database, table, privileges, grantOption, revoke }) {
    const list = (Array.isArray(privileges) && privileges.length ? privileges : ['ALL PRIVILEGES']).map((p) => String(p).toUpperCase());
    if (!list.every((p) => PRIVS.includes(p))) throw httpError(400, 'Unknown privilege');
    const sql = revoke ? `REVOKE ${list.join(', ')} ON ${this.scope(database, table)} FROM ${this.acct(user, host)}` : `GRANT ${list.join(', ')} ON ${this.scope(database, table)} TO ${this.acct(user, host)}${grantOption ? ' WITH GRANT OPTION' : ''}`;
    await this.q(id, sql);
    await this.q(id, 'FLUSH PRIVILEGES').catch(() => {});
  }
}

module.exports = { MysqlPanel, SYSTEM_DBS, PRIVS };
