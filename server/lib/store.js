'use strict';
const fs = require('fs');
const path = require('path');

/** Tiny JSON file store with atomic writes. */
class JsonStore {
  constructor(file, defaults) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      this.data = structuredClone(defaults);
    }
    for (const [k, v] of Object.entries(defaults)) if (!(k in this.data)) this.data[k] = structuredClone(v);
  }
  save() {
    this.rev = (this.rev || 0) + 1;
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

/** Append-only JSON-lines audit log. */
class AuditLog {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  }
  write(entry) {
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
    fs.appendFile(this.file, line, { mode: 0o600 }, () => {});
  }
  tail(limit = 200) {
    let text = '';
    try { text = fs.readFileSync(this.file, 'utf8'); } catch { return []; }
    return text.split('\n').filter(Boolean).slice(-limit).reverse().map((l) => {
      try { return JSON.parse(l); } catch { return { raw: l }; }
    });
  }
}

/** In-memory twin of JsonStore for stateless mode: nothing is ever written to disk. `rev` counts saves so the browser can tell when to re-sync. */
class MemoryStore {
  constructor(defaults) { this.defaults = defaults; this.data = structuredClone(defaults); this.rev = 0; }
  save() { this.rev += 1; }
}

/** In-memory audit trail (last `max` entries) for stateless mode. */
class MemoryAudit {
  constructor(max = 1000) { this.max = max; this.entries = []; }
  write(entry) { this.entries.push({ ts: new Date().toISOString(), ...entry }); if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max); }
  tail(limit = 200) { return this.entries.slice(-limit).reverse(); }
}

module.exports = { JsonStore, AuditLog, MemoryStore, MemoryAudit };
