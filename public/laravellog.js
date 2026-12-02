'use strict';
/* Laravel / Monolog log files -> entries. Pure functions (no DOM): unit-tested and used by the Laravel logs tab.
   An entry starts with a line like   [2026-12-01 05:00:12] production.ERROR: message {"context":...}
   and the lines after it (the stack trace) belong to it. */

const LOG_LEVELS = ['emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug'];
const LOG_HEAD = /^\[(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\] ([A-Za-z0-9_.-]+)\.([A-Za-z]+): ?(.*)$/;

/** Text -> [{ time, env, level, message, trace: [lines] }] in file order. Lines before the first entry (a tail cut in the middle of one) become an entry with level ''. */
function parseLaravelLog(text) {
  const entries = [];
  let cur = null;
  for (const line of String(text || '').split('\n')) {
    const m = LOG_HEAD.exec(line);
    if (m) { cur = { time: m[1], env: m[2], level: m[3].toLowerCase(), message: m[4], trace: [] }; entries.push(cur); continue; }
    if (!line.trim() && !cur) continue;
    if (!cur) { cur = { time: '', env: '', level: '', message: line, trace: [] }; entries.push(cur); continue; }
    cur.trace.push(line);
  }
  for (const e of entries) while (e.trace.length && !e.trace[e.trace.length - 1].trim()) e.trace.pop();
  return entries;
}

/** 0 = most severe. Unknown levels sort as "info". */
const levelRank = (l) => { const i = LOG_LEVELS.indexOf(String(l).toLowerCase()); return i < 0 ? 6 : i; };
const isErrorLevel = (l) => levelRank(l) <= 3;
const isWarningLevel = (l) => levelRank(l) === 4;

/** The short title of an entry: for an exception the class and message, without the long [object] context after it. */
function entryTitle(e) {
  const t = String(e.message || '').replace(/\s*\{"exception":"\[object\].*$/, '').replace(/\s*\{"userId".*$/, '');
  return t.length > 220 ? `${t.slice(0, 217)}…` : t;
}

if (typeof module !== 'undefined') module.exports = { parseLaravelLog, LOG_LEVELS, levelRank, isErrorLevel, isWarningLevel, entryTitle };
