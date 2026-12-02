'use strict';
/* Crontab text <-> a list of entries, and plain-English schedules. Pure functions (no DOM) so they can be unit-tested.
   Anything that is not a job (comments, MAILTO=..., blank lines, text we do not understand) is kept as-is and written back unchanged. */

const CRON_SPECIAL = ['@reboot', '@yearly', '@annually', '@monthly', '@weekly', '@daily', '@midnight', '@hourly'];
const FIELD_LOOSE = /^[\d*,/\-A-Za-z?LW#]+$/;                              // what crontab itself accepts (see the server-side check)
const FIELD_STRICT = /^(\*|\d{1,2}|[A-Za-z]{3})(?:[-,/](?:\*|\d{1,2}|[A-Za-z]{3}))*$/; // looks like a schedule field, not a word of prose
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_ABBR = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const pad = (n) => String(n).padStart(2, '0');

/** "m h dom mon dow command" or "@daily command" -> {schedule, command}; null if the text is not a job. */
function parseJob(text, strict) {
  const t = text.trim();
  let m = /^(@[a-z]+)\s+(\S.*)$/i.exec(t);
  if (m && CRON_SPECIAL.includes(m[1].toLowerCase())) return { schedule: m[1].toLowerCase(), command: m[2] };
  m = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S.*)$/.exec(t);
  if (!m) return null;
  const fields = m.slice(1, 6);
  const ok = strict ? fields.every((f) => FIELD_STRICT.test(f)) && /^[\d*]/.test(fields[0]) && /^[\d*]/.test(fields[1]) : fields.every((f) => FIELD_LOOSE.test(f));
  return ok ? { schedule: fields.join(' '), command: m[6] } : null;
}

/** A job keeps its original line: written back untouched when nothing about it changed (spacing, odd formatting and all). */
function mkJob(job, enabled, raw) {
  const e = { kind: 'job', ...job, enabled, note: '', _raw: raw };
  e._orig = { schedule: e.schedule, command: e.command, enabled: e.enabled, note: '' };
  return e;
}

