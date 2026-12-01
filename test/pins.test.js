'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const P = require('../public/pins.js');

const names = (g) => g.map((x) => `${x.name}:${x.items.map((i) => path.posix.basename(i.path)).join(',')}`).join(' | ');

test('pins: pinning creates the group, and pinning again moves instead of duplicating', () => {
  let g = [];
  g = P.pinsAdd(g, '', { path: '/var/www/shop', type: 'dir' });
  assert.equal(names(g), 'Pinned:shop');
  g = P.pinsAdd(g, 'Configs', { path: '/etc/nginx/nginx.conf', type: 'file' });
  g = P.pinsAdd(g, 'Configs', { path: '/etc/php.ini', type: 'file' });
  assert.equal(names(g), 'Pinned:shop | Configs:nginx.conf,php.ini');
  g = P.pinsAdd(g, 'Configs', { path: '/var/www/shop', type: 'dir' }); // already pinned elsewhere: it moves
  assert.equal(names(g), 'Pinned: | Configs:nginx.conf,php.ini,shop');
  assert.equal(P.pinsCount(g), 3);
  assert.ok(P.pinsHas(g, '/etc/php.ini') && !P.pinsHas(g, '/etc/hosts'));
  assert.equal(P.pinsFind(g, '/var/www/shop').group, 'Configs');
});

test('pins: the original is never changed (the page keeps the old value until the save succeeds)', () => {
  const g = P.pinsAdd([], 'A', { path: '/a', type: 'dir' });
  const snap = JSON.stringify(g);
  P.pinsAdd(g, 'B', { path: '/b', type: 'dir' }); P.pinsRemove(g, '/a'); P.pinsMove(P.pinsAddGroup(g, 'B'), '/a', 'B'); P.pinsRenameGroup(g, 'A', 'Z'); P.pinsRenameItem(g, '/a', 'x');
  assert.equal(JSON.stringify(g), snap);
});

test('pins: moving between groups and before another pin', () => {
  let g = P.pinsAdd(P.pinsAdd(P.pinsAdd([], 'A', { path: '/1', type: 'dir' }), 'A', { path: '/2', type: 'dir' }), 'B', { path: '/3', type: 'file' });
  g = P.pinsMove(g, '/3', 'A', '/2');
  assert.equal(names(g), 'A:1,3,2 | B:');
  g = P.pinsMove(g, '/1', 'B');
  assert.equal(names(g), 'A:3,2 | B:1');
  g = P.pinsMove(g, '/2', 'A', '/3'); // within a group
  assert.equal(names(g), 'A:2,3 | B:1');
  assert.equal(names(P.pinsMove(g, '/nope', 'A')), names(g), 'unknown pin: nothing happens');
  assert.equal(names(P.pinsMove(g, '/1', 'Nope')), names(g), 'unknown group: nothing happens');
});

test('pins: groups can be added, renamed and deleted, with sensible refusals', () => {
  let g = P.pinsAdd([], 'Sites', { path: '/var/www/a', type: 'dir' });
  g = P.pinsAddGroup(g, 'Logs');
  assert.throws(() => P.pinsAddGroup(g, 'sites'), /already a group/);
  assert.throws(() => P.pinsAddGroup(g, '   '), /name/);
  g = P.pinsRenameGroup(g, 'Logs', 'Log files');
  assert.throws(() => P.pinsRenameGroup(g, 'Log files', 'SITES'), /already a group/);
  g = P.pinsRenameGroup(g, 'Sites', 'sites'); // only the case changes: allowed
  assert.deepEqual(g.map((x) => x.name), ['sites', 'Log files']);
  g = P.pinsDeleteGroup(g, 'sites');
  assert.deepEqual(g.map((x) => x.name), ['Log files']);
  assert.equal(P.pinsCount(g), 0, 'deleting a group unpins what was in it');
});

test('pins: labels and titles', () => {
  let g = P.pinsAdd([], 'A', { path: '/var/www/shop/', type: 'dir' });
  assert.equal(P.pinTitle(g[0].items[0]), 'shop');
  g = P.pinsRenameItem(g, '/var/www/shop/', '  Shop (live)  ');
  assert.equal(P.pinTitle(g[0].items[0]), 'Shop (live)');
  assert.equal(P.pinTitle({ path: '/' }), '/');
  assert.equal(P.baseName('/etc/nginx/conf.d'), 'conf.d');
});

test('pins: what the server stores is validated and cleaned', () => {
  const ok = P.pinsValidate([{ name: ' Sites ', items: [{ path: '/var/www/a/', type: 'dir', label: ' A ' }, { path: '/etc/x.conf', type: 'weird' }] }, { name: 'Empty' }]);
  assert.deepEqual(ok, [{ name: 'Sites', items: [{ path: '/var/www/a', type: 'dir', label: 'A' }, { path: '/etc/x.conf', type: 'file', label: '' }] }, { name: 'Empty', items: [] }]);
  assert.deepEqual(P.pinsValidate([]), []);
  const bad = [
    'nope', null, [{ name: '' }], [{ name: 'x'.repeat(41) }], [{ name: 'a\nb' }], [{ name: 'A' }, { name: 'a' }],
    [{ name: 'A', items: [{ path: 'relative' }] }], [{ name: 'A', items: [{ path: '/a/../etc' }] }], [{ name: 'A', items: [{ path: '/a\0b' }] }], [{ name: 'A', items: [{ path: '/' + 'x'.repeat(600) }] }],
    [{ name: 'A', items: [{ path: '/a' }, { path: '/a' }] }], [{ name: 'A', items: [{ path: '/a' }] }, { name: 'B', items: [{ path: '/a' }] }],
    [{ name: 'A', items: [{ path: '/a', label: 'x'.repeat(61) }] }], [{ name: 'A', items: [{ path: '/a', label: 'a\nb' }] }],
    Array.from({ length: 21 }, (_, i) => ({ name: `g${i}` })),
    [{ name: 'A', items: Array.from({ length: 101 }, (_, i) => ({ path: `/p${i}` })) }],
  ];
  for (const b of bad) assert.throws(() => P.pinsValidate(b), Error, JSON.stringify(b).slice(0, 60));
});

test('pins: the page loads the helper before the app', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('/pins.js') && html.indexOf('/pins.js') < html.indexOf('/app.js'));
});
