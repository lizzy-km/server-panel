'use strict';
/* Published Docker ports -> URLs. Pure functions (no DOM) so they can be unit-tested.
   Input is the Ports text of `docker ps` / `docker compose ps`, e.g.
     "0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 127.0.0.1:5432->5432/tcp, 9000/tcp" */

const PORT_ENTRY = /^(\[[0-9a-fA-F:.]*\]|[0-9.]+|::):(\d{1,5})(?:-(\d{1,5}))?->(\d{1,5})(?:-\d{1,5})?\/(tcp|udp)$/;

/** -> [{hostPort, hostPortEnd, containerPort, proto, bind, local}] for the published TCP ports (IPv4/IPv6 duplicates merged),
    plus `unpublished` entries as plain text. */
function parsePublishedPorts(text) {
  const published = []; const other = []; const seen = new Set();
  for (const raw of String(text || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = PORT_ENTRY.exec(raw);
    if (!m) { other.push(raw); continue; }
    const [, bind, hp, hpEnd, cp, proto] = m;
    if (proto !== 'tcp') continue;
    const key = `${hp}:${cp}`;
    const local = /^(127\.|\[::1\]$)/.test(bind);
    if (seen.has(key)) { const prev = published.find((p) => `${p.hostPort}:${p.containerPort}` === key); if (prev && prev.local && !local) prev.local = false; continue; }
    seen.add(key);
    published.push({ hostPort: Number(hp), hostPortEnd: hpEnd ? Number(hpEnd) : null, containerPort: Number(cp), proto, bind, local });
  }
  return { published, other };
}

/** http(s) URL for a published port on `host`; null if the host does not look like a plain host name / address. */
function portUrl(p, host) {
  const h = String(host || '').trim();
  if (!/^[A-Za-z0-9._-]+$|^\[[0-9a-fA-F:.]+\]$|^[0-9a-fA-F:.]+:[0-9a-fA-F:.]*$/.test(h)) return null;
  const hostPart = h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
  const secure = p.containerPort === 443 || p.hostPort === 443 || p.hostPort === 8443 || p.containerPort === 8443;
  return `${secure ? 'https' : 'http'}://${hostPart}:${p.hostPort}/`;
}


// ---- listening sockets (`ss -tulnp`): who can reach them?
const WELL_KNOWN = { 21: 'FTP', 22: 'SSH', 25: 'SMTP', 53: 'DNS', 80: 'HTTP', 110: 'POP3', 123: 'NTP', 143: 'IMAP', 443: 'HTTPS', 465: 'SMTPS', 587: 'SMTP (submission)', 993: 'IMAPS', 1433: 'SQL Server', 2375: 'Docker API (unencrypted)', 2376: 'Docker API (TLS)', 3000: 'App (3000)', 3306: 'MySQL / MariaDB', 3389: 'Remote Desktop', 5432: 'PostgreSQL', 5900: 'VNC', 6379: 'Redis', 8080: 'HTTP (alternative)', 8443: 'HTTPS (alternative)', 9000: 'App (9000)', 9200: 'Elasticsearch', 11211: 'Memcached', 27017: 'MongoDB' };
/** Ports that should almost never answer to the whole internet. */
const SENSITIVE_PORTS = new Set([1433, 2375, 3306, 3389, 5432, 5900, 6379, 9200, 11211, 27017]);
/** "0.0.0.0:80", "[::]:443", "*:22", "127.0.0.53%lo:53" -> { host, port, scope: 'public' | 'private' | 'local' }. */
function socketScope(local) {
  const t = String(local || '');
  const i = t.lastIndexOf(':');
  if (i < 0) return { host: t, port: NaN, scope: 'local' };
  const port = Number(t.slice(i + 1));
  const host = t.slice(0, i).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  let scope = 'public';
  if (/^127\./.test(host) || host === '::1' || host === 'localhost') scope = 'local';
  else if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || /^f[cd][0-9a-f]{2}:/i.test(host) || /^fe80:/i.test(host)) scope = 'private';
  return { host: host || '*', port, scope };
}
/** One row per (protocol, port, program): the IPv4 and IPv6 listeners of the same program are merged. */
function mergeSockets(list) {
  const map = new Map();
  for (const x of list) {
    const sc = socketScope(x.local);
    if (!Number.isInteger(sc.port)) continue;
    const proto = String(x.proto).replace(/\d+$/, '');
    const key = `${proto}/${sc.port}/${x.process || ''}/${sc.scope}`;
    const hit = map.get(key);
    if (hit) { if (!hit.addresses.includes(sc.host)) hit.addresses.push(sc.host); continue; }
    map.set(key, { proto, port: sc.port, scope: sc.scope, addresses: [sc.host], process: x.process || '', pid: x.pid, service: WELL_KNOWN[sc.port] || '', sensitive: SENSITIVE_PORTS.has(sc.port) });
  }
  return [...map.values()];
}

// ---- firewalld services -> ports, and which listening sockets can the outside world actually reach?
const FW_SERVICES = { ssh: [[22, 'tcp']], http: [[80, 'tcp']], https: [[443, 'tcp']], ftp: [[21, 'tcp']], smtp: [[25, 'tcp']], 'smtp-submission': [[587, 'tcp']], smtps: [[465, 'tcp']], imap: [[143, 'tcp']], imaps: [[993, 'tcp']], pop3: [[110, 'tcp']], dns: [[53, 'tcp'], [53, 'udp']], ntp: [[123, 'udp']], mysql: [[3306, 'tcp']], postgresql: [[5432, 'tcp']], redis: [[6379, 'tcp']], mongodb: [[27017, 'tcp']], cockpit: [[9090, 'tcp']], 'dhcpv6-client': [[546, 'udp']] };
/** fw = { running, services: ['ssh','http'], ports: ['8080/tcp'] } -> does firewalld let this port in? Unknown service names are ignored (they may open ports we cannot tell). */
function firewallAllows(fw, port, proto) {
  if (!fw || !fw.running) return true;
  const p = String(proto || 'tcp').replace(/\d+$/, '');
  if ((fw.ports || []).some((x) => { const m = /^(\d+)(?:-(\d+))?\/(tcp|udp)$/.exec(x); return m && m[3] === p && port >= Number(m[1]) && port <= Number(m[2] || m[1]); })) return true;
  return (fw.services || []).some((n) => (FW_SERVICES[n] || []).some(([sp, pr]) => sp === port && pr === p));
}
/** The sockets that listen on a public address, each marked 'open' (reachable), 'blocked' (the firewall stops it) or 'unfiltered' (no firewall running); riskiest first. */
function exposure(sockets, fw) {
  const rows = mergeSockets(sockets).filter((x) => x.scope === 'public').map((x) => ({ ...x, reach: !fw || !fw.running ? 'unfiltered' : firewallAllows(fw, x.port, x.proto) ? 'open' : 'blocked' }));
  const rank = (x) => (x.reach === 'blocked' ? 2 : 0) + (x.sensitive ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || a.port - b.port);
}

if (typeof module !== 'undefined') module.exports = { parsePublishedPorts, portUrl, socketScope, mergeSockets, WELL_KNOWN, SENSITIVE_PORTS, FW_SERVICES, firewallAllows, exposure };
