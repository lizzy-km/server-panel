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

if (typeof module !== 'undefined') module.exports = { parsePublishedPorts, portUrl };
