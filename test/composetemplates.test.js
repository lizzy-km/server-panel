'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmp } = require('./helpers');

// the templates live in the browser script; evaluate just that object
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const T = eval('(' + src.match(/const COMPOSE_TEMPLATES = (\{[\s\S]*?\n\});/)[1] + ')');

test('compose templates: every template has a label, a compose file with services, and an env string', () => {
  for (const [k, t] of Object.entries(T)) {
    assert.ok(t.label && /services:/.test(t.yaml) && typeof t.env === 'string', k);
  }
  assert.ok(T.phpfpm, 'PHP-FPM + nginx template exists');
});

test('compose templates: PHP-FPM + nginx escapes nginx variables for compose and needs the image set', () => {
  const y = T.phpfpm.yaml;
  assert.match(y, /fastcgi_pass app:9000/);
  assert.match(y, /code:\$\{APP_ROOT:-\/var\/www\/html\}:ro/, 'nginx sees the same code through a shared volume');
  assert.match(y, /\$\{PHP_IMAGE:\?/, 'a blank image is refused with a message');
  // a single $ before an nginx variable would be eaten by compose interpolation
  const nginxPart = y.slice(y.indexOf('server {'), y.indexOf('EOF\n        exec'));
  assert.ok(!/(^|[^$])\$(uri|query_string|document_root|fastcgi_script_name)\b/.test(nginxPart), 'nginx variables are written as $$name');
  assert.match(y, /env_file: \.env/, 'the app container receives the settings from .env');
  assert.match(T.phpfpm.env, /# APP_DEBUG=false/);
  assert.match(T.phpfpm.env, /^PHP_IMAGE=$/m);
  assert.match(T.phpfpm.env, /WEB_ROOT=public/);
});

const hasCompose = spawnSync('docker', ['compose', 'version']).status === 0;
test('compose templates: docker compose accepts them once the required variables are filled', { skip: !hasCompose && 'docker compose not available' }, () => {
  for (const [k, t] of Object.entries(T)) {
    const dir = tmp('tpl-');
    fs.writeFileSync(path.join(dir, 'compose.yaml'), t.yaml);
    fs.writeFileSync(path.join(dir, '.env'), t.env.replace(/^PHP_IMAGE=$/m, 'PHP_IMAGE=example:latest').replace(/=(change-me[a-z-]*)$/gm, '=x'));
    const r = spawnSync('docker', ['compose', '-p', 'tpl', '--project-directory', dir, 'config', '-q'], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${k}: ${r.stderr}`);
  }
  const dir = tmp('tpl-blank-');
  fs.writeFileSync(path.join(dir, 'compose.yaml'), T.phpfpm.yaml); fs.writeFileSync(path.join(dir, '.env'), T.phpfpm.env);
  const blank = spawnSync('docker', ['compose', '-p', 'tpl', '--project-directory', dir, 'config', '-q'], { encoding: 'utf8' });
  assert.notEqual(blank.status, 0); assert.match(blank.stderr, /PHP_IMAGE/);
});
