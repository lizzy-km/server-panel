'use strict';
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const { httpError } = require('./auth');
const { shq } = require('./host');
const { dnsReport, httpReport } = require('./netcheck');
const { summarizeFile } = require('./nginxparse');
const P = require('./presets');

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const URL_RE = /^https?:\/\/[A-Za-z0-9.\-]+(:\d{1,5})?(\/[A-Za-z0-9._~/%-]*)?$/;
const ROOT_RE = /^\/[A-Za-z0-9._/-]{1,200}$/;

const MAP_FILE = '00-panel-upgrade-map.conf';
const MAP_CONF = `# Managed by Server Panel: lets nginx proxy WebSocket upgrades only when requested.
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
`;

/** One upstream ("where traffic goes"): an app, an address, a PHP folder, static files or a redirect. `none` (root only): nothing answers at /. */
function cleanUpstream(u, { allowNone = false } = {}) {
  if (u.type === 'none' && allowNone) return { type: 'none' };
  if (u.type === 'app') {
    if (!u.appId) throw httpError(400, 'Choose an app');
    return { type: 'app', appId: String(u.appId) };
  }
  if (u.type === 'url') {
    const url = String(u.url || '').trim();
    if (!URL_RE.test(url)) throw httpError(400, 'Upstream must look like http://127.0.0.1:3000');
    const m = url.match(/:(\d{1,5})(\/|$)/);
    if (m && Number(m[1]) > 65535) throw httpError(400, 'Invalid upstream port');
    return { type: 'url', url };
  }
  if (u.type === 'static') {
    const root = String(u.root || '').trim();
    if (!ROOT_RE.test(root) || root.includes('..')) throw httpError(400, 'Static root must be an absolute path such as /var/www/site');
    return { type: 'static', root, spa: !!u.spa };
  }
  if (u.type === 'php') {
    const root = String(u.root || '').trim().replace(/\/+$/, '');
    if (!ROOT_RE.test(root) || root.includes('..')) throw httpError(400, 'PHP folder must be an absolute path such as /var/www/site/public (for Laravel: the public folder)');
    const fw = String(u.framework || 'php');
    if (!['php', 'laravel', 'symfony', 'codeigniter', 'wordpress'].includes(fw)) throw httpError(400, 'Unknown PHP framework');
    return { type: 'php', root, framework: fw };
  }
  if (u.type === 'redirect') {
    const url = String(u.url || '').trim().replace(/\/+$/, '');
    if (!URL_RE.test(url)) throw httpError(400, 'Redirect target must look like https://www.example.com');
    return { type: 'redirect', url, permanent: u.permanent !== false };
  }
  throw httpError(400, 'Upstream type must be app, url, php, static or redirect');
}

/** Extra apps on the same domain, each under its own path: [{ path: '/laravel', upstream, strip }]. */
const ROUTE_PATH_RE = /^\/[a-z0-9._~-]+(\/[a-z0-9._~-]+){0,3}$/;
const MAX_ROUTES = 12;
function cleanRoutes(list) {
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list)) throw httpError(400, 'routes must be a list');
  if (list.length > MAX_ROUTES) throw httpError(400, `At most ${MAX_ROUTES} paths per domain`);
  const seen = new Set();
  return list.map((r) => {
    const path = String((r && r.path) || '').trim().toLowerCase().replace(/\/+$/, '');
    if (!ROUTE_PATH_RE.test(path) || path.split('/').some((x) => x === '.' || x === '..')) throw httpError(400, `“${(r && r.path) || ''}” is not a valid path. Use something like /laravel or /admin/panel (letters, digits, . _ ~ -; no trailing slash).`);
    if (path === '/.well-known' || path.startsWith('/.well-known/')) throw httpError(400, '/.well-known is reserved for certificate checks');
    if (seen.has(path)) throw httpError(400, `The path ${path} is used twice`);
    seen.add(path);
    const upstream = cleanUpstream((r && r.upstream) || {});
    return { path, upstream, strip: r.strip !== false };
  });
}

