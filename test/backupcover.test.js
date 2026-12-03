'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { backupCoverage } = require('../public/backupcover.js');

test('coverage: databases and apps are matched to the jobs that save them', () => {
  const jobs = [
    { name: 'nightly', sources: [{ type: 'db', engine: 'mysql', name: 'shop' }, { type: 'app', appId: 'a1' }, { type: 'path', path: '/etc/nginx' }], last: { status: 'ok' } },
    { name: 'weekly', sources: [{ type: 'db', engine: 'mysql', name: 'shop' }], last: { status: 'failed' } },
    { name: 'new', sources: [{ type: 'db', engine: 'postgres', name: 'crm' }], last: null },
  ];
  const c = backupCoverage(jobs, [{ engine: 'mysql', name: 'shop' }, { engine: 'postgres', name: 'shop' }, { engine: 'postgres', name: 'crm' }, { engine: 'mysql', name: 'blog' }], [{ id: 'a1', name: 'api' }, { id: 'a2', name: 'web' }]);
  assert.deepEqual(c.dbs.map((d) => [d.name, d.engine, d.jobs, d.ok]), [['shop', 'mysql', ['nightly', 'weekly'], false], ['shop', 'postgres', [], null], ['crm', 'postgres', ['new'], null], ['blog', 'mysql', [], null]], 'the engine matters; a failed job makes it not ok; a never-run job is unknown');
  assert.deepEqual(c.apps.map((a) => [a.name, a.jobs, a.ok]), [['api', ['nightly'], true], ['web', [], null]]);
  assert.deepEqual(backupCoverage(undefined, undefined, undefined), { dbs: [], apps: [] });
});
