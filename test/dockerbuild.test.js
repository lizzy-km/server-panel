'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ops = require('../server/lib/ops');
const { tmp } = require('./helpers');

test('docker run: builds a safe argument list, one argument per value', () => {
  const a = ops.dockerRunArgs({ image: 'nginx:alpine', name: 'web', ports: '8080:80\n127.0.0.1:5432:5432/tcp', env: 'A=1\nB=x y; rm -rf /', volumes: '/srv/d:/d:ro\nvol:/v', restart: 'always', command: 'nginx -g daemon' });
  assert.deepEqual(a.slice(0, 5), ['run', '-d', '--name', 'web', '--restart']);
  assert.ok(a.includes('B=x y; rm -rf /'), 'values stay single arguments, never shell text');
  assert.deepEqual(a.slice(-4), ['nginx:alpine', 'nginx', '-g', 'daemon']);
  assert.equal(ops.dockerRunArgs({ image: 'alpine', start: false })[0], 'create');
});

test('docker run: rejects option injection and malformed input', () => {
  const bad = [
    { image: '--privileged' }, { image: 'a b' }, { image: 'x;id' }, { image: '' },
    { image: 'a', name: '--rm' }, { image: 'a', restart: 'sometimes' },
    { image: 'a', ports: '80;id' }, { image: 'a', ports: '99999999:80' },
    { image: 'a', env: '1BAD=x' }, { image: 'a', env: 'A' }, { image: 'a', volumes: '/host:relative' }, { image: 'a', volumes: '/a:/b:/c:ro' },
  ];
  for (const spec of bad) assert.throws(() => ops.dockerRunArgs(spec), (e) => e.status === 400, JSON.stringify(spec));
});

test('docker image scripts: valid bash, quoted, validated', () => {
  const dir = tmp('dimg-');
  const check = (name, script) => { const f = path.join(dir, name); fs.writeFileSync(f, script); assert.equal(spawnSync('bash', ['-n', f]).status, 0, name); return script; };
  const pull = check('pull.sh', ops.dockerImageScript({ useSudo: true }, { action: 'pull', image: 'nginx:alpine' }));
  assert.match(pull, /sudo -n docker pull 'nginx:alpine'/);
  const df = 'FROM alpine\nRUN echo "$HOME" \'x\'\n';
  const build = check('build.sh', ops.dockerImageScript({ useSudo: false }, { action: 'build', source: 'dockerfile', tag: 'app:1', dockerfile: df }));
  assert.ok(build.includes(Buffer.from(df).toString('base64')), 'Dockerfile travels base64-encoded, never inline');
  assert.ok(!build.includes('$HOME'));
  check('git.sh', ops.dockerImageScript({ useSudo: true }, { action: 'build', source: 'git', tag: 'app:1', gitUrl: 'https://github.com/o/r.git#main' }));
  for (const spec of [
    { action: 'pull', image: 'x; id' }, { action: 'build', source: 'dockerfile', tag: 'a', dockerfile: 'RUN id' },
    { action: 'build', source: 'git', tag: 'a', gitUrl: 'http://x/y' }, { action: 'build', source: 'git', tag: 'a', gitUrl: 'https://x/y$(id)' },
    { action: 'build', source: 'dockerfile', tag: '-x', dockerfile: 'FROM a' },
  ]) assert.throws(() => ops.dockerImageScript({ useSudo: true }, spec), (e) => e.status === 400, JSON.stringify(spec));
});

test('docker run / rmi go through the host as plain arguments', async () => {
  const calls = [];
  const host = { runPriv: async (cmd, args) => { calls.push([cmd, args]); return { ok: true, stdout: 'abcdef0123456789\n', stderr: '' }; } };
  const r = await ops.dockerRun(host, { image: 'alpine', name: 'a1' });
  assert.equal(r.id, 'abcdef012345');
  await ops.dockerRemoveImage(host, 'alpine:3.20');
  assert.deepEqual(calls[1], ['docker', ['rmi', 'alpine:3.20']]);
  await assert.rejects(ops.dockerRemoveImage(host, '--force'), (e) => e.status === 400);
});