/** -> [{kind:'job', schedule, command, enabled, note} | {kind:'env'|'comment'|'blank'|'other', raw}] */
function parseCrontab(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const out = [];
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) { out.push({ kind: 'blank', raw }); continue; }
    if (t.startsWith('#')) {
      const job = parseJob(t.replace(/^#+\s*/, ''), true); // "# 0 3 * * * cmd" = a job that is switched off
      if (job) { out.push(mkJob(job, false, raw)); continue; }
      out.push({ kind: 'comment', raw });
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(t)) { out.push({ kind: 'env', raw }); continue; }
    const job = parseJob(t, false);
    if (job) out.push(mkJob(job, true, raw));
    else out.push({ kind: 'other', raw });
  }
  // a comment line directly above a job is that job's name
  const merged = [];
  for (const e of out) {
    const prev = merged[merged.length - 1];
    if (e.kind === 'job' && prev && prev.kind === 'comment' && !/^\s*#\s*(m\s+h|minute)/i.test(prev.raw)) {
      merged.pop(); e.note = prev.raw.trim().replace(/^#+\s*/, ''); e._orig.note = e.note; e._noteRaw = prev.raw;
    }
    merged.push(e);
  }
  return merged;
}

function formatCrontab(entries) {
  const lines = [];
  for (const e of entries) {
    if (e.kind === 'job') {
      const o = e._orig;
      if (o && e.schedule === o.schedule && e.command === o.command && e.enabled === o.enabled && e.note === o.note) { if (e._noteRaw !== undefined) lines.push(e._noteRaw); lines.push(e._raw); continue; }
      if (e.note) lines.push(`# ${e.note}`);
      lines.push(`${e.enabled ? '' : '# '}${e.schedule} ${e.command}`);
    } else lines.push(e.raw);
  }
  return lines.length ? lines.join('\n') + '\n' : '';
}

const weekday = (v) => { const s = String(v).toLowerCase(); const i = DAY_ABBR.indexOf(s.slice(0, 3)); if (i >= 0 && /^[a-z]+$/.test(s)) return DAYS[i]; return /^\d$/.test(s) ? DAYS[Number(s) % 7] : null; };

/** A schedule in plain English; unknown shapes come back as "Custom: <expression>". */
function describeCron(schedule) {
  const s = String(schedule).trim();
  const special = { '@reboot': 'At every reboot', '@hourly': 'Every hour', '@daily': 'Every day at 00:00', '@midnight': 'Every day at 00:00', '@weekly': 'Every Sunday at 00:00', '@monthly': 'On the 1st of every month at 00:00', '@yearly': 'Every year on 1 January', '@annually': 'Every year on 1 January' };
  if (special[s.toLowerCase()]) return special[s.toLowerCase()];
  const f = s.split(/\s+/);
  if (f.length !== 5) return `Custom: ${s}`;
  const [mi, ho, dom, mon, dow] = f;
  const num = (v) => /^\d{1,2}$/.test(v);
  if (f.every((x) => x === '*')) return 'Every minute';
  let m = /^\*\/(\d{1,2})$/.exec(mi);
  if (m && ho === '*' && dom === '*' && mon === '*' && dow === '*') return `Every ${Number(m[1]) === 1 ? 'minute' : `${Number(m[1])} minutes`}`;
  m = /^\*\/(\d{1,2})$/.exec(ho);
  if (num(mi) && m && dom === '*' && mon === '*' && dow === '*') return `Every ${Number(m[1]) === 1 ? 'hour' : `${Number(m[1])} hours`} at :${pad(mi)}`;
  if (num(mi) && ho === '*' && dom === '*' && mon === '*' && dow === '*') return `Every hour at :${pad(mi)}`;
  if (num(mi) && num(ho) && mon === '*') {
    const at = `${pad(ho)}:${pad(mi)}`;
    if (dom === '*' && dow === '*') return `Every day at ${at}`;
    if (dom === '*' && weekday(dow)) return `Every ${weekday(dow)} at ${at}`;
    if (dom === '*' && dow === '1-5') return `Weekdays at ${at}`;
    if (dom === '*' && (dow === '0,6' || dow === '6,0')) return `Weekends at ${at}`;
    if (num(dom) && dow === '*') return `On day ${Number(dom)} of every month at ${at}`;
  }
  return `Custom: ${s}`;
}

/** The form's choices -> a 5-field schedule (or @reboot). */
function buildSchedule(o) {
  const mi = Math.min(59, Math.max(0, parseInt(o.minute, 10) || 0));
  const [hh, mm] = String(o.time || '03:00').split(':').map((x) => parseInt(x, 10));
  const h = Math.min(23, Math.max(0, Number.isFinite(hh) ? hh : 3)), m = Math.min(59, Math.max(0, Number.isFinite(mm) ? mm : 0));
  switch (o.preset) {
    case 'minute': return '* * * * *';
    case 'every5': return '*/5 * * * *';
    case 'every15': return '*/15 * * * *';
    case 'hourly': return `${mi} * * * *`;
    case 'daily': return `${m} ${h} * * *`;
    case 'weekdays': return `${m} ${h} * * 1-5`;
    case 'weekly': return `${m} ${h} * * ${Math.min(6, Math.max(0, parseInt(o.weekday, 10) || 0))}`;
    case 'monthly': return `${m} ${h} ${Math.min(28, Math.max(1, parseInt(o.monthday, 10) || 1))} * *`;
    case 'reboot': return '@reboot';
    default: return String(o.custom || '').trim();
  }
}

/** Is this a schedule crontab will take? ("" = fine, otherwise what is wrong.) */
function checkSchedule(schedule) {
  const s = String(schedule).trim();
  if (CRON_SPECIAL.includes(s.toLowerCase())) return '';
  const f = s.split(/\s+/);
  if (f.length !== 5) return 'A schedule has 5 fields: minute hour day-of-month month day-of-week (for example 0 3 * * *).';
  if (!f.every((x) => FIELD_LOOSE.test(x))) return 'A schedule field contains characters cron does not understand.';
  return '';
}

/** In a crontab a bare % means "newline", so `date +%F` must be written `date +\%F`. The form shows the plain text and writes the escaped one. */
const escapeCommand = (c) => String(c).replace(/(^|[^\\])%/g, '$1\\%').replace(/(^|[^\\])%/g, '$1\\%');
const unescapeCommand = (c) => String(c).replace(/\\%/g, '%');

/** The reverse of buildSchedule: which form choice produces this schedule? Anything unusual stays "custom". */
function inferPreset(schedule) {
  const s = String(schedule).trim();
  let m;
  if (s === '* * * * *') return { preset: 'minute' };
  if (s === '*/5 * * * *') return { preset: 'every5' };
  if (s === '*/15 * * * *') return { preset: 'every15' };
  if (s.toLowerCase() === '@reboot') return { preset: 'reboot' };
  if ((m = /^(\d{1,2}) \* \* \* \*$/.exec(s)) && +m[1] < 60) return { preset: 'hourly', minute: +m[1] };
  const t = (mi, h) => (+mi < 60 && +h < 24 ? `${pad(h)}:${pad(mi)}` : null);
  if ((m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(s)) && t(m[1], m[2])) return { preset: 'daily', time: t(m[1], m[2]) };
  if ((m = /^(\d{1,2}) (\d{1,2}) \* \* 1-5$/.exec(s)) && t(m[1], m[2])) return { preset: 'weekdays', time: t(m[1], m[2]) };
  if ((m = /^(\d{1,2}) (\d{1,2}) \* \* ([0-6])$/.exec(s)) && t(m[1], m[2])) return { preset: 'weekly', time: t(m[1], m[2]), weekday: +m[3] };
  if ((m = /^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/.exec(s)) && t(m[1], m[2]) && +m[3] >= 1 && +m[3] <= 28) return { preset: 'monthly', time: t(m[1], m[2]), monthday: +m[3] };
  return { preset: 'custom', custom: s };
}


// ---- when does it run next? (wall-clock arithmetic: a Date whose UTC fields hold the SERVER's local time, so no time zone is involved)
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MACROS = { '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *' };
/** One field -> a Set of allowed values, or null when it uses syntax this preview does not handle (L, W, #, ?). */
function fieldSet(text, min, max, names) {
  const out = new Set();
  const num = (t) => { const x = String(t).toLowerCase(); if (/^\d+$/.test(x)) return Number(x); const i = names ? names.indexOf(x.slice(0, 3)) : -1; return i >= 0 && /^[a-z]+$/.test(x) ? i + (names === MONTH_NAMES ? 1 : 0) : NaN; };
  for (const part of String(text).split(',')) {
    const m = /^(\*|[^/]+)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1; if (!step) return null;
    let lo; let hi;
    if (m[1] === '*') { lo = min; hi = max; }
    else if (m[1].includes('-')) { const [a, b] = m[1].split('-'); lo = num(a); hi = num(b); }
    else { lo = num(m[1]); hi = m[2] ? max : lo; }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < min - (max === 6 ? 0 : 0) || hi > (max === 6 ? 7 : max) || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(max === 6 && v === 7 ? 0 : v);
  }
  return out;
}
/** The next time `schedule` fires after `now` (both in the server's wall clock), or null (for @reboot and for schedules this cannot work out). */
function nextRun(schedule, now) {
  let s = String(schedule).trim();
  if (s.toLowerCase() === '@reboot') return null;
  if (MACROS[s.toLowerCase()]) s = MACROS[s.toLowerCase()];
  const f = s.split(/\s+/);
  if (f.length !== 5) return null;
  const mi = fieldSet(f[0], 0, 59); const hr = fieldSet(f[1], 0, 23); const dm = fieldSet(f[2], 1, 31); const mo = fieldSet(f[3], 1, 12, MONTH_NAMES); const dw = fieldSet(f[4], 0, 6, DAY_ABBR);
  if (!mi || !hr || !dm || !mo || !dw || !mi.size || !hr.size) return null;
  const domAny = f[2] === '*' || f[2].startsWith('*/') ? f[2] === '*' : false; const dowAny = f[4] === '*';
  const dayOk = (d) => {
    const a = dm.has(d.getUTCDate()); const b = dw.has(d.getUTCDay());
    if (f[2] === '*' && f[4] === '*') return true;
    if (f[2] === '*') return b; if (f[4] === '*') return a;
    return a || b; // both restricted: either may match (that is what cron does)
  };
  void domAny; void dowAny;
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), now.getUTCMinutes() + 1, 0));
  const day0 = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  for (let i = 0; i <= 366 * 5; i++) {
    const d = new Date(day0 + i * 86400000);
    if (!mo.has(d.getUTCMonth() + 1) || !dayOk(d)) continue;
    for (const h of [...hr].sort((a, b) => a - b)) {
      for (const m of [...mi].sort((a, b) => a - b)) {
        const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m, 0));
        if (t >= start) return t;
      }
    }
  }
  return null;
}
/** "in 5 min", "in 3 h", "tomorrow 03:00", "Mon 03:00", "12 Jan 03:00": how far away the next run is. */
function describeNext(next, now) {
  if (!next) return '';
  const mins = Math.round((next - now) / 60000);
  const hm = `${pad(next.getUTCHours())}:${pad(next.getUTCMinutes())}`;
  if (mins < 60) return `in ${Math.max(1, mins)} min`;
  if (mins < 360) return `in ${Math.floor(mins / 60)} h ${mins % 60 ? `${mins % 60} min` : ''}`.trim();
  const dayDiff = Math.round((Date.UTC(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate()) - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) / 86400000);
  if (dayDiff === 0) return `today ${hm}`;
  if (dayDiff === 1) return `tomorrow ${hm}`;
  if (dayDiff < 7) return `${DAYS[next.getUTCDay()].slice(0, 3)} ${hm}`;
  return `${next.getUTCDate()} ${MONTH_NAMES[next.getUTCMonth()][0].toUpperCase()}${MONTH_NAMES[next.getUTCMonth()].slice(1)} ${hm}`;
}

if (typeof module !== 'undefined') module.exports = { parseCrontab, formatCrontab, describeCron, buildSchedule, checkSchedule, parseJob, inferPreset, escapeCommand, unescapeCommand, nextRun, describeNext };
