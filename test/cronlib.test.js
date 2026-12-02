'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseCrontab, formatCrontab, describeCron, buildSchedule, checkSchedule, inferPreset, escapeCommand, unescapeCommand } = require('../public/cronlib.js');
const { validateCrontab } = require('../server/lib/ops');

const SAMPLE = `# Server Panel backup
MAILTO=ops@example.com
PATH=/usr/local/bin:/usr/bin

# nightly database dump
30 2 * * * /opt/backup/db.sh >> /var/log/db-backup.log 2>&1
*/5 * * * * /usr/local/bin/ping.sh
# 0 4 * * 0 /opt/old/weekly.sh
@reboot /opt/start.sh --quiet
@daily   certbot renew   --quiet
# this explains the next line only in prose, run every 5 minutes if you like
0 0 1 * * /opt/monthly.sh
`;

test('cron: a crontab round-trips exactly, including comments, env lines and blank lines', () => {
  assert.equal(formatCrontab(parseCrontab(SAMPLE)), SAMPLE);
  for (const text of ['', '\n', '# only a comment\n', 'MAILTO=a@b.c\n', '0 3 * * * /x\n', '\n\n# a\n\n0 3 * * * /x\n\n']) {
    assert.equal(formatCrontab(parseCrontab(text)), text === '\n' ? '\n' : text, JSON.stringify(text));
  }
  // text that is not a job at all is kept untouched
  assert.equal(formatCrontab(parseCrontab('this is not a cron line\n')), 'this is not a cron line\n');
});

test('cron: jobs, switched-off jobs, names and env lines are recognised', () => {
  const e = parseCrontab(SAMPLE);
  const jobs = e.filter((x) => x.kind === 'job');
  assert.deepEqual(jobs.map((j) => [j.schedule, j.enabled]), [['30 2 * * *', true], ['*/5 * * * *', true], ['0 4 * * 0', false], ['@reboot', true], ['@daily', true], ['0 0 1 * *', true]]);
  assert.equal(jobs[0].note, 'nightly database dump');
  assert.equal(jobs[0].command, '/opt/backup/db.sh >> /var/log/db-backup.log 2>&1');
  assert.equal(jobs[4].command, 'certbot renew   --quiet', 'the command keeps its own spacing');
  assert.equal(e.filter((x) => x.kind === 'env').length, 2);
  assert.equal(e[0].kind, 'comment', 'a comment separated by other lines is not taken as a name');
});

test('cron: prose in a comment is never mistaken for a switched-off job', () => {
  for (const text of ['# every 5 minutes run the backup now please\n', '# run all the time now at midnight maybe\n', '# 1 2 3 words later and more\n', '# Edit this file to introduce tasks to be run by cron.\n']) {
    assert.ok(parseCrontab(text).every((x) => x.kind !== 'job'), text);
  }
  const wordy = parseCrontab('# this explains the next line only in prose, run every 5 minutes if you like\n0 0 1 * * /opt/monthly.sh\n');
  assert.equal(wordy.filter((x) => x.kind === 'job').length, 1);
});