test('docker volumes / networks: names and subnets are validated, built-ins are protected', async () => {
  const calls = [];
  const host = { runPriv: async (cmd, args) => { calls.push(args); return { ok: true, stdout: '', stderr: '' }; } };
  for (const spec of [{ action: 'create', name: '--driver=x' }, { action: 'rm', name: 'a b' }, { action: 'nope', name: 'a' }]) {
    await assert.rejects(ops.dockerVolumeAction(host, spec), (e) => e.status === 400, JSON.stringify(spec));
  }
  for (const spec of [{ action: 'create', name: 'n', subnet: '10.0.0.0/8;id' }, { action: 'create', name: 'n', subnet: '300.1.1.0/24' }, { action: 'create', name: 'n', subnet: '10.0.0.0/31' }, { action: 'rm', name: 'bridge' }, { action: 'rm', name: 'host' }, { action: 'create', name: '-x' }]) {
    await assert.rejects(ops.dockerNetworkAction(host, spec), (e) => e.status === 400, JSON.stringify(spec));
  }
  assert.equal(calls.length, 0, 'nothing reached docker');
  await ops.dockerNetworkAction(host, { action: 'create', name: 'backend', subnet: '172.28.0.0/16', internal: true });
  assert.deepEqual(calls[0], ['network', 'create', '--driver', 'bridge', '--subnet', '172.28.0.0/16', '--internal', 'backend']);
  await assert.rejects(ops.dockerInspect(host, 'container', 'x'), (e) => e.status === 400);
  await assert.rejects(ops.dockerInspect(host, 'volume', '--format'), (e) => e.status === 400);
});

test('docker exec: input is validated and the working directory marker is stripped from the output', async () => {
  const calls = [];
  const host = { runPriv: async (cmd, args) => { calls.push(args); return { ok: true, code: 3, stdout: 'hello\n\n@@CWD:/app\n', stderr: '' }; } };
  const r = await ops.dockerExec(host, { id: 'web', command: 'echo hello; exit 3', user: 'www-data:www', workdir: '/srv', shell: 'bash' });
  assert.equal(r.output, 'hello\n');
  assert.equal(r.cwd, '/app');
  assert.equal(r.code, 3);
  const a = calls[0];
  assert.deepEqual(a.slice(0, 7), ['exec', '-u', 'www-data:www', '-w', '/srv', 'web', 'bash']);
  assert.equal(a[a.length - 1], 'echo hello; exit 3', 'the command is its own argument, never spliced into the wrapper');
  for (const bad of [
    { id: '--privileged', command: 'ls' }, { id: 'a b', command: 'ls' }, { id: 'web', command: '' }, { id: 'web', command: 'x'.repeat(10001) },
    { id: 'web', command: 'ls', shell: 'zsh' }, { id: 'web', command: 'ls', user: '-u root' }, { id: 'web', command: 'ls', user: 'a;id' },
    { id: 'web', command: 'ls', workdir: 'relative' }, { id: 'web', command: 'ls', workdir: '/a\nb' },
  ]) await assert.rejects(ops.dockerExec(host, bad), (e) => e.status === 400, JSON.stringify(bad));
  assert.equal(calls.length, 1, 'rejected input never reached docker');
  const failing = { runPriv: async () => ({ ok: false, code: 1, stdout: '', stderr: 'Error response from daemon: container is not running' }) };
  await assert.rejects(ops.dockerExec(failing, { id: 'web', command: 'ls' }), (e) => e.status === 400 && /not running/.test(e.message));
});

test('docker stats: one parsed sample, processes only when asked', async () => {
  const calls = [];
  const host = { runPriv: async (cmd, args) => { calls.push(args[0]); return args[0] === 'stats'
    ? { ok: true, stdout: '{"Name":"web","CPUPerc":"1.50%","MemUsage":"10MiB / 1GiB","MemPerc":"0.98%","NetIO":"1kB / 2kB","BlockIO":"0B / 0B","PIDs":"4"}\n', stderr: '' }
    : { ok: true, stdout: 'UID PID CMD\nroot 1 sleep\n', stderr: '' }; } };
  const a = await ops.dockerStats(host, 'web');
  assert.deepEqual([a.cpu, a.memPercent, a.pids, a.top], [1.5, 0.98, 4, '']);
  const b = await ops.dockerStats(host, 'web', { withTop: true });
  assert.match(b.top, /sleep/);
  await assert.rejects(ops.dockerStats(host, '--all'), (e) => e.status === 400);
});

