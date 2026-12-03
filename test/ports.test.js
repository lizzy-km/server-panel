'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parsePublishedPorts, portUrl } = require('../public/ports.js');

test('ports: IPv4/IPv6 duplicates merge into one published port', () => {
  const r = parsePublishedPorts('0.0.0.0:8080->80/tcp, :::8080->80/tcp, [::]:8080->80/tcp');
  assert.equal(r.published.length, 1);
  assert.deepEqual([r.published[0].hostPort, r.published[0].containerPort, r.published[0].local], [8080, 80, false]);
});

test('ports: loopback binds are local-only, unless the same port is also published publicly', () => {
  assert.equal(parsePublishedPorts('127.0.0.1:5432->5432/tcp').published[0].local, true);
  assert.equal(parsePublishedPorts('[::1]:5432->5432/tcp').published[0].local, true);
  assert.equal(parsePublishedPorts('127.0.0.1:80->80/tcp, 0.0.0.0:80->80/tcp').published[0].local, false);
});

test('ports: unpublished and UDP entries are not linked; ranges keep their start', () => {
  const r = parsePublishedPorts('9000/tcp, 0.0.0.0:5353->5353/udp, 0.0.0.0:8000-8010->8000-8010/tcp');
  assert.deepEqual(r.other, ['9000/tcp']);
  assert.equal(r.published.length, 1);
  assert.deepEqual([r.published[0].hostPort, r.published[0].hostPortEnd], [8000, 8010]);
  assert.deepEqual(parsePublishedPorts('').published, []);
  assert.deepEqual(parsePublishedPorts(undefined).published, []);
  assert.deepEqual(parsePublishedPorts('garbage;<script>').published, []);
});

test('ports: URLs use https for 443/8443, bracket IPv6 hosts and refuse odd hosts', () => {
  const p = (hostPort, containerPort) => ({ hostPort, containerPort });
  assert.equal(portUrl(p(8080, 80), 'ec2-1-2-3-4.eu-west-1.compute.amazonaws.com'), 'http://ec2-1-2-3-4.eu-west-1.compute.amazonaws.com:8080/');
  assert.equal(portUrl(p(8443, 8443), '10.0.0.5'), 'https://10.0.0.5:8443/');
  assert.equal(portUrl(p(443, 443), 'example.com'), 'https://example.com:443/');
  assert.equal(portUrl(p(8081, 80), 'localhost'), 'http://localhost:8081/');
  assert.equal(portUrl(p(80, 80), '2001:db8::1'), 'http://[2001:db8::1]:80/');
  assert.equal(portUrl(p(80, 80), '[2001:db8::1]'), 'http://[2001:db8::1]:80/');
  for (const bad of ['', 'a b', 'evil.com/path', 'a@b.com', 'javascript:alert(1)', 'x"onmouseover="y', '<b>']) assert.equal(portUrl(p(80, 80), bad), null, bad);
});

test('ports: the script is loaded by the page before app.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(html.indexOf('/ports.js') > 0 && html.indexOf('/ports.js') < html.indexOf('/app.js'));
});

test('socketScope: who can reach a listening address', () => {
  const { socketScope } = require('../public/ports.js');
  const sc = (a) => { const r = socketScope(a); return `${r.scope} ${r.host} ${r.port}`; };
  assert.equal(sc('0.0.0.0:80'), 'public 0.0.0.0 80'); assert.equal(sc('[::]:443'), 'public :: 443'); assert.equal(sc('*:22'), 'public * 22');
  assert.equal(sc('127.0.0.1:3306'), 'local 127.0.0.1 3306'); assert.equal(sc('[::1]:631'), 'local ::1 631'); assert.equal(sc('127.0.0.53%lo:53'), 'local 127.0.0.53 53');
  assert.equal(sc('10.0.1.5:8080'), 'private 10.0.1.5 8080'); assert.equal(sc('172.20.0.1:9000'), 'private 172.20.0.1 9000'); assert.equal(sc('[fd00::1]:80'), 'private fd00::1 80');
  assert.equal(sc('203.0.113.9:8080'), 'public 203.0.113.9 8080'); assert.equal(sc('172.32.0.1:80'), 'public 172.32.0.1 80', '172.32 is outside the private range');
});

