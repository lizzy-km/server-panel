'use strict';
/**
 * A small MySQL / MariaDB client (text protocol) with no dependencies, so the panel can talk to a database directly
 * over TCP: WAMP / XAMPP on the panel's own computer, or any server through an SSH tunnel.
 *
 * Supported: handshake v10, mysql_native_password, caching_sha2_password (fast path, RSA full auth, or full auth over TLS),
 * optional TLS, COM_QUERY with result sets, OK / ERR packets. Values come back as strings (no precision loss) or null.
 */
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

const CAP = {
  LONG_PASSWORD: 0x1, LONG_FLAG: 0x4, CONNECT_WITH_DB: 0x8, PROTOCOL_41: 0x200, SSL: 0x800, TRANSACTIONS: 0x2000,
  SECURE_CONNECTION: 0x8000, PLUGIN_AUTH: 0x80000, PLUGIN_AUTH_LENENC_CLIENT_DATA: 0x200000,
};
const TYPES = { DECIMAL: 0, TINY: 1, SHORT: 2, LONG: 3, FLOAT: 4, DOUBLE: 5, NULL: 6, TIMESTAMP: 7, LONGLONG: 8, INT24: 9, DATE: 10, TIME: 11, DATETIME: 12, YEAR: 13, BIT: 16, JSON: 245, NEWDECIMAL: 246, ENUM: 247, SET: 248, TINY_BLOB: 249, MEDIUM_BLOB: 250, LONG_BLOB: 251, BLOB: 252, VAR_STRING: 253, STRING: 254, GEOMETRY: 255 };
const BLOBS = new Set([TYPES.TINY_BLOB, TYPES.MEDIUM_BLOB, TYPES.LONG_BLOB, TYPES.BLOB, TYPES.VAR_STRING, TYPES.STRING, TYPES.BIT, TYPES.GEOMETRY]);
const NUMERIC = new Set([TYPES.DECIMAL, TYPES.TINY, TYPES.SHORT, TYPES.LONG, TYPES.FLOAT, TYPES.DOUBLE, TYPES.LONGLONG, TYPES.INT24, TYPES.NEWDECIMAL, TYPES.YEAR]);

class MysqlError extends Error {
  constructor(message, code, sqlState) { super(message); this.name = 'MysqlError'; this.code = code; this.sqlState = sqlState; }
}

const sha1 = (...b) => { const h = crypto.createHash('sha1'); for (const x of b) h.update(x); return h.digest(); };
const sha256 = (...b) => { const h = crypto.createHash('sha256'); for (const x of b) h.update(x); return h.digest(); };
const xor = (a, b) => { const o = Buffer.alloc(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] ^ b[i % b.length]; return o; };