test('docker exec: output without the folder marker (command used exec) is still returned', async () => {
  const host = { runPriv: async () => ({ ok: true, code: 0, stdout: 'replaced\n', stderr: '' }) };
  const r = await ops.dockerExec(host, { id: 'web', command: 'exec echo replaced', workdir: '/srv' });
  assert.deepEqual([r.output, r.cwd, r.code], ['replaced\n', '/srv', 0]);
});

test('docker cleanup: prune arguments are built from validated options only', async () => {
  const A = ops.dockerPruneArgs;
  assert.deepEqual(A({ target: 'images' }), ['image', 'prune', '-f']);
  assert.deepEqual(A({ target: 'images', all: true, olderThanHours: 48 }), ['image', 'prune', '-f', '-a', '--filter', 'until=48h']);
  assert.deepEqual(A({ target: 'containers', all: true }), ['container', 'prune', '-f'], 'containers have no -a');
  assert.deepEqual(A({ target: 'builder', all: true }), ['builder', 'prune', '-f', '-a']);
  assert.deepEqual(A({ target: 'system', all: true }), ['system', 'prune', '-f', '-a']);
  for (const bad of [{ target: 'volumes' }, { target: '--all' }, {}, { target: 'images', volumes: true }, { target: 'system', volumes: false }, { target: 'system', olderThanHours: 'x;id' }, { target: 'system', olderThanHours: 0 }, { target: 'system', olderThanHours: 1.5 }, { target: 'system', olderThanHours: 999999 }]) {
    assert.throws(() => A(bad), (e) => e.status === 400, JSON.stringify(bad));
  }
  const host = { runPriv: async () => ({ ok: true, stdout: 'Deleted Images:\nx\n\nTotal reclaimed space: 1.5GB\n', stderr: '' }) };
  assert.equal((await ops.dockerPrune(host, { target: 'images' })).reclaimed, '1.5GB');
  const df = { runPriv: async () => ({ ok: true, stdout: '{"Type":"Images","TotalCount":"3","Active":"1","Size":"1.2GB","Reclaimable":"900MB (75%)"}\n', stderr: '' }) };
  assert.deepEqual((await ops.dockerDiskUsage(df)).usage[0], { type: 'Images', total: 3, active: 1, size: '1.2GB', reclaimable: '900MB (75%)' });
});

test('docker volume prune: named volumes need -a on Docker 23+, with a fallback for older Docker', async () => {
  const calls = [];
  const modern = { runPriv: async (c, args) => { calls.push(args); return { ok: true, stdout: 'Total reclaimed space: 10MB', stderr: '' }; } };
  await ops.dockerVolumeAction(modern, { action: 'prune' });
  await ops.dockerVolumeAction(modern, { action: 'prune', all: true });
  assert.deepEqual(calls, [['volume', 'prune', '-f'], ['volume', 'prune', '-f', '-a']]);
  const old = []; 
  const legacy = { runPriv: async (c, args) => { old.push(args); return args.includes('-a') ? { ok: false, stdout: '', stderr: 'unknown shorthand flag: \'a\' in -a' } : { ok: true, stdout: '', stderr: '' }; } };
  await ops.dockerVolumeAction(legacy, { action: 'prune', all: true });
  assert.deepEqual(old, [['volume', 'prune', '-f', '-a'], ['volume', 'prune', '-f']]);
});