test('mergeSockets: IPv4 and IPv6 listeners of one program become one row; sensitive ports are flagged', () => {
  const { mergeSockets } = require('../public/ports.js');
  const rows = mergeSockets([
    { proto: 'tcp', local: '0.0.0.0:80', process: 'nginx', pid: 1 }, { proto: 'tcp', local: '[::]:80', process: 'nginx', pid: 1 },
    { proto: 'tcp', local: '127.0.0.1:3306', process: 'mariadbd', pid: 2 }, { proto: 'tcp', local: '0.0.0.0:6379', process: 'redis-server', pid: 3 },
    { proto: 'udp', local: '127.0.0.53%lo:53', process: 'systemd-resolve', pid: 4 }, { proto: 'tcp', local: 'garbage', process: 'x' },
  ]);
  assert.deepEqual(rows.map((r) => `${r.proto}/${r.port} ${r.scope} ${r.addresses.join('+')}`), ['tcp/80 public 0.0.0.0+::', 'tcp/3306 local 127.0.0.1', 'tcp/6379 public 0.0.0.0', 'udp/53 local 127.0.0.53']);
  assert.equal(rows[0].service, 'HTTP'); assert.equal(rows[3].service, 'DNS');
  assert.deepEqual(rows.map((r) => r.sensitive), [false, true, true, false], 'a database on the open internet is the thing to notice');
});

test('exposure: which public listeners the firewall lets through', () => {
  const { exposure, firewallAllows } = require('../public/ports.js');
  const ss = [
    { proto: 'tcp', state: 'LISTEN', local: '0.0.0.0:22', process: 'sshd' }, { proto: 'tcp', state: 'LISTEN', local: '[::]:22', process: 'sshd' },
    { proto: 'tcp', state: 'LISTEN', local: '0.0.0.0:443', process: 'nginx' }, { proto: 'tcp', state: 'LISTEN', local: '0.0.0.0:3306', process: 'mysqld' },
    { proto: 'tcp', state: 'LISTEN', local: '0.0.0.0:8080', process: 'node' }, { proto: 'tcp', state: 'LISTEN', local: '127.0.0.1:5432', process: 'postgres' },
    { proto: 'udp', state: 'UNCONN', local: '0.0.0.0:123', process: 'chronyd' },
  ];
  const fw = { running: true, services: ['ssh', 'https'], ports: ['8000-8100/tcp'] };
  const by = Object.fromEntries(exposure(ss, fw).map((x) => [x.port, x]));
  assert.deepEqual(Object.keys(by).sort((a, b) => a - b), ['22', '123', '443', '3306', '8080'], 'loopback listeners are not exposed; IPv4+IPv6 merge');
  assert.equal(by[22].reach, 'open'); assert.equal(by[443].reach, 'open'); assert.equal(by[8080].reach, 'open', 'inside an opened range');
  assert.equal(by[3306].reach, 'blocked'); assert.equal(by[123].reach, 'blocked');
  assert.equal(exposure(ss, { running: false })[0].reach, 'unfiltered');
  assert.equal(exposure(ss, null).length, 5);
  assert.equal(exposure(ss, { running: true, services: ['ssh', 'mysql'], ports: [] }).find((x) => x.port === 3306).reach, 'open');
  assert.equal(firewallAllows({ running: true, services: [], ports: ['53/udp'] }, 53, 'tcp'), false);
  assert.equal(firewallAllows({ running: true, services: ['dns'], ports: [] }, 53, 'udp6'), true);
  // risky and reachable first
  assert.equal(exposure(ss, { running: true, services: ['ssh', 'https', 'mysql'], ports: [] })[0].port, 3306);
});
