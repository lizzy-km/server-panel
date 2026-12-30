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

test('api: images must be what they claim to be, and the answer is read from the last result', { skip: !hasBin('python3') }, () => {
  const lib = path.join(__dirname, '..', 'server', 'lib');
  const code = `
import os, sys, base64, json
os.environ["DB_NAME"] = "x"; sys.path.insert(0, ${JSON.stringify(lib)})
import claude_api, claude_images
png = base64.b64encode(b"\\x89PNG\\r\\n\\x1a\\nrest").decode()
assert claude_api.check_images([{"type": "image/png", "data": png}]) == [("image/png", png)]
for bad in [[{"type": "image/gif", "data": png}], [{"type": "image/jpeg", "data": png}], [{"type": "image/png", "data": "'); DROP"}], [{"type": "image/png", "data": png}] * 6, "x"]:
    try:
        claude_api.check_images(bad); sys.exit("accepted " + repr(bad))
    except ValueError:
        pass
open("events", "w").write('{"type":"system"}\\n{"type":"result","subtype":"success","is_error":false,"result":"done"}\\n')
assert claude_images.read_result("events") == 0
open("events", "w").write('{"type":"result","subtype":"error_during_execution","is_error":true}\\n')
assert claude_images.read_result("events") == 1
`;
  const r = spawnSync('python3', ['-B', '-c', code], { cwd: tmp('ci-'), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