test('docker limits: sizes, cpus and restart policy are parsed strictly', () => {
  const M = ops.parseMemory;
  assert.equal(M('512m'), 512 * 1024 ** 2); assert.equal(M('2G'), 2 * 1024 ** 3); assert.equal(M('1.5g'), 1.5 * 1024 ** 3); assert.equal(M('8388608'), 8388608);
  assert.equal(M(''), 0); assert.equal(M('0'), 0); assert.equal(M('unlimited'), 0);
  for (const bad of ['5m', 'abc', '-1g', '1 g', '1g;id', '--x', '99999999999g']) assert.throws(() => M(bad), (e) => e.status === 400, bad);
  const U = ops.dockerUpdateArgs;
  assert.deepEqual(U({ memory: '512m', memoryReservation: '256m', swap: 'none', cpus: '0.5', pidsLimit: '100', restart: 'on-failure', maxRetries: '5' }),
    ['--memory', String(512 * 1024 ** 2), '--memory-reservation', String(256 * 1024 ** 2), '--memory-swap', String(512 * 1024 ** 2), '--cpus', '0.5', '--pids-limit', '100', '--restart', 'on-failure:5']);
  assert.deepEqual(U({ memory: '', cpus: '', pidsLimit: '', restart: 'always', maxRetries: '3' }), ['--pids-limit', '-1', '--restart', 'always'], 'empty = nothing to set; retries only apply to on-failure');
  const none = { memory: 0, memoryReservation: 0, cpus: 0, pidsLimit: 0 };
  assert.deepEqual(U({ memory: '', cpus: '', pidsLimit: '', restart: 'no' }, none), ['--restart', 'no'], 'nothing is set, so there is nothing to clear');
  assert.throws(() => U({ memory: '' }, { ...none, memory: 1 << 28 }), (e) => e.status === 400 && /cannot remove the memory limit/.test(e.message));
  assert.throws(() => U({ memoryReservation: '' }, { ...none, memoryReservation: 1 << 27 }), (e) => /soft memory/.test(e.message));
  assert.throws(() => U({ cpus: '0' }, { ...none, cpus: 1.5 }), (e) => /CPU limit/.test(e.message));
  assert.deepEqual(U({ pidsLimit: '' }, { ...none, pidsLimit: 50 }), ['--pids-limit', '-1'], 'the process limit can be removed');
  assert.deepEqual(U({ swap: 'none' }, { ...none, memory: 1 << 28 }), ['--memory-swap', String(1 << 28)], 'swap uses the memory limit already set');
  assert.throws(() => U({ memory: '1g', memoryReservation: '3g' }, none), (e) => /soft/.test(e.message));
  assert.throws(() => U({ memoryReservation: '3g' }, { ...none, memory: 1 << 30 }), (e) => /soft/.test(e.message), 'checked against the limit already set');

  assert.deepEqual(U({ restart: 'no' }), ['--restart', 'no']);
  assert.deepEqual(U({ swap: 'unlimited', memory: '1g' }).slice(-2), ['--memory-swap', '-1']);
  for (const bad of [{}, { restart: 'sometimes' }, { restart: '--x' }, { memory: '1g', memoryReservation: '2g' }, { swap: 'none' }, { swap: 'weird' }, { cpus: '-1' }, { cpus: '1e3' }, { cpus: 'x' }, { pidsLimit: 'x' }, { pidsLimit: '1.5' }, { restart: 'on-failure', maxRetries: '0.5' }, { restart: 'on-failure', maxRetries: '5000' }]) {
    assert.throws(() => U(bad), (e) => e.status === 400, JSON.stringify(bad));
  }
});

test('docker limits: create adds memory/cpus; update and inspect go through the host as plain arguments', async () => {
  const a = ops.dockerRunArgs({ image: 'nginx', memory: '256m', cpus: '1.5' });
  assert.deepEqual(a.slice(a.indexOf('--memory'), a.indexOf('--memory') + 4), ['--memory', String(256 * 1024 ** 2), '--cpus', '1.5']);
  assert.ok(!ops.dockerRunArgs({ image: 'nginx' }).includes('--memory'));
  assert.throws(() => ops.dockerRunArgs({ image: 'nginx', memory: 'lots' }), (e) => e.status === 400);
  const calls = [];
  const insp = JSON.stringify({ Name: '/web', State: { Status: 'running' }, HostConfig: { Memory: 536870912, MemoryReservation: 0, MemorySwap: 1073741824, NanoCpus: 500000000, PidsLimit: -1, RestartPolicy: { Name: 'on-failure', MaximumRetryCount: 3 } }, Config: { Labels: { 'com.docker.compose.project': 'shop' } } });
  const host = { runPriv: async (c, args) => { calls.push(args); return { ok: true, stdout: args[0] === 'inspect' ? insp : '', stderr: '' }; } };
  const r = await ops.dockerUpdate(host, 'web', { memory: '512m', restart: 'unless-stopped' });
  assert.deepEqual(calls.find((a) => a[0] === 'update'), ['update', '--memory', String(512 * 1024 ** 2), '--restart', 'unless-stopped', 'web']);
  assert.deepEqual(r.limits, { name: 'web', state: 'running', memory: 536870912, memoryReservation: 0, memorySwap: 1073741824, cpus: 0.5, pidsLimit: 0, restart: { name: 'on-failure', maxRetries: 3 }, project: 'shop' });
  await assert.rejects(ops.dockerUpdate(host, '--all', { restart: 'no' }), (e) => e.status === 400);
  const swapErr = { runPriv: async (c, args) => (args[0] === 'inspect' ? { ok: true, stdout: insp, stderr: '' } : { ok: false, stdout: '', stderr: 'Error response from daemon: Memory limit should be smaller than already set memoryswap limit, update the memoryswap at the same time' }) };
  await assert.rejects(ops.dockerUpdate(swapErr, 'web', { memory: '600m' }), (e) => /No swap/.test(e.message));
});

