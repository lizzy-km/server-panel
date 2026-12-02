'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../public/laravellog.js');

const SAMPLE = `  #5 /var/www/shop/vendor/laravel/framework/src/Illuminate/Foundation/Http/Kernel.php(170): cut from the tail
[2026-12-01 05:00:12] production.ERROR: SQLSTATE[HY000]: General error: 1 no such table: users (Connection: sqlite, SQL: select * from "users") {"exception":"[object] (Illuminate\\\\Database\\\\QueryException(code: HY000): SQLSTATE[HY000] at /var/www/shop/vendor/x.php:1)
[stacktrace]
#0 /var/www/shop/vendor/laravel/framework/src/Illuminate/Database/Connection.php(822): Illuminate\\\\Database\\\\Connection->runQueryCallback()
#1 {main}
"}
[2026-12-01 05:01:00] production.WARNING: Deprecated: something
[2026-12-01T05:02:00+00:00] local.INFO: User logged in {"userId":7}

[2026-12-01 05:03:00] production.CRITICAL: Queue worker died
`;

test('laravel log: entries with their stack traces, and the cut-off start of a tail', () => {
  const e = L.parseLaravelLog(SAMPLE);
  assert.deepEqual(e.map((x) => [x.level, x.env]), [['', ''], ['error', 'production'], ['warning', 'production'], ['info', 'local'], ['critical', 'production']]);
  assert.match(e[0].message, /cut from the tail/);
  assert.equal(e[1].time, '2026-12-01 05:00:12');
  assert.ok(e[1].trace.some((l) => l.startsWith('#0 ')) && e[1].trace.some((l) => l === '[stacktrace]'), 'the trace belongs to the error above it');
  assert.equal(e[3].time, '2026-12-01T05:02:00+00:00'); assert.deepEqual(e[3].trace, [], 'blank lines are not trace');
  assert.deepEqual(L.parseLaravelLog(''), []);
});

test('laravel log: severity helpers and titles', () => {
  assert.ok(L.isErrorLevel('ERROR') && L.isErrorLevel('critical') && L.isErrorLevel('emergency') && !L.isErrorLevel('warning'));
  assert.ok(L.isWarningLevel('warning') && !L.isWarningLevel('error'));
  assert.ok(L.levelRank('error') < L.levelRank('warning') && L.levelRank('warning') < L.levelRank('debug') && L.levelRank('mystery') === L.levelRank('info'));
  const e = L.parseLaravelLog(SAMPLE);
  const t = L.entryTitle(e[1]);
  assert.match(t, /^SQLSTATE\[HY000\]: General error: 1 no such table: users/); assert.ok(!t.includes('[object]'), 'the long exception context is cut from the title');
  assert.equal(L.entryTitle({ message: 'x'.repeat(500) }).length, 218);
});

test('laravel log: the page loads the helper before the Laravel page', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(html.indexOf('/laravellog.js') > 0 && html.indexOf('/laravellog.js') < html.indexOf('/laravel.js'));
});