test('cron: switching a job off and on, renaming and removing only touch that job', () => {
  const e = parseCrontab(SAMPLE);
  const ping = e.find((x) => x.command === '/usr/local/bin/ping.sh');
  ping.enabled = false;
  assert.match(formatCrontab(e), /^# \*\/5 \* \* \* \* \/usr\/local\/bin\/ping\.sh$/m);
  ping.enabled = true; ping.note = 'health ping';
  const out = formatCrontab(e);
  assert.match(out, /# health ping\n\*\/5 \* \* \* \* \/usr\/local\/bin\/ping\.sh\n/);
  assert.equal(formatCrontab(parseCrontab(out)), out, 'stable after another round trip');
  e.splice(e.indexOf(ping), 1);
  assert.ok(!formatCrontab(e).includes('ping.sh'));
  assert.ok(formatCrontab(e).includes('MAILTO=ops@example.com') && formatCrontab(e).includes('@reboot /opt/start.sh --quiet'));
});

test('cron: schedules are described in plain English', () => {
  const D = describeCron;
  assert.equal(D('* * * * *'), 'Every minute');
  assert.equal(D('*/5 * * * *'), 'Every 5 minutes');
  assert.equal(D('*/1 * * * *'), 'Every minute');
  assert.equal(D('15 * * * *'), 'Every hour at :15');
  assert.equal(D('0 */6 * * *'), 'Every 6 hours at :00');
  assert.equal(D('30 2 * * *'), 'Every day at 02:30');
  assert.equal(D('0 4 * * 0'), 'Every Sunday at 04:00');
  assert.equal(D('0 4 * * 7'), 'Every Sunday at 04:00');
  assert.equal(D('0 9 * * mon'), 'Every Monday at 09:00');
  assert.equal(D('0 9 * * 1-5'), 'Weekdays at 09:00');
  assert.equal(D('0 10 * * 6,0'), 'Weekends at 10:00');
  assert.equal(D('5 1 15 * *'), 'On day 15 of every month at 01:05');
  assert.equal(D('@reboot'), 'At every reboot');
  assert.equal(D('@daily'), 'Every day at 00:00');
  assert.equal(D('0 0 1 1 *'), 'Custom: 0 0 1 1 *');
  assert.equal(D('1-5 * * * *'), 'Custom: 1-5 * * * *');
  assert.equal(D('nonsense'), 'Custom: nonsense');
});

test('cron: the form choices become valid schedules, and bad input is caught', () => {
  const B = buildSchedule;
  assert.equal(B({ preset: 'minute' }), '* * * * *');
  assert.equal(B({ preset: 'every5' }), '*/5 * * * *');
  assert.equal(B({ preset: 'hourly', minute: '15' }), '15 * * * *');
  assert.equal(B({ preset: 'daily', time: '03:30' }), '30 3 * * *');
  assert.equal(B({ preset: 'weekdays', time: '08:00' }), '0 8 * * 1-5');
  assert.equal(B({ preset: 'weekly', time: '04:00', weekday: '0' }), '0 4 * * 0');
  assert.equal(B({ preset: 'monthly', time: '01:05', monthday: '15' }), '5 1 15 * *');
  assert.equal(B({ preset: 'monthly', time: '01:05', monthday: '31' }), '5 1 28 * *', 'day 31 would skip months, so it is capped at 28');
  assert.equal(B({ preset: 'reboot' }), '@reboot');
  assert.equal(B({ preset: 'custom', custom: ' 0 3 * * 1 ' }), '0 3 * * 1');
  assert.equal(B({ preset: 'daily', time: '99:99' }), '59 23 * * *', 'out-of-range times are clamped');
  for (const ok of ['0 3 * * *', '*/5 * * * *', '@reboot', '@daily', '0 9 * * mon-fri']) assert.equal(checkSchedule(ok), '', ok);
  for (const bad of ['', '0 3 * *', '0 3 * * * *', '0 3 * * $(id)', 'every day']) assert.notEqual(checkSchedule(bad), '', bad);
  // whatever the form builds is accepted by the server's own crontab check
  for (const preset of ['minute', 'every5', 'every15', 'hourly', 'daily', 'weekdays', 'weekly', 'monthly', 'reboot']) {
    assert.deepEqual(validateCrontab(`${B({ preset, minute: 7, time: '04:20', weekday: 3, monthday: 9 })} /bin/true\n`), [], preset);
  }
});

test('cron: the page loads the helper before the app', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('/cronlib.js'));
});

test('cron: % in a command is escaped for crontab and shown plain in the form', () => {
  assert.equal(escapeCommand('tar czf /b/db-$(date +%F).tgz /data'), 'tar czf /b/db-$(date +\\%F).tgz /data');
  assert.equal(escapeCommand('date +%F-%H%M'), 'date +\\%F-\\%H\\%M');
  assert.equal(escapeCommand('date +\\%F'), 'date +\\%F', 'already escaped: left alone');
  assert.equal(escapeCommand('%%'), '\\%\\%');
  for (const c of ['date +%F', 'a%b%c', '%', 'no percent', 'x \\% y']) assert.equal(unescapeCommand(escapeCommand(unescapeCommand(c))), unescapeCommand(c), c);
  assert.equal(unescapeCommand('echo 100\\%'), 'echo 100%');
  assert.deepEqual(validateCrontab(`0 3 * * * ${escapeCommand('date +%F > /tmp/x')}\n`), []);
});