test('port test: curl results are turned into plain verdicts', () => {
  const C = ops.classifyProbe;
  assert.deepEqual([C(['http 0 200']).level, C(['http 0 200']).status], ['ok', 200]);
  assert.equal(C(['http 0 404']).level, 'ok', 'any HTTP answer means the app is up');
  assert.equal(C(['http 7 000']).code, 'refused');
  assert.equal(C(['http 28 000']).code, 'timeout');
  assert.equal(C(['http 52 000']).code, 'noreply');
  assert.equal(C(['http 56 000']).code, 'noreply');
  assert.equal(C(['http 52 000', 'https 0 200']).code, 'ok', 'plain HTTP fails but the port speaks https');
  assert.match(C(['http 35 000', 'https 0 301']).message, /https/);
  assert.equal(C(['http 52 000', 'https 35 000']).code, 'noreply', 'a failed https retry does not turn "app sends no answer" into a TLS problem');
  assert.equal(C(['http 52 000', 'https 60 000']).code, 'tls');
  assert.equal(C(['http 35 000']).code, 'tls');
  assert.equal(C(['tcp 0 000']).code, 'open');
  assert.equal(C(['tcp 7 000']).code, 'refused');
  assert.equal(C([]).code, 'noresult');
  assert.equal(C(['http 6 000']).code, 'error');
});

test('port test: container state and port mapping are checked before any request is made', async () => {
  const mk = (state, bindings) => JSON.stringify({ State: state, HostConfig: { PortBindings: bindings } });
  const ran = [];
  const host = (inspectOut, curlOut = 'http 0 200\n') => ({
    runPriv: async (c, args) => (args[0] === 'inspect' ? { ok: true, stdout: inspectOut, stderr: '' } : { ok: true, stdout: 'boom: crashed\n', stderr: '' }),
    run: async (c, args, o) => { ran.push(o.stdin); return { ok: true, stdout: curlOut, stderr: '' }; },
  });
  const up = { Running: true, Status: 'running', StartedAt: '2026-01-01T00:00:00Z' };
  const b = { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }] };
  let r = await ops.dockerProbe(host(mk(up, b)), 'web', 8080);
  assert.equal(r.verdict.code, 'ok'); assert.match(r.advice, /allow inbound TCP port 8080/); assert.equal(r.logs, '');
  assert.match(ran[0], /P=8080/);
  ran.length = 0;
  r = await ops.dockerProbe(host(mk({ Running: false, Status: 'exited', ExitCode: 1 }, b)), 'web', 8080);
  assert.equal(r.verdict.code, 'notrunning'); assert.match(r.checks[0].detail, /exit code 1/); assert.match(r.logs, /crashed/);
  r = await ops.dockerProbe(host(mk({ Running: true, Restarting: true, Status: 'restarting' }, b)), 'web', 8080);
  assert.match(r.verdict.message, /keeps restarting/);
  r = await ops.dockerProbe(host(mk(up, b)), 'web', 9999);
  assert.equal(r.verdict.code, 'notpublished'); assert.match(r.checks[1].detail, /8080 → 80\/tcp/);
  r = await ops.dockerProbe(host(mk(up, {})), 'web', 8080);
  assert.match(r.checks[1].detail, /no ports/);
  assert.equal(ran.length, 0, 'no request is made when the container is down or the port is not published');
  r = await ops.dockerProbe(host(mk(up, b), 'http 52 000\n'), 'web', 8080);
  assert.equal(r.verdict.code, 'noreply'); assert.ok(r.logs);
  r = await ops.dockerProbe(host(mk(up, { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }] })), 'web', 8080);
  assert.match(r.advice, /0\.0\.0\.0/);
  for (const [id, port] of [['--all', 80], ['a b', 80], ['web', 0], ['web', 70000], ['web', 'x;id'], ['web', 1.5]]) await assert.rejects(ops.dockerProbe(host(mk(up, b)), id, port), (e) => e.status === 400, `${id} ${port}`);
  await assert.rejects(ops.dockerProbe({ runPriv: async () => ({ ok: false, stdout: '', stderr: 'no such' }) }, 'web', 80), (e) => e.status === 404);
});