/** mysql_native_password: SHA1(pw) XOR SHA1(nonce + SHA1(SHA1(pw))) */
function scrambleNative(password, nonce) {
  if (!password) return Buffer.alloc(0);
  const p1 = sha1(Buffer.from(password));
  return xor(p1, sha1(nonce.subarray(0, 20), sha1(p1)));
}
/** caching_sha2_password: SHA256(pw) XOR SHA256(SHA256(SHA256(pw)) + nonce) */
function scrambleSha2(password, nonce) {
  if (!password) return Buffer.alloc(0);
  const p1 = sha256(Buffer.from(password));
  return xor(p1, sha256(sha256(p1), nonce.subarray(0, 20)));
}
/** Full authentication without TLS: the password (NUL terminated, XOR-ed with the nonce) encrypted with the server's RSA key. */
function encryptPassword(password, nonce, pem) {
  const pw = Buffer.concat([Buffer.from(password), Buffer.from([0])]);
  return crypto.publicEncrypt({ key: pem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, xor(pw, nonce.subarray(0, 20)));
}

const lenenc = (n) => (n < 251 ? Buffer.from([n]) : n < 65536 ? Buffer.from([0xfc, n & 255, n >> 8]) : Buffer.from([0xfd, n & 255, (n >> 8) & 255, n >> 16]));

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  u8() { return this.b[this.o++]; }
  u16() { const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  skip(n) { this.o += n; }
  bytes(n) { const v = this.b.subarray(this.o, this.o + n); this.o += n; return v; }
  cstr() { const e = this.b.indexOf(0, this.o); const v = this.b.toString('utf8', this.o, e < 0 ? this.b.length : e); this.o = e < 0 ? this.b.length : e + 1; return v; }
  rest() { return this.b.subarray(this.o); }
  eof() { return this.o >= this.b.length; }
  /** length-encoded integer (null for the 0xfb NULL marker) */
  lenint() {
    const f = this.u8();
    if (f < 251) return f;
    if (f === 0xfb) return null;
    if (f === 0xfc) return this.u16();
    if (f === 0xfd) { const v = this.b[this.o] | (this.b[this.o + 1] << 8) | (this.b[this.o + 2] << 16); this.o += 3; return v; }
    const lo = this.u32(); const hi = this.u32(); return hi * 4294967296 + lo;
  }
  lenbuf() { const n = this.lenint(); return n === null ? null : this.bytes(n); }
}

class MysqlConnection {
  /** @param {object} o {host, port, user, password, database, tls, timeoutMs, stream (an already open duplex, e.g. an SSH tunnel)} */
  constructor(o) {
    this.o = { port: 3306, timeoutMs: 15000, ...o };
    this.sock = null; this.buf = Buffer.alloc(0); this.waiters = []; this.err = null; this.seq = 0; this.closed = false;
    this.queue = Promise.resolve();
    this.serverVersion = ''; this.threadId = 0;
  }

  // ------------------------------------------------------------------ packets

  onData(d) { this.buf = Buffer.concat([this.buf, d]); this.pump(); }
  pump() {
    while (this.waiters.length) {
      const pkt = this.take();
      if (!pkt) return;
      this.waiters.shift().resolve(pkt);
    }
  }
  fail(e) {
    this.err = this.err || e; this.closed = true;
    for (const w of this.waiters.splice(0)) w.reject(this.err);
  }
  /** One logical packet (joins 16 MB continuation packets), or null when more bytes are needed. */
  take() {
    let off = 0; const parts = [];
    for (;;) {
      if (this.buf.length < off + 4) return null;
      const len = this.buf[off] | (this.buf[off + 1] << 8) | (this.buf[off + 2] << 16);
      if (this.buf.length < off + 4 + len) return null;
      this.seq = (this.buf[off + 3] + 1) & 255;
      parts.push(this.buf.subarray(off + 4, off + 4 + len));
      off += 4 + len;
      if (len < 0xffffff) break;
    }
    this.buf = this.buf.subarray(off);
    return Buffer.concat(parts);
  }
  read() {
    if (this.err) return Promise.reject(this.err);
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.pump();
    });
  }
  write(payload, seq) {
    if (payload.length >= 0xffffff) throw new MysqlError('That statement is larger than 16 MB, which the protocol cannot send in one piece', 'ETOOBIG');
    const s = seq === undefined ? this.seq : seq;
    this.seq = (s + 1) & 255;
    this.sock.write(Buffer.concat([Buffer.from([payload.length & 255, (payload.length >> 8) & 255, payload.length >> 16, s & 255]), payload]));
  }
  static parseErr(pkt) {
    const r = new Reader(pkt); r.u8();
    const code = r.u16(); let state = '';
    if (pkt[3] === 0x23) { r.skip(1); state = r.bytes(5).toString(); }
    return new MysqlError(r.rest().toString('utf8'), code, state);
  }

  // ------------------------------------------------------------------ connect

  async connect() {
    const { host, port, timeoutMs } = this.o;
    await new Promise((resolve, reject) => {
      let done = false;
      const ok = () => { if (!done) { done = true; clearTimeout(t); resolve(); } };
      const bad = (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } };
      const t = setTimeout(() => { bad(new MysqlError(`Timed out connecting to ${host}:${port}`, 'ETIMEDOUT')); try { this.sock && this.sock.destroy(); } catch { /* ignore */ } }, timeoutMs);
      if (this.o.stream) { this.sock = this.o.stream; ok(); } else {
        this.sock = net.connect({ host, port });
        this.sock.once('connect', ok);
        this.sock.once('error', (e) => bad(new MysqlError(e.code === 'ECONNREFUSED' ? `Nothing is listening on ${host}:${port}. Is MySQL/MariaDB started?` : e.code === 'ENOTFOUND' ? `Unknown host ${host}` : e.message, e.code)));
      }
    });
    this.bind();
    const hs = await this.read();
    if (hs[0] === 0xff) throw MysqlConnection.parseErr(hs);
    const r = new Reader(hs);
    const proto = r.u8();
    if (proto !== 10) throw new MysqlError(`Unsupported MySQL protocol version ${proto}`, 'EPROTO');
    this.serverVersion = r.cstr(); this.threadId = r.u32();
    const d1 = r.bytes(8); r.skip(1);
    let caps = r.u16(); r.skip(1); r.skip(2); caps |= r.u16() << 16;
    const alen = r.u8(); r.skip(10);
    const d2 = r.bytes(Math.max(13, alen - 8));
    let nonce = Buffer.concat([d1, d2]).subarray(0, 20);
    let plugin = (caps & CAP.PLUGIN_AUTH) ? r.cstr() : 'mysql_native_password';
    const want = CAP.LONG_PASSWORD | CAP.LONG_FLAG | CAP.PROTOCOL_41 | CAP.TRANSACTIONS | CAP.SECURE_CONNECTION | CAP.PLUGIN_AUTH | CAP.PLUGIN_AUTH_LENENC_CLIENT_DATA | (this.o.database ? CAP.CONNECT_WITH_DB : 0);
    let flags = want;
    const useTls = !!this.o.tls;
    if (useTls) {
      if (!(caps & CAP.SSL)) throw new MysqlError('This server does not offer TLS. Turn the TLS option off for this connection.', 'ETLS');
      flags |= CAP.SSL;
      const sslReq = Buffer.alloc(32); sslReq.writeUInt32LE(flags >>> 0, 0); sslReq.writeUInt32LE(0x1000000, 4); sslReq[8] = 45;
      this.write(sslReq);
      await this.upgradeTls();
    }
    const scramble = (pl, n) => (pl === 'caching_sha2_password' ? scrambleSha2(this.o.password || '', n) : scrambleNative(this.o.password || '', n));
    const resp = Buffer.alloc(32); resp.writeUInt32LE(flags >>> 0, 0); resp.writeUInt32LE(0x1000000, 4); resp[8] = 45;
    const token = scramble(plugin, nonce);
    this.write(Buffer.concat([resp, Buffer.from(`${this.o.user || ''}\0`), lenenc(token.length), token, Buffer.from(this.o.database ? `${this.o.database}\0` : ''), Buffer.from(`${plugin}\0`)]));
    // authentication may take several round trips
    for (;;) {
      const p = await this.read();
      if (p[0] === 0x00) return this.afterAuth(p);
      if (p[0] === 0xff) throw this.authError(MysqlConnection.parseErr(p));
      if (p[0] === 0xfe) { // auth switch request
        const rr = new Reader(p); rr.u8(); plugin = rr.cstr(); nonce = rr.rest(); if (nonce[nonce.length - 1] === 0) nonce = nonce.subarray(0, nonce.length - 1);
        if (!['mysql_native_password', 'caching_sha2_password'].includes(plugin)) throw new MysqlError(`The server wants the "${plugin}" login method, which this panel does not support. Create a user that uses mysql_native_password or caching_sha2_password.`, 'EAUTH');
        this.write(scramble(plugin, nonce));
        continue;
      }
      if (p[0] === 0x01) { // more data (caching_sha2_password)
        if (p[1] === 3) continue; // fast auth OK: an OK packet follows
        if (p[1] === 4) { // full authentication
          if (useTls) { this.write(Buffer.concat([Buffer.from(this.o.password || ''), Buffer.from([0])])); continue; } // inside TLS the password may travel as it is
          this.write(Buffer.from([2])); // ask for the server's public key
          const k = await this.read();
          if (k[0] === 0xff) throw this.authError(MysqlConnection.parseErr(k));
          const pem = k.subarray(1).toString('utf8');
          this.write(encryptPassword(this.o.password || '', nonce, pem));
          continue;
        }
        throw new MysqlError('Unexpected authentication data from the server', 'EPROTO');
      }
      throw new MysqlError(`Unexpected packet 0x${p[0].toString(16)} during login`, 'EPROTO');
    }
  }

  authError(e) {
    if (e.code === 1045) e.message = `Access denied for user '${this.o.user}': wrong user name or password${this.o.password ? '' : ' (no password was sent)'}.`;
    else if (e.code === 1044 || e.code === 1049) e.message = e.code === 1049 ? `Unknown database '${this.o.database}'.` : e.message;
    else if (e.code === 1130) e.message = `This server does not accept connections from this address. ${e.message}`;
    return e;
  }

  afterAuth(ok) { void ok; this.ready = true; }

  bind() {
    this.sock.on('data', (d) => this.onData(d));
    this.sock.on('error', (e) => this.fail(new MysqlError(e.message, e.code)));
    this.sock.on('close', () => this.fail(new MysqlError('The connection to the database was closed', 'ECLOSED')));
  }

  async upgradeTls() {
    const raw = this.sock; raw.removeAllListeners('data');
    const secure = tls.connect({ socket: raw, rejectUnauthorized: !!this.o.tlsVerify, servername: net.isIP(this.o.host || '') ? undefined : this.o.host });
    await new Promise((resolve, reject) => { secure.once('secureConnect', resolve); secure.once('error', reject); });
    this.sock = secure; this.buf = Buffer.alloc(0);
    secure.on('data', (d) => this.onData(d));
    secure.on('error', (e) => this.fail(new MysqlError(e.message, e.code)));
    secure.on('close', () => this.fail(new MysqlError('The connection to the database was closed', 'ECLOSED')));
  }

  // ------------------------------------------------------------------ queries

  /** Run one statement. Returns {columns, rows, truncated} for result sets or {affectedRows, insertId, warnings, info}. */
  query(sql, { maxRows = 100000 } = {}) {
    const run = () => this.queryNow(sql, maxRows);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async queryNow(sql, maxRows) {
    if (this.closed) throw this.err || new MysqlError('The connection is closed', 'ECLOSED');
    const limit = this.o.queryTimeoutMs || 120000;
    const timer = setTimeout(() => { this.fail(new MysqlError(`The query took longer than ${Math.round(limit / 1000)} s and was cancelled`, 'EQTIMEOUT')); try { this.sock.destroy(); } catch { /* gone */ } }, limit);
    try {
      this.write(Buffer.concat([Buffer.from([3]), Buffer.from(sql, 'utf8')]), 0);
      const first = await this.read();
      if (first[0] === 0xff) throw MysqlConnection.parseErr(first);
      if (first[0] === 0x00) {
        const r = new Reader(first); r.u8();
        const affectedRows = r.lenint(); const insertId = r.lenint(); r.u16(); const warnings = r.u16();
        return { affectedRows, insertId, warnings, info: r.rest().toString('utf8') };
      }
      const count = new Reader(first).lenint();
      const columns = [];
      for (let i = 0; i < count; i++) {
        const c = new Reader(await this.read());
        c.lenbuf(); const db = c.lenbuf(); const table = c.lenbuf(); c.lenbuf(); const name = c.lenbuf(); c.lenbuf(); c.u8();
        const charset = c.u16(); c.u32(); const type = c.u8(); const flags = c.u16();
        columns.push({ name: name.toString('utf8'), table: table.toString('utf8'), schema: db.toString('utf8'), type, binary: charset === 63 && BLOBS.has(type), numeric: NUMERIC.has(type), flags, unsigned: !!(flags & 32), notNull: !!(flags & 1), primaryKey: !!(flags & 2), autoIncrement: !!(flags & 512) });
      }
      const eof = await this.read(); void eof; // end of the column definitions
      const rows = []; let truncated = false;
      for (;;) {
        const p = await this.read();
        if (p[0] === 0xff) throw MysqlConnection.parseErr(p);
        if (p[0] === 0xfe && p.length < 9) break; // end of rows
        if (rows.length >= maxRows) { truncated = true; continue; }
        const r = new Reader(p); const row = [];
        for (let i = 0; i < count; i++) {
          const v = r.lenbuf();
          row.push(v === null ? null : columns[i].binary ? `0x${v.toString('hex')}` : v.toString('utf8'));
        }
        rows.push(row);
      }
      return { columns, rows, truncated };
    } finally { clearTimeout(timer); }
  }

  async ping() { const r = await this.query('SELECT 1'); return !!r; }
  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.write(Buffer.from([1]), 0); } catch { /* gone */ }
    try { this.sock.end(); this.sock.destroy(); } catch { /* gone */ }
  }
}