test('cron: editing a job finds the matching form choice again', () => {
  const cases = { '* * * * *': 'minute', '*/5 * * * *': 'every5', '*/15 * * * *': 'every15', '@reboot': 'reboot', '15 * * * *': 'hourly', '30 2 * * *': 'daily', '0 8 * * 1-5': 'weekdays', '0 4 * * 0': 'weekly', '5 1 15 * *': 'monthly', '0 0 1 1 *': 'custom', '*/10 * * * *': 'custom', '0 3 * * mon': 'custom', '5 1 31 * *': 'custom', '70 3 * * *': 'custom' };
  for (const [sched, preset] of Object.entries(cases)) assert.equal(inferPreset(sched).preset, preset, sched);
  // a preset survives the trip through the form unchanged
  for (const sched of ['* * * * *', '*/5 * * * *', '15 * * * *', '30 2 * * *', '0 8 * * 1-5', '0 4 * * 0', '5 1 15 * *', '@reboot']) {
    assert.equal(buildSchedule(inferPreset(sched)), sched, sched);
  }
  assert.equal(buildSchedule(inferPreset('0 0 1 1 *')), '0 0 1 1 *', 'custom keeps the expression');
});

test('nextRun: the next time a schedule fires, in the server wall clock', () => {
  const L = require('../public/cronlib.js');
  const at = (iso) => new Date(iso + 'Z');
  const iso = (d) => (d ? d.toISOString().slice(0, 16) : null);
  const now = at('2026-12-02T02:42:30'); // a Wednesday
  assert.equal(iso(L.nextRun('* * * * *', now)), '2026-12-02T02:43');
  assert.equal(iso(L.nextRun('*/5 * * * *', now)), '2026-12-02T02:45');
  assert.equal(iso(L.nextRun('30 2 * * *', now)), '2026-12-03T02:30', 'already past today: tomorrow');
  assert.equal(iso(L.nextRun('0 3 * * *', now)), '2026-12-02T03:00');
  assert.equal(iso(L.nextRun('0 4 * * 1', now)), '2026-12-07T04:00', 'next Monday');
  assert.equal(iso(L.nextRun('0 4 * * mon', now)), '2026-12-07T04:00', 'day names');
  assert.equal(iso(L.nextRun('0 4 * * 7', now)), '2026-12-06T04:00', '7 is Sunday too');
  assert.equal(iso(L.nextRun('0 9 * * 1-5', at('2026-12-04T10:00'))), '2026-12-07T09:00', 'Friday after 9: Monday');
  assert.equal(iso(L.nextRun('0 0 1 * *', now)), '2027-01-01T00:00');
  assert.equal(iso(L.nextRun('0 0 29 2 *', now)), '2028-02-29T00:00', 'a leap day');
  assert.equal(iso(L.nextRun('15 8,20 * * *', now)), '2026-12-02T08:15');
  assert.equal(iso(L.nextRun('0 */6 * * *', now)), '2026-12-02T06:00');
  assert.equal(iso(L.nextRun('0 0 1 jan *', now)), '2027-01-01T00:00', 'month names');
  assert.equal(iso(L.nextRun('0 12 13 * 5', at('2026-12-02T00:00'))), '2026-12-04T12:00', 'day-of-month AND day-of-week both set: either one fires');
  assert.equal(iso(L.nextRun('@daily', now)), '2026-12-03T00:00'); assert.equal(iso(L.nextRun('@hourly', now)), '2026-12-02T03:00');
  assert.equal(iso(L.nextRun('@weekly', now)), '2026-12-06T00:00'); assert.equal(iso(L.nextRun('@monthly', now)), '2027-01-01T00:00');
  assert.equal(L.nextRun('@reboot', now), null);
  for (const odd of ['0 0 L * *', '0 0 * * 1#2', '0 0 31W * *', '61 * * * *', '* * * *', '0 0 31 2 *', 'nonsense']) assert.equal(L.nextRun(odd, now), null, odd);
});

test('describeNext: a human way to say how far away it is', () => {
  const L = require('../public/cronlib.js');
  const now = new Date('2026-12-02T02:42:30Z');
  const d = (iso) => L.describeNext(new Date(iso + 'Z'), now);
  assert.equal(d('2026-12-02T02:43:00'), 'in 1 min'); assert.equal(d('2026-12-02T03:30:00'), 'in 48 min');
  assert.equal(d('2026-12-02T05:00:00'), 'in 2 h 18 min'); assert.equal(d('2026-12-02T09:30:00'), 'today 09:30');
  assert.equal(d('2026-12-03T03:00:00'), 'tomorrow 03:00'); assert.equal(d('2026-12-07T04:00:00'), 'Mon 04:00'); assert.equal(d('2027-01-01T00:00:00'), '1 Jan 00:00');
  assert.equal(L.describeNext(null, now), '');
});