test('port test: points at the image\'s declared port when the mapping targets another one', async () => {
  const IMG = 'sha256:' + 'a'.repeat(64);
  const mkInsp = (cport) => JSON.stringify({ Image: IMG, State: { Running: true, Status: 'running' }, Config: { ExposedPorts: { '8080/tcp': {}, [`${cport}/tcp`]: {} } }, HostConfig: { PortBindings: { [`${cport}/tcp`]: [{ HostIp: '0.0.0.0', HostPort: '18092' }] } } });
  const mk = (insp) => ({ runPriv: async (c, a) => ({ ok: true, stdout: a[0] === 'inspect' ? insp : a[0] === 'image' ? '{"8080/tcp":{}}' : '', stderr: '' }), run: async () => ({ ok: true, stdout: 'http 52 000\nhttps 35 000\n', stderr: '' }) });
  const r = await ops.dockerProbe(mk(mkInsp(9999)), 'web', 18092);
  assert.equal(r.verdict.code, 'noreply');
  assert.match(r.advice, /declares port 8080 but this container maps 18092 to 9999\. Try 18092:8080/);
  assert.equal((await ops.dockerProbe(mk(mkInsp(8080)), 'web', 18092)).advice, '', 'no wrong-port advice when the mapping already matches the declared port');
  const calls = [];
  const bad = { runPriv: async (c, a) => { calls.push(a[0]); return { ok: true, stdout: a[0] === 'inspect' ? JSON.stringify({ Image: '--privileged', State: { Running: true }, HostConfig: { PortBindings: { '80/tcp': [{ HostPort: '80' }] } } }) : '', stderr: '' }; }, run: async () => ({ ok: true, stdout: 'http 52 000\n', stderr: '' }) };
  await ops.dockerProbe(bad, 'web', 80);
  assert.ok(!calls.includes('image'), 'an image reference that is not a sha256 id is never passed to docker');
});

