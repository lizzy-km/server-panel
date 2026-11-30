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
