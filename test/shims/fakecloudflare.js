'use strict';
/** A small fake of the parts of the Cloudflare API the panel uses (zones, DNS records, Email Routing), for tests and UI checks. */
const http = require('http');

function startFakeCloudflare(TOKEN, state) {
  let server;
  return new Promise((res) => {
    server = http.createServer((req, rs) => {
      let body = ''; req.on('data', (c) => (body += c));
      req.on('end', () => {
        const cfState = state;
        const u = new URL(req.url, 'http://x'); const p = u.pathname; const multipart = /multipart/.test(req.headers['content-type'] || ''); const b = body && !multipart ? JSON.parse(body) : null;
        cfState.hits.push(`${req.method} ${p}`);
        const send = (code, result, extra = {}) => { rs.writeHead(code, { 'content-type': 'application/json' }); rs.end(JSON.stringify(code < 300 ? { success: true, result, ...extra } : { success: false, errors: extra.errors || [{ code: 1000, message: result }] })); };
        if (p.startsWith('/pages/assets/')) { // Pages upload steps use the short-lived upload token
          if (req.headers.authorization !== 'Bearer jwt-upload') return send(401, 'Invalid upload token');
          const up = cfState.uploads || (cfState.uploads = { have: new Set(), uploaded: [], upserted: [] });
          if (p.endsWith('/check-missing')) return send(200, b.hashes.filter((h) => !up.have.has(h)));
          if (p.endsWith('/upload')) { for (const f of b) { up.have.add(f.key); up.uploaded.push(f); } return send(200, { successful_key_count: b.length }); }
          if (p.endsWith('/upsert-hashes')) { up.upserted.push(...b.hashes); return send(200, {}); }
        }
        if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, 'Invalid token');
        if (p === '/user/tokens/verify') return cfState.accountToken ? send(403, null, { errors: [{ code: 10000, message: 'Authentication error' }] }) : send(200, { status: 'active' });
        if (p === '/zones') return send(200, cfState.zones || [{ id: 'z1', name: 'example.com', status: 'active', account: { id: 'acc1' }, name_servers: ['ann.ns.cloudflare.com', 'bob.ns.cloudflare.com'] }], { result_info: { total_pages: 1 } });
        if (p === '/zones/z1') return send(200, { id: 'z1', name: 'example.com', account: { id: 'acc1' } });
        if (p === '/zones/z1/dns_records' && req.method === 'GET') return send(200, cfState.records, { result_info: { total_pages: 1 } });
        if (p === '/zones/z1/dns_records' && req.method === 'POST') { const r = { id: 'r' + cfState.seq++, ...b }; cfState.records.push(r); return send(200, r); }
        const rm = p.match(/^\/zones\/z1\/dns_records\/(\w+)$/);
        if (rm) {
          const i = cfState.records.findIndex((r) => r.id === rm[1]); if (i < 0) return send(404, 'Record not found');
          if (req.method === 'DELETE') { cfState.records.splice(i, 1); return send(200, { id: rm[1] }); }
          cfState.records[i] = { id: rm[1], ...b }; return send(200, cfState.records[i]);
        }
        if (p === '/zones/z1/email/routing' && req.method === 'GET') return send(200, { enabled: cfState.enabled, status: cfState.enabled ? 'ready' : 'unconfigured', name: 'example.com' });
        if (p === '/zones/z1/email/routing/dns') { cfState.enabled = true; return send(200, {}); }
        if (p === '/zones/z1/email/routing/rules/catch_all') { if (req.method === 'PUT') cfState.catchAll = b; return send(200, cfState.catchAll || { matchers: [{ type: 'all' }], actions: [{ type: 'drop' }], enabled: false }); }
        if (p === '/zones/z1/email/routing/rules' && req.method === 'GET') return send(200, cfState.rules, { result_info: { total_pages: 1 } });
        if (p === '/zones/z1/email/routing/rules' && req.method === 'POST') { const r = { id: 'm' + cfState.seq++, ...b }; cfState.rules.push(r); return send(200, r); }
        const mr = p.match(/^\/zones\/z1\/email\/routing\/rules\/(\w+)$/);
        if (mr) { const i = cfState.rules.findIndex((r) => r.id === mr[1]); if (i < 0) return send(404, 'no rule'); if (req.method === 'DELETE') { cfState.rules.splice(i, 1); return send(200, {}); } cfState.rules[i] = { id: mr[1], ...b }; return send(200, cfState.rules[i]); }
        if (p === '/accounts/acc1/email/routing/addresses' && req.method === 'GET') return send(200, cfState.addresses, { result_info: { total_pages: 1 } });
        if (p === '/accounts/acc1/email/routing/addresses' && req.method === 'POST') { const a = { id: 'a' + cfState.seq++, email: b.email, verified: false }; cfState.addresses.push(a); return send(200, a); }
        const ar = p.match(/^\/accounts\/acc1\/email\/routing\/addresses\/(\w+)$/);
        if (ar && req.method === 'DELETE') { cfState.addresses = cfState.addresses.filter((a) => a.id !== ar[1]); return send(200, {}); }
        if (p === '/accounts') return send(200, [{ id: 'acc1', name: 'My Account' }], { result_info: { total_pages: 1 } });
        const pm = p.match(/^\/accounts\/acc1\/pages\/projects(?:\/([\w-]+))?(?:\/(deployments|domains|upload-token)(?:\/([\w.-]+))?(?:\/(retry|rollback))?)?$/);
        if (pm) {
          // like the real API: Pages lists refuse a large per_page
          if (req.method === 'GET' && Number(u.searchParams.get('per_page') || 0) > 10) return send(400, null, { errors: [{ code: 8000024, message: 'Invalid list options provided. Review the `page` or `per_page` parameter.' }] });
          const pages = cfState.pages || (cfState.pages = { projects: [], deployments: {}, domains: {} });
          const [, name, sec, sid, action] = pm;
          if (!name) {
            if (req.method === 'GET') return send(200, pages.projects, { result_info: { total_pages: 1 } });
            const pr = { name: b.name, subdomain: b.name + '.pages.dev', production_branch: b.production_branch, source: b.source, build_config: b.build_config, domains: [b.name + '.pages.dev'], created_on: '2026-01-01T00:00:00Z' }; pages.projects.push(pr); return send(200, pr);
          }
          const pr = pages.projects.find((x) => x.name === name); if (!pr) return send(404, 'Project not found');
          if (!sec) { if (req.method === 'DELETE') { pages.projects = pages.projects.filter((x) => x !== pr); return send(200, null); } return send(200, pr); }
          const dep = (id, extra = {}) => ({ id, environment: 'production', url: `https://${id}.${name}.pages.dev`, created_on: '2026-01-02T00:00:00Z', latest_stage: { name: 'deploy', status: 'success' }, deployment_trigger: { metadata: { branch: b && b.branch || 'main', commit_hash: 'abcdef1234567', commit_message: 'm' } }, ...extra });
          if (sec === 'upload-token') return send(200, { jwt: 'jwt-upload' });
          if (sec === 'deployments') {
            const list = pages.deployments[name] || (pages.deployments[name] = [dep('d1')]);
            if (!sid && req.method === 'GET') return send(200, list, { result_info: { total_pages: 1 } });
            if (!sid) { if (multipart) cfState.lastMultipart = body; const d = dep('d' + cfState.seq++); list.push(d); return send(200, d); }
            const d = list.find((x) => x.id === sid); if (!d) return send(404, 'no deployment');
            if (action) return send(200, dep('d' + cfState.seq++, { rolledFrom: sid, action }));
            if (req.method === 'DELETE') { pages.deployments[name] = list.filter((x) => x !== d); return send(200, null); }
          }
          if (sec === 'domains') {
            const list = pages.domains[name] || (pages.domains[name] = []);
            if (!sid && req.method === 'GET') return send(200, list, { result_info: { total_pages: 1 } });
            if (!sid) { const d = { name: b.name, status: 'pending' }; list.push(d); return send(200, d); }
            pages.domains[name] = list.filter((x) => x.name !== sid); return send(200, null);
          }
        }
        return send(404, 'Not found: ' + p);
      });
    });
    server.listen(0, '127.0.0.1', () => res({ server, port: server.address().port }));
  });
}
const newState = () => ({ records: [], rules: [], addresses: [], enabled: false, seq: 1, hits: [] });
module.exports = { startFakeCloudflare, newState };