test('port test: reads what the app listens on inside the container from /proc/<pid>/net/tcp', () => {
  const real = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 25899 1 00000000bb2cb311 100 0 0 10 0
   1: 00000000:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 25898 1 0000000014cc4cc6 100 0 0 10 0
   2: 0242AC11:C350 0242AC11:0050 01 00000000:00000000 00:00000000 00000000  1000        0 25000 1 0000000000000000 20 4 30 10 -1
   3: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 25897 1 0000000000000000 100 0 0 10 0`;
  assert.deepEqual(ops.parseProcNetTcp(real), [{ port: 3000, loopback: false }, { port: 8080, loopback: false }], '8080 is also open on all interfaces, which wins over loopback; established sockets are ignored');
  assert.deepEqual(ops.parseProcNetTcp(real.split('\n').filter((l) => !/ 3: /.test(l)).join('\n')), [{ port: 3000, loopback: false }, { port: 8080, loopback: true }]);
  const v6 = `  sl  local_address                         remote_address                        st
   0: 00000000000000000000000001000000:0050 00000000000000000000000000000000:0000 0A 00000000:00000000
   1: 00000000000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000
   2: 0000000000000000FFFF00000100007F:0CEA 00000000000000000000000000000000:0000 0A 00000000:00000000`;
  assert.deepEqual(ops.parseProcNetTcp(v6), [{ port: 80, loopback: true }, { port: 3306, loopback: true }, { port: 8080, loopback: false }]);
  assert.deepEqual(ops.parseProcNetTcp(''), []);
  assert.deepEqual(ops.parseProcNetTcp('garbage\n;rm -rf /'), []);
});

test('port test: explains loopback-only, wrong port, not-HTTP and nothing-listening', () => {
  const A = ops.listenAdvice;
  assert.equal(A([], 18080, 80).kind, 'none');
  let r = A([{ port: 8080, loopback: true }], 18080, 8080);
  assert.equal(r.kind, 'loopback'); assert.match(r.text, /0\.0\.0\.0/);
  r = A([{ port: 8080, loopback: false }], 18080, 9999);
  assert.equal(r.kind, 'otherport'); assert.match(r.text, /Run it again with 18080:8080/);
  r = A([{ port: 5432, loopback: false }], 15432, 5432);
  assert.equal(r.kind, 'nothttp'); assert.match(r.text, /database/);
  assert.equal(A([{ port: 8080, loopback: true }], 18080, 9999).kind, 'loopback', 'only loopback sockets exist');
});

test('port test: uses the inside view for the verdict (not-HTTP is a warning, not an error)', async () => {
  const mk = (tcp) => ({
    runPriv: async (c, a) => (a[0] === 'inspect' ? { ok: true, stdout: JSON.stringify({ State: { Running: true, Status: 'running', Pid: 4242 }, HostConfig: { PortBindings: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: '15432' }] } } }), stderr: '' }
      : c === 'cat' ? (a[0] === '/proc/4242/net/tcp' ? { ok: false, stdout: tcp, stderr: 'cat: /proc/4242/net/tcp6: No such file' } : { ok: false, stdout: '', stderr: '' })
      : { ok: true, stdout: '', stderr: '' }),
    run: async () => ({ ok: true, stdout: 'http 52 000\nhttps 35 000\n', stderr: '' }),
  });
  const listen = (hexPort, addr = '00000000') => `  sl  local_address rem_address   st\n   0: ${addr}:${hexPort} 00000000:0000 0A 00000000:00000000\n`;
  let r = await ops.dockerProbe(mk(listen('1538')), 'db', 15432); // 0x1538 = 5432
  assert.deepEqual([r.verdict.level, r.verdict.code], ['warn', 'nothttp']);
  assert.match(r.advice, /not a web service|probably not a web service/);
  assert.match(r.checks.at(-1).detail, /5432 \(all interfaces\)/);
  r = await ops.dockerProbe(mk(listen('1F90')), 'db', 15432); // app on 8080, mapping targets 5432
  assert.equal(r.verdict.code, 'noreply'); assert.match(r.advice, /listens on port 8080 inside the container, not 5432\. Run it again with 15432:8080/);
  r = await ops.dockerProbe(mk(listen('1538', '0100007F')), 'db', 15432);
  assert.match(r.advice, /127\.0\.0\.1:5432 inside the container/);
  r = await ops.dockerProbe(mk(''), 'db', 15432);
  assert.equal(r.checks.some((c) => /listens on inside/.test(c.label)), false, 'no inside view when the socket table cannot be read: falls back to the generic advice');
  for (const bad of [{ Pid: '4242; id' }, { Pid: -1 }, { Pid: 0 }]) {
    const calls = [];
    const h = { runPriv: async (c, a) => { calls.push(c); return a[0] === 'inspect' ? { ok: true, stdout: JSON.stringify({ State: { Running: true, Pid: bad.Pid }, HostConfig: { PortBindings: { '80/tcp': [{ HostPort: '80' }] } } }), stderr: '' } : { ok: true, stdout: '', stderr: '' }; }, run: async () => ({ ok: true, stdout: 'http 52 000\n', stderr: '' }) };
    await ops.dockerProbe(h, 'web', 80);
    assert.ok(!calls.includes('cat'), `a pid like ${JSON.stringify(bad.Pid)} is never put into a path`);
  }
});
