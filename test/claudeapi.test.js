'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const A = require('../server/lib/claudeapi');
const { tmp, hasBin } = require('./helpers');

const bashOk = (script) => { const f = path.join(tmp('ca-'), 's.sh'); fs.writeFileSync(f, script); const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };

test('api: the scripts are valid bash and bad names and ports are refused', () => {
  bashOk(A.installScript({ useSudo: true }, { port: 8790 }));
  bashOk(A.removeScript({ useSudo: false }));
  bashOk(A.appScript({ useSudo: false }, 'mobile-app', 'ab'.repeat(32), 100));
  for (const port of [80, 'x', '1; reboot']) assert.throws(() => A.installScript({ useSudo: false }, { port }), /port/);
  for (const name of ['', 'a b', "a'; reboot #", 'a/b', '.*']) assert.throws(() => A.appScript({ useSudo: false }, name, null, null), /App name/);
});

test('api: the service program compiles', { skip: !hasBin('python3') }, () => {
  const r = spawnSync('python3', ['-c', `import ast; ast.parse(open(${JSON.stringify(path.join(__dirname, '..', 'server', 'lib', 'claude_api.py'))}).read())`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