function cleanSite(input, { partial = false } = {}) {
  const out = {};
  const has = (k) => input[k] !== undefined;
  if (!partial || has('domain')) {
    const d = String(input.domain || '').trim().toLowerCase();
    if (!HOST_RE.test(d)) throw httpError(400, 'Enter a valid domain name such as app.example.com (wildcards are not supported)');
    out.domain = d;
  }
  if (has('aliases')) {
    const list = (Array.isArray(input.aliases) ? input.aliases : String(input.aliases || '').split(/[\s,]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    if (list.length > 10) throw httpError(400, 'At most 10 alias domains');
    for (const a of list) if (!HOST_RE.test(a)) throw httpError(400, `Invalid alias domain: ${a}`);
    out.aliases = [...new Set(list)];
  }
  if (!partial || has('upstream')) out.upstream = cleanUpstream(input.upstream || {}, { allowNone: true });
  if (has('routes')) out.routes = cleanRoutes(input.routes);
  if (has('forceHttps')) out.forceHttps = !!input.forceHttps;
  if (has('hsts')) out.hsts = !!input.hsts;
  if (has('maxBodyMb')) {
    const n = Number(input.maxBodyMb);
    if (!Number.isInteger(n) || n < 1 || n > 2048) throw httpError(400, 'Max upload size must be 1-2048 MB');
    out.maxBodyMb = n;
  }
  if (has('rawConfig')) {
    const c = input.rawConfig === null ? '' : String(input.rawConfig);
    if (c.length > 100000 || c.includes('\0')) throw httpError(400, 'The nginx configuration is too large (max 100 KB)');
    out.rawConfig = c.trim() ? c.replace(/\r\n/g, '\n').replace(/\n*$/, '\n') : '';
  }
  if (has('customConfig')) {
    const c = String(input.customConfig || '');
    if (c.length > 8000 || c.includes('\0')) throw httpError(400, 'Custom nginx configuration is too long');
    out.customConfig = c;
  }
  return out;
}

const GZIP = `    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_comp_level 5;
    gzip_min_length 1024;
    gzip_types text/plain text/css text/xml application/json application/javascript application/xml image/svg+xml;
`;
const IMMUTABLE = 'expires 1y;\n        add_header Cache-Control "public, immutable";';

/** The nginx location(s) for one extra path of a site. The prefix is stripped before the app sees it (unless the app is built for that base path). */
function routeLocation(r, ctx, proxyPass) {
  const p = r.path;
  const slug = p.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const bare = `    location = ${p} {\n        return 301 ${p}/$is_args$args;\n    }\n`;
  const head = `    # ---- ${p} ----\n`;
  if (r.kind === 'redirect') return `${head}    location ^~ ${p}/ {\n        return ${r.permanent === false ? 302 : 301} ${r.url}$request_uri;\n    }\n    location = ${p} {\n        return ${r.permanent === false ? 302 : 301} ${r.url}$request_uri;\n    }`;
  if (r.kind === 'proxy') {
    const extra = `\n        proxy_set_header X-Forwarded-Prefix ${p};`;
    if (!r.strip) return `${head}    location = ${p} {\n${proxyPass(r.url, extra)}\n    }\n    location ^~ ${p}/ {\n${proxyPass(r.url, extra)}\n    }`;
    const target = r.url.replace(/\/+$/, '') + '/';
    return `${head}${bare}    location ^~ ${p}/ {\n${proxyPass(target, extra)}\n    }`;
  }
  if (r.kind === 'static') {
    return `${head}${bare}    location ^~ ${p}/ {\n        alias ${r.root.replace(/\/+$/, '')}/;\n        index index.html;\n        try_files $uri $uri/ ${r.spa ? `${p}/index.html` : '=404'};\n    }`;
  }
  // PHP behind a prefix: the front controller (index.php) answers every path that is not a real file
  return `${head}${bare}    location ^~ ${p}/ {
        alias ${r.root.replace(/\/+$/, '')}/;
        index index.php index.html;
        try_files $uri $uri/ @route_${slug};
        location ~ \\.php$ {
            fastcgi_pass ${r.fastcgi};
            fastcgi_index index.php;
            fastcgi_param SCRIPT_FILENAME $request_filename;
            include fastcgi_params;
            fastcgi_hide_header X-Powered-By;
            fastcgi_read_timeout 120s;
        }
        location ~ /\\.(?!well-known) {
            deny all;
        }
    }
    location @route_${slug} {
        rewrite ^ ${p}/index.php last;
    }`;
}

/** Pure function: nginx configuration for one site. The framework (of the app, or detected from the folder) shapes the locations. */
function renderNginx(site, ctx) {
  const names = [site.domain, ...(site.aliases || [])].join(' ');
  const tls = !!(ctx.tlsActive && site.tls);
  const v6 = ctx.ipv6 !== false;
  // Let's Encrypt certs live under live/<name>; an adopted external cert keeps its own file paths
  const ext = tls && site.tls.external && site.tls.certFile;
  const certFile = tls ? (ext ? site.tls.certFile : `${ctx.letsencryptDir}/live/${site.tls.certName}/fullchain.pem`) : null;
  const keyFile = tls ? (ext ? (site.tls.keyFile || certFile.replace(/[^/]*$/, 'privkey.pem')) : `${ctx.letsencryptDir}/live/${site.tls.certName}/privkey.pem`) : null;
  const up = site.upstream;
  const app = ctx.app && (ctx.app.mode === 'static' || ctx.app.mode === 'php') ? ctx.app : null;
  const redirect = up.type === 'redirect' ? `    location / {\n        return ${up.permanent === false ? 302 : 301} ${up.url}$request_uri;\n    }` : null; // {mode, root, spa, fastcgi}
  const fw = ctx.framework || '';
  // what the framework needs from the proxy
  const proxyExtra = { spring: ['proxy_buffer_size 16k;', 'proxy_buffers 8 16k;', 'proxy_busy_buffers_size 32k;', 'proxy_set_header X-Forwarded-Port $server_port;'],
    dotnet: ['proxy_buffer_size 16k;', 'proxy_buffers 8 16k;', 'proxy_busy_buffers_size 32k;', 'proxy_set_header X-Forwarded-Host $host;'],
    python: ['proxy_set_header X-Forwarded-Host $host;'] }[fw] || [];
  const proxyPass = (target, extra = '') => `        proxy_pass ${target};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 120s;${proxyExtra.map((l) => `\n        ${l}`).join('')}${extra}`;
  const proxyBlock = (extra = '') => proxyPass(ctx.upstreamUrl, extra);
  const routeBlocks = (ctx.routes || []).map((r) => routeLocation(r, ctx, proxyPass)).join('\n');
  // Next.js and Nuxt fingerprint their build files: let browsers keep them for a year
  const hashed = { nextjs: '/_next/static/', nuxt: '/_nuxt/' }[fw];
  const hashedLocation = hashed && up.type !== 'static' && up.type !== 'redirect' ? `    location ${hashed} {\n${proxyBlock(`\n        ${IMMUTABLE}`)}\n    }\n` : '';
  const body = up.type === 'static'
    ? `        root ${up.root};\n        index index.html;\n        try_files $uri ${up.spa ? '/index.html' : '$uri/ =404'};`
    : proxyBlock();
  const custom = (site.customConfig || '').trim()
    ? `\n    # ---- custom configuration ----\n${site.customConfig.trim().split('\n').map((l) => '    ' + l).join('\n')}\n`
    : '';
  const rootLines = app ? `    root ${app.root};\n    index ${app.mode === 'php' ? 'index.php index.html' : 'index.html'};\n` : '';
  const common = `    server_name ${names};
${rootLines}${up.type === 'redirect' ? '' : GZIP}    client_max_body_size ${site.maxBodyMb || 10}m;
    access_log ${ctx.logDir}/${site.domain}.access.log;
    error_log ${ctx.logDir}/${site.domain}.error.log;
${custom}`;
  const acme = `    location ^~ /.well-known/acme-challenge/ {
        root ${ctx.acmeRoot};
        default_type "text/plain";
    }`;
  // PHP: hide the PHP version everywhere; WordPress: never run PHP from upload folders, protect its config
  const phpExtras = fw === 'wordpress' ? `
    location ~* /(?:uploads|files)/.*\\.php$ {
        deny all;
    }
    location = /wp-config.php {
        deny all;
    }` : '';
  const appLocations = !app ? null : app.mode === 'php'
    ? `    location / {
        try_files $uri $uri/ /index.php?$query_string;
    }
    location ~ \\.php$ {
        fastcgi_pass ${app.fastcgi};
        fastcgi_index index.php;
        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;
        include fastcgi_params;
        fastcgi_hide_header X-Powered-By;
        fastcgi_read_timeout 120s;
    }
    location ~ /\\.(?!well-known) {
        deny all;
    }${phpExtras}`
    : `    location / {
        try_files $uri ${app.spa ? '/index.html' : '$uri/ =404'};
    }${app.spa ? `
    location = /index.html {
        add_header Cache-Control "no-cache";
    }
    location ~* ^/(?:assets|static)/ {
        ${IMMUTABLE}
        try_files $uri =404;
    }` : ''}
    location ~* \\.(?:css|js|mjs|woff2?|ttf|svg|png|jpe?g|gif|webp|ico)$ {
        expires 7d;
        add_header Cache-Control "public";
        try_files $uri =404;
    }`;
  const rootLocation = up.type === 'none' ? '    location / {\n        return 404;\n    }' : (redirect || appLocations || `${hashedLocation}    location / {\n${body}\n    }`);
  const proxyLocation = routeBlocks ? `${routeBlocks}\n${rootLocation}` : rootLocation;

  let out = `# Managed by Server Panel (site ${site.id}). Edit it in the panel; manual changes are overwritten.\n`;
  if (!tls) {
    out += `server {\n    listen 80;\n${v6 ? '    listen [::]:80;\n' : ''}${common}\n${acme}\n\n${proxyLocation}\n}\n`;
    return out;
  }
  const http2On = ctx.http2 === 'directive';
  out += `server {\n    listen 80;\n${v6 ? '    listen [::]:80;\n' : ''}    server_name ${names};\n    access_log ${ctx.logDir}/${site.domain}.access.log;\n\n${acme}\n\n`;
  out += site.forceHttps !== false ? `    location / {\n        return 301 https://$host$request_uri;\n    }\n}\n\n` : `${rootLines}${up.type === 'redirect' ? '' : GZIP}    client_max_body_size ${site.maxBodyMb || 10}m;\n${custom}\n${proxyLocation}\n}\n\n`;
  out += `server {\n    listen 443 ssl${http2On ? '' : ' http2'};\n${v6 ? `    listen [::]:443 ssl${http2On ? '' : ' http2'};\n` : ''}${http2On ? '    http2 on;\n' : ''}${common}
    ssl_certificate     ${certFile};
    ssl_certificate_key ${keyFile};
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;
${site.hsts ? '    add_header Strict-Transport-Security "max-age=31536000" always;\n' : ''}
${proxyLocation}
}
`;
  return out;
}

class DomainManager {
  constructor({ store, servers, deploy, config }) { Object.assign(this, { store, servers, deploy, config }); }

  get sites() { return this.store.data.sites; }

  find(id) {
    const s = this.sites.find((x) => x.id === id);
    if (!s) throw httpError(404, 'Unknown domain');
    return s;
  }

  confPath(site) { return `${this.config.nginxConfDir}/${site.confFile || `panel-${site.domain}.conf`}`; }
  mapPath() { return `${this.config.nginxConfDir}/${MAP_FILE}`; }
  certDir(site) { if (!site.tls) return null; return site.tls.external && site.tls.certFile ? site.tls.certFile.replace(/\/[^/]*$/, '') : `${this.config.letsencryptDir}/live/${site.tls.certName}`; }

  /** Viewers get the site without its raw nginx text (it can reveal internal addresses); admins get everything. */
  publicSite(site, admin = true) {
    const app = site.upstream.type === 'app' ? this.deploy.apps.find((a) => a.id === site.upstream.appId) : null;
    const out = { ...site, routes: site.routes || [], manual: !!site.rawConfig, appName: app ? app.name : null, upstreamLabel: this.upstreamLabel(site, app) };
    if (!admin) { delete out.rawConfig; delete out.customConfig; }
    return out;
  }
  upstreamLabel(site, app) {
    const n = (site.routes || []).length;
    const base = this.rootLabel(site, app);
    return n ? `${base} + ${n} path${n === 1 ? '' : 's'} (${site.routes.map((r) => r.path).join(', ')})` : base;
  }
  rootLabel(site, app) {
    const u = site.upstream;
    if (u.type === 'none') return 'nothing at /';
    if (u.type === 'external') return `existing config (${u.kind}${u.root ? `: ${u.root}` : u.target ? `: ${u.target}` : ''})`;
    return u.type === 'app' ? `app: ${app ? app.name : '(deleted)'}${app ? ` (${P.BY_ID[app.framework || 'node'].label.split(' (')[0]})` : ''}` : u.type === 'url' ? u.url : u.type === 'php' ? `PHP site: ${u.root}` : u.type === 'redirect' ? `redirects to ${u.url}` : `static: ${u.root}`;
  }
  list(serverId, admin = true) { return this.sites.filter((s) => s.serverId === serverId).map((s) => this.publicSite(s, admin)); }

  upstreamUrl(site) {
    const u = site.upstream;
    if (u.type === 'url') return u.url;
    if (u.type === 'app') {
      const app = this.deploy.apps.find((a) => a.id === u.appId);
      if (!app) throw httpError(400, 'The app this domain points to no longer exists');
      return P.resolve(app).mode === 'service' ? `http://127.0.0.1:${app.port}` : null;
    }
    return null;
  }

  /** Each extra path of a site resolved to what nginx needs: a proxy address, a folder to serve, PHP-FPM, or a redirect. */
  routeCtx(site, fastcgi) {
    fastcgi = fastcgi || this.config.phpSocket;
    return (site.routes || []).map((r) => {
      const u = r.upstream; const base = { path: r.path, strip: r.strip !== false };
      if (u.type === 'url') return { ...base, kind: 'proxy', url: u.url };
      if (u.type === 'redirect') return { ...base, kind: 'redirect', url: u.url, permanent: u.permanent !== false };
      if (u.type === 'static') return { ...base, kind: 'static', root: u.root, spa: !!u.spa };
      if (u.type === 'php') return { ...base, kind: 'php', root: u.root, fastcgi };
      const app = this.deploy.apps.find((a) => a.id === u.appId);
      if (!app) throw httpError(400, `The app at ${r.path} no longer exists`);
      const cfg = P.resolve(app);
      if (cfg.mode === 'service') return { ...base, kind: 'proxy', url: `http://127.0.0.1:${app.port}` };
      return { ...base, kind: cfg.mode === 'php' ? 'php' : 'static', root: `${this.deploy.appDir(app)}/live`, spa: cfg.spa, fastcgi };
    });
  }

  /** The framework that shapes this site's nginx locations: the app's own, or what was detected in the folder. */
  frameworkOf(site) {
    const u = site.upstream || {};
    if (u.type === 'app') { const app = this.deploy.apps.find((a) => a.id === u.appId); return app ? (app.framework || 'node') : ''; }
    if (u.type === 'php') return u.framework || 'php';
    if (u.type === 'static') return 'static-html';
    return '';
  }

  /** For apps that nginx serves directly (static builds, PHP): where the files are and how to serve them. */
  appCtx(site, fastcgi) {
    fastcgi = fastcgi || this.config.phpSocket;
    if (site.upstream && site.upstream.type === 'php') return { mode: 'php', root: site.upstream.root, fastcgi };
    if (!site.upstream || site.upstream.type !== 'app') return null;
    const app = this.deploy.apps.find((a) => a.id === site.upstream.appId);
    if (!app) return null;
    const cfg = P.resolve(app);
    return cfg.mode === 'service' ? null : { mode: cfg.mode, root: `${this.deploy.appDir(app)}/live`, spa: cfg.spa, fastcgi };
  }

  // ------------------------------------------------------------------ folders: what is in it, and can nginx read it?

  /** Look inside an app folder and say how nginx should serve it (the "parent folder" is what people know; the web root is inside it). */
  async inspectFolder(serverId, folder) {
    const dir = String(folder || '').trim().replace(/\/+$/, '');
    if (!ROOT_RE.test(dir) || dir.includes('..')) throw httpError(400, 'Enter the absolute folder of the app, e.g. /var/www/q-app');
    const host = this.servers.entry(serverId).host;
    const script = `USE_SUDO=${host.useSudo ? 1 : 0}
priv() { if [ "$USE_SUDO" = 1 ] && [ "$(id -u)" != 0 ]; then sudo -n "$@"; else "$@"; fi; }
D=${shq(dir)}
has() { priv test -e "$D/$1"; }
[ -d "$D" ] || priv test -d "$D" || { echo "kind=missing"; exit 0; }
if has artisan && has public/index.php; then echo "kind=laravel"; echo "root=$D/public"
elif has bin/console && has public/index.php; then echo "kind=symfony"; echo "root=$D/public"
elif has spark && has public/index.php; then echo "kind=codeigniter"; echo "root=$D/public"
elif has wp-config.php || has wp-includes; then echo "kind=wordpress"; echo "root=$D"
elif has public/index.php; then echo "kind=php"; echo "root=$D/public"
elif has index.php; then echo "kind=php"; echo "root=$D"
elif has package.json; then
  PKG=$(priv cat "$D/package.json" 2>/dev/null | tr -d '\\n' | head -c 20000)
  for o in dist build out public; do if has "$o/index.html"; then echo "kind=static-spa"; echo "root=$D/$o"; break; fi; done
  echo "node=$(printf '%s' "$PKG" | grep -oE '"(next|nuxt|@nestjs/core|express|fastify|koa)"' | head -1 | tr -d '"')"
  echo "kind_fallback=node"
elif has index.html; then echo "kind=static-html"; echo "root=$D"
else echo "kind=unknown"; fi
`;
    const r = await host.run('bash', ['-s'], { stdin: script, timeout: 30000 });
    const o = {};
    for (const line of r.stdout.split('\n')) { const i = line.indexOf('='); if (i > 0) o[line.slice(0, i)] = line.slice(i + 1).trim(); }
    const labels = { laravel: 'Laravel', symfony: 'Symfony', codeigniter: 'CodeIgniter', wordpress: 'WordPress', php: 'PHP', 'static-spa': 'a built front-end (React / Vue / Angular / Vite)', 'static-html': 'a plain HTML site' };
    let kind = o.kind || 'unknown';
    if (kind === 'unknown' && o.kind_fallback === 'node') kind = 'node';
    if (kind === 'node') {
      return { kind: 'node', label: 'a Node.js app', root: null, mode: 'proxy', note: `This folder holds a Node.js app${o.node ? ` (${o.node})` : ''} that runs a server on its own port. Choose “Any app running on a port” and pick its port, or deploy it with the panel.` };
    }
    if (kind === 'missing') return { kind, label: '', root: null, mode: null, note: 'That folder does not exist on this server.' };
    if (kind === 'unknown') return { kind, label: '', root: null, mode: null, note: 'Nothing recognisable here (no index.php, artisan, package.json or index.html).' };
    const php = ['laravel', 'symfony', 'codeigniter', 'wordpress', 'php'].includes(kind);
    return { kind, label: labels[kind], root: o.root, mode: php ? 'php' : 'static', spa: kind === 'static-spa', note: `Detected ${labels[kind]}: nginx will serve ${o.root}${php && o.root !== dir ? ' (the public folder inside your app, so source code and .env are never exposed)' : ''}.` };
  }

  /** Can the nginx user actually reach a folder? A parent folder it cannot enter is the classic cause of 403 errors. */
  async accessWarnings(site) {
    const roots = [];
    const u = site.upstream || {};
    if (u.type === 'php' || u.type === 'static') roots.push(u.root);
    else if (u.type === 'app') { const c = this.appCtx(site); if (c) roots.push(c.root); }
    if ((site.routes || []).length) for (const r of this.routeCtx(site)) if (r.root) roots.push(r.root);
    const out = [];
    for (const root of [...new Set(roots)]) out.push(...(await this.accessWarningsFor(site, root)));
    return out;
  }
  async accessWarningsFor(site, root) {
    const host = this.servers.entry(site.serverId).host;
    const user = this.config.webUser;
    const script = `USE_SUDO=${host.useSudo ? 1 : 0}
priv() { if [ "$USE_SUDO" = 1 ] && [ "$(id -u)" != 0 ]; then sudo -n "$@"; else "$@"; fi; }
id ${shq(user)} >/dev/null 2>&1 || exit 0
P=""
for part in $(printf '%s' ${shq(root)} | tr '/' ' '); do
  P="$P/$part"
  [ -e "$P" ] || { echo "missing:$P"; break; }
  if [ "$P" = ${shq(root)} ]; then priv sudo -n -u ${shq(user)} test -r "$P" 2>/dev/null || echo "read:$P"; else priv sudo -n -u ${shq(user)} test -x "$P" 2>/dev/null || echo "enter:$P"; fi
done
`;
    const r = await host.run('bash', ['-s'], { stdin: script, timeout: 30000 });
    const out = [];
    for (const line of r.stdout.split('\n')) {
      const m = line.match(/^(missing|read|enter):(.+)$/); if (!m) continue;
      out.push(m[1] === 'missing' ? `${m[2]} does not exist yet (nginx will answer 404/403 until the app is deployed there).`
        : `The web server user (${user}) cannot ${m[1] === 'enter' ? 'enter' : 'read'} ${m[2]}, so visitors will get “403 Forbidden”. Fix the folder permissions (for example: chmod o+x ${m[2]}).`);
      if (m[1] !== 'missing') break;
    }
    return out;
  }

  // ------------------------------------------------------------------ PHP-FPM: where is it really listening?

  /** The address nginx must use for PHP-FPM: read from the pool file (a different socket path or a TCP port is common). */
  async fastcgiFor(host) {
    if (!this.config.phpSocketAuto) return this.config.phpSocket;
    const r = await host.runPriv('grep', ['-hE', '^[[:space:]]*listen[[:space:]]*=', this.config.phpFpmPool]).catch(() => null);
    const v = r && r.ok ? (r.stdout.split('\n')[0].split('=')[1] || '').trim() : '';
    if (/^\/[A-Za-z0-9._\/-]+$/.test(v)) return `unix:${v}`;
    if (/^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\]|localhost):\d{1,5}$/i.test(v)) return v;
    return this.config.phpSocket;
  }

  /** "Why does this site not work?": checks nginx, the folder, PHP-FPM and a real request from the server itself. */
  async diagnose(site) {
    const host = this.servers.entry(site.serverId).host;
    const checks = [];
    const add = (id, title, st, detail, fix) => checks.push({ id, title, status: st, detail, fix: fix || null });
    const u = site.upstream || {};
    const t = await this.nginxTest(host).catch((e) => ({ ok: false, output: e.message }));
    add('nginx', 'nginx accepts its configuration', t.ok ? 'ok' : 'bad', t.ok ? 'nginx -t passes.' : `nginx -t fails: ${String(t.output).trim().split('\n').slice(-2).join(' ')}`);
    const act = await host.run('systemctl', ['is-active', 'nginx']);
    add('nginx-run', 'nginx is running', act.stdout.trim() === 'active' ? 'ok' : 'bad', act.stdout.trim() === 'active' ? 'Running.' : 'nginx is not running (Services → nginx → Start).');
    let root = null;
    if (u.type === 'php' || u.type === 'static') root = u.root; else if (u.type === 'app') { const c = this.appCtx(site); root = c ? c.root : null; }
    const php = (u.type === 'php') || (u.type === 'app' && (this.appCtx(site) || {}).mode === 'php');
    if (root) {
      const idx = php ? 'index.php' : 'index.html';
      const r = await host.runPriv('test', ['-f', `${root}/${idx}`]);
      add('root', `${idx} exists in the web folder`, r.ok ? 'ok' : 'bad', r.ok ? `${root}/${idx} found.` : `${root}/${idx} does not exist. ${php ? 'For Laravel the web folder must be the “public” folder inside the app.' : 'Build or deploy the site first.'}`);
      const w = await this.accessWarnings(site).catch(() => []);
      add('access', 'The web server user can reach the folder', w.length ? 'bad' : 'ok', w.length ? w[0] : 'Every parent folder can be entered.');
    }
    if (php) {
      const fpm = await host.run('bash', ['-s'], { timeout: 20000, stdin: `USE_SUDO=${host.useSudo ? 1 : 0}
priv() { if [ "$USE_SUDO" = 1 ] && [ "$(id -u)" != 0 ]; then sudo -n "$@"; else "$@"; fi; }
echo "active=$(systemctl is-active php-fpm 2>/dev/null | head -1)"
POOL=${shq(this.config.phpFpmPool)}
L=$(priv grep -hE '^[[:space:]]*listen[[:space:]]*=' "$POOL" 2>/dev/null | head -1 | cut -d= -f2 | tr -d ' ')
echo "listen=$L"
for k in user group listen.owner listen.group listen.mode; do echo "$k=$(priv grep -hE "^[[:space:]]*$k[[:space:]]*=" "$POOL" 2>/dev/null | head -1 | cut -d= -f2 | tr -d ' ')"; done
case "$L" in /*) echo "sock_exists=$(priv test -S "$L" && echo 1 || echo 0)"; echo "sock_owner=$(priv stat -c '%U:%G:%a' "$L" 2>/dev/null)"; id ${shq(this.config.webUser)} >/dev/null 2>&1 && echo "web_can=$(priv sudo -n -u ${shq(this.config.webUser)} test -w "$L" 2>/dev/null && echo 1 || echo 0)";; esac
echo "selinux=$(getenforce 2>/dev/null)"
` });
      const o = {}; for (const line of fpm.stdout.split('\n')) { const i = line.indexOf('='); if (i > 0) o[line.slice(0, i)] = line.slice(i + 1).trim(); }
      add('fpm-run', 'PHP-FPM is running', o.active === 'active' ? 'ok' : 'bad', o.active === 'active' ? 'Running.' : `PHP-FPM is ${o.active || 'not installed'} (Services → php-fpm → Start, or install PHP from Deploy).`);
      const want = await this.fastcgiFor(host);
      if (o.listen && o.listen.startsWith('/')) {
        add('fpm-socket', 'PHP-FPM socket exists', o.sock_exists === '1' ? 'ok' : 'bad', o.sock_exists === '1' ? `${o.listen} (owner ${o.sock_owner}).` : `${o.listen} does not exist: PHP-FPM is not running or listens somewhere else.`);
        if (o.sock_exists === '1' && o.web_can !== undefined) add('fpm-perm', `The web server user (${this.config.webUser}) may use the socket`, o.web_can === '1' ? 'ok' : 'bad', o.web_can === '1' ? 'Yes.' : `No: the socket belongs to ${o.sock_owner} but nginx runs as ${this.config.webUser}. This gives “502 Bad Gateway” / “connect() failed (13: Permission denied)” in the nginx error log.`, o.web_can === '1' ? null : 'fpm-socket');
      }
      add('fpm-addr', 'nginx uses the address PHP-FPM listens on', (o.listen && (want === `unix:${o.listen}` || want === o.listen)) || !o.listen ? 'ok' : 'warn', `PHP-FPM listens on ${o.listen || '(unknown)'}; the nginx file uses ${want}. Press “Re-apply to server” if they differ.`);
      if (o.selinux === 'Enforcing') add('selinux', 'SELinux', 'warn', 'SELinux is enforcing. If PHP files or storage cannot be read or written, check its labels (httpd_sys_content_t / httpd_sys_rw_content_t).');
    }
    // a real request, from the server to itself, bypassing DNS
    const tls = !!site.tls; const port = tls ? 443 : 80;
    const c = await host.run('curl', ['-sS', '-k', '-o', '/dev/null', '-m', '15', '-w', '%{http_code}', '--resolve', `${site.domain}:${port}:127.0.0.1`, `${tls ? 'https' : 'http'}://${site.domain}/`], { timeout: 20000 });
    const code = Number(c.stdout.trim());
    const bad = !code || code >= 500; const warn = code >= 400;
    let detail = code ? `The server answered ${code} when asked for https://${site.domain}/ itself.` : `No answer: ${(c.stderr || '').trim().split('\n').pop() || 'connection failed'}.`;
    if (bad || warn) {
      const log = await host.runPriv('tail', ['-n', '4', `${this.config.nginxLogDir}/${site.domain}.error.log`]);
      if (log.ok && log.stdout.trim()) detail += `\nLast nginx errors:\n${log.stdout.trim().replace(/, client: .*?,/, ',')}`;
    }
    if (u.type === 'none') add('request', 'The site answers (nothing is served at /, only the paths below)', code === 404 ? 'ok' : bad ? 'bad' : 'ok', code === 404 ? 'As intended: / answers 404 and each path has its own app.' : detail);
    else add('request', 'A request to this site works', bad ? 'bad' : warn ? 'warn' : 'ok', detail);
    // every extra path gets its own real request
    for (const r of site.routes || []) {
      const rc = await host.run('curl', ['-sS', '-k', '-o', '/dev/null', '-m', '15', '-w', '%{http_code}', '--resolve', `${site.domain}:${port}:127.0.0.1`, `${tls ? 'https' : 'http'}://${site.domain}${r.path}/`], { timeout: 25000 }).catch(() => ({ stdout: '', stderr: 'failed' }));
      const k = Number(String(rc.stdout || '').trim());
      add(`route:${r.path}`, `${r.path} answers`, !k || k >= 500 ? 'bad' : k >= 400 ? 'warn' : 'ok', k ? `${r.path}/ answered ${k}${k >= 400 ? '. The app may not be running, or was built for a different base path.' : '.'}` : `No answer for ${r.path}/: ${(rc.stderr || '').trim().split('\n').pop() || 'connection failed'}.`);
    }
    return { checks, ok: !checks.some((x) => x.status === 'bad') };
  }

  /** Let the web server user use PHP-FPM's socket (only the socket's owner/group/mode change, not the user PHP runs as). */
  async fixFpmSocketFor(serverId) {
    const host = this.servers.entry(serverId).host;
    const user = this.config.webUser; const pool = this.config.phpFpmPool;
    const body = `set -e
priv() { if [ "${host.useSudo ? 1 : 0}" = 1 ] && [ "$(id -u)" != 0 ]; then sudo -n "$@"; else "$@"; fi; }
[ -f ${shq(pool)} ] || { echo "PHP-FPM pool file not found: ${pool}" >&2; exit 1; }
priv cp -n ${shq(pool)} ${shq(pool)}.before-panel
set_key() { if priv grep -qE "^;?[[:space:]]*$1[[:space:]]*=" ${shq(pool)}; then priv sed -i -E "s|^;?[[:space:]]*$1[[:space:]]*=.*|$1 = $2|" ${shq(pool)}; else printf '%s = %s\\n' "$1" "$2" | priv tee -a ${shq(pool)} >/dev/null; fi; }
set_key listen.owner ${shq(user)}; set_key listen.group ${shq(user)}; set_key listen.mode 0660
priv systemctl restart php-fpm
echo ok`;
    const r = await host.run('bash', ['-s'], { stdin: body, timeout: 60000 });
    if (!r.ok) throw httpError(400, (r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ') || 'Could not change the PHP-FPM socket permissions');
    return { ok: true };
  }

  validateOwnership(serverId, v, selfId) {
    const all = [v.domain, ...(v.aliases || [])].filter(Boolean);
    for (const s of this.sites) {
      if (s.id === selfId) continue;
      const theirs = [s.domain, ...(s.aliases || [])];
      const clash = all.find((n) => theirs.includes(n));
      if (clash && s.serverId === serverId) throw httpError(409, `${clash} is already configured on this server`);
    }
    const ups = [v.upstream, ...(v.routes || []).map((r) => r.upstream)].filter(Boolean);
    for (const u of ups) {
      if (u.type !== 'app') continue;
      const app = this.deploy.apps.find((a) => a.id === u.appId && a.serverId === serverId);
      if (!app) throw httpError(400, 'That app does not exist on this server');
    }
  }

  // ------------------------------------------------------------------ nginx on the target

  nginxArgs(extra) { return [...(this.config.nginxConf ? ['-c', this.config.nginxConf] : []), ...extra]; }

  async nginxVersion(host) {
    const r = await host.runPriv('nginx', ['-v']);
    const m = (r.stderr + r.stdout).match(/nginx\/(\d+)\.(\d+)\.(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  }

  /** Hosts booted with ipv6.disable=1 make nginx reject `listen [::]:80`, so only emit IPv6 listeners when supported. */
  async hasIpv6(host) {
    const r = await host.run('test', ['-e', '/proc/net/if_inet6']);
    return r.ok;
  }

  async nginxTest(host) {
    const r = await host.runPriv('nginx', this.nginxArgs(['-t']));
    if (r.missing || /command not found/.test(r.stderr)) throw httpError(400, 'nginx is not installed on this server (Deploy → Prepare server)');
    return { ok: r.ok, output: (r.stderr + r.stdout).trim() };
  }

  async reload(host) {
    let r = await host.runPriv('systemctl', ['reload', 'nginx']);
    if (!r.ok) r = await host.runPriv('systemctl', ['restart', 'nginx']);
    if (!r.ok) throw httpError(500, `Configuration is valid but nginx could not be reloaded: ${(r.stderr || r.stdout).trim()}`);
  }

  async readFile(host, p) {
    const r = await host.runPriv('cat', [p]);
    return r.ok ? r.stdout : null;
  }
  async writeFile(host, p, content) {
    const r = await host.runPriv('tee', [p], { stdin: content });
    if (!r.ok) throw httpError(500, `Could not write ${p}: ${(r.stderr || '').trim()}`);
  }

  /** Render, write, `nginx -t`, reload. On a failed test the previous file is restored. */
  async apply(site) {
    const e = this.servers.entry(site.serverId);
    const host = e.host;
    const version = await this.nginxVersion(host);
    if (!version) throw httpError(400, 'nginx is not installed on this server (Deploy → Prepare server)');
    const http2 = version[0] > 1 || (version[0] === 1 && (version[1] > 25 || (version[1] === 25 && version[2] >= 1))) ? 'directive' : 'listen';
    const fastcgi = site.rawConfig ? null : await this.fastcgiFor(host);
    const conf = site.rawConfig ? site.rawConfig : renderNginx(site, {
      ipv6: await this.hasIpv6(host), upstreamUrl: this.upstreamUrl(site), app: this.appCtx(site, fastcgi), routes: this.routeCtx(site, fastcgi), framework: this.frameworkOf(site), tlsActive: !!site.tls, letsencryptDir: this.config.letsencryptDir,
      acmeRoot: this.config.acmeRoot, logDir: this.config.nginxLogDir, http2,
    });
    const p = this.confPath(site);
    const prev = await this.readFile(host, p);
    // the first time the panel generates over a hand-written file, keep the original (outside conf.d, so nginx ignores it)
    if (site.adopted && !site.rawConfig && prev !== null && !site.originalSaved) {
      await host.runPriv('cp', ['-n', p, `${p}.original-before-panel`]);
      site.originalSaved = true; this.store.save();
    }
    await host.runPriv('mkdir', ['-p', this.config.acmeRoot]);
    if ((await this.readFile(host, this.mapPath())) !== MAP_CONF) await this.writeFile(host, this.mapPath(), MAP_CONF);
    await this.writeFile(host, p, conf);
    const t = await this.nginxTest(host);
    if (!t.ok) {
      if (prev === null) await host.runPriv('rm', ['-f', p]); else await this.writeFile(host, p, prev);
      throw httpError(400, `nginx rejected the configuration, so nothing was changed:\n${t.output}`);
    }
    await this.reload(host);
    return { config: conf, test: t.output };
  }

  async removeConfig(site) {
    const host = this.servers.entry(site.serverId).host;
    await host.runPriv('rm', ['-f', this.confPath(site)]);
    const t = await this.nginxTest(host).catch(() => ({ ok: false }));
    if (t.ok) await this.reload(host).catch(() => {});
  }

  async preview(site) {
    if (site.rawConfig) return site.rawConfig;
    const host = this.servers.entry(site.serverId).host;
    const version = (await this.nginxVersion(host).catch(() => null)) || [1, 28, 0];
    const http2 = version[0] > 1 || version[1] > 25 || (version[1] === 25 && version[2] >= 1) ? 'directive' : 'listen';
    const fastcgi = await this.fastcgiFor(host);
    return renderNginx(site, { ipv6: await this.hasIpv6(host), upstreamUrl: this.upstreamUrl(site), app: this.appCtx(site, fastcgi), routes: this.routeCtx(site, fastcgi), framework: this.frameworkOf(site), tlsActive: !!site.tls, letsencryptDir: this.config.letsencryptDir, acmeRoot: this.config.acmeRoot, logDir: this.config.nginxLogDir, http2 });
  }

  // ------------------------------------------------------------------ editing nginx files directly

  mainConfPath() { return this.config.nginxConf || '/etc/nginx/nginx.conf'; }
  isManaged(name) { return /^panel-.*\.conf$/.test(name) || name === MAP_FILE; }

  /** name -> absolute path, only for nginx.conf and plain *.conf files directly inside conf.d */
  filePath(name) {
    const n = String(name || '');
    if (n === 'nginx.conf') return this.mainConfPath();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.conf$/.test(n)) throw httpError(400, 'File names must look like my-site.conf (letters, digits, dots, dashes; no folders)');
    return `${this.config.nginxConfDir}/${n}`;
  }

  async listFiles(serverId) {
    const host = this.servers.entry(serverId).host;
    const r = await host.runPriv('find', [this.config.nginxConfDir, '-maxdepth', '1', '-type', 'f', '-name', '*.conf', '-printf', '%f\t%s\t%T@\n']);
    const files = [{ name: 'nginx.conf', path: this.mainConfPath(), main: true, managed: false }];
    for (const line of r.stdout.split('\n')) {
      const [name, size, mtime] = line.split('\t');
      if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.conf$/.test(name)) continue;
      files.push({ name, path: `${this.config.nginxConfDir}/${name}`, size: Number(size), mtime: Math.round(parseFloat(mtime) * 1000), managed: this.isManaged(name) });
    }
    return files.sort((a, b) => (b.main ? 1 : 0) - (a.main ? 1 : 0) || a.name.localeCompare(b.name));
  }

  async readConfFile(serverId, name) {
    const host = this.servers.entry(serverId).host;
    const content = await this.readFile(host, this.filePath(name));
    if (content === null) throw httpError(404, 'File not found');
    return { name, managed: this.isManaged(name), content };
  }

  /** Write + `nginx -t` + reload; the previous content is restored if nginx rejects the result. */
  async saveConfFile(serverId, name, content) {
    if (typeof content !== 'string' || content.length > 500000 || content.includes('\0')) throw httpError(400, 'Invalid or too large file content (max 500 KB)');
    if (this.isManaged(name)) throw httpError(400, 'This file is generated by the panel. Change it from the domain\'s page (Configuration → manual mode) instead.');
    const host = this.servers.entry(serverId).host;
    const p = this.filePath(name);
    const prev = await this.readFile(host, p);
    const body = content.replace(/\r\n/g, '\n').replace(/\n*$/, '\n');
    if (prev !== null) await host.runPriv('cp', ['-p', p, `${p}.panel-bak`]);
    await this.writeFile(host, p, body);
    const t = await this.nginxTest(host);
    if (!t.ok) {
      if (prev === null) await host.runPriv('rm', ['-f', p]); else await this.writeFile(host, p, prev);
      throw httpError(400, `nginx rejected the configuration, so nothing was changed:\n${t.output}`);
    }
    await this.reload(host);
    const owner = this.sites.find((x) => x.serverId === serverId && x.confFile === name);
    if (owner) { owner.rawConfig = body; this.store.save(); }
    return { ok: true, created: prev === null, test: t.output };
  }

  async deleteConfFile(serverId, name) {
    if (name === 'nginx.conf') throw httpError(400, 'nginx.conf cannot be deleted');
    if (this.isManaged(name)) throw httpError(400, 'Managed files are removed by deleting the domain.');
    const host = this.servers.entry(serverId).host;
    const p = this.filePath(name);
    const prev = await this.readFile(host, p);
    if (prev === null) throw httpError(404, 'File not found');
    await host.runPriv('rm', ['-f', p]);
    const t = await this.nginxTest(host);
    if (!t.ok) { await this.writeFile(host, p, prev); throw httpError(400, `Deleting this file breaks the nginx configuration, so it was restored:\n${t.output}`); }
    await this.reload(host);
    return { ok: true };
  }

  // ------------------------------------------------------------------ adopting hand-written sites

  /** Unmanaged files in conf.d that define real sites, with what we could read from them. */
  async discover(serverId) {
    const host = this.servers.entry(serverId).host;
    const files = (await this.listFiles(serverId)).filter((f) => !f.main && !f.managed);
    const out = [];
    for (const f of files) {
      const text = await this.readFile(host, f.path);
      if (text === null) continue;
      const sum = summarizeFile(text);
      if (!sum.servers || sum.onlyDefault || !sum.names.length) continue;
      const adopted = this.sites.find((x) => x.serverId === serverId && x.confFile === f.name);
      out.push({
        file: f.name, size: f.size, names: sum.names, kind: sum.kind, root: sum.root, target: sum.proxy || sum.fastcgi,
        https: !!sum.sslCert, redirectsToHttps: sum.redirectsToHttps, cert: sum.sslCert,
        laravelPath: sum.kind === 'php' && sum.root && /\/public\/?$/.test(sum.root) ? sum.root.replace(/\/public\/?$/, '') : null,
        adopted: adopted ? adopted.id : null,
      });
    }
    return out;
  }

  /** Take over an existing nginx file in place: nothing is rewritten, the panel just starts managing it. */
  async adopt(serverId, file, user) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.conf$/.test(String(file || '')) || this.isManaged(file)) throw httpError(400, 'Choose one of the existing nginx files');
    if (this.sites.some((x) => x.serverId === serverId && x.confFile === file)) throw httpError(409, 'That file is already managed by the panel');
    const host = this.servers.entry(serverId).host;
    const text = await this.readFile(host, `${this.config.nginxConfDir}/${file}`);
    if (text === null) throw httpError(404, 'File not found');
    const sum = summarizeFile(text);
    const valid = sum.names.filter((n) => HOST_RE.test(n));
    if (!valid.length) throw httpError(400, 'No domain names (server_name) found in that file');
    const [domain, ...aliases] = valid;
    this.validateOwnership(serverId, { domain, aliases });
    let tls = null;
    if (sum.sslCert) {
      const m = sum.sslCert.match(new RegExp(`^${this.config.letsencryptDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/live/([^/]+)/fullchain\\.pem$`));
      tls = m ? { certName: m[1], email: null, staging: false, adopted: true, issuedAt: null } : { external: true, certFile: sum.sslCert, keyFile: sum.sslKey || null, adopted: true };
    }
    const site = {
      id: crypto.randomUUID(), serverId, domain, aliases, adopted: true, confFile: file,
      upstream: { type: 'external', kind: sum.kind, root: sum.root, target: sum.proxy || sum.fastcgi },
      forceHttps: sum.redirectsToHttps, hsts: false, maxBodyMb: 10, customConfig: '', rawConfig: text.replace(/\n*$/, '\n'),
      tls, created: new Date().toISOString(), createdBy: user,
    };
    // the stored copy must equal the file byte for byte, otherwise "in sync" would lie
    site.rawConfig = text;
    this.sites.push(site);
    this.store.save();
    return site;
  }

  // ------------------------------------------------------------------ CRUD

  async create(serverId, input, user) {
    const v = cleanSite(input);
    if (v.upstream.type === 'none' && !(v.routes || []).length) throw httpError(400, 'Add at least one path, or choose what answers at /');
    this.validateOwnership(serverId, v);
    const site = {
      id: crypto.randomUUID(), serverId, aliases: [], forceHttps: true, hsts: false, maxBodyMb: 10, customConfig: '', ...v,
      tls: null, created: new Date().toISOString(), createdBy: user,
    };
    await this.apply(site); // validates against the real nginx before anything is saved
    this.sites.push(site);
    this.store.save();
    return site;
  }

  async update(id, input) {
    const site = this.find(id);
    const v = cleanSite(input, { partial: true });
    // a hand-written nginx file is never silently replaced: choosing a new target means switching back to a generated file
    if (site.rawConfig && v.upstream && v.rawConfig === undefined) throw httpError(409, 'This domain uses an nginx file that was written by hand, so changing where it points would have no effect. Switch it back to generated first (your original file is saved next to it).');
    if (v.domain && v.domain !== site.domain) throw httpError(400, 'The primary domain cannot be changed; add a new domain instead');
    if (site.rawConfig && v.routes !== undefined && v.rawConfig === undefined) throw httpError(409, 'This domain uses an nginx file that was written by hand, so extra paths would have no effect. Switch it to a generated configuration first.');
    this.validateOwnership(site.serverId, v, id);
    const next = { ...site, ...v };
    if (next.upstream.type === 'none' && !(next.routes || []).length) throw httpError(400, 'Add at least one path, or choose what answers at /');
    await this.apply(next);
    Object.assign(site, v);
    this.store.save();
    return site;
  }

  async remove(id, { removeCert = false, keepFile } = {}) {
    const site = this.find(id);
    // an adopted (hand-written) site is only forgotten by default: its nginx file is left exactly as it was
    if (!(site.adopted && keepFile !== false)) await this.removeConfig(site);
    if (removeCert && site.tls) await this.certDelete(site).catch(() => {});
    this.store.data.sites = this.sites.filter((s) => s.id !== id);
    this.store.save();
  }

  // ------------------------------------------------------------------ certificates (certbot / Let's Encrypt)

  async certInfo(site) {
    if (!site.tls) return null;
    const host = this.servers.entry(site.serverId).host;
    const r = await host.runPriv('openssl', ['x509', '-in', site.tls.certFile || `${this.certDir(site)}/fullchain.pem`, '-noout', '-enddate', '-issuer', '-subject', '-ext', 'subjectAltName']);
    if (!r.ok) return { present: false, error: (r.stderr || 'certificate file not readable').trim() };
    const end = (r.stdout.match(/notAfter=(.+)/) || [])[1];
    const issuer = (r.stdout.match(/issuer=(.+)/) || [])[1] || '';
    const names = (r.stdout.match(/DNS:[^\s,]+/g) || []).map((x) => x.slice(4));
    const validTo = end ? Date.parse(end) : NaN;
    return {
      present: true, validTo: Number.isFinite(validTo) ? validTo : null, daysLeft: Number.isFinite(validTo) ? Math.floor((validTo - Date.now()) / 86400000) : null,
      issuer: issuer.replace(/^.*O\s*=\s*/, '').replace(/,.*/, '').trim() || issuer.trim(), names, staging: !!site.tls.staging,
    };
  }

  async issue(id, { email, staging = false }) {
    const site = this.find(id);
    if (site.tls && site.tls.external) throw httpError(400, 'This domain uses a certificate the panel did not issue; manage it where you created it.');
    if (!/^[^\s@'"\\]+@[^\s@'"\\]+\.[A-Za-z]{2,}$/.test(String(email || ''))) throw httpError(400, 'A valid email address is required (Let\'s Encrypt sends expiry warnings there)');
    if (site.rawConfig && !site.rawConfig.includes('.well-known/acme-challenge')) {
      throw httpError(400, `This domain uses a manual nginx configuration without a /.well-known/acme-challenge/ location, so Let's Encrypt cannot validate it. Add:\n\nlocation ^~ /.well-known/acme-challenge/ { root ${this.config.acmeRoot}; }\n\n(or switch back to the generated configuration).`);
    }
    const host = this.servers.entry(site.serverId).host;
    const names = [site.domain, ...(site.aliases || [])];
    const args = ['certonly', '--webroot', '-w', this.config.acmeRoot, '--cert-name', site.domain, ...names.flatMap((n) => ['-d', n]),
      '--email', email, '--agree-tos', '--no-eff-email', '--non-interactive', '--deploy-hook', 'systemctl reload nginx'];
    if (staging) args.push('--staging');
    if (this.config.letsencryptDir !== '/etc/letsencrypt') args.push('--config-dir', this.config.letsencryptDir);
    await this.apply(site); // make sure port 80 currently serves the ACME challenge path
    const r = await host.runPriv('certbot', args, { timeout: 240000 });
    if (r.missing || /command not found/.test(r.stderr)) throw httpError(400, 'certbot is not installed on this server (Deploy → Prepare server)');
    const output = (r.stdout + '\n' + r.stderr).trim().slice(-6000);
    if (!r.ok) throw Object.assign(httpError(400, `Certificate request failed:\n${output.slice(-1800)}`), { output });
    site.tls = { certName: site.domain, email, staging: !!staging, issuedAt: new Date().toISOString() };
    try { await this.apply(site); } catch (e) { site.tls = null; throw e; }
    this.store.save();
    return { output, manual: !!site.rawConfig, certDir: this.certDir(site) };
  }

  async renew(id) {
    const site = this.find(id);
    if (!site.tls) throw httpError(400, 'No certificate to renew');
    if (site.tls.external) throw httpError(400, 'This certificate is not managed by certbot, so the panel cannot renew it.');
    const host = this.servers.entry(site.serverId).host;
    const args = ['renew', '--cert-name', site.tls.certName, '--force-renewal', '--non-interactive'];
    if (this.config.letsencryptDir !== '/etc/letsencrypt') args.push('--config-dir', this.config.letsencryptDir);
    const r = await host.runPriv('certbot', args, { timeout: 240000 });
    const output = (r.stdout + '\n' + r.stderr).trim().slice(-6000);
    if (!r.ok) throw Object.assign(httpError(400, `Renewal failed:\n${output.slice(-1800)}`), { output });
    await this.reload(host).catch(() => {});
    return { output };
  }

  async certDelete(site) {
    const host = this.servers.entry(site.serverId).host;
    const args = ['delete', '--cert-name', site.tls.certName, '--non-interactive'];
    if (this.config.letsencryptDir !== '/etc/letsencrypt') args.push('--config-dir', this.config.letsencryptDir);
    const r = await host.runPriv('certbot', args, { timeout: 60000 });
    if (!r.ok) throw httpError(400, (r.stderr || r.stdout).trim().slice(-800));
  }

  async removeCert(id) {
    const site = this.find(id);
    if (!site.tls) throw httpError(400, 'This domain has no certificate');
    const prev = site.tls;
    site.tls = null;
    try { await this.apply(site); } catch (e) { site.tls = prev; throw e; }
    await this.certDelete({ ...site, tls: prev, serverId: site.serverId }).catch(() => {});
    this.store.save();
  }

  // ------------------------------------------------------------------ status & diagnostics

  async nginxStatus(serverId) {
    const host = this.servers.entry(serverId).host;
    const [v, t, active, timer] = await Promise.all([
      this.nginxVersion(host).catch(() => null), this.nginxTest(host).catch((e) => ({ ok: false, output: e.message, missing: true })),
      host.run('systemctl', ['is-active', 'nginx']), host.run('systemctl', ['is-active', 'certbot-renew.timer']),
    ]);
    return {
      installed: !!v, version: v ? v.join('.') : null, configOk: t.ok, configOutput: t.output || '',
      active: active.stdout.trim() === 'active', renewalTimer: timer.stdout.trim() === 'active',
    };
  }

  async serverIps(serverId) {
    const e = this.servers.entry(serverId);
    const aws = this.servers.awsMeta(e);
    const ips = new Set();
    if (aws && aws.publicIp) ips.add(aws.publicIp);
    const addr = e.host.address;
    if (addr) {
      if (net.isIP(addr)) ips.add(addr);
      else { try { for (const ip of await dns.promises.resolve4(addr)) ips.add(ip); } catch { /* ignore */ } }
    }
    return [...ips];
  }

  async status(site) {
    const e = this.servers.entry(site.serverId);
    const [current, cert] = await Promise.all([this.readFile(e.host, this.confPath(site)), this.certInfo(site).catch((er) => ({ present: false, error: er.message }))]);
    let inSync = false;
    try { inSync = current !== null && current === await this.preview(site); } catch { /* ignore */ }
    return { configPresent: current !== null, inSync, certificate: cert };
  }

  async dns(site, opts = {}) {
    const ips = await this.serverIps(site.serverId);
    const names = [site.domain, ...(site.aliases || [])];
    const reports = [];
    const extra = this.config.dnsResolverFactory ? { resolverFactory: this.config.dnsResolverFactory } : {}; // test seam
    for (const n of names) reports.push(await dnsReport(n, { expectedIps: ips, includeRecords: n === site.domain, ...extra, ...opts }));
    return { serverIps: ips, reports };
  }

  async http(site, opts = {}) {
    opts = { ...(this.config.httpCheckOptions || {}), ...opts }; // test seam (ports / forced address)
    const ips = await this.serverIps(site.serverId);
    const viaDns = await httpReport(site.domain, opts);
    const direct = ips[0] ? await httpReport(site.domain, { ...opts, resolveTo: ips[0] }) : null;
    return { viaDns, direct, serverIps: ips };
  }

  async logs(site, kind, lines = 200) {
    if (!['access', 'error'].includes(kind)) throw httpError(400, 'kind must be access or error');
    const host = this.servers.entry(site.serverId).host;
    const n = Math.max(1, Math.min(2000, Number(lines) || 200));
    const r = await host.runPriv('tail', ['-n', String(n), `${this.config.nginxLogDir}/${site.domain}.${kind}.log`]);
    return { output: r.ok ? r.stdout : (r.stderr || 'No log file yet.').trim() };
  }
}

module.exports = { DomainManager, renderNginx, cleanSite, cleanRoutes, MAP_CONF, HOST_RE };