// ---------------------------------------------------------------------- quoting (the text protocol has no parameters)

/** A value as a SQL literal. null -> NULL; "0x…" hex strings coming from binary columns stay binary. */
function quote(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new MysqlError('Invalid number', 'EVALUE'); return String(v); }
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = String(v);
  return `'${s.replace(/[\0\n\r\\'"\x1a]/g, (c) => ({ '\0': '\\0', '\n': '\\n', '\r': '\\r', '\\': '\\\\', "'": "\\'", '"': '\\"', '\x1a': '\\Z' })[c])}'`;
}
/** An identifier (database, table, column) in backticks. */
function ident(name) {
  const s = String(name);
  if (!s || s.length > 128 || /[\0\r\n]/.test(s)) throw new MysqlError('Invalid name', 'EVALUE');
  return `\`${s.replace(/`/g, '``')}\``;
}

/**
 * Split a script into statements: respects quotes, backticks, comments and the `DELIMITER` command (as in mysqldump / phpMyAdmin
 * exports with stored routines). Returns an array of statement strings (without the delimiter).
 */
function splitStatements(text) {
  const out = []; let delim = ';'; let cur = ''; let i = 0; const n = text.length;
  const flush = () => { const t = cur.trim(); if (t) out.push(t); cur = ''; };
  while (i < n) {
    const c = text[i];
    // DELIMITER command at the start of a line
    if ((cur.trim() === '') && /^delimiter[ \t]+\S+/i.test(text.slice(i, i + 40))) {
      const m = text.slice(i).match(/^delimiter[ \t]+(\S+)[^\n]*(\n|$)/i); delim = m[1]; i += m[0].length; cur = ''; continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < n) { if (text[j] === '\\' && c !== '`') { j += 2; continue; } if (text[j] === c) { if (text[j + 1] === c) { j += 2; continue; } break; } j++; }
      cur += text.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === '-' && text[i + 1] === '-' && /[\s]/.test(text[i + 2] || ' ')) { const e = text.indexOf('\n', i); const end = e < 0 ? n : e; if (cur.trim() === '') { i = end; continue; } cur += text.slice(i, end); i = end; continue; }
    if (c === '#') { const e = text.indexOf('\n', i); const end = e < 0 ? n : e; if (cur.trim() === '') { i = end; continue; } cur += text.slice(i, end); i = end; continue; }
    if (c === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2;
      const block = text.slice(i, end);
      if (/^\/\*!/.test(block) || /^\/\*M!/.test(block)) cur += block; // executable comment: keep (mysqldump settings)
      i = end; continue;
    }
    if (text.startsWith(delim, i)) { flush(); i += delim.length; continue; }
    cur += c; i++;
  }
  flush();
  return out;
}

module.exports = { MysqlConnection, MysqlError, quote, ident, splitStatements, scrambleNative, scrambleSha2, encryptPassword, TYPES };
