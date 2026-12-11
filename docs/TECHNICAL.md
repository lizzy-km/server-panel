# Server Panel - Technical Document

How the app works, module by module: what each function or method does, why it is written that way, why the obvious alternative was not
used, and a flow chart for each feature and for the whole app. Flow charts are Mermaid diagrams: GitHub, VS Code (Markdown preview) and
most Markdown viewers render them.

**How to read it.** Start with Part 0 (the whole app on two pages). Then read Part 1 (the request pipeline, tenants, secrets) because every
feature runs through it. After that go to the part for the feature you care about. Each module section has the same layout: Role and
Collaborators, Data it owns, a function reference (`What it does | Why it is done this way | Why not / limits`), feature flow charts with
numbered walk-throughs that point at `file:line`, and Gotchas. Line numbers are as of the commit this document was written against and drift
as the code changes; the function and file names do not.

**Trust levels.** Reasons marked "(inferred)" are not written anywhere in the repository. Part 8 lists problems noticed while reading.

## Contents

- [Part 0 - The whole app at a glance](#part-0---the-whole-app-at-a-glance)
  - [0.1 What Server Panel is](#01-what-server-panel-is)
  - [0.2 Runtime topology](#02-runtime-topology)
  - [0.3 Directory map](#03-directory-map)
  - [0.4 Startup](#04-startup)
  - [0.5 The three operating modes](#05-the-three-operating-modes)
  - [0.6 One request, end to end](#06-one-request-end-to-end)
  - [0.7 Feature map (how the pieces collaborate)](#07-feature-map-how-the-pieces-collaborate)
  - [0.8 Tests (how the behaviour is pinned down)](#08-tests-how-the-behaviour-is-pinned-down)
  - [0.9 Glossary](#09-glossary)
- [Part 1 - Backend core: HTTP server, sessions, secrets, state](#part-1---backend-core-http-server-sessions-secrets-state)
  - [The big picture: three deployment shapes](#the-big-picture-three-deployment-shapes)
  - [server/index.js](#serverindexjs)
  - [server/config.js](#serverconfigjs)
  - [server/launch.js](#serverlaunchjs)
  - [server/lib/store.js](#serverlibstorejs)
  - [server/lib/state.js](#serverlibstatejs)
  - [server/lib/auth.js](#serverlibauthjs)
  - [server/lib/totp.js](#serverlibtotpjs)
  - [server/lib/vault.js](#serverlibvaultjs)
  - [server/lib/keys.js](#serverlibkeysjs)
  - [server/lib/argon2.js](#serverlibargon2js)
  - [server/lib/http.js](#serverlibhttpjs)
  - [Verification notes](#verification-notes)
- [Part 2 - Managed hosts and server operations](#part-2---managed-hosts-and-server-operations)
  - [host.js](#hostjs)
  - [servers.js](#serversjs)
  - [runner.js](#runnerjs)
  - [sys.js](#sysjs)
  - [ops.js](#opsjs)
  - [pkg.js](#pkgjs)
  - [power.js](#powerjs)
  - [swap.js](#swapjs)
  - [netcheck.js](#netcheckjs)
  - [aws.js](#awsjs)
- [Part 3 - App deployment](#part-3---app-deployment)
  - [3.0 Shared concepts (read this first)](#30-shared-concepts-read-this-first)
  - [3.1 `server/lib/presets.js` - framework presets](#31-serverlibpresetsjs---framework-presets)
  - [3.2 `server/lib/scripts.js` - bash generators](#32-serverlibscriptsjs---bash-generators)
  - [3.3 `server/lib/deploy.js` - `DeployManager`](#33-serverlibdeployjs---deploymanager)
  - [3.4 `server/lib/redeploy.js` - in-place Laravel re-deploy scripts](#34-serverlibredeployjs---in-place-laravel-re-deploy-scripts)
  - [3.5 `server/lib/laravel.js` - `LaravelManager`](#35-serverliblaraveljs---laravelmanager)
  - [3.6 `server/lib/compose.js` - `ComposeManager`](#36-serverlibcomposejs---composemanager)
  - [3.7 `server/lib/registry.js` - container registry logins](#37-serverlibregistryjs---container-registry-logins)
  - [3.8 `deploy/auto-update.sh` - update the panel from Git](#38-deployauto-updatesh---update-the-panel-from-git)
  - [3.9 `deploy/install-al2023.sh` - install/upgrade the panel on Amazon Linux 2023](#39-deployinstall-al2023sh---installupgrade-the-panel-on-amazon-linux-2023)
  - [3.10 `deploy/server-panel.service` - systemd unit](#310-deployserver-panelservice---systemd-unit)
  - [3.11 Docker packaging: `Dockerfile`, `docker-compose.yml`, `deploy/docker/*`](#311-docker-packaging-dockerfile-docker-composeyml-deploydocker)
  - [3.12 `start-panel.sh` - start from a checkout](#312-start-panelsh---start-from-a-checkout)
  - [3.13 Cross-feature gotchas](#313-cross-feature-gotchas)
- [Part 4 - Domains, DNS, security and backups](#part-4---domains-dns-security-and-backups)
  - [`server/lib/domains.js`](#serverlibdomainsjs)
  - [`server/lib/nginxparse.js`](#serverlibnginxparsejs)
  - [`server/lib/dnsprovider.js`](#serverlibdnsproviderjs)
  - [`server/lib/dnsmanager.js`](#serverlibdnsmanagerjs)
  - [`server/lib/security.js`](#serverlibsecurityjs)
  - [`server/lib/sshconfig.js`](#serverlibsshconfigjs)
  - [`server/lib/backups.js`](#serverlibbackupsjs)
  - [Browser-held secrets (`bv:` references) in `dnsmanager.js` and `backups.js`](#browser-held-secrets-bv-references-in-dnsmanagerjs-and-backupsjs)
- [Part 5 - Databases and the MySQL panel](#part-5---databases-and-the-mysql-panel)
  - [server/lib/databases.js](#serverlibdatabasesjs)
  - [server/lib/mysqlclient.js](#serverlibmysqlclientjs)
  - [server/lib/mysqlpanel.js](#serverlibmysqlpaneljs)
- [Part 6 - Frontend shell: public/app.js, index.html, style.css, browser vault](#part-6---frontend-shell-publicappjs-indexhtml-stylecss-browser-vault)
  - [public/index.html](#publicindexhtml)
  - [public/style.css (structure and tokens only)](#publicstylecss-structure-and-tokens-only)
  - [public/app.js](#publicappjs)
  - [public/browservault.js](#publicbrowservaultjs)
  - [public/cronlib.js](#publiccronlibjs)
  - [public/ports.js](#publicportsjs)
  - [public/pins.js](#publicpinsjs)
  - [public/cheatsheet.js and the "what does this button run" design](#publiccheatsheetjs-and-the-what-does-this-button-run-design)
  - [Gotchas and invariants](#gotchas-and-invariants)
- [Part 7 - Frontend feature pages](#part-7---frontend-feature-pages)
  - [7.0 Shared conventions (read this first)](#70-shared-conventions-read-this-first)
  - [7.1 `public/deploy.js` - Deploy pages (751 lines)](#71-publicdeployjs---deploy-pages-751-lines)
  - [7.2 `public/domains.js` - Domains pages (615 lines)](#72-publicdomainsjs---domains-pages-615-lines)
  - [7.3 `public/dns.js` - DNS & Email (311 lines)](#73-publicdnsjs---dns--email-311-lines)
  - [7.4 `public/mysql.js` - MySQL / MariaDB panel (386 lines)](#74-publicmysqljs---mysql--mariadb-panel-386-lines)
  - [7.5 `public/databases.js` - Databases (MariaDB / PostgreSQL) (251 lines)](#75-publicdatabasesjs---databases-mariadb--postgresql-251-lines)
  - [7.6 `public/backups.js` and `public/backupcover.js` - Backups (235 + 20 lines)](#76-publicbackupsjs-and-publicbackupcoverjs---backups-235--20-lines)
  - [7.7 `public/laravel.js` and `public/laravellog.js` - Laravel apps (339 + 35 lines)](#77-publiclaraveljs-and-publiclaravellogjs---laravel-apps-339--35-lines)
  - [7.8 `public/security.js` - Security (140 lines)](#78-publicsecurityjs---security-140-lines)
  - [7.9 `public/sshconfig.js` - SSH settings (106 lines)](#79-publicsshconfigjs---ssh-settings-106-lines)
  - [7.10 Cross-page interaction summary](#710-cross-page-interaction-summary)
- [Part 8 - Issues noticed while documenting](#part-8---issues-noticed-while-documenting)

## Part 0 - The whole app at a glance

### 0.1 What Server Panel is

Server Panel is a self-hosted web control panel for Linux servers. You open it in a browser, add one or more servers (over SSH), and then
manage them: processes, services, package updates, files, a terminal, Docker, nginx sites and HTTPS, DNS records, databases, backups, security
settings, and **deploying apps from Git** (Node, Next.js, Laravel/PHP, Go, Python, static sites, ...). Nothing is installed on the managed
servers: the panel connects over SSH (key authentication) and runs ordinary shell commands there.

Design choices that shape every file:

| Choice | Consequence |
|---|---|
| **Agentless over SSH** | Every feature is "build a shell script / command, run it on the server, parse the output". There is no daemon on the managed server. The cost is that each feature must be robust against different distros and permissions; scripts are written defensively (`set -eo pipefail`, `sudo -n`, idempotent steps). |
| **Zero npm dependencies at run time** | Only `ssh2` (and its 4 helpers) is needed, and it is **committed** in `node_modules/` so installs work on networks that block npm and the audited versions are what runs. Everything else (HTTP server, MySQL client, TOTP, argon2) is hand-written in `server/lib/`. |
| **Plain JavaScript frontend, no build step** | `public/*.js` are ordinary `<script>` files sharing globals (`h()`, `api()`, `modal()` ...). No bundler, no framework: the files you read are the files the browser runs. |
| **Single process, in-memory managers** | One Node process holds all state in memory and (optionally) in a JSON file. There is no database server for the panel itself. |
| **Stateless by default (browser keeps the data)** | In the default mode the panel writes nothing to disk: servers, secrets and settings live encrypted in the **browser's localStorage** and are handed to the panel's memory after the user types a passphrase. See 0.5. |

### 0.2 Runtime topology

```mermaid
flowchart LR
  subgraph Browser
    UI["public/*.js single page app"]
    BV["BrowserVault<br/>AES-GCM blob in localStorage"]
  end
  subgraph Panel["Panel process (Node)"]
    HTTP["server/index.js<br/>HTTP server and route table"]
    MG["Managers in server/lib<br/>deploy, domains, dns, databases, backups ..."]
    MEM["In-memory state<br/>store, vault key, audit ring"]
  end
  subgraph Managed["Managed servers (Linux)"]
    SSHD["sshd"]
    SYS["systemd, nginx, docker, mysql, certbot, cron"]
  end
  EXT["External APIs<br/>Cloudflare, Git hosts, S3"]
  UI -- "JSON over HTTP, cookie session" --> HTTP
  BV -. "state in, state out" .-> UI
  HTTP --> MG
  MG --> MEM
  MG -- "ssh2: exec, sftp, forwardOut" --> SSHD
  SSHD --> SYS
  MG -- "HTTPS" --> EXT
```

Walk-through:
1. The browser loads the static page (`public/index.html` + scripts) and talks to the panel only through `/api/*` JSON endpoints with a session cookie.
2. `server/index.js` authenticates the request, finds the right tenant (see 0.5), routes it to a handler, and the handler calls a manager from `server/lib/`.
3. Managers never touch managed servers directly: they ask a **host** object (`server/lib/host.js`) to run a command, which goes through one pooled SSH connection per server.
4. Third-party APIs (Cloudflare DNS, S3 uploads, Git clones that happen *on the managed server*) are reached over HTTPS.

### 0.3 Directory map

| Path | What lives there | Documented in |
|---|---|---|
| `server/index.js` | HTTP server, route table, request pipeline, startup (`main()`) | Part 1 |
| `server/config.js`, `server/launch.js` | Environment-variable configuration; double-click launcher that opens the browser | Part 1 |
| `server/lib/store.js, state.js, auth.js, totp.js, argon2.js, vault.js, keys.js, http.js` | Persistence, sessions, 2-step login, password hashing, secret encryption, SSH key handling, HTTP helpers | Part 1 |
| `server/lib/host.js, servers.js, runner.js, sys.js, ops.js, pkg.js, power.js, swap.js, netcheck.js, aws.js` | SSH hosts, server registry, command runner, system operations (processes, services, files, cron, docker ...) | Part 2 |
| `server/lib/deploy.js, scripts.js, presets.js, redeploy.js, laravel.js, compose.js, registry.js` and `deploy/` | App deployment engine, bash script generators, framework presets, installers | Part 3 |
| `server/lib/domains.js, nginxparse.js, dnsmanager.js, dnsprovider.js, security.js, sshconfig.js, backups.js` | nginx sites/HTTPS, DNS, firewall/SSH hardening, backups | Part 4 |
| `server/lib/databases.js, mysqlpanel.js, mysqlclient.js` | Database management and a hand-written MySQL client | Part 5 |
| `public/app.js, index.html, style.css, browservault.js, cronlib.js, ports.js, pins.js, cheatsheet.js` | Frontend shell, router, shared UI helpers, browser vault | Part 6 |
| `public/deploy.js, domains.js, dns.js, mysql.js, databases.js, backups.js, laravel.js, security.js, sshconfig.js ...` | Feature pages | Part 7 |
| `test/*.test.js`, `test/helpers.js` | Node test runner suites with a real `sshd` and shims | 0.8 |
| `Dockerfile`, `docker-compose.yml`, `deploy/*` | Ways to run the panel itself | Part 3 |

### 0.4 Startup

```mermaid
flowchart TD
  A["node server/index.js<br/>or start-panel.sh or launch.js"] --> B["main()"]
  B --> C["loadConfig from environment"]
  C --> D{"stateless and no admin user<br/>and non-loopback host<br/>and no PANEL_ALLOW_OPEN"}
  D -- "yes" --> X["refuse to start with a message"]
  D -- "no" --> E["createApp(config)"]
  E --> F["build stores, auth, vault<br/>and the base tenant of managers"]
  F --> G{"stateless"}
  G -- "yes" --> H["MemoryStore, MemoryAudit, temp work dir<br/>tenants created per browser later"]
  G -- "no" --> I["JsonStore panel.json, audit.log, master.key<br/>one tenant for everyone"]
  H --> J["auth.ensureSetupToken if no admin yet"]
  I --> J
  J --> K["http.createServer(handle)"]
  K --> L["listen host:port<br/>print URL and setup token"]
  L --> M["SIGINT or SIGTERM: closeAll, server.close"]
```

1. `main()` reads the environment (`PANEL_STATELESS` defaults to **true** only here; `loadConfig` itself defaults to false so tests keep data-dir behaviour).
2. A loginless panel (stateless without `PANEL_ADMIN_USER`) refuses to bind a non-loopback address unless `PANEL_ALLOW_OPEN=true`, because anyone who can reach the port could use the panel as an SSH relay.
3. `createApp` wires stores, auth and the managers; it returns `{ server, config, auth, ... }` so tests can start an app on port 0.

### 0.5 The three operating modes

| | **Stateless + loginless** (default via `main()`) | **Stateless + login** (`PANEL_ADMIN_USER/PASSWORD` set) | **Classic** (`PANEL_STATELESS=false`) |
|---|---|---|---|
| Where config lives | Encrypted in each browser (localStorage) | Same | `data/panel.json`, `audit.log`, `master.key` on the panel host |
| Accounts | None; every visitor gets a built-in admin session | One admin from the environment | Users created in the UI (setup token on first run), roles, 2-step login |
| Tenants | One in-memory tenant **per browser session** | Same | One shared tenant |
| Panel host management (`PANEL_ENABLE_LOCAL`) | Forced off | Allowed | Allowed |
| Webhooks / scheduled jobs | Only while that browser is unlocked | Same | Always |

A **tenant** is a bundle of `{store, audit, vault, servers, deploy, domains, dnsm, laravel, databases, compose, registry, sshconfig, mysqlp, security, backups}`.
In `server/index.js` those names are `Proxy` objects that forward to the tenant stored in an `AsyncLocalStorage` for the current request, so route
handlers read like single-user code while each browser stays isolated. Details and flow charts: Part 1.

### 0.6 One request, end to end

```mermaid
flowchart TD
  R["Browser fetch /api/..."] --> S["handle: find tenant from cookie hash<br/>als.run(tenant, handleInner)"]
  S --> P{"path starts with /api/"}
  P -- "no" --> ST["serve static file from public/"]
  P -- "yes" --> W{"POST /api/hooks/..."}
  W -- "yes" --> WH["webhook: find the tenant that owns the app<br/>verify token or HMAC, start deploy"]
  W -- "no" --> RT["match route by method and path"]
  RT -- "none" --> E404["404 or 405"]
  RT --> CS{"non GET"}
  CS -- "yes" --> CH["same-origin check and X-Panel-Request header"]
  CS -- "no" --> AU
  CH --> AU{"route permission"}
  AU -- "needs user, none" --> E401["401"]
  AU -- "needs admin, not admin" --> E403["403"]
  AU --> SG{"stateless and write and state not loaded"}
  SG -- "yes" --> E409["409 state-not-loaded"]
  SG -- "no" --> SC{"scoped route"}
  SC -- "yes" --> EN["servers.entry(?server=id, owner) gives ctx.srv"]
  SC -- "no" --> H
  EN --> H["handler runs the manager"]
  H --> OUT["JSON reply, X-Panel-Rev and X-Panel-State headers, optional Set-Cookie"]
```

### 0.7 Feature map (how the pieces collaborate)

```mermaid
flowchart TD
  subgraph Pages["Frontend pages"]
    P1["Dashboard, Processes, Services, Updates, Network, Logs, Cron, Files, Terminal"]
    P2["Deploy"]
    P3["Domains and DNS"]
    P4["Databases and MySQL"]
    P5["Backups"]
    P6["Docker and Compose"]
    P7["Security and SSH"]
    P8["Servers, Audit, Users"]
  end
  P1 --> OPS["ops.js, sys.js, pkg.js, power.js, swap.js"]
  P2 --> DEP["deploy.js + scripts.js + presets.js"]
  P2 --> LAR["laravel.js, redeploy.js"]
  P3 --> DOM["domains.js + nginxparse.js"]
  P3 --> DNS["dnsmanager.js + dnsprovider.js"]
  P4 --> DB["databases.js, mysqlpanel.js + mysqlclient.js"]
  P5 --> BK["backups.js"]
  P6 --> CMP["compose.js, registry.js, ops.js docker"]
  P7 --> SEC["security.js, sshconfig.js"]
  P8 --> SRV["servers.js, auth.js, store.js audit"]
  OPS --> HOST["host.js ssh or local"]
  DEP --> HOST
  LAR --> HOST
  DOM --> HOST
  DB --> HOST
  BK --> HOST
  CMP --> HOST
  SEC --> HOST
  DEP -. "port changed" .-> DOM
  DNS -. "A record for site" .-> DOM
  BK -. "dump" .-> DB
  BK -. "files of app" .-> DEP
  HOST --> SSH["ssh2 connection pool per server"]
```

### 0.8 Tests (how the behaviour is pinned down)

`npm test` runs `node --test "test/*.test.js"`. `test/helpers.js` provides `makeStack()` (a panel on a random port plus a **real `sshd`** on
localhost, started by `startSshd`, plus shims for `systemctl`, `nginx`, `docker` ...), `genKey`, `tmp`, `waitDeploy`, `makeRepo` (a local git
repo), and a fake Cloudflare server. Tests that need a real `sshd`/`git` are skipped when those are missing (`canTarget()`), which is why a run
reports skipped tests. Suites map to features: `deploy`, `frameworks`, `domains`, `domain-routes`, `site-routes-api`, `dns-api`, `backups`,
`databases`, `mysqlpanel`, `laravel*`, `redeploy`, `registry`, `compose*`, `security`, `sshconfig`, `permissions`, `twostep`, `setup-token`,
`stateless`, `private-servers`, `browservault`, `app-restore`, `self-deploy`, `vendor` (checks vendored dependencies contain no key material or binaries).

### 0.9 Glossary

| Term | Meaning |
|---|---|
| **Managed server / host** | A machine the panel controls over SSH. `host.kind` is `ssh`, or `local` for the machine the panel runs on. |
| **Private (browser-only) server** | A server whose credentials never touch the panel's disk: the browser holds them encrypted and registers them in memory after unlock. Ids start with `b-`. |
| **Scoped route** | A route that acts on one server, chosen with `?server=<id>`; the handler receives `ctx.srv`. |
| **Tenant** | One browser's isolated copy of all managers and state (stateless mode). |
| **Secret reference (`bv:<uuid>`)** | A placeholder stored in the panel config instead of a token/password; the real value is held in memory per owner and sent by the browser after unlock. |
| **Release** | A deployed build folder `<app>/releases/<id>`; `current` is a symlink to the live release; `shared/` keeps `.env`, data and persistent folders. |
| **Preset** | A framework recipe (install, build, start commands, serving mode, health path) chosen on the Deploy page. |
| **Mode** (of an app) | `service` (a process behind an nginx reverse proxy), `static` (build folder served by nginx), `php` (PHP-FPM). |
| **Manifest** | `.panel-app.json` written into each app folder so a re-added server can rediscover its apps. It never contains secrets. |


## Part 1 - Backend core: HTTP server, sessions, secrets, state

This part documents the process entry point and everything the other server modules stand on: the HTTP server and its route table (`server/index.js`), configuration (`server/config.js`), the double-click launcher (`server/launch.js`), persistence (`server/lib/store.js`, `server/lib/state.js`), accounts and sessions (`server/lib/auth.js`, `server/lib/totp.js`), secret encryption and the browser-held secret references (`server/lib/vault.js`), SSH key loading (`server/lib/keys.js`, `server/lib/argon2.js`) and HTTP helpers (`server/lib/http.js`).

Reading order for a newcomer: first "The big picture" (why the app has tenants, stateless mode and a no-login mode), then the request pipeline, then the per-file reference.

### The big picture: three deployment shapes

The panel manages *remote* Linux servers over SSH. Its own state (server list, SSH keys, apps, domains, DNS tokens, backup jobs ...) is sensitive, so the history of the code (git log) is the history of moving that state out of the panel host:

| Mode | Switch | Where state lives | Accounts | Introduced |
|---|---|---|---|---|
| Disk mode (original) | `PANEL_STATELESS=false` | `<dataDir>/panel.json` (`JsonStore`), `audit.log`, `master.key` (or `PANEL_SECRET`) | real users in `panel.json`, login + optional 2FA | first commit `f88593b` |
| Browser-only servers + browser-held secrets | per server / per secret | still `panel.json`, but chosen servers and secrets live only in the browser's `localStorage` vault and are pushed to panel **memory** after unlock | unchanged | `790245f`, `aacd5b0` |
| Stateless | default when started with `node server/index.js` (`main()` passes `stateless: true`); `PANEL_STATELESS=true` | **nothing on disk**; the browser keeps a passphrase-encrypted copy and hands it over after unlock; panel holds it in a per-session *tenant* in RAM | accounts in RAM only; `PANEL_ADMIN_USER`/`PANEL_ADMIN_PASSWORD` seed one admin | `5ceeb61` |
| Stateless + loginless | stateless and no `PANEL_ADMIN_USER` | same | none: one built-in admin `browser`; passphrase is the only gate | `7fe63af`, `b98837a` |
| Multi-browser stateless | (always, in stateless) | one tenant per signed-in session | shared across tenants, never exported | `1ac4e93` |

Why this design (from the commit messages and README "Stateless: nothing saved on the panel"):

- A panel that stores SSH private keys on disk is a high-value target; `master.key` next to `panel.json` only protects against leaking `panel.json` alone (comment at `server/lib/vault.js:6-13`). Keeping the encrypted copy in the browser means a stolen panel host or disk image yields nothing.
- The key that encrypts stored keys/tokens (`Vault.key`) is generated fresh in memory and travels *inside* the browser's encrypted state (`GET /api/state` returns `key`, `POST /api/state` calls `vault.setKey`). So a restart loses nothing: the browser re-hands state + key.
- Because nothing sensitive stays on the panel, accounts add little; the browser passphrase is the real gate, so the sign-in screen was removed (`7fe63af`). The consequence is that anyone reaching the port could use the panel as an SSH relay, so `main()` refuses to bind a non-loopback address without a login unless `PANEL_ALLOW_OPEN=true` (`server/index.js:1432-1438`).
- Several browsers share one panel (`1ac4e93`): the earlier "one owner at a time" design (still named in `test/stateless.test.js:3`) was replaced by tenants. Every handler is written against plain names (`store`, `servers`, `deploy` ...); those names are `Proxy` objects that resolve to the tenant of the request being served via `AsyncLocalStorage`. This avoided rewriting ~240 handlers to take a `tenant` argument (inferred from the structure and the comment at `server/index.js:58-60`).

### server/index.js

#### Role and collaborators

**Role.** Builds the whole application object (`createApp`), registers every HTTP route in a flat table, runs the request pipeline (`handle`/`handleInner`: headers, static files, webhooks, CSRF, auth, state guard, scoped-server lookup, error mapping) and starts listening (`main`). It contains almost no business logic; each handler validates input, calls a manager and writes an audit line.

**Collaborators.** Config: `server/config.js`. Persistence: `lib/store.js`. Accounts: `lib/auth.js`. Secrets: `lib/vault.js`. SSH server registry: `lib/servers.js` (`ServerRegistry`). Managers constructed per tenant (`makeTenant`, `server/index.js:79-107`): `DeployManager`, `DomainManager`, `DnsManager`, `LaravelManager`, `DatabaseManager`, `ComposeManager`, `RegistryManager`, `SshConfigManager`, `MysqlPanel`, `SecurityManager`, `BackupManager`. Stateless helpers: `ops`, `pkg`, `sys`, `swap`, `power`, `nginxparse`. The Files page's own `public/pins.js` is imported to validate pins (`server/index.js:26`). `server/launch.js` and the tests import `createApp`/`main`/`mergeEnvText`.

#### Data it owns

| Record | Where | Shape / notes |
|---|---|---|
| `defaults` (`server/index.js:50-52`) | `store.data` | `users[]`, `sessions{}`, `servers[]`, `apps[]`, `sites[]`, `deploys[]`, `laravel[]`, `registries[]`, `filePins{}`, `backups[]`, `dnsAccounts[]`, `dbconns[]`, `settings{alerts{cpu,mem,disk}}` |
| `tenantDefaults` (`:61`) | per-tenant `MemoryStore` | `defaults` minus `users` and `sessions` (accounts are shared and never exported) |
| user | `authStore.data.users[]` | `{id, username, role('admin'\|'viewer'), hash('scrypt$salt$hash'), created, lastLogin, totp?}` |
| session | `authStore.data.sessions[sha256(token)]` | `{userId, expires}`; the cookie holds the raw token, only its SHA-256 is stored |
| tenant | `tenants: Map<sessionHash, tenant>` (stateless only) | `{owner, lastUsed, store, audit, vault, servers, deploy, domains, dnsm, laravel, databases, compose, registry, sshconfig, mysqlp, security, backups, dispose()}` |
| `base` tenant | `base` | disk mode: *the* tenant. Stateless: the empty tenant every browser sees before loading its state |
| audit entry | `audit.write` | `{ts, user, ip, action, detail, server?}` (JSON lines in `audit.log`, or in-memory ring of 1000) |
| Cookie | `panel_session` | `HttpOnly; SameSite=Strict; Path=/` (+`Secure` when `PANEL_SECURE_COOKIES`); `Max-Age = sessionHours*3600` |

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `mergeEnvText(text, vars)` (`:38`) | Returns `.env` text with `KEY=value` lines replaced or appended; values containing whitespace, quotes, `#` or backslash are double-quoted and escaped. Leaves comments, order and other keys untouched. | Used by `POST /api/db/use-in-app` so "use this database in my Laravel app" edits only the DB_ keys. Replacement uses a function replacer (`() => line`) so `$` in a password is not interpreted by `String.replace`. | `k` is interpolated into a `RegExp` unescaped; callers only pass fixed `DB_*` keys. Not a full dotenv parser. |
| `createApp(overrides)` (`:48`) | Merges `loadConfig()` with overrides (tests pass `dataDir`, `stateless`, ...), builds stores, auth, vault, tenants, route table and the `http.Server`. Returns `{server, config, auth, store, audit, servers, vault, deploy, domains, dnsm, laravel, databases, mysql, security, backups, tenants, closeAll}` (`:1425`). Does **not** listen. | Separating creation from `listen` lets tests bind port 0 and call `closeAll()`. | The returned `store`, `servers` ... are the tenant proxies, not a concrete object; outside a request they resolve to `base`. |
| workDir setup (`:54-57`) | Stateless: `workDir = mkdtemp(os.tmpdir()/panel-work-)` removed on `exit`; disk mode: `workDir = dataDir`. | Deploy logs and DB safety dumps still need scratch files, but stateless promises "nothing under the data folder" (README, `test/stateless.test.js:32`). | Scratch is lost on exit; `process.once('exit')` does not run on SIGKILL, so the temp folder can leak then. |
| stores (`:62-63`) | `fileStore` = `JsonStore(panel.json)` in disk mode, null in stateless. `authStore` = `MemoryStore({users,sessions})` in stateless, else `fileStore`. | Accounts must outlive any one tenant but must not touch disk in stateless mode. | In stateless a restart forgets accounts, 2FA enrolments and sessions (README says so; the console prints a tip, `:1447`). |
| `authVault` (`:64`) | `Vault(dataDir, secret, {memory: stateless})`. Used only by `Auth` to encrypt TOTP secrets, and as the disk-mode tenant vault. | Accounts need an encryption key even though tenants have their own. | In stateless the TOTP key is random per process, so 2FA enrolment is lost on restart together with the account. |
| admin seeding (`:66`) | Stateless + `PANEL_ADMIN_USER`/`PANEL_ADMIN_PASSWORD` + no users -> `auth.createUser(..., 'admin')`. | Stateless has no persistent users, so the owner supplies one by env. | `createUser` enforces the 10-char password rule and throws at startup if the env password is too short. |
| loginless (`:69-74`) | `config.loginless = stateless && !adminUser`. Then forces `enableLocal=false` and creates the built-in admin `browser` with a random 24-byte password (`+'aA1'` to satisfy complexity) nobody ever sees. | Passphrase is the only gate; the panel host itself must never be manageable by an anonymous visitor (README). | The random password is discarded on purpose: `/api/login`, `/api/setup`, `/api/users*`, `/api/account*` are blocked in this mode (`:1397`). |
| `stateAlive(hash)` (`:77`) | True if a session with that hash exists and is not expired. | Used as `servers.sessionAlive` so private-server / held-secret sweeps drop things when the owning session ends. | Reads `authStore`, so it is correct for all tenants. |
| `makeTenant()` (`:79-107`) | Creates a bundle `t`: store (`MemoryStore(tenantDefaults)` or the shared `fileStore`), audit (`MemoryAudit` or `AuditLog`), vault (fresh in-memory `Vault` or `authVault`) and all managers wired to them. Sets `t.deploy.onPortChanged` (re-applies nginx sites that proxy to an app whose port changed, audit `site_apply` by `system`) and `t.dispose()` (closes MySQL tunnels and SSH connections). | One tenant = one isolated set of state + connections, so browser A can never see browser B's servers, tokens or audit. | `dispose` swallows `mysqlp.closeAll` errors. Disk mode never creates more than `base`. |
| `base`, `tenants`, `als`, `cur` (`:108-111`) | `base` = default tenant; `tenants` = Map by session hash; `als` = `AsyncLocalStorage`; `cur()` = store of the current async context or `base`. | Request-scoped tenant selection without passing arguments through every manager. | Anything run from a timer/background job outside `als.run` sees `base`, not the tenant that started it (managers hold direct references to their own tenant's objects, which is why they still work). |
| `tenantProxy(k)` (`:112-116`) | `Proxy` whose `get` returns `cur()[k][prop]` (functions bound to the real object), `set` writes through, `has` checks through. | Lets 240 handlers keep writing `servers.list(...)`, `store.data.x`. | `Object.keys`, spread or `JSON.stringify` of a proxy would not work (no `ownKeys` trap); the code never does that to the proxies. Binding means `this` is correct but a held method reference stays on the old tenant. |
| destructuring (`:117-119`) | Creates the 15 named proxies: `store, audit, vault, servers, deploy, domains, dnsm, laravel, databases, compose, registry, sshconfig, mysqlp, security, backups`. | Same names as the disk-mode code had before tenants. | -- |
| `tenantOf(token)` / `hasState(token)` (`:120-121`) | Looks up `tenants.get(sha(token))`; null when not stateless or no token. | Tenant key is the session hash, not the token, so the raw cookie never sits in a Map. | A new login = a new session = no tenant until state is handed over again. |
| `dropTenant(hash)` (`:122`) | Removes the tenant and calls `dispose()`. | Wipes servers, SSH connections, keys and tokens from RAM. | Idempotent. |
| `MAX_TENANTS = 200` (`:123`) | Cap used in `POST /api/state`. | Memory/connection bound on a panel anyone can reach in loginless mode (inferred). | Replacing your own tenant is allowed at the cap. |
| idle sweep (`:124-128`) | `setInterval` every 30 s (stateless only, `unref`'d): drop tenants whose session is not alive or whose `lastUsed` is older than `privateIdleMinutes` (default 240). | README: "idle wipes just that browser's state". `unref` so the timer never keeps the process alive. | `lastUsed` is bumped only in `handle()` for requests carrying a valid tenant cookie (`:1360-1361`). |
| `closeEverything` (`:129`) | Drops all tenants and disposes `base`. | Used by shutdown and by tests. | -- |
| `auth.ensureSetupToken()` (`:130`) | Pre-generates the setup token while no user exists. | So the console, launcher and `/api/session` can show it. | No-op when users exist. |
| `route`/`scoped` (`:136-137`) | Push `{method, p, perm, handler, scoped}` onto `routes`. `scoped` routes get `ctx.srv` from `?server=<id>`. | One flat table, exact `method + pathname` match, no router dependency or regex params. | Linear `routes.find` per request (about 240 entries) is cheap; no path parameters (ids go in query/body). |
| `q(ctx,k,d)` (`:139`) | Query-string getter with default. | -- | Returns strings only; handlers coerce. |
| `note(ctx, action, detail)` (`:140`) | `audit.write({user, ip, action, detail, server})`. `server` is `ctx.srv.host.name` for scoped routes. | Single place for the audit line shape. | `audit` is a tenant proxy, so the line lands in the current browser's audit. Never put secrets in `detail` (handlers log names, not values). |
| `appVersion` (`:147-151`) | `package.json` version plus ` · <short git sha>` via `git rev-parse` (3 s timeout) if the folder is a git checkout. | Commit `1df0a9c`/`6774ccf`: so a stale, not-restarted panel is obvious in the sidebar. | Computed once at startup: that is exactly the "which code is running" signal. |
| `runtimeHow` (`:153-158`) | Detects how the panel was started: env token -> `{how:'env'}`; systemd (cgroup + `INVOCATION_ID`) -> `{how:'systemd',unit}`; `/.dockerenv` -> docker; else terminal. | Setup screen tells the owner where to find the token (`d7a7d8e`). | Heuristic; failures are caught. |
| `sessionInfo(ctx)` (`:168`) | Returns `{setupRequired, setupHelp, user, features{exec,local,vault,stateless,loginless}, state{loaded,mine}, version}`. | One call tells the SPA which screen to show and which pages to hide. | `features.vault` is the vault source (`env`/`file`/`browser`). `state` only in stateless. |
| `handle(req,res)` (`:1359`) | Resolves the tenant from the cookie, bumps `lastUsed`, runs `handleInner` inside `als.run(tenant||base)`. | The ALS context must be set before any proxy is touched. | Tenant is resolved from the cookie alone, before auth; an expired cookie simply maps to no tenant. |
| `handleInner(req,res)` (`:1364`) | The pipeline, see the flow chart below. | -- | -- |
| `http.createServer` (`:1423-1425`) | `requestTimeout = 0`. | Long uploads/downloads (files, DB import) must not be cut; body size is limited by `readJson`/`readBody` limits instead. | Slow-loris style clients are not timed out at the HTTP layer. |
| `main()` (`:1428-1462`) | Safety refusal, creates app, listens, prints banner/tips, installs SIGINT/SIGTERM shutdown (`closeAll`, `server.close`, forced exit after 2 s `unref`'d timer). See flow charts. | Command-line panel is stateless by default. | Stateless is decided from env `PANEL_STATELESS` (default on); `loadConfig().stateless` default is false, so `createApp()` called directly (tests) is disk mode unless overridden. |

#### Route reference

Conventions: `perm` is `public` (no session), `user` (any signed-in account, so viewer or admin) or `admin`. **S** after the perm means the route is `scoped` (needs `?server=<id>`, resolves `ctx.srv`, see "Scoped routes" below). Every state-changing handler calls `note()` to write an audit line unless stated. Body limits are the `readJson` limit (default 2 MB). Line numbers point at the `route(`/`scoped(` call.

##### Session, setup, login, 2FA, password (`:159-252`)

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/session` (`:159`) | public | Returns `sessionInfo`. In loginless mode with no valid session: prunes, refuses with 429 when more than 500 sessions exist, otherwise creates a session for `openUser`, sets the cookie. | The SPA's first call. Loginless "login" happens here so no sign-in screen is needed (`b98837a`); the 500 cap limits memory growth by anonymous visitors. |
| POST `/api/setup` (`:177`) | public | 403 if users already exist. Throttle check; token compared with `safeEq` to `auth.setupToken`; wrong token -> `recordFailure` + 403 "Invalid setup token". Creates the first admin, clears the token (one-shot), creates a session, audit `setup`. | Prevents a stranger who reaches a fresh panel from claiming it; token is printed only on the console / launcher URL fragment. |
| POST `/api/login` (`:192`) | public | `auth.login(ip, username, password, code)`. Returns `{needs2fa:true}` when a code is still required, else sets the cookie and returns the public user. Failures audit `login_failed` (username truncated to 64 chars). | Two-step flow: first call without `code` learns whether 2FA is on. |
| POST `/api/logout` (`:207`) | user | Stateless: `dropTenant(sha(token))`. Always: `servers.dropOwner(hash)` (private servers + held secrets), `auth.destroySession`, clears cookie, audit `logout`. | Sign-out must wipe browser-held material from RAM. |
| POST `/api/account/2fa/start` (`:217`) | user | Re-verifies the account password (403 "Password is incorrect"), then `auth.beginTotp` -> `{secret, url}`. | Password re-check stops a hijacked session from enrolling its own authenticator. |
| POST `/api/account/2fa/enable` (`:222`) | user | `auth.enableTotp(user, code)` -> 10 recovery codes. Audit `two_step_on`. | Codes are shown once; only hashes are stored. |
| POST `/api/account/2fa/disable` (`:228`) | user | Requires password **and** a current code or recovery code. Audit `two_step_off`. | Both factors needed to remove the second factor. |
| POST `/api/users/2fa/reset` (`:236`) | admin | Disables 2FA of user `b.id` and revokes their sessions. Audit `two_step_reset`. | Lost-phone recovery by another admin. |
| POST `/api/account/password` (`:245`) | user | Verifies `current`, `auth.setPassword` (revokes *all* the account's sessions), then opens a fresh session for the caller. Audit `password_change`. | A password change must log out other devices but not the person who did it. |

##### Stateless state hand-over (`:254-279`)

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/state` (`:255`) | admin | Not stateless -> `{stateless:false}`. Else `{stateless:true, loaded, mine, rev, data: snapshot(store), key: vault.exportKey()}` when this session has a tenant. | The browser pulls the current state to re-encrypt it after each change (`rev` tells it when). |
| POST `/api/state` (`:260`) | admin | 400 unless stateless. Body up to 64 MB `{data, key}`. `data` must be an object (or null). 429 when `MAX_TENANTS` reached for a new session. Drops any existing tenant of this session, builds a new one, copies only keys present in `tenantDefaults`, applies `key` via `vault.setKey`, sets `owner`, bumps `rev`, registers it, `als.enterWith(t)` so the audit line and reply belong to the new tenant. Audit `state_load`. Returns `{ok, rev, key}`. | "Unlock": the browser decrypts its copy with the passphrase and gives it to the panel. Whitelisting keys stops a crafted blob from injecting `users`/`sessions` (they are not in `tenantDefaults`). |
| POST `/api/state/clear` (`:276`) | user | Stateless: drop this session's tenant. | "Lock panel". Exempt from the state-loaded guard. |

##### Managed servers and browser-only secrets (`:281-359`)

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/servers` (`:283`) | user | `servers.list(owner)` (shared servers plus this owner's private ones). | `owner = sha(token)`. |
| POST `/api/servers/private` (`:286`) | admin | `servers.registerPrivate(owner, body)` (256 KB). Audit `server_unlock` with name, user@host:port, fingerprint. | Browser decrypts a private server and registers it in panel RAM only. |
| POST `/api/servers/private/test` (`:292`) | admin | `servers.testPrivate` (connect test, nothing stored). | Test before saving. |
| POST `/api/servers/private/lock` (`:296`) | user | `servers.dropOwner(owner)`: drops that owner's private servers **and** held secrets. | Lock must not require admin and must work before state is loaded (exempt from guard). |
| POST `/api/secrets` (`:301`) | admin | `vault.hold(owner, id, value)` for one `{id,value}` or up to 500 `items`. Returns `{held}`. | Browser pushes `bv:<uuid>` secrets after unlock. |
| DELETE `/api/secrets?id=` (`:308`) | admin | `vault.release(owner,id)`. | Forget one held value. |
| POST `/api/secrets/referenced` (`:310`) | admin | Given `ids`, returns those whose id string occurs in `JSON.stringify(store.data)`; releases the rest. | Lets the browser prune orphaned vault entries. Substring test over the whole store is deliberately simple; an id mentioned in a free-text field would count as referenced (known looseness). |
| DELETE `/api/servers/private?id=` (`:318`) | admin | `servers.removePrivate`, `deploy.forgetServer`, drops `filePins[id]`. Audit `server_remove`. | Removal cleans dependent state. |
| POST `/api/servers/probe` (`:327`) | admin | `servers.probe(host,port)`: returns the SSH host-key fingerprint to confirm. | Trust-on-first-use confirmation before adding. |
| POST `/api/servers` (`:332`) | admin | `servers.create` (256 KB). Audit `server_add` with key fingerprint (never the key). | -- |
| PUT `/api/servers` (`:339`) | admin | `servers.update`; audit notes "key replaced" / "host key re-pinned". | -- |
| DELETE `/api/servers?id=` (`:346`) | admin | `servers.remove`, `deploy.forgetServer`, drop its pins. Audit `server_remove`. | -- |
| POST `/api/servers/test` (`:356`) | admin | `servers.test(id, owner)`. | -- |

##### Overview, metrics, alerts, processes, network (`:361-421`)

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/system` **S** (`:362`) | user | Host info + disks + AWS metadata + uptime from the sampler. | Dashboard. |
| GET `/api/metrics` **S** (`:370`) | user | `sampler.touch()` then history points with `t > since`. | Incremental polling; `touch` keeps the sampler alive while someone watches. |
| GET `/api/alerts` **S** (`:376`) | user | Compares latest CPU/mem and each disk with `settings.alerts`; disk >= 97% is `crit`. | -- |
| PUT `/api/alerts/thresholds` (`:389`) | admin | Validates cpu/mem/disk each 1-100, stores in `store.data.settings.alerts`. Audit `alert_thresholds`. | Not scoped: thresholds are global per tenant. |
| GET `/api/processes` **S** (`:404`) | user | `sys.processes`. | -- |
| POST `/api/processes/kill` **S** (`:405`) | admin | `sys.killProcess(pid, signal||SIGTERM)`. Audit `process_signal`. | -- |
| GET `/api/network/ports` **S** (`:411`) | user | `sys.listeningPorts`. | -- |
| POST `/api/network/reach` **S** (`:413`) | admin | Up to 40 distinct ports 1-65535; the panel opens a TCP connection to the server's public `address` (`netcheck.tcpReach`). 400 when the managed server is the panel host (no address). | Tests the firewall from outside; from the same host it would say nothing about the internet. |

##### Services, packages, Docker, registry, swap, Compose (`:423-589`)

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/services` **S** | user | `ops.listServices`. | |
| GET `/api/services/status` **S** | user | `ops.serviceStatus(unit)`. | |
| POST `/api/services/action` **S** | admin | `ops.serviceAction(unit, action)`; audit `service_<action>`. | |
| GET `/api/packages` **S** (`:434`) | user | `pkg.listUpdates` (`?refresh=1` forces a refresh). | |
| POST `/api/packages/upgrade` **S** | admin | Audit first (what will be upgraded, capped 20 names), then `pkg.startUpgrade` via `deploy.runner` (live job). | Audit before action so an attempt is recorded even if it fails. |
| GET `/api/packages/history` **S** | admin | `pkg.history`. | |
| GET `/api/docker` **S** | user | `ops.dockerOverview`. | |
| GET `/api/docker/logs` **S** | admin | Container logs (may contain secrets, so admin). | |
| POST `/api/docker/action` **S** | admin | start/stop/restart/remove via `ops.dockerAction`; audit `docker_<action>`. | |
| POST `/api/docker/run` **S** | admin | `ops.dockerRun`; audit `docker_run` or `docker_create` when `start===false`. | |
| POST `/api/docker/image/remove` **S** | admin | `ops.dockerRemoveImage`; audit `docker_rmi`. | |
| POST `/api/docker/image` **S** (`:465`) | admin | `action` must be `pull` or `build`; connects, runs a script as a background job via `deploy.runner.run`, returns `{id}` for the log viewer. 30 min timeout. | Long jobs return immediately and stream through `GET /api/jobs/log`. |
| GET `/api/docker/stats` **S** | user | `dockerStats`; `withTop` (process list) only for admins. | Process list leaks command lines. |
| POST `/api/docker/exec` **S** (`:477`) | admin | 403 when `PANEL_ENABLE_EXEC=false`; audit includes container, user and the first 500 chars of the command; runs `ops.dockerExec`. | Audit *before* execution. |
| GET `/api/docker/limits` **S** | admin | `ops.dockerLimits`. | |
| POST `/api/docker/update` **S** | admin | `docker update` limits/restart policy; audit lists changed keys. | |
| POST `/api/docker/probe` **S** | admin | Port test for a container; audit verdict code. | |
| GET `/api/docker/df` **S** | user | Disk usage. | |
| POST `/api/docker/prune` **S** | admin | Prune images/containers/cache/system; audit target and reclaimed. | |
| GET `/api/docker/volumes` **S** / `/volumes/sizes` **S** (admin) / `/networks` **S** | user / admin / user | Lists; sizes are slow so admin only (inferred). | |
| GET `/api/docker/inspect` **S** | admin | `docker inspect` of a kind/name. | |
| POST `/api/docker/volume` **S**, `/api/docker/network` **S** | admin | Create/remove/prune; audit action and name. Volume prune says whether named volumes were included. | |
| GET `/api/registry/saved` | admin | `registry.list()` (no secrets). | |
| POST `/api/registry/saved` | admin | Save a registry login (secret sealed). Audit `registry_save`. | |
| POST `/api/registry/saved/delete` | admin | Forget a saved login. Audit `registry_forget`. | |
| GET `/api/registry/logins` **S** | admin | Which registries the server is logged in to. | |
| POST `/api/registry/login` **S** (`:536`) | admin | Logs the server in using either `savedId` (secret from `registry.secretOf`) or the posted credential; optional `remember` saves it. Audit `registry_login` (+ `registry_save`). | Secret goes over stdin only, never logged or returned. |
| POST `/api/registry/logout` **S** | admin | `registry.logout`. | |
| GET `/api/swap` **S** | user | `swap.status`. | |
| POST `/api/swap/create` **S**, `/api/swap/remove` **S** | admin | Run a script as a background job (`swapJob`, 15 min); `checkSize` validates MB. Returns `{id}`. | Low-memory servers freeze; one-click swap (`49ee72f`). |
| GET `/api/compose` **S**, `/api/compose/ps` **S** | user | List projects / services. | |
| GET `/api/compose/file` **S**, PUT `/api/compose/file` **S** (1 MB) | admin | Read/save yaml + env; `create:true` makes a new project. Audit `compose_create`/`compose_save`. | |
| GET `/api/compose/logs` **S** | admin | Per-service logs. | |
| POST `/api/compose/action` **S** (`:578`) | admin | up/down/pull/build/restart/delete as background job; checks `compose.isManaged`; `removeVolumes` only when strictly `true`. | Destructive volume removal must be explicit. |

##### Files, pins, logs, cron, terminal (`:591-680`)

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/files/pins` **S** / PUT `/api/files/pins` **S** | admin | Per-server pinned files grouped; PUT validates with the same `pins.pinsValidate` the page uses, stores `filePins[serverId]`. Audit `files_pins`. | Shared validator = what is stored follows the page's rules. |
| GET `/api/files/list`, `/read` **S** | admin | `srv.files.list/read`. | Files expose secrets, admin only. |
| PUT `/api/files/write` **S** (8 MB) | admin | Write; audit `file_write`. | |
| POST `/api/files/mkdir`, `/rename`, `/delete`, `/chmod` **S** | admin | Corresponding file ops; audit with paths. | |
| POST `/api/files/upload` **S** | admin | Streams `ctx.req` into `files.upload`, limit `maxUploadBytes` (default 200 MB). | Streaming, not buffering. |
| GET `/api/files/download` **S** | admin | Writes headers itself, pipes the stream, returns `undefined`; `Content-Disposition: attachment; filename*=UTF-8''...`. Stream error destroys the response. | The pipeline checks `res.headersSent` and skips the JSON reply (`:1407`). |
| GET `/api/logs/sources`, `/logs/file`, `/logs/journal` **S** | admin | Log listing and tail/search. | Logs may contain secrets. |
| GET `/api/cron` **S** / PUT `/api/cron` **S** | admin | Read / write crontab; audit `crontab_write`. | |
| POST `/api/exec` **S** (`:672`) | admin | 403 if exec disabled; `command` must be a non-empty string <= 10000 chars; optional `cwd` must match `^/[^\0\r\n]{0,500}$`; audit with first 500 chars; `host.runShell(command, {timeoutMs, cwd, trackCwd:true})`. | Terminal remembers `cd`. Comment: a shell is a shell, it is not confined to the file manager root. |

##### Deploy: provisioning, apps, releases (`:683-813`)

Helpers: `inServer(ctx, rec)` -> 404 "Unknown app on this server" if `rec.serverId !== ctx.srv.id`; `appOf`; `isAdmin`. These guard against using an id from another server through the current `?server=`.

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/provision/status` **S** | user | Which tools (git, node, nginx, php ...) are installed. | |
| POST `/api/provision/install` **S** | admin | `deploy.install(serverId, tools, user, {replacePhp})`. Audit `provision_install`. | |
| GET `/api/jobs/log` (`:695`) | admin | Job id must match `^[A-Za-z0-9-]{8,64}$` (400); returns log from `offset`; if it is a Laravel redeploy, adds `deploy:{status,hint}`. Not scoped: jobs are looked up by id. | Id validation keeps user input out of file paths. |
| GET `/api/presets` | user | Public framework presets. | |
| POST `/api/apps/detect` **S** | admin | Detect framework from a repo URL. | |
| GET `/api/apps` **S** | user | App list (admin sees more fields via `publicApp`) + default base dir. | Viewers must not see tokens/env names (inferred from the `admin` option). |
| GET `/api/apps/discover` **S** | admin | Apps found on the server but not known to the panel. | |
| POST `/api/apps/sync` **S** | admin | Automatic restore of apps found on a (re-added) server; audit `app_restore (automatic)` only if something restored. | `00741b8`, `494f30b`. |
| POST `/api/apps/restore` **S** | admin | Restores up to 50 selected items, each coerced to strings. | |
| POST `/api/apps` **S** (256 KB) | admin | `deploy.create`, optional `env`. Audit `app_create`. | |
| GET `/api/apps/detail` **S** | user | App + service status + releases + last 30 deploys + webhook URL (admin only, built from `PANEL_PUBLIC_URL` or `x-forwarded-proto`/`Host`) + sites pointing at it. | |
| PUT `/api/apps` **S** | admin | Updates, writes the manifest on the server, and if framework shape (framework, spa, outputDir) changed regenerates this app's non-raw nginx sites; failures become `siteWarnings`. | nginx config depends on framework (`cc28f18`). |
| DELETE `/api/apps` **S** | admin | `deploy.remove`, optional `deleteFiles=1`. | |
| PUT `/api/apps/env` **S** (512 KB) | admin | Set/remove vars (value `null` removes). Audit counts only. | Values never logged. |
| GET `/api/apps/env` **S** | admin | Returns decrypted vars; audit `env_view` "(values revealed)". | Revealing is itself an audited action. |
| POST `/api/apps/env/save` **S**, `/api/apps/env/apply` **S** | admin | Replace whole env; apply to running service. | |
| POST `/api/apps/webhook` **S** | admin | Rotate/enable (`enabled !== false`) or disable the deploy webhook. | |
| POST `/api/apps/deploy` **S**, `/rollback` **S**, `/service` **S** | admin | Manual deploy (optional `ref`), rollback to release, start/stop/restart service. | |
| GET `/api/apps/logs` **S**, `/api/deploys/log` **S** | admin | Service logs; deploy log by id (404 if on another server). | |

##### Domains, nginx, certificates (`:815-899`)

`siteOf(ctx,id)` mirrors `appOf` (404 "Unknown domain on this server").

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/nginx/status` **S** | user | nginx state. | |
| POST `/api/nginx/reload` **S** | admin | Runs `nginx -t` first; invalid config -> 400 with output and **no reload**. | Never reload a broken config. |
| GET `/api/nginx/files` **S**, `/nginx/file` **S** | admin | List / read conf files. | |
| PUT/DELETE `/api/nginx/file` **S** | admin | Save (1 MB) / delete a conf file. Audit. | |
| GET `/api/nginx/discover` **S**, POST `/api/sites/adopt` **S** | admin | Find hand-written sites and adopt one. | `cb8b13b`. |
| GET `/api/sites` **S** | user | `domains.list(serverId, admin)`. | |
| POST `/api/sites/inspect-folder` **S** | admin | Detect what a folder serves. | |
| POST/PUT/DELETE `/api/sites` **S** | admin | Create / update (both return `warnings` from `accessWarnings`, errors swallowed to `[]`) / delete (`removeCert=1`, `deleteFile=1`). | |
| GET `/api/sites/detail` **S** | user | Site + status. | |
| GET `/api/sites/diagnose` **S**, POST `/api/sites/fix-fpm-socket` **S** | admin | Diagnostics; one-click PHP-FPM socket permission fix. | `777c804`. |
| GET `/api/sites/config` **S**, POST `/api/sites/apply` **S** | admin | Preview generated nginx config / apply it. | |
| POST `/api/sites/cert/issue` **S**, `/renew` **S**, `/remove` **S** | admin | Let's Encrypt issue (optional `staging`), renew, remove. Audit before issue. | |
| GET `/api/sites/dns` **S**, `/api/sites/http` **S** | user | DNS / HTTP checks for a site. | |
| GET `/api/sites/logs` **S** | admin | access/error log. | |

##### DNS & Email (`:900-955`)

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET/POST/DELETE `/api/dns/accounts` | admin | List accounts and providers (`cloudflare`); add (token sealed); remove. | Not scoped: accounts are per tenant. |
| GET `/api/dns/zones`, `/api/dns/records` | admin | Zones of all accounts; records of `?account&zone`. | |
| POST/PUT/DELETE `/api/dns/records` | admin | Create/update/delete a record. | |
| POST `/api/dns/subdomain` **S** (64 KB) | admin | Assign subdomain -> app/folder: DNS record + nginx site. | Needs a server, hence scoped. |
| GET `/api/dns/subdomains` **S** | admin | Subdomains on this server. | |
| GET `/api/dns/health` **S** | admin | Validates the domain with a regex (400), fetches zone name servers and mail status if account+zone given, runs `dnsm.health`. | |
| GET `/api/mail`; POST `/api/mail/enable`, `/api/mail/rules`, `/api/mail/resend`; DELETE `/api/mail/rules`; PUT `/api/mail/catchall` | admin | Cloudflare email routing: state, enable, forward rules, destination re-send, catch-all. Rule creation audits either `mail_rule` or `mail_destination`. | |

##### Laravel (`:961-1026`)

`lvOf` mirrors `appOf` (404 "Unknown Laravel app on this server"); `lvSites` finds the sites whose document root is the app's `public` folder (raw configs parsed with `summarizeFile`, or `php` upstream, or a route).

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/laravel` **S**, `/api/laravel/detail` **S** | user | List with linked sites; detail with artisan command labels. | |
| POST `/api/laravel/inspect` **S**, POST `/api/laravel` **S**, DELETE `/api/laravel` **S** | admin | Inspect a folder, adopt an existing install, forget it (server files untouched, stated in audit). | |
| POST `/api/laravel/artisan` **S** | admin | Whitelisted artisan command; audit before running. | |
| POST `/api/laravel/redeploy/preview` **S** | admin | Dry-run diff of a re-deploy; non-HTTP errors become 400. | `445df93`. |
| POST `/api/laravel/redeploy` **S** | admin | Starts re-deploy/rollback as a job; passes the first linked site as health check target; returns `{id}`. | |
| POST `/api/laravel/fpm` **S** | admin | PHP-FPM unit action. | |
| GET `/api/laravel/logfiles` **S**, `/logs` **S** | admin | Log files and tail/search. | |
| GET/PUT `/api/laravel/env` **S** | admin | Read `.env` (audit `env_view`) / write with `apply` and `force` (APP_KEY override audited). | |

##### Databases, DB-to-app, backups (`:1028-1163`)

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| GET `/api/db/status`, `/api/db/overview` **S** | admin | Engines present; databases/users for an engine. | |
| POST/DELETE `/api/db/databases` **S** | admin | Create (optionally with user) / drop (typed `confirm`). | Destructive calls carry a confirmation string. |
| POST `/api/db/users`, `/users/password`, `/grant` **S**; DELETE `/api/db/users` **S** | admin | User management and grants; audit never includes passwords. | |
| POST `/api/db/export` **S**, GET `/api/db/download` **S**, POST `/api/db/import` **S** | admin | Dump to a server file, stream it, import an uploaded dump (safety dump reported). | |
| POST `/api/db/use-in-app` **S** | admin | Builds `DB_*` vars (`DatabaseManager.connectionEnv`), validates names `^[A-Za-z][A-Za-z0-9_]{0,31}$` and a non-empty password; for `target.type==='laravel'` merges into `.env` with `mergeEnvText` (optional apply), else `deploy.setEnv`. | "so nobody has to copy a password around". |
| GET/POST/DELETE `/api/backups` **S**, POST `/api/backups/update`, `/run`, `/verify`, `/restore` **S**, GET `/api/backups/runs`, `/download` **S**, DELETE `/api/backups/runs` **S** | admin | Backup jobs (systemd timers on the server): list with timer state, last run, S3 check, disk; CRUD; run now; verify a file (audit says `DAMAGED` if bad); stream a download; delete a run; restore (optionally in place). `jobOf` -> 404 if on another server. | |

##### Power, SSH config, security, MySQL, users, audit (`:1165-1356`)

| METHOD path | perm | What it does | Why |
|---|---|---|---|
| POST `/api/server/reboot` **S** | admin | Requires `confirm` equal to the server name (400), then `power.reboot`. | Typed confirmation. |
| GET `/api/ssh/config` **S**, POST `/api/ssh/settings` **S**, GET/PUT/DELETE `/api/ssh/file` **S**, GET/POST/DELETE `/api/ssh/keys` **S** | admin | sshd settings and drop-in files, authorised keys; settings change is one verified transaction with server-side rollback. | `6dfd6be`. |
| GET `/api/security` **S**; POST `/api/security/ssh`, `/firewall`, `/fail2ban`, `/auto-updates` **S** | admin | Checkup and tools. | `ef48d1b`. |
| `/api/mysql/*` (about 33 routes, `:1237-1317`) | admin | Not scoped: connections (`dbconns`) are tenant records; `?id=` selects the connection via helper `my(ctx)` (validates it exists). CRUD of connections, test, local detection, info/variables/processes/kill, databases, tables, structure, table actions, browse, row insert/update/delete, SQL console (4 MB), export (streamed gzip), import (`.sql`/`.sql.gz`, gunzip limited to 1 GB), users, grants. | `5c5300f`. Export writes headers first and on a mid-stream failure appends `-- EXPORT FAILED: ...` to the dump (comment at `:1292`: first chunk is built before the headers so a connection error is a normal error response). |
| GET `/api/users` | admin | Public user list (with session counts). | |
| POST `/api/users` | admin | Create user (default role `viewer`). | |
| POST `/api/users/password` | admin | Reset a password (revokes that user's sessions). | |
| POST `/api/users/role` | admin | Not on yourself (400). | Prevents self-lock-out; last admin also protected in `Auth.setRole`. |
| POST `/api/users/signout` | admin | Revoke sessions of another user (400 for self). | |
| DELETE `/api/users` | admin | Delete user (not yourself; not the last admin). | |
| GET `/api/audit` | admin | `audit.tail(min(1000, limit))`. | |

##### Scoped routes

Routes registered with `scoped` resolve `ctx.srv = servers.entry(?server, owner)` (`:1404`): the server id from the query string and the caller's owner hash (so a private server is found only for its owner). Unknown id raises the `ServerRegistry` error (404-style). Every scoped handler then uses `ctx.srv.host` (SSH wrapper), `ctx.srv.sampler`, `ctx.srv.files`, `ctx.srv.logs`. Record ids inside the request (app, site, job) are additionally checked with `inServer`/`siteOf`/`lvOf`/`jobOf` so an id of another server cannot be used.

#### Feature flows

##### 1. Request pipeline

```mermaid
flowchart TD
  A["http request"] --> B["handle: tenant from cookie hash"]
  B --> C["als.run tenant or base"]
  C --> D["handleInner: security headers"]
  D --> E{"path starts with /api/ ?"}
  E -->|"no"| F{"GET or HEAD ?"}
  F -->|"no"| F1["405"]
  F -->|"yes"| G["serveStatic from public"]
  G -->|"missing"| G1["404 JSON"]
  E -->|"yes"| H{"POST /api/hooks/ ?"}
  H -->|"yes"| I["read raw body 1 MB, find tenant owning app"]
  I --> I1["deploy.webhook: token or HMAC"]
  I1 --> I2["audit webhook, reply"]
  H -->|"no"| J["find route by method and path"]
  J -->|"none"| J1["404, or 405 if path exists"]
  J --> K{"method not GET ?"}
  K -->|"yes"| L["Origin host must equal Host, header X-Panel-Request must be 1"]
  K -->|"no"| M
  L --> M{"loginless and account paths ?"}
  M -->|"yes"| M1["404 no accounts"]
  M -->|"no"| N{"perm not public and no user ?"}
  N -->|"yes"| N1["401"]
  N -->|"no"| O{"perm admin and role not admin ?"}
  O -->|"yes"| O1["403"]
  O -->|"no"| P{"stateless, write, state not loaded ?"}
  P -->|"yes"| P1["409 reason state-not-loaded"]
  P -->|"no"| Q["scoped: ctx.srv = servers.entry"]
  Q --> R["run handler"]
  R --> S["rev and state headers, Set-Cookie, JSON 200"]
```

1. `handle` (`server/index.js:1359`) reads only the cookie to pick the tenant, bumps `lastUsed`, enters `als.run`.
2. `handleInner` (`:1364`) always applies `SECURITY_HEADERS` (`lib/http.js:11`: nosniff, frame DENY, same-origin referrer, COOP, strict CSP `default-src 'self'` with no inline script/style) and builds `ctx` including `user = auth.userFromToken(token)`.
3. Non-API paths are static: only GET/HEAD, otherwise 405; `serveStatic` returns false for traversal/missing -> 404 JSON (`:1371-1375`).
4. Webhooks (`:1379-1387`) bypass cookie auth **and** the CSRF header: they authenticate by secret URL token or GitHub HMAC inside `deploy.webhook`. The body is read raw (needed for HMAC), then the tenant that owns the app id is found among `base` + all tenants and the call runs inside that tenant's ALS context. Audit user is `webhook`.
5. Route lookup is exact `method + pathname`; unknown path 404, known path with other method 405 (`:1388-1389`).
6. CSRF (`:1391-1396`) for every non-GET: if `Origin` is present its host must equal `Host` (403 "Cross-origin request blocked"), and `X-Panel-Request: 1` must be present (403). A cross-site form cannot set a custom header; `SameSite=Strict` is the second layer.
7. Loginless mode hides account endpoints (`/api/(users|account|login|setup)` prefix, 404) (`:1397`).
8. Auth guard (`:1398-1399`): 401 without user, 403 for non-admin on admin routes.
9. State-loaded guard (`:1400-1403`): in stateless mode a signed-in non-GET request (except `state`, `logout`, `servers/private/lock` prefixes and `public` routes) needs a tenant, else 409 with `reason: 'state-not-loaded'`, because a change would only exist in RAM and vanish on restart without ever reaching the browser's encrypted copy.
10. Scoped routes resolve the server (`:1404`). Handler runs; if a handler wrote its own response (`res.headersSent`, downloads) the pipeline stops (`:1407`).
11. Reply: stateless adds `X-Panel-Rev` (tenant's `store.rev`, so the browser knows when to pull state) and `X-Panel-State: mine|none`; cookies are set from `ctx.setCookie`/`ctx.clearCookie`; body is `result ?? {ok:true}` (`:1409-1413`).
12. Errors (`:1414-1420`): status from `err.status`, else ENOENT 404, EACCES/EPERM 403, EEXIST 409, else 500. 500 logs the real error to the console but returns only "Internal server error". `err.reason` is passed through as `reason` (used by `vault-locked` and `state-not-loaded`). If headers already went out, the socket is destroyed.

##### 2. Login, session, loginless session

```mermaid
flowchart TD
  A["POST /api/login"] --> B["checkThrottle by IP"]
  B -->|"locked"| B1["429 try again in N s"]
  B --> C["find user, always run scrypt (dummy hash if unknown)"]
  C -->|"bad"| D["recordFailure, audit login_failed, 401"]
  C -->|"ok"| E{"2FA enabled ?"}
  E -->|"no code sent"| E1["return needs2fa"]
  E -->|"code sent"| F{"TOTP or recovery code valid ?"}
  F -->|"no"| D
  F -->|"yes or no 2FA"| G["clear failures, createSession"]
  G --> H["store sha256 of token, Set-Cookie panel_session"]
```

```mermaid
flowchart TD
  A["GET /api/session without valid cookie"] --> B{"loginless ?"}
  B -->|"no"| C["user null: SPA shows login or setup"]
  B -->|"yes"| D["prune expired sessions"]
  D --> E{"more than 500 sessions ?"}
  E -->|"yes"| E1["429 too many open sessions"]
  E -->|"no"| F["createSession for built-in admin browser"]
  F --> G["Set-Cookie, reply state loaded false"]
  G --> H["SPA unlocks vault and POST /api/state"]
```

Walk-through: `POST /api/login` (`server/index.js:192`) -> `Auth.login` (`lib/auth.js:133`): throttle, user lookup (case-insensitive), `verifyPassword` against the real hash or `DUMMY_HASH` so the response time does not reveal whether the username exists (`auth.js:41-42,136`), 2FA branch (`auth.js:141-147`; a wrong code is counted as a failure and carries `needs2fa:true` so the UI stays on the code field), success clears the IP's failure count and `createSession` (`auth.js:195`) stores `sha256(token)` with an expiry. In loginless mode `GET /api/session` (`:159-167`) does the same without credentials. If the cookie is lost (restart, expiry, cleared) the SPA simply calls `/api/session` again and re-hands its state (`b98837a`).

##### 3. Stateless multi-tenant state lifecycle

```mermaid
flowchart TD
  A["browser unlocks local vault with passphrase"] --> B["POST /api/state data and key"]
  B --> C{"tenant cap 200 reached for a new session ?"}
  C -->|"yes"| C1["429"]
  C -->|"no"| D["dropTenant of this session if any"]
  D --> E["makeTenant: MemoryStore, new Vault, managers"]
  E --> F["copy only keys listed in tenantDefaults"]
  F --> G["vault.setKey from browser key"]
  G --> H["tenants.set sessionHash, als.enterWith"]
  H --> I["audit state_load, reply rev and key"]
  I --> J["every later change bumps store.rev"]
  J --> K["response header X-Panel-Rev"]
  K --> L["browser GET /api/state, re-encrypts, saves localStorage"]
  H --> M["sweep every 30 s"]
  M --> N{"session dead or idle over privateIdleMinutes ?"}
  N -->|"yes"| O["dropTenant: dispose managers, close SSH and tunnels"]
  P["POST /api/logout or /api/state/clear"] --> O
```

1. Unlock: browser POSTs its decrypted state and the panel key (`:260-275`). The body can be 64 MB.
2. Isolation: each session hash has its own `makeTenant()` result (`:79`); `tenants` is keyed by `sha(token)` (`:120`).
3. Replacement semantics: loading again drops the old tenant first (`:266`), so a re-unlock is a clean slate.
4. Change tracking: `MemoryStore.save()` increments `rev` (`lib/store.js:48`); the pipeline exposes it as `X-Panel-Rev` (`:1409`); `GET /api/state` returns `data` through `snapshot()` (`lib/state.js:9`), which omits `users` and `sessions`.
5. Wipe triggers: lock (`/api/state/clear`, `:276`), logout (`:207`), session expiry or idle (`:124-128`), restart (RAM gone, browser re-hands the state).
6. Webhooks: `handleInner` looks through every tenant for the app id (`:1383`); if nobody has unlocked, the owner is `base` (empty) so the hook cannot find the app (README: "while nobody has unlocked the panel it manages nothing").

##### 4. Secret references `bv:<uuid>` (hold / seal / reveal)

```mermaid
flowchart TD
  A["browser vault unlocked"] --> B["POST /api/secrets id bv:uuid value"]
  B --> C["vault.hold owner id value: memory only"]
  C --> D["user saves DNS token or DB password"]
  D --> E["manager calls vault.seal"]
  E --> F{"isRef ?"}
  F -->|"yes"| G["reveal to check it is held, store the ref string"]
  F -->|"no"| H["AES-256-GCM encrypt, store v1.blob"]
  G --> I["later use: vault.reveal or decrypt"]
  I --> J{"held in memory ?"}
  J -->|"yes"| K["return value, refresh lastUsed"]
  J -->|"no"| L["409 reason vault-locked: unlock with passphrase"]
  M["logout, lock, session end or idle"] --> N["dropOwner or sweepHeld deletes values"]
```

`Vault.isRef` accepts only `^bv:[0-9a-f-]{36}$` (`lib/vault.js:50`). `hold` validates the id (400), rejects empty or >64 KiB values, and records `{value, owner, lastUsed}` (`:52-57`). `seal` stores a reference unchanged (after proving it is currently held) or encrypts a plain value (`:71`). `reveal`/`decrypt` accept references transparently so managers need no special case (`:63-69, 81`). `POST /api/secrets/referenced` lets the browser delete vault entries no record mentions (`index.js:310`).

##### 5. Private (browser-only) servers

```mermaid
flowchart TD
  A["server saved only in browser localStorage, encrypted"] --> B["unlock with passphrase"]
  B --> C["POST /api/servers/private"]
  C --> D["registerPrivate: require confirmed host key, load key"]
  D --> E["verify SSH connection, then keep rec and key in servers.privates"]
  E --> F["audit server_unlock"]
  F --> G["GET /api/servers lists it for this owner only"]
  G --> H{"lock, logout, session dead, idle ?"}
  H -->|"yes"| I["dropOwner: close connection, forget key and held secrets"]
```

Private servers are keyed by owner = `sha(token)` (`index.js:282`). Nothing is persisted (README limits: webhooks and scheduled backups for such a server work only while unlocked; other admins cannot see it). The implementation lives in `lib/servers.js` (`registerPrivate`, `sweep`); `index.js` only provides owner hashing, the audit lines and `servers.sessionAlive = stateAlive` (`:86`). Sweep runs every 60 s in `ServerRegistry`.

##### 6. First-run setup token

```mermaid
flowchart TD
  A["createApp: auth.ensureSetupToken"] --> B{"users exist ?"}
  B -->|"yes"| B1["no token"]
  B -->|"no"| C["token = PANEL_SETUP_TOKEN or 12 random bytes hex"]
  C --> D["main prints token on console"]
  C --> E["launch.js puts it after # in the URL"]
  D --> F["setup form: POST /api/setup"]
  E --> F
  F --> G{"safeEq token and not throttled ?"}
  G -->|"no"| G1["recordFailure, 403"]
  G -->|"yes"| H["createUser admin, token = null, session, audit setup"]
```

`PANEL_SETUP_TOKEN` must match `^[A-Za-z0-9._~-]{10,128}$`, otherwise it is ignored and `setupTokenInvalid` produces a console warning (`config.js:31-32`, `index.js:1452`). The launcher's token travels in the URL fragment because browsers never send the fragment to a server (`launch.js:3-7` header comment). Setup is a one-shot: `needsSetup()` turns false after the first user, and a failed token attempt counts toward the IP lockout.

##### 7. Audit logging

```mermaid
flowchart TD
  A["handler finished action"] --> B["note ctx action detail"]
  B --> C["audit.write via tenant proxy"]
  C --> D{"stateless ?"}
  D -->|"no"| E["append JSON line to dataDir/audit.log mode 0600"]
  D -->|"yes"| F["push into per-tenant ring of 1000"]
  G["GET /api/audit admin"] --> H["tail newest first, max 1000"]
```

Rules visible in the code: audit lines carry names and counts, never secret values; "reveal" operations are audited (`env_view`); a few are audited *before* the action (`docker_exec`, `exec`, `packages/upgrade`, `cert/issue`, `artisan`) so an attempt is on record even if it errors; login failures are audited with the username truncated (`:202`); webhooks are audited under user `webhook` in the owning tenant (`:1385`). `AuditLog.write` is fire-and-forget (`fs.appendFile` with an empty callback), so a disk error never fails the request.

##### 8. Startup and safety refusal

```mermaid
flowchart TD
  A["main"] --> B["stateless = PANEL_STATELESS not false"]
  B --> C{"stateless, no admin user, host not loopback, no PANEL_ALLOW_OPEN ?"}
  C -->|"yes"| C1["print refusal, exit 1"]
  C -->|"no"| D["createApp stateless flag"]
  D --> E["listen host:port"]
  E --> F["banner, servers count, setup token if needed"]
  F --> G{"host not loopback and no PANEL_SECURE_COOKIES ?"}
  G -->|"yes"| G1["warn about HTTPS cookies"]
  E --> H["SIGINT or SIGTERM: closeAll, close server, exit within 2 s"]
```

#### Gotchas & invariants

- Never take a manager/store reference out of a tenant proxy and cache it across requests; resolve per request. Timers started outside `als.run` see `base`.
- `POST /api/state` must keep whitelisting with `tenantDefaults` and `als.enterWith(t)` after registering the tenant, or the audit line and later proxy calls in the same request would hit the old tenant.
- `/api/state`, `/api/logout`, `/api/servers/private/lock` (prefix regex `:1402`) must stay exempt from the state-loaded guard, otherwise a locked browser cannot unlock, sign out or lock. Note the prefix `state` also exempts `/api/state/clear`.
- Webhook branch must stay before route lookup and before CSRF; every other non-GET needs `X-Panel-Request: 1`.
- Admin-only for anything that can reveal secrets (env, logs, files, docker logs, DB). Viewers get read-only listings.
- Scoped handlers must check record ownership against `ctx.srv.id` (`inServer`, `siteOf`, `lvOf`, `jobOf`).
- Disk mode and stateless share the same handler code; `store.save()` is called by managers; in stateless it only bumps `rev`.
- Error messages for 500 are generic by design; do not leak `err.message` for unexpected errors.
- `X-Panel-Rev` is only sent on successful JSON replies, not on streamed downloads or errors.
- `config.loginless` forces `enableLocal=false`; do not add routes that manage the panel host outside that flag.
- In loginless mode all visitors share one user record (`browser`); isolation is by session hash, not by user id.

### server/config.js

**Role.** Turns environment variables into one plain config object consumed by `createApp`, the managers and `main()`. **Collaborators.** `loadConfig()` is called by `createApp` (`index.js:49`) and `main` (`:1430`); `defaultDataDir` is exported for tests/deploy logic.

**Data it owns.** The config object (fields below). Nothing is persisted.

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `bool(v, d)` (`:5`) | Env string -> boolean: `1/true/yes/on` (any case); undefined -> default. | Tolerant spelling. | Any other string (including `0`, `false`) is false. |
| `defaultDataDir(root)` (`:12`) | `<project>/data`, except when the project path matches `.../releases/<id>` (a release folder of the Deploy page): then `<app>/shared/data`. | Comment: otherwise every deploy of the panel by itself would start with an empty data folder and lose users, servers and keys. | Pattern is `/releases/<single segment>` at the end of the path. |
| `loadConfig(env)` (`:19`) | Builds the object. Notable fields: `host` (default `127.0.0.1`), `port` (`PANEL_PORT` or `PORT`, default 8080), `dataDir`, `filesRoot` (default home), `logDirs`, `enableExec` (default true), `enableLocal` (default false), `setupToken` (validated) and `setupTokenInvalid`, `secret`, `secureCookies`, `sessionHours` (12), `stateless` (default **false** here), `adminUser`/`adminPassword`, `privateIdleMinutes` (240), `sampleIntervalMs` (3000), `historyLength` (200), `maxUploadBytes` (200 MB), and many managed-server paths (apps dir `/srv/apps`, nginx conf dir, php socket with `phpSocketAuto` when not overridden, backup root, sshd paths, compose dir `/srv/compose`, `allowLocalRepos` tests only, `publicUrl` without trailing slash, `publicDir`). | `PORT` support so the panel can run on hosting platforms, including its own Deploy page. Defaults target Amazon Linux 2023; overrides exist "mainly for tests". `enableLocal` is off because the panel is meant to manage remote servers. Default loopback host so it is not exposed by accident. | `stateless` default false here but `main()` defaults it to true; do not assume the config default is the CLI behaviour. `Number(env.X)` yields NaN on junk (no validation except `sshRollbackSeconds || 90`). |

**Gotchas.** `config.workDir` and `config.loginless` are added later by `createApp`, not by `loadConfig`. `setupToken` regexp is duplicated in two lines (`:31-32`); change both.

### server/launch.js

**Role.** Double-click launcher (`Start Server Panel.bat`, `start-panel.sh`, `node server/launch.js`): starts the panel via `main()`, opens the browser and, on first run, passes the setup token in the URL fragment. **Collaborators.** `main` and `app.auth` from `index.js`; tests (`test/launcher.test.js`).

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `setupUrl(app)` (`:11`) | Builds `http://<host>:<port>/`; `0.0.0.0` / `::` become `127.0.0.1`; appends `#setup=<token>` only while `auth.needsSetup()`. | The fragment is never sent to any server, so the token is not logged or leaked; the form is pre-filled without copy/paste. | Token still sits in browser history for that visit. |
| `openBrowser(url)` (`:18`) | Spawns `cmd /c start`, `open` or `xdg-open`, detached, errors swallowed; on Windows `&` is escaped as `^&`. | Cross-platform with no dependency. | Failure is silent because the URL is printed anyway. |
| main block (`:24-31`) | Only when run directly: `main()`, then on `listening` prints the URL (fragment stripped) and opens it unless `PANEL_NO_BROWSER`. | Fragment stripped from the console so the token is not shown twice in logs. | Imported (tests) it does nothing; only `setupUrl` is exported. |

### server/lib/store.js

**Role.** Persistence primitives: disk JSON store with atomic writes and audit log for disk mode; memory twins for stateless mode. **Collaborators.** `createApp` (`index.js:62-63, 81-82`), `Auth`, every manager through `store.data`/`store.save()`.

**Data it owns.** `panel.json` (mode 0600, folder 0700): the `defaults` shape listed above. `audit.log`: JSON lines `{ts, ...entry}`.

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `JsonStore(file, defaults)` (`:7`) | Creates the folder (0700), loads JSON (falls back to `structuredClone(defaults)` on any read/parse error), fills missing top-level keys with default clones. | New features add keys without migrations: older files gain them on load. | A corrupt `panel.json` silently becomes empty defaults and is overwritten on the next save (no backup). |
| `JsonStore.save()` (`:18`) | Increments `rev`, writes `<file>.<pid>.tmp` (0600) then `rename`. | Atomic replace: a crash never leaves a half-written file. | Synchronous write of the full JSON on every change; no locking across processes. |
| `AuditLog(file)` / `write(entry)` / `tail(limit)` (`:27-44`) | Append-only JSON lines (0600), `appendFile` fire-and-forget; `tail` reads the whole file, takes the last N, reverses (newest first), tolerates bad lines as `{raw}`. | Simple and tamper-evident enough for a single-owner tool (inferred). | Reads the entire file per tail; no rotation. |
| `MemoryStore(defaults)` (`:46`) | `data = structuredClone(defaults)`, `rev=0`, `save()` only increments `rev`. | Same interface as `JsonStore`, so managers are unchanged; `rev` signals the browser to re-sync. | Nothing is persisted. |
| `MemoryAudit(max=1000)` (`:52`) | Ring buffer of entries; `tail` newest first. | Audit without disk in stateless mode. | Lost on restart, per tenant. |

**Gotchas.** Always go through `store.save()` after mutating `store.data`; the stateless sync depends on `rev`. `defaults` are cloned (`structuredClone`), never shared between stores.

### server/lib/state.js

**Role.** Defines what leaves the panel in stateless mode. **Collaborators.** `GET /api/state` (`index.js:258`).

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `snapshot(store)` (`:9`) | Shallow copy of `store.data` without `users` and `sessions`. | Login accounts/sessions are shared across tenants and must never be exported into a browser's encrypted blob (file header comment). | Shallow: values are the live objects; JSON serialisation happens right after. |

### server/lib/auth.js

**Role.** Password hashing, user accounts, sessions, login throttling and two-step verification. **Collaborators.** `index.js` routes, `Vault` (attached as `auth.vault`, used to encrypt TOTP secrets), `totp.js`; `httpError` is imported by `http.js`, `keys.js` and managers.

**Data it owns.**

| Record | Fields |
|---|---|
| user | `id`, `username`, `role`, `hash` (`scrypt$<saltHex>$<hashHex>`, N=16384 r=8 p=1, 64 bytes), `created`, `lastLogin`, optional `totp` |
| `totp` pending | `{enabled:false, pendingEnc}` |
| `totp` active | `{enabled:true, secretEnc, lastStep, recovery:[sha256 hex of codes]}` |
| session | `store.data.sessions[sha256(token)] = {userId, expires}` |
| throttle | `this.failures: Map ip -> {count, until}` (memory only) |

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `httpError(status, message)` (`:9`) | Error with `.status`. | Pipeline maps `err.status` to the HTTP response. | -- |
| `hashPassword` / `verifyPassword` (`:15,21`) | scrypt with random 16-byte salt; verify recomputes with the stored salt/length and `timingSafeEqual`; wrong format -> false. | Built into Node (no dependency). | scrypt, not argon2/bcrypt: no third-party code; cost N=16384 is modest (the dummy hash costs the same). Synchronous: it blocks the event loop for tens of ms per attempt (mitigated by throttling). |
| `sha`, `safeEq` (`:29-33`) | SHA-256 hex; length-checked constant-time compare. | Session tokens are stored hashed; token comparison without leaking timing. | -- |
| `validatePassword` (`:35`) | Min 10 chars, max 256. | Cap prevents huge-input scrypt DoS (inferred). | No complexity rules. |
| `DUMMY_HASH` (`:42`) | Hash of a fixed string, computed at load. | Comment: burns equivalent CPU when the username does not exist. | -- |
| `Auth` constructor (`:45`) | Stores store, TTL (`sessionHours`), fixed setup token. | -- | -- |
| `users`, `needsSetup()` (`:53-54`) | Users array; true when empty. | Drives the setup screen. | -- |
| `ensureSetupToken()` (`:56`) | While no user exists, create (once) `fixedSetupToken` or 12 random bytes hex. | Token exists only during setup. | Cleared by `/api/setup`. |
| `publicUser(u)` (`:61`) | `{id, username, role, created, totp(bool), lastLogin, sessions(active count)}`. | Never exposes hash or TOTP data. | -- |
| `setRole(id, role)` (`:68`) | Roles `admin`/`viewer`; 404; cannot demote the last admin (400). | Avoid locking the panel. | -- |
| `createUser(username, password, role)` (`:78`) | Validates username `^[a-zA-Z0-9._-]{2,32}$`, password, role; 409 on case-insensitive duplicate. Saves. | -- | -- |
| `revokeSessions(userId)` (`:90`) | Deletes that user's sessions (no save by itself; callers save or the next save persists). | -- | `index.js:1345` calls `authStore.save()` explicitly after it. |
| `setPassword(id, pw)` (`:96`) | Validates, rehashes, revokes all sessions, saves. | Password change invalidates stolen sessions. | -- |
| `removeUser(id)` (`:106`) | 404; cannot remove last admin; removes sessions. | -- | -- |
| `checkThrottle(ip)` (`:117`) / `recordFailure(ip)` (`:125`) | From the 5th consecutive failure lock the IP for `min(count-4, 15)` minutes; locked -> 429 with seconds left. | Slows online guessing. | Per IP in memory: a restart resets it; many IPs defeat it; behind a reverse proxy all clients share the proxy's address (the code uses `req.socket.remoteAddress`, not `X-Forwarded-For`). |
| `login(ip, username, password, code)` (`:133`) | See login flow: returns `{needs2fa}` or `{user, token}`; throws 401. | Constant-time-ish unknown-user handling. | Existing entries in `failures` are never pruned. |
| `need()` (`:154`) | Returns the attached vault or throws. | `auth.vault` is set by `createApp` after construction. | -- |
| `beginTotp(u)` (`:157`) | 409 if already enabled; new secret stored encrypted as `pendingEnc`; returns `{secret, url}` (otpauth URL). | Not active until a valid code proves the app is set up. | -- |
| `enableTotp(u, code)` (`:165`) | Needs a pending enrolment (400), verifies code (400 with clock hint), generates 10 recovery codes `xxxxx-xxxxx`, stores their SHA-256 and `lastStep`, returns the plain codes once. | Prevents locking yourself out with a wrongly scanned secret. | Recovery codes are shown only at this moment. |
| `verifySecondFactor(u, code)` (`:177`) | 6-digit (optionally `123 456`) -> `totp.verify` with `after: lastStep` (each code works once, `lastStep` saved); otherwise treated as recovery code: hashed, constant-time compared, consumed. | Replay protection; recovery codes single-use. | -- |
| `disableTotp(u)` (`:193`) | Removes `totp`. | -- | -- |
| `createSession(userId)` (`:195`) | Updates `lastLogin`, random 32-byte base64url token, stores hash + expiry, prunes, saves, returns the raw token. | Only the hash is stored, so reading `panel.json` does not yield usable cookies. | Fixed expiry, no sliding renewal. |
| `prune()` (`:205`) | Deletes expired sessions. | -- | -- |
| `userFromToken(token)` (`:212`) | Hash lookup, expiry check, user lookup. | -- | Runs on every request. |
| `destroySession(token)` (`:219`) | Delete + save. | -- | -- |

**Flow.** See "Login, session" above and the TOTP chart below.

```mermaid
flowchart TD
  A["POST 2fa/start with password"] --> B["generate secret, store encrypted as pending"]
  B --> C["user scans otpauth URL"]
  C --> D["POST 2fa/enable with code"]
  D --> E{"code valid in current window ?"}
  E -->|"no"| E1["400 check phone clock"]
  E -->|"yes"| F["enabled, store recovery hashes, show 10 codes once"]
  F --> G["next login: password then code"]
  G --> H{"6 digits ?"}
  H -->|"yes"| I["totp.verify with after = lastStep, save lastStep"]
  H -->|"no"| J["hash and match a recovery code, consume it"]
```

**Gotchas.** Never log or return `hash`/`totp`. `login` must run a scrypt even for unknown users. A TOTP code or recovery code is single-use. In stateless mode the whole `Auth` store is memory-only.

### server/lib/totp.js

**Role.** Dependency-free RFC 6238 TOTP (SHA-1, 6 digits, 30 s) for authenticator apps. **Collaborators.** `Auth`.

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `base32(buf)` / `unbase32(s)` (`:7-21`) | RFC 4648 base32 without padding; decode ignores spaces, `=` and `-`, throws `Invalid base32`. | Authenticator apps use base32 secrets. | -- |
| `generateSecret()` (`:23`) | 20 random bytes in base32. | Standard 160-bit secret. | -- |
| `hotp(secret, counter)` (`:25`) | HMAC-SHA1 over the 8-byte counter, dynamic truncation, 6 digits zero-padded. | RFC 4226. | SHA-1 is what apps expect by default. |
| `step`, `code` (`:32-33`) | Time step = `floor(now/30000)`; current code. | `code` is used by tests. | -- |
| `verify(secret, token, {now, after})` (`:36`) | Accepts 6 digits (spaces removed); tries steps now, -1, +1 (one step of drift), skips steps `<= after`; constant-time compare; returns the matched step or null. | Returning the step lets the caller refuse reuse. | Valid window ~90 s. |
| `otpauthUrl(label, secret, issuer)` (`:49`) | `otpauth://totp/Server%20Panel:<user>?secret=...&algorithm=SHA1&digits=6&period=30`. | QR/URL for apps. | -- |

### server/lib/vault.js

**Role.** Encrypts stored secrets (SSH keys, passphrases, tokens) with AES-256-GCM and manages browser-held secret references. **Collaborators.** `Auth` (TOTP), `ServerRegistry`, `DeployManager`, `DnsManager`, `RegistryManager`, `MysqlPanel`, `BackupManager` (all take `vault`), `index.js` routes `/api/secrets*`, `/api/state`.

**Data it owns.** `key` (32 bytes; memory, or `<dataDir>/master.key` hex 0600, or derived from `PANEL_SECRET`), `source` (`browser|env|file`), `held: Map<"bv:uuid", {value, owner, lastUsed}>`. Ciphertext format `v1.` + base64(`iv(12) | authTag(16) | ciphertext`).

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| constructor (`:15`) | `memory` -> random key (source `browser`); else `PANEL_SECRET` -> `scrypt(secret, 'server-panel-vault-v1', 32)` (source `env`); else read/create `master.key`. Unreadable-but-existing key file rethrows. | Header comment: env secret keeps the key off disk (recommended); the file variant only protects against leaking `panel.json` alone, not the whole data dir. Memory variant: key travels in the browser's encrypted state. | Fixed salt string for the env variant (the secret is the only entropy). Wrong length file -> regenerated only if the error has no `code` (i.e. bad length), which would orphan old ciphertext. |
| `exportKey()` / `setKey(hex)` (`:39-44`) | Hex out; hex in (400 "Invalid state key" unless 32 bytes). | Stateless hand-over (`/api/state`). | -- |
| `Vault.isRef(v)` (`:50`) | Matches `bv:` + 36 hex/dash chars. | Strict so arbitrary user text is not treated as a reference. | -- |
| `hold(owner, id, value)` (`:52`) | Validates id (400), value non-empty and <= 64 KiB (400), stores in memory with owner and `lastUsed`. | Value lives only in RAM, supplied by the browser while unlocked. | -- |
| `release(owner,id)` / `dropOwner(owner)` / `sweepHeld(alive, idleMs)` (`:58-60`) | Remove one value (owner must match), all values of an owner, or values whose owner session is dead or idle. | Values vanish on sign-out, lock, session end, idle (comment `:47-49`). | Sweep driven by `ServerRegistry.sweep` every 60 s. |
| `reveal(v)` (`:63`) | Non-ref passes through; ref -> value and refreshes `lastUsed`; missing -> 409 with `reason: 'vault-locked'` and a human message. | Callers never need to know whether a secret is browser-held. 409 + `reason` lets the SPA prompt for the passphrase. | -- |
| `seal(v)` (`:71`) | Ref -> verify it is held, return it unchanged; else `encrypt(v)`. | Stores either a pointer or ciphertext, never plaintext. | Saving a ref that is not currently held fails (409). |
| `encrypt(plain)` (`:73`) | AES-256-GCM, random 12-byte IV per message. | Authenticated encryption detects tampering. | -- |
| `decrypt(blob)` (`:80`) | Refs go to `reveal`; requires `v1.` prefix; wrong key or tampering -> "Could not decrypt stored secret (wrong PANEL_SECRET or master.key?)". | Clear operator hint. | -- |

**Flow.** See "Secret references" above.

**Gotchas.** Changing `PANEL_SECRET` or deleting `master.key` makes all stored ciphertext undecryptable. Never persist `held`. Reference ids must pass `isRef` before use anywhere.

### server/lib/keys.js

**Role.** Validates and normalises user-supplied SSH private keys: PEM (PKCS#1/PKCS#8/EC), OpenSSH, and PuTTY `.ppk` v2/v3 (with or without passphrase, converted to PEM/OpenSSH). **Collaborators.** `ServerRegistry` (`loadKeyAsync` in `create`, `update`, `registerPrivate`, `testPrivate`), `sshconfig`, tests (`test/keys.test.js`); `ssh2.utils.parseKey` for final validation; `argon2.js`.

**Data it owns.** Returns `{privateKey, passphrase, type, comment, fingerprint}`; nothing stored here.

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `fingerprintOf(blob)` (`:107`) | `SHA256:` + base64 (no padding) of the public key blob. | Same format as `ssh-keygen -l`. | -- |
| `reader(buf)` (`:112`) | SSH wire-format reader: `u32`, `string`, `mpint` (strips leading zeros), `done`; throws `truncated`. | PPK blobs use SSH encoding. | -- |
| `lenPrefixed`, `toBig`, `b64u`, `bigToBuf`, `pad` (`:122-126`) | Small byte/bigint helpers. | -- | -- |
| `parsePpkText(text)` (`:128`) | Parses header (`PuTTY-User-Key-File-<n>: <algo>`), fields, `Public-Lines`/`Private-Lines` base64 blocks (count must be 1-199). | Handle attacker-controlled file safely. | Throws on non-PPK. |
| `ed25519ToOpenSsh(pub, seed, comment)` (`:150)` | Emits an unencrypted `openssh-key-v1` file. | Comment: ssh2 cannot read PKCS#8 Ed25519. | -- |
| `CURVES` (`:163`) | nistp256/384/521 -> JWK curve and size. | -- | No other curves. |
| `ppkToPem(text, passphrase, derived)` (`:165`) | Validates version/encryption (`none` or `aes256-cbc`), requires passphrase, for v3 requires the Argon2 output (`derived`, 80 bytes = key 32 / IV 16 / MAC key 32); v2 key = SHA1(0\|pass)+SHA1(1\|pass), IV 0; decrypts AES-256-CBC without padding; verifies `Private-MAC` (v3 HMAC-SHA256, v2 HMAC-SHA1 with key from `putty-private-key-file-mac-key`); wrong MAC -> "Wrong passphrase, or the key file is damaged" (or integrity error if unencrypted); then builds RSA (JWK -> PKCS#1 PEM, computing dp/dq), Ed25519 (tries both byte orders, keeps the one matching the public key -> OpenSSH), ECDSA (JWK -> SEC1 PEM). Errors map to 400 `httpError`s. | The MAC check is how a wrong passphrase is detected reliably. | Unsupported algorithms -> 400 "Unsupported PPK key type". A missing `Private-MAC` is not rejected (check skipped). |
| `loadKey(input, passphrase, derived)` (`:248`) | Strips BOM, rejects empty / >64 KiB, converts PPK, otherwise requires a `-----BEGIN ... PRIVATE KEY-----` header (friendly message for `.pub`), parses with `ssh2.utils.parseKey`, maps parse errors to specific 400s (passphrase required / wrong passphrase / unreadable), rejects public keys. | Gives users actionable messages instead of ssh2 internals. | Passphrase protected PPK v3 needs `loadKeyAsync`. |
| `ARGON_LIMITS` (`:276`) | Memory <= 262144 KiB, memory x passes <= 2,000,000, parallelism <= 16. | Comment: the Argon2 parameters inside a `.ppk` are attacker controllable; PuTTYgen defaults (8192 KiB x 13) take about 2 s here. | Unusually expensive keys are refused with advice (re-save with defaults or export OpenSSH). |
| `ppkV3Kdf(text, passphrase)` (`:278`) | Validates the v3 KDF header (type id/i/d, salt hex, minimums), applies limits, returns Argon2 params with `tagLength: 80`. | -- | -- |
| `loadKeyAsync(input, passphrase)` (`:292`) | For an encrypted PPK v3 with a passphrase: run Argon2 in a worker thread, then `loadKey(..., derived)`; otherwise `loadKey`. | Keeps the event loop free for about 2 s. | -- |

**Flow.**

```mermaid
flowchart TD
  A["key text and passphrase"] --> B["trim BOM, size limit 64 KiB"]
  B --> C{"PuTTY-User-Key-File-2 or 3 ?"}
  C -->|"no"| D{"has BEGIN PRIVATE KEY line ?"}
  D -->|"no"| D1["400 unrecognised format"]
  C -->|"v3 encrypted"| E["ppkV3Kdf limits, argon2Async in worker"]
  C -->|"v2 or unencrypted"| F["derive key by SHA1"]
  E --> G["ppkToPem: decrypt, verify MAC, rebuild key"]
  F --> G
  G --> H["ssh2 parseKey"]
  D -->|"yes"| H
  H --> I{"private key ?"}
  I -->|"no"| I1["400 that is a public key"]
  I -->|"yes"| J["return key, type, comment, fingerprint"]
```

**Gotchas.** Keep the Argon2 limits; the file is untrusted input. Never return the passphrase in errors.

### server/lib/argon2.js

**Role.** Pure-JavaScript Argon2 (RFC 9106; d/i/id, v0x13) because Node 22 has no built-in Argon2 and PuTTY `.ppk` v3 uses it. Self-contained; runs heavy work in a worker thread. **Collaborators.** `keys.js` (`argon2Async`).

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `blake2b(input, outLen)` (`:25`) | BLAKE2b (no key) with BigInt 64-bit arithmetic, up to 64-byte output. | Only a handful of calls, speed irrelevant (header comment). | Counter high word assumed 0 (inputs < 2^64). |
| `le32`, `hPrime(outLen, x)` (`:57-70`) | Little-endian u32; Argon2's variable-length hash H'. | Spec. | -- |
| `mul32`, `blamka`, `xorRot`, `addMod`, `gb`, `perm`, `compress` (`:79-150`) | The memory-hard block function on `Uint32Array(256)` blocks using 32-bit pairs: BlaMka multiply-add, rotations 32/24/16/63, 8 row + 8 column permutations. | Header comment: 32-bit pair arithmetic is much faster than BigInt for the millions of block operations. | Shared module-level scratch arrays (`R`, `Q`, `idx`, `mh`, `ml`): not re-entrant, safe only because each run owns its worker thread. `addMod` is defined but `gb` uses `blamka`. |
| `toBlock`, `fromBlock` (`:152-153`) | Buffer <-> block conversion. | -- | -- |
| `argon2({type,password,salt,secret,ad,memory,passes,parallelism,tagLength})` (`:158`) | Full algorithm: H0, first two blocks per lane, passes x 4 slices x lanes, data-independent addressing for Argon2i and the first half of the first pass of Argon2id, reference block selection, final XOR of lanes, H'. Unknown type throws. | Needed to derive the 80 bytes for `.ppk` v3. | Lanes are computed sequentially (no real parallelism); memory is `memory` KiB of blocks in JS arrays. |
| `argon2Async(params)` (`:228)` | Spawns `new Worker(__filename, {workerData:{__argon2:true,...}})`; resolves with a Buffer; rejects on error or non-zero exit. | Main event loop never blocks for the ~2 s. | One worker per call; no timeout beyond what `ARGON_LIMITS` bounds. |
| worker entry (`:235`) | When loaded as a worker with `__argon2`, computes and posts the result. | Single-file worker. | -- |

**Gotchas.** Any change must keep the result byte-identical to the reference (tests in `test/keys.test.js`, `test/vendor.test.js` cover known vectors; I did not re-run them).

### server/lib/http.js

**Role.** Small HTTP helpers with no framework. **Collaborators.** `index.js` pipeline and handlers; `readBody` is also imported directly (`index.js:33`) for webhooks and MySQL import.

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `TYPES` (`:6`) | Extension -> content type (html, js, css, svg, png, ico, json). | Enough for the SPA. | Other extensions get `application/octet-stream`. |
| `SECURITY_HEADERS`, `applyHeaders(res)` (`:11-21`) | `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `COOP: same-origin`, CSP `default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`. | Defence against XSS/clickjacking: no inline scripts or styles anywhere in the frontend. | Any page needing inline script, external CDN or iframes would break; vendored assets only. No HSTS (TLS is the reverse proxy's job, inferred). |
| `sendJson(res, status, body)` (`:23`) | JSON with `Cache-Control: no-store` and an exact `Content-Length`. | API responses never cached (they contain state). | -- |
| `readBody(req, limit)` (`:33`) | Collects chunks, rejects 413 "Request body too large" and destroys the request when over the limit. | Per-route limits (2 MB default, 64 MB for state, 8 MB files, 256 KB servers). | `req.destroy()` closes the connection without a response body for the client. |
| `readJson(req, limit)` (`:47`) | Empty body -> `{}`; invalid JSON -> 400 "Invalid JSON body". | Handlers can always read `b.field`. | -- |
| `parseCookies(header)` (`:53`) | Splits on `;`, URL-decodes values, ignores bad pairs. | -- | -- |
| `serveStatic(publicDir, urlPath, res)` (`:64`) | Decodes the path (bad encoding -> false), maps `/` to `index.html`, normalises, requires the resolved path to stay under `publicDir`, regular files only, streams with `Cache-Control: no-cache`. | Traversal protection; `no-cache` so an updated panel is picked up immediately. | Returns false for anything not found; no range requests, no gzip. |

**Gotchas.** Keep CSP strict; the SPA must stay free of inline code. Any new static type needs an entry in `TYPES`.

### Verification notes

- Line numbers refer to the files as read for this document. All route counts come from `grep` (240 `route(`/`scoped(` calls in `server/index.js`, 158 of them `scoped`); the route tables group several similar endpoints per row.
- Not verified by execution: no tests were run. Behaviour of `ServerRegistry` (private servers, sweep) was only read for the parts index.js depends on; it is documented in another part.
- Statements marked "(inferred)" are not written in code comments, README or commit messages.


## Part 2 - Managed hosts and server operations

This part covers everything the panel does to a machine: the `Host` abstraction (local or SSH), the registry of managed servers, the live-job runner, and the per-feature "operations" modules (metrics, processes, services, Docker, files, logs, cron, packages, swap, power, port checks, EC2 metadata). All paths below are relative to `/home/user/server-panel/server/`. Line numbers are as of this writing.

How the pieces fit together:

```mermaid
flowchart TD
  B["Browser public/app.js"] --> R["index.js route table"]
  R -->|"scoped routes: servers.entry"| SR["ServerRegistry entry"]
  SR --> H["Host: LocalHost or SshHost"]
  SR --> S["Sampler"]
  SR --> F["FileManager"]
  SR --> L["LogReader"]
  R --> O["ops.js, sys.js, pkg.js, swap.js, power.js"]
  O --> H
  R --> RU["Runner via deploy.runner"]
  RU --> H
  H -->|"local"| P["child_process on the panel machine"]
  H -->|"ssh"| X["ssh2 exec and SFTP to the managed server"]
```

Every operation module takes a `host` object and only calls the common interface (`run`, `runPriv`, `stream`, `runShell`, `fs`, `connect`). This is why one code path serves both the panel machine and remote servers.

---

### host.js

#### Role and collaborators
Defines the two host implementations and the helpers they need. `LocalHost` runs commands with `child_process` on the machine the panel runs on; `SshHost` runs them on a remote machine over one multiplexed ssh2 connection (exec channels plus one SFTP session), pinning the server's host key by SHA-256 fingerprint. It is the lowest layer: everything else in this part sits on it.
Collaborators: created by `ServerRegistry.entry/buildHost/verify` (`servers.js`); `probeHostKey` is called by `ServerRegistry.probe`; consumed by `sys.js`, `ops.js`, `pkg.js`, `swap.js`, `power.js`, `runner.js`, `aws.js`, plus modules outside this part (`mysqlpanel.js:86` calls `host.forward`; deploy/backups call `host.stream`, `host.run`). Uses `httpError` from `auth.js` and `ssh2` (vendored, not documented here).

#### Data it owns
| Thing | Shape / where |
|---|---|
| Host record given to `SshHost` | `{id, name, host, port, username, hostKey, useSudo}`; `hostKey` is `"SHA256:<43 base64 chars>"` |
| Credentials | `{privateKey, passphrase}` already normalised for ssh2 (from `keys.js`) |
| Connection state on `SshHost` | `conn`, `ready`, `connecting` (in-flight promise), `sftpSession`, `lastError` (friendly string), `lastUsed` (ms), `active` (channel count), `queue` (waiters), `reaper` (interval) |
| Result of `run`/`exec` | `{ok, code, signal?, missing, timedOut, stdout, stderr}` |
| Result of `runShell` | `{output, code, signal, ms, timedOut, truncated, cwd?}` |
| File entries from `fs.readdir` | `{name, type (dir, file or link), size, mtime (ms), mode (octal string)}` |
| Persistence | Nothing. All state is in memory; the connection is re-opened on demand. |

#### Function / method reference
| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `shq` (host.js:22) | Single-quotes a string for a POSIX shell, escaping embedded `'` as `'\''`. | Remote `exec` takes one command string, so every argument must be quoted. | Not a general escaper for other shells; only used for `sh`/`bash` targets. |
| `buildCommand` (host.js:23) | Builds `env LC_ALL=C 'cmd' 'arg1' ...`. | Arguments cannot be interpreted by the remote shell (no injection); `LC_ALL=C` makes output parseable regardless of the server's locale (the parsers in `sys.js`, `pkg.js`, `ops.js` expect English/C-locale text). | Not usable for pipes/redirects; callers that need shell features pass `sh -c` / `bash -s` as the command. |
| `fingerprint(blob)` (host.js:26) | OpenSSH-style `SHA256:` + base64 without `=` padding of the raw public key blob. | Matches what `ssh-keygen -lf` and the EC2 system log print, so the user can verify out-of-band. | SHA-256 only; MD5 fingerprints are not supported. |
| `friendlySshError(err)` (host.js:30) | Maps ssh2/Node error messages to human text (auth failed, host key mismatch, refused, DNS, timeout, unreachable, reset); falls back to the raw message. | Users see this in the Servers page (`lastError`) and in 502 messages. | Regex based on message text: an ssh2 message change falls through to the raw message. |
| `BaseHost.runPriv(cmd,args,opts)` (host.js:43) | If `useSudo` is false: plain `run`. Otherwise `run('sudo', ['-n', cmd, ...args])`; if that fails and the failure is "sudo missing" (`r.missing`) or stderr line starts with `sudo: `, retries the command directly. | Gives root where possible but still works read-only for a user without sudo (README: "Without sudo the panel still works read-only where possible"). `-n` means never prompt for a password (a prompt would hang until timeout). | The direct retry also happens when sudo is configured but denies this command; the second attempt then reports the real (non-root) error. A command whose own stderr legitimately starts with `sudo: ` would be retried once (harmless for the commands used). |
| `localFs.readdir` (host.js:56) | `readdir` then `lstat` each name in parallel; returns `type` `link`/`dir`/`file`, `size`, `mtime`, `mode`; entries whose lstat fails are dropped. | `lstat` so symlinks show as `link` instead of being followed; per-entry try/catch so one unreadable/racing entry does not fail the listing. | Special files (sockets, devices) show as `file`. |
| `localFs.stat/realpath/readFile/writeFile/mkdir/rename/rm/chmod` (host.js:66-73) | Thin wrappers over `fs/promises`. `stat` follows symlinks and reports `dir`/`file`/`other`. `rm` is `recursive: true`. | Same signature as the SSH `fs` object so `FileManager` is host-agnostic. | `mkdir` is not recursive (parent must exist); `rm` has no `force`, so a missing path throws ENOENT (callers resolve first). |
| `localFs.createReadStream`, `writeFrom` (host.js:74-75) | Node read stream; `writeFrom(path, readable)` = `pipeline(readable, createWriteStream)`. | `pipeline` propagates errors and closes the file on failure. | - |
| `LocalHost` constructor (host.js:79) | `id 'local'`, `kind 'local'`, name "This panel host", `useSudo` = process is not root AND `PANEL_USE_SUDO !== 'false'`. | Lets the panel manage its own machine, escalating only when it is not root. | `PANEL_USE_SUDO=false` is the switch to forbid escalation. |
| `LocalHost.connect/close/describe` (host.js:88-90) | No-ops; `describe()` returns `{status:'local', lastError:null}`. | Same interface as `SshHost` so callers can `await host.connect()` blindly. | - |
| `LocalHost.run` (host.js:92) | `execFile(cmd, args)` with default 10 s timeout, 8 MiB `maxBuffer`, env `LC_ALL=C`; resolves (never rejects) `{ok, code, missing (ENOENT), timedOut (err.killed), stdout, stderr}`; writes optional `stdin`. | `execFile` (no shell) so args cannot inject; resolving instead of throwing lets callers inspect `missing`/`code` (e.g. dnf exit 100, `needs-restarting` exit 1). `stdin.on('error')` swallowed so a command that exits before reading stdin does not crash the panel. | `timedOut` is `err.killed`, which Node also sets when `maxBuffer` is exceeded (inferred from Node semantics). |
| `LocalHost.stream` (host.js:114) | `spawn('sh', ['-c', command])`, forwards stdout/stderr chunks to `onData`, optional stdin, 30 min default timeout then `SIGKILL`; resolves `{code, signal, timedOut}` or `{error}` on spawn failure. | Long jobs (deploys, installs, swap, upgrades) need live output; used by `Runner`. | Timeout kills only the `sh` child (SIGKILL), not necessarily its grandchildren. |
| `LocalHost.runShell` (host.js:129) | Terminal command: runs `bash -c command` with `TERM=dumb`, merged stdout+stderr capped at 512 KiB (`truncated` flag), timeout clamped to 1-120 s. With `trackCwd` it starts in the validated `cwd` (else the home folder), appends an EXIT trap that prints the final `$PWD`, and splits that marker off the output. | The Terminal page "remembers `cd`" even though each command is a separate process: the trap reports where the shell ended. Falls back to the home dir if the folder vanished or fails `SAFE_CWD`. | Not a persistent shell: shell variables, background jobs and interactive programs do not survive between commands. stdin is closed (`ignore`), so interactive prompts fail instead of hanging. |
| `CWD_MARK`, `withCwdTrap`, `splitCwd`, `SAFE_CWD` (host.js:155-161) | Marker `\n@@PANELPWD:`; trap wrapper; splitter that uses `lastIndexOf`; regex `^/[^\0\r\n]{0,500}$` for a safe absolute cwd. | `lastIndexOf` so a program that prints the marker text itself cannot fake the cwd except at the very end; the regex stops NUL/newline injection into the `cd` command. | A command that `exec`s another process replaces the shell and the trap never fires; the cwd then stays unchanged. |
| `sftpError` (host.js:163) | Wraps an ssh2 SFTP error into an `Error` with `code`: status 2 -> `'ENOENT'`, 3 -> `'EACCES'`, else the original code or `'EIO'`. | Lets `FileManager` and the central error handler (`index.js:1415`) treat SFTP and local errors identically (ENOENT->404, EACCES->403). | Other SFTP status codes (e.g. 4 failure, 11 already exists) become `EIO`; the central handler then answers 500 for them. |
| `SshHost` constructor (host.js:175) | Copies record/credentials; `useSudo = rec.useSudo !== false && username !== 'root'`; `port` defaults to 22; builds `this.fs = makeFs()`; starts the reaper interval (60 s) that calls `disconnect()` when connected, idle (`active === 0`) and unused for 10 min; the interval is `unref()`ed. | Idle connections are closed to free sshd sessions and not to keep the process alive; reconnect is automatic on next use. | Reaper never closes while a stream/forward is open (`active > 0`). |
| `SshHost.describe` (host.js:201) | `connected` / `error` (when `lastError` set) / `idle`. | Feeds the Servers list status badge via `ServerRegistry.publicRecord`. | `idle` does not mean unreachable; the connection is simply not open. |
| `SshHost.connect` (host.js:203) | Returns the live connection if `ready`; returns the in-flight `connecting` promise if any; otherwise creates an ssh2 `Client`, connects with `readyTimeout 20000`, `keepaliveInterval 15000`, `keepaliveCountMax 3`, and `hostVerifier: fingerprint(key) === this.pinned`. On failure it sets `lastError` (friendly), destroys the client and rejects `httpError(502, "SSH to <name>: <message>")`. On `close` it clears `ready/conn/sftpSession`. | Single in-flight promise means concurrent requests share one handshake (no connection storm). Pinned host key is the security core: a changed/intercepted key is refused during the handshake, before any credential is sent. Keepalive detects dead links within ~45 s. | Errors after `ready` are swallowed by `fail` (already settled); the state is cleaned up by the `close` event. The pin is compared with `===` on a fingerprint (no certificate/CA support). |
| `SshHost.forward(dstHost,dstPort)` (host.js:236) | `connect()`, increments `active`, `forwardOut('127.0.0.1',0,dst...)`; resolves the duplex stream; the stream's `close` decrements `active`. Failure -> `httpError(502, "The server refused the tunnel ...")`. | Lets the panel reach services that only listen on the server's loopback (the MySQL panel uses it for `127.0.0.1:3306`) without opening ports. Counting it in `active` keeps the reaper from closing the connection under an open tunnel. | Does not use `slot()`, so tunnels are not queued behind the 6-channel limit. Remote host:port is resolved from the server's point of view. |
| `SshHost.disconnect/close` (host.js:248,253) | `disconnect` ends the connection and clears state; `close` also clears the reaper interval. | `close` is for dropping a host permanently (server removed/updated); `disconnect` for "reconnect later" (reaper, reboot). | - |
| `SshHost.slot(fn)` (host.js:256) | Concurrency gate: if `active >= 6` waits in `queue`; then `active++`, runs `fn`, and in `finally` decrements, refreshes `lastUsed` and wakes the next waiter. | sshd's default `MaxSessions` is 10; the panel's page loads fire many parallel commands and must not exhaust it. | Gate is an `if`, not a loop: a new caller arriving between a release and the wake-up can briefly make 7 channels (inferred from the code); forwards and the SFTP channel are outside the limit. |
| `SshHost.exec(command, {timeout=10000, stdin, maxBuffer})` (host.js:269) | Inside `slot`: `connect()`, `conn.exec`, collects stdout/stderr as utf8 (stops appending once `maxBuffer` chars reached), closes the stream at `timeout`, resolves `{ok: code===0, code, signal, missing: code===127, timedOut, stdout, stderr}`. Exec errors resolve `{ok:false, stderr: err.message}`. | Same result shape as `LocalHost.run`, so callers do not care. Exit code 127 = "command not found" is mapped to `missing` (the SSH equivalent of ENOENT). | A connection failure rejects (502) rather than resolving. The buffer cap truncates silently (no `truncated` flag here; `runShell` computes its own). `timedOut` closes the channel but the remote process may keep running. |
| `SshHost.run(cmd,args,opts)` (host.js:292) | `exec(buildCommand(cmd,args), opts)`. | Quoted args + C locale (see `buildCommand`). | - |
| `SshHost.stream` (host.js:295) | Like `LocalHost.stream` over an exec channel inside `slot`; no `maxBuffer`; 30 min default timeout closes the channel. | Live output for `Runner` jobs; `stdin` carries a script for `bash -s`. | A long job occupies one of the 6 slots for its whole duration. |
| `SshHost.runShell` (host.js:314) | Terminal over SSH: clamps timeout 1-120 s; builds `TERM=dumb timeout -s KILL <s> bash -c '<cd dir; exec bash -c cmd 2>&1>'` and runs it with a 512 KiB buffer; `timedOut` is true for client timeout, exit 137/124 or a KILL signal. With `trackCwd` wraps the command in the trap and splits the marker. | The remote `timeout` kills the whole remote process tree; the client deadline (`limit + 5000` ms) is only a backstop. `cd ... 2>/dev/null;` so a deleted folder does not abort the command. | If the folder is gone the command silently runs in the home folder. Output is stdout, or stderr only when stdout is empty (stderr is merged with `2>&1` inside already). `truncated` is `stdout.length >= 512 KiB`. |
| `SshHost.sftp()` (host.js:330) | Lazily opens and caches one SFTP session; clears the cache on its `close`/`error`; open failure -> `httpError(502, "SFTP unavailable on <name>")`. | One SFTP channel serves all file operations (cheap, no per-call handshake). | Servers with SFTP disabled get 502 for the Files page. |
| `SshHost.makeFs()` (host.js:344) | Builds the `fs` object: `call()` wrapper opens SFTP, updates `lastUsed`, maps errors with `sftpError`. `readdir` skips `.`/`..` and reports `mtime*1000`; `stat` follows links; `rename` tries OpenSSH `posix-rename` extension first and falls back to plain SFTP rename; `rm` runs `rm -rf -- path` via `run` (120 s) and maps "denied" to `EACCES`, otherwise `EIO`; `createReadStream` returns a `PassThrough` fed from the SFTP stream, mapping errors; `writeFrom` = `pipeline(readable, sftp.createWriteStream)`. | `posix-rename` overwrites like `rename(2)`; plain SFTP rename refuses an existing target (needed for the upload temp-file-then-rename trick). SFTP has no recursive delete, so `rm -rf` over exec. PassThrough lets the stream be returned synchronously although the SFTP session opens asynchronously. | `rm` runs as the SSH user without sudo. The `posix-rename` attempt swallows any error and retries with plain rename (so an EACCES shows up from the second attempt). `readdir` `other` types are reported as `file`. |
| `probeHostKey(address,port,timeout)` (host.js:396) | Opens an unauthenticated ssh2 connection as user `probe`; `hostVerifier` records the fingerprint and returns `false` (aborting the handshake); resolves the fingerprint, or rejects `httpError(502, friendlySshError)` if none was captured. | Trust-on-first-use with a human check: the panel learns the fingerprint without ever sending credentials; the user compares it out-of-band before pinning (README "Adding a server" step 2). | The probe cannot detect a man-in-the-middle by itself: the out-of-band comparison is the security control. |

#### Feature flows

##### Local host vs SSH host abstraction

```mermaid
flowchart TD
  A["Route handler or manager calls host.run or host.runPriv"] --> B{"host.kind"}
  B -->|"local"| C["LocalHost.run: execFile with LC_ALL=C"]
  B -->|"ssh"| D["SshHost.run: buildCommand then exec"]
  D --> E["slot: wait if 6 channels busy"]
  E --> F["connect if not ready"]
  F --> G["conn.exec on remote"]
  C --> H["result ok code missing timedOut stdout stderr"]
  G --> H
  H --> I{"runPriv?"}
  I -->|"useSudo"| J["run sudo -n cmd, retry direct if sudo missing or sudo error"]
  I -->|"no sudo"| K["return result"]
  J --> K
```

1. Callers never branch on host type except where semantics differ (`host.kind === 'local'` in `sys.killProcess` at `sys.js:217` and `power.reboot` at `power.js:8`; `/api/network/reach` uses `host.address`, which only `SshHost` has: `index.js:413-420`).
2. `LocalHost.run` -> `execFile` (host.js:92); `SshHost.run` -> `exec(buildCommand(...))` (host.js:292, 269).
3. `runPriv` is inherited from `BaseHost` (host.js:43) so both host types share sudo logic.
4. Both always resolve a uniform result object; connection-level failures (SSH only) reject with `httpError(502, ...)`.

##### SSH connection lifecycle, command queue, reaper, reconnect, tunnels

```mermaid
flowchart TD
  A["exec or stream or sftp or forward"] --> B["connect"]
  B --> C{"ready and conn?"}
  C -->|"yes"| Z["use conn"]
  C -->|"no"| D{"connecting promise exists?"}
  D -->|"yes"| E["await the same promise"]
  D -->|"no"| F["new Client, conn.connect with hostVerifier"]
  F --> G{"fingerprint equals pinned?"}
  G -->|"no"| H["handshake refused, fail sets lastError, reject 502"]
  G -->|"yes"| I["auth with private key"]
  I -->|"ok"| J["ready: ready true, lastError null, resolve conn"]
  I -->|"error or timeout 20s"| H
  J --> Z
  E --> Z
  Z --> K["slot: active under 6 runs now, else queue"]
  K --> L["run channel, then active minus 1 and wake next"]
  J --> M["close event: ready false, conn null, sftpSession null"]
  N["reaper every 60s"] --> O{"ready and active 0 and idle over 10 min?"}
  O -->|"yes"| P["disconnect"]
  M --> A
  P --> A
```

1. First use calls `connect()` (host.js:203). A second concurrent caller receives `this.connecting` (host.js:205); `.finally` clears it (host.js:231).
2. `hostVerifier` (host.js:229) returns `fingerprint(key) === this.pinned`; a false return makes ssh2 raise "Host denied (verification failed)", mapped by `friendlySshError` (host.js:33) and wrapped into a 502.
3. `exec`/`stream` go through `slot()` (host.js:256): at most 6 concurrent channels; extra callers wait in `queue`.
4. `forward()` (host.js:236) bypasses `slot` but increments `active`, so the reaper (host.js:195-197) will not drop the connection while a tunnel is open.
5. Reconnect is implicit: after `close` (host.js:224) or `disconnect()` (host.js:248) the next call to `connect()` builds a new `Client`. `power.reboot` explicitly calls `disconnect()` after the delay (power.js:17).
6. `keepaliveInterval 15000 x keepaliveCountMax 3` makes a silently dead link fail within about 45 s so that the next request reconnects.

##### Terminal command with remembered folder (`/api/exec`)

```mermaid
flowchart TD
  A["POST /api/exec"] --> B{"PANEL_ENABLE_EXEC on?"}
  B -->|"no"| X["403 disabled"]
  B -->|"yes"| C["validate command up to 10000 chars, cwd via regex"]
  C --> D["host.runShell command with trackCwd true"]
  D --> E["wrap: EXIT trap prints PWD marker"]
  E --> F{"host kind"}
  F -->|"local"| G["spawn bash -c in cwd or home, 512 KiB cap"]
  F -->|"ssh"| H["timeout -s KILL N bash -c cd dir, exec bash -c cmd"]
  G --> I["splitCwd: output and new cwd"]
  H --> I
  I --> J["return output code ms timedOut truncated cwd"]
```

1. Route: `index.js:674-680` (audits the command, then calls `runShell`).
2. `withCwdTrap` (host.js:156) prepends `trap 'printf ... "$PWD"' EXIT`; `splitCwd` (host.js:157) removes the marker from the output.
3. Local branch: host.js:129-147; SSH branch: host.js:314-328 (remote `timeout` kills the process tree).
4. The returned `cwd` is sent back by the browser on the next command.

#### Gotchas and invariants
- All remote arguments must go through `run()`/`shq`; never concatenate user text into a command string. `runShell` and `stream` are the only places that take a raw shell string, and they are only reachable from admin-only routes or from fixed scripts.
- `hostVerifier` must stay synchronous and strict (`===` against the pin). `probeHostKey` returns `false` on purpose.
- Result objects are resolved, not thrown, for command failures. Only connection/SFTP-open failures throw (`httpError(502)`).
- `LC_ALL=C` is set by `LocalHost.run`, `LocalHost.stream` and `buildCommand` (SSH `run`); parsers depend on it. `runShell` (both hosts) and the SSH `stream` do not set it (`runShell` sets only `TERM=dumb`), so terminal output uses the server's own locale.
- Error code vocabulary for the file layer is `ENOENT`/`EACCES`/`EIO` so `index.js:1415-1418` can map to 404/403/500.
- `lastError` is the only persisted-in-memory failure info; it is cleared on a successful connect.
- Nothing about a host is written to disk by this file.

---

### servers.js

#### Role and collaborators
`ServerRegistry` is the list of managed servers and the factory for live "entries" (a host plus its sampler, file manager and log reader). It validates input, verifies credentials by really logging in, encrypts keys with the vault, and also holds the browser-only ("private") servers in memory per login session. In stateless mode there is one registry per browser tenant (`index.js:85-86`).
Collaborators: `host.js` (`LocalHost`, `SshHost`, `probeHostKey`), `keys.js` (`loadKey`, `loadKeyAsync`), `vault` (`encrypt`, `decrypt`, `dropOwner`, `sweepHeld`), `sys.js` (`Sampler`, `systemInfo`), `ops.js` (`FileManager`, `LogReader`), `aws.js` (`fetchInstanceMetadata`), `index.js` routes `/api/servers*` (index.js:283-358) and the `scoped` route resolver (`servers.entry(...)`, index.js:1404).

#### Data it owns
| Thing | Shape / where |
|---|---|
| Stored record (`store.data.servers`, array) | `{id (uuid), name, host, port, username, fileRoot, hostKey, useSudo, keyEnc, passEnc, keyType, keyFingerprint, keyComment, created, createdBy}`. `keyEnc`/`passEnc` are vault-encrypted strings. |
| Public record (`publicRecord`) | Same minus `keyEnc`/`passEnc`/`createdBy`, plus `kind:'ssh'`, `status`, `lastError` (and `private:true` for browser-only). The encrypted key never leaves the server. |
| Live entry (`this.entries`, Map id -> entry) | `{id, host, fileRoot, sampler, files, logs, info, infoAt, aws}`; `aws` is `undefined` (not asked), `null` (asking/not EC2) or the metadata object. |
| Private servers (`this.privates`, Map id -> `{id, owner, rec, key, lastUsed}`) | In memory only. `id` always starts with `b-`; `owner` = sha256 hash of the session token; `key` = parsed key object (plain private key in memory). |
| Special id | `'local'` (the panel host) is synthesised in `list()` and `entry()` when `config.enableLocal`; it is never stored. |

#### Function / method reference
| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `HOST_RE`, `USER_RE`, `FP_RE` (servers.js:10-12) | Validators: host = DNS name/IPv4/IPv6 chars, 1-253, may not start with `-`; username POSIX-like up to 32; fingerprint exactly `SHA256:` + 43 base64 chars. | Host starting with `-` could be read as an option by ssh tooling; strict username avoids injection in places the name is later used. | Rejects Unicode (IDN) host names: enter the punycode form (inferred). |
| `clean(input,{partial})` (servers.js:14) | Validates and normalises `name` (1-48 chars), `host`, `port` (1-65535, default 22), `username`, `fileRoot` (absolute, no NUL, <=512, default `/`) and `useSudo`. With `partial` only fields present are checked. Throws `httpError(400, ...)`. | `partial` lets `PUT /api/servers` change one field (e.g. only `fileRoot`) without resending everything (test `filesroot.test.js`: "widened to / with a partial update (no reconnect needed)"). | `fileRoot` is checked/set when `!partial` or when provided, independent of `need()`. `useSudo` is copied only when present. |
| constructor (servers.js:47) | Stores `store/vault/config`, creates `entries` and `privates` maps, `idleMs = privateIdleMinutes*60000` (default 240 min), starts the 60 s `sweeper` interval (`unref`). `sessionAlive` defaults to `() => true` and is wired by the app (`index.js:86`). | The sweeper enforces the "private servers are dropped when the session ends or after idle" promise from the README. | `records` is a getter on `store.data.servers`; there is no separate cache to invalidate. |
| `publicRecord(rec)` (servers.js:64) | Builds the public view; `status`/`lastError` come from the live host's `describe()` if an entry exists, else `idle`. | Never exposes `keyEnc`/`passEnc`. Status only reflects an already-open entry (listing the servers does not open connections). | Servers never touched since panel start show `idle`. |
| `list(owner)` (servers.js:74) | All stored servers, plus this owner's private servers (marked `private:true`), plus the synthetic `local` entry first when `enableLocal`. | A browser only ever sees its own private servers (`p.owner === owner`). | `local` has `host:'localhost'`, `status:'local'`, no `port`. |
| `entry(id, owner)` (servers.js:84) | Returns the cached live entry or builds it. `id` empty -> 400 "No server selected". `b-` ids: must exist and (if `owner` given) belong to the caller else 404 with the "kept in your browser and is locked" message; `lastUsed` is refreshed. `local`: 404 if disabled. Otherwise looks up the record (404 "Unknown server"), builds the `SshHost`, wraps it with `Sampler`, `FileManager(host,fileRoot)`, `LogReader(host,logDirs)`. | One entry per server holds connection, sampler history and caches, so every request to that server shares them. The ownership check happens before the cache lookup so another session cannot reach a private entry by guessing the id. | When `owner === undefined` (internal callers, e.g. `index.js:102`) the owner check is skipped. A cached private entry survives until `drop`/sweep. |
| `buildHost(rec, overrides)` (servers.js:117) | Decrypts the stored key (`vault.decrypt(rec.keyEnc)`, and `passEnc` if any) through `loadKey`, or uses `overrides.key` (private servers) and returns a new `SshHost`. | Keys are decrypted only at connection-build time, held by the host object in memory. | A bad/rotated vault key makes `entry()` throw. |
| `info(e)` (servers.js:123) | `systemInfo(e.host)` cached for 30 s in `e.info/e.infoAt`. | Hostname/OS/CPU/addresses are static; avoids an SSH round trip on every Overview refresh. | A hostname change shows after up to 30 s. |
| `awsMeta(e)` (servers.js:128) | First call sets `e.aws = null`, starts `fetchInstanceMetadata` in the background and returns `null`; later calls return the stored value. | Never blocks the Overview request on the 2 s metadata timeouts; result appears on the next poll. | One-shot per entry: if the first try fails it stays `null` until the entry is dropped (rebuilt). The promise has no catch (the function itself never rejects). |
| `drop(id)` (servers.js:136) | Stops the sampler, closes the host (clears reaper, ends SSH) and removes the entry. | Called after any change to connection details so the next request reconnects with new data. | Does not remove the stored/private record. |
| `registerPrivate(owner,input)` (servers.js:144) | Validates with `clean`, requires a valid `hostKey` fingerprint (400 "Confirm the server host key fingerprint first"), limits to 30 private servers per owner, parses the key (`loadKeyAsync`), decides the id (existing id, or a client-supplied `b-<uuid>`, else new `b-`+uuid; 409 if taken), builds a record, **verifies by logging in** (`verify`), drops any old live entry, stores `{id,owner,rec,key,lastUsed}` in memory and returns `{server, info}`. | The browser keeps the encrypted vault and re-registers after unlock; the client-supplied id keeps the same id across unlocks so apps/pins that reference it still match. Verifying before storing avoids registering a dead server. | Nothing is persisted. An id owned by another session -> 404 "Unknown server". Another owner's id cannot be taken over. |
| `testPrivate(input)` (servers.js:161) | Same validation and key parse, then `verify` with temporary id `b-test`; stores nothing. | Lets the Add-server form test details before saving. | - |
| `removePrivate(owner,id)` (servers.js:168) | Owner-checked; drops the live entry and the record; returns the record. | Route also forgets deploy data and file pins for that id (`index.js:318-325`). | - |
| `dropOwner(owner)` (servers.js:176) | `vault.dropOwner(owner)` then drops every private server of that owner. | Used by logout and "Lock browser servers" (`index.js:209`, `index.js:296`). | - |
| `sweep()` (servers.js:182) | Runs every 60 s: asks the vault to sweep held secrets (`sweepHeld(sessionAlive, idleMs)`), then drops private servers whose session is no longer alive or idle longer than `idleMs`. | Enforces README: sign-out, expired session or `PANEL_PRIVATE_SERVER_IDLE_MINUTES` of no use removes the keys from panel memory. | Idle is measured from `lastUsed`, updated in `entry()` and `test()` only, not by background sampling. |
| `dropAll()`, `closeAll()` (servers.js:190,192) | Drop every live entry; `closeAll` also clears the sweeper. | Shutdown/tenant disposal. | `dropAll` keeps the sweeper running. |
| `probe(host,port)` (servers.js:197) | Validates host/port via `clean` with dummy name/username, then `probeHostKey`; returns `{fingerprint, host, port}`. | Step 2 of "Adding a server": show the fingerprint without credentials. | No credentials are involved, so no key is needed at this step. |
| `verify(rec,key)` (servers.js:203) | Creates a throwaway `SshHost`, connects, runs `id -un`, `sudo -n true` (skipped for root), reads `PRETTY_NAME` from `/etc/os-release`; returns `{user, sudo, os, latencyMs}`; always `host.close()` in `finally`. | "The panel logs in, checks the user and whether passwordless sudo works, and only then saves the server" (README step 3). Uses a temporary host so a failed attempt leaves no live entry. | Throws the 502 from `connect()` on failure; `sudo:false` is reported, not an error (read-only mode still works). |
| `create(input,createdBy)` (servers.js:215) | `clean`, requires a valid `hostKey`, rejects a duplicate name case-insensitively (409), parses the key, verifies, then **only after success** encrypts key (and passphrase) with `vault.encrypt`, adds metadata (`keyType`, `keyFingerprint`, `keyComment`, `created`, `createdBy`), pushes to `records`, `store.save()`. | Nothing is saved if authentication fails. Passphrase is stored encrypted separately (`passEnc`) so the converted key is reusable. | The record is created with a fresh uuid; `useSudo` defaults to true. |
| `update(id,input)` (servers.js:233) | Finds the record, validates the partial change, enforces unique name, optionally replaces `hostKey` (re-pin, must match `FP_RE`) and key. If `host/port/username/hostKey` changed or a new key was given, it **re-verifies** with the new values before saving; then merges, saves and `drop(id)`. | The host-key re-pin flow: when a rebuilt server changes fingerprint, an admin re-verifies and PUTs the new `hostKey`. Re-verifying avoids saving something unusable. | Name/`fileRoot`/`useSudo`-only edits are saved without reconnecting. Not for private servers (they are replaced via `registerPrivate`). |
| `remove(id)` (servers.js:258) | Drops the entry, splices the record, saves. | Route also forgets deploy state and file pins (`index.js:346-354`). | - |
| `test(id,owner)` (servers.js:266) | Private id: owner check (404 with "locked" text) then `verify(p.rec,p.key)`; stored id: decrypts key and `verify`. | "Test connection" button. | Creates a separate temporary host: it does not reuse (or fix) the live entry. |

#### Feature flows

##### Adding a server (host-key probe / TOFU, key auth, test, save)

```mermaid
flowchart TD
  A["Servers, Add server form"] --> B["POST /api/servers/probe host port"]
  B --> C["servers.probe: clean then probeHostKey"]
  C --> D["Unauthenticated SSH handshake, fingerprint captured, handshake aborted"]
  D --> E["UI shows SHA256 fingerprint"]
  E --> F{"User verified it out of band and ticked the box?"}
  F -->|"no"| X["Stop"]
  F -->|"yes"| G["POST /api/servers with key and hostKey"]
  G --> H["clean, FP_RE, duplicate name check"]
  H --> I["loadKeyAsync: pem, openssh or ppk, passphrase"]
  I --> J["verify: connect with pinned hostKey, id -un, sudo -n true, os-release"]
  J -->|"fails"| Y["502 with friendly SSH error, nothing saved"]
  J -->|"ok"| K["vault.encrypt key and passphrase"]
  K --> L["records.push and store.save"]
  L --> M["return server and info user sudo os latency"]
```

1. `/api/servers/probe` -> `servers.probe` (`index.js:327`, `servers.js:197`) -> `probeHostKey` (`host.js:396`): connects as user `probe`, `hostVerifier` stores the fingerprint and returns `false`.
2. The browser shows the fingerprint (the user compares it with `ssh-keygen -lf` or the EC2 system log) and sends it as `hostKey` with the form (`index.js:332`).
3. `create` (`servers.js:215`): validation (`clean`, `FP_RE`, name uniqueness), `loadKeyAsync` (async so a PuTTY v3 Argon2 decryption can run in a worker without blocking, README "Supported key formats").
4. `verify` (`servers.js:203`) opens a real SSH session using the pinned key, so a wrong fingerprint is refused here too.
5. On success the key is encrypted and the record saved (`servers.js:222-229`); the audit note `server_add` is written by the route (`index.js:334-335`).
6. Why not save first and test later: a half-added server with bad credentials would appear in the list; the README promises "only then saves".

##### Private (browser-only) server registry and its sweep

```mermaid
flowchart TD
  A["Browser unlocks its encrypted localStorage vault"] --> B["POST /api/servers/private with key, hostKey, details"]
  B --> C["registerPrivate: clean, FP_RE, max 30 per owner"]
  C --> D["loadKeyAsync, id b-uuid"]
  D --> E["verify: real SSH login"]
  E -->|"fails"| Y["error to browser, nothing stored"]
  E -->|"ok"| F["drop old live entry, privates.set id with owner and key"]
  F --> G["Requests: scoped route calls entry id owner"]
  G --> H{"owner matches?"}
  H -->|"no"| N["404 kept in your browser and locked"]
  H -->|"yes"| I["lastUsed refreshed, SshHost built from in-memory key"]
  J["sweeper every 60s"] --> K{"session alive and used within idleMs?"}
  K -->|"yes"| L["keep"]
  K -->|"no"| M["drop entry and delete private record"]
  O["logout or Lock browser servers"] --> P["dropOwner: vault.dropOwner and drop all of that owner"]
```

1. Registration: `index.js:286` -> `registerPrivate` (`servers.js:144`).
2. Access: every scoped request calls `servers.entry(serverId, sha(token))` (`index.js:1404`), where `entry` (`servers.js:84-90`) enforces ownership and updates `lastUsed`.
3. Sweep: constructor interval (`servers.js:56`) -> `sweep` (`servers.js:182`); `sessionAlive` is `stateAlive` (`index.js:77,86`): session exists and has not expired.
4. Immediate wipe: logout (`index.js:209`) and `/api/servers/private/lock` (`index.js:296`) call `dropOwner` (`servers.js:176`).
5. After a panel restart the private map is empty by design; the browser re-registers after the user unlocks again.

#### Gotchas and invariants
- Private servers never touch `store.data` or disk: do not add them to `records`, do not log the key. The keys sit decrypted in `privates` memory only.
- `entry()` ownership check must run before the `entries` cache lookup (servers.js:86-90).
- `verify()` must always close its temporary host (`finally`).
- Saving happens only after `verify` succeeds in `create`/`update`.
- After any record change that affects connections, call `drop(id)` so a stale connection is not reused (update/remove/registerPrivate do).
- `publicRecord` is the only serializer for the client; do not return `rec` directly.
- `awsMeta` is fire-and-forget; its first response is always `null`.
- The synthetic `local` server is controlled by `config.enableLocal` and is absent in stateless mode (README "Stateless").

---

### runner.js

#### Role and collaborators
`Runner` executes a bash script on a host as a "live job": output is appended to a log file as it arrives, and UIs poll the log by byte offset. It powers deploys, Docker image builds, package upgrades and swap changes. In `index.js` the shared instance is `deploy.runner`.
Collaborators: `host.stream` (local and SSH), `pkg.startUpgrade`, `swapJob` (`index.js:553-559`), deploy manager (outside this part); the job log is polled with `Runner.read`.

#### Data it owns
| Thing | Shape / where |
|---|---|
| Log file | `<dir>/<id>.log`, created mode 0600, directory mode 0700; capped at `MAX_LOG` = 2 MiB |
| `live` | `Set` of job ids currently running |
| Markers | Lines `@@KEY value` (`KEY` = `[A-Z]+`) printed by the script, parsed into `{KEY: value}` and returned from `run`; not written to the log |
| Job id | `[A-Za-z0-9-]{8,64}` |

#### Function / method reference
| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| constructor (runner.js:12) | `mkdirSync(dir, {recursive, mode 0o700})`, empty `live` set. | Logs may contain secrets (env, tokens printed by tools), so the dir is owner-only. | In stateless mode the dir is a temp folder deleted on exit (README). |
| `file(id)` (runner.js:18) | Validates the id with a regex and returns the log path; throws `Error('bad job id')`. | The id comes from the client in polling URLs: the regex blocks path traversal. | Plain `Error` (not `httpError`): a bad id becomes an HTTP 500 unless the caller validated first. |
| `run({id,host,script,timeout})` (runner.js:23) | Truncates the log, then `host.stream('bash -s 2>&1', {stdin: script, timeout, onData})`. `onData` buffers text, splits complete lines, extracts `@@KEY value` marker lines into `markers`, writes the rest to the log, holds back an incomplete trailing line only if it starts with `@` (possible marker prefix). Writes stop after 2 MiB with a "[log truncated]" line. Adds `r.error` and "!! Timed out" lines, returns `{...streamResult, markers}`; `live` is maintained in `try/finally`. | The script travels on stdin (`bash -s`) so nothing sensitive is on a command line or in `ps`; `2>&1` merges streams. Markers are the machine channel (e.g. `@@STATE ok/failed`, `@@COMMIT`) distinct from human output. Holding back only `@`-prefixed partials avoids delaying normal output while never splitting a marker. | A marker split across chunks is handled only if the partial starts with `@`. Log writes are synchronous (`appendFileSync`): simple and ordered, but they block the event loop for big bursts (inferred). Size cap protects the panel disk. |
| `read(id, offset)` (runner.js:60) | Returns `{text, offset, done, missing?}` for up to 256 KiB from the byte offset; trims an incomplete UTF-8 sequence at the end so characters are never cut; `done` = job not live and everything read. Missing file -> `{missing:true, done:true}`. | Polling UI sends back the returned `offset`; byte offsets avoid re-sending the whole log. | Works only on this panel's disk, not on the remote host. |
| `append(id,text)`, `remove(id)` (runner.js:78,80) | Best-effort append to / delete the log, errors ignored. | Used by managers to add notes or clean up. | Silent failure by design. |

#### Feature flow: live job (any long script)

```mermaid
flowchart TD
  A["Route starts a job: new uuid id"] --> B["runner.run id host script timeout"]
  B --> C["log file truncated, id added to live"]
  C --> D["host.stream bash -s with script on stdin"]
  D --> E["chunks to onData"]
  E --> F{"complete line starts with at at KEY ?"}
  F -->|"yes"| G["store in markers, not logged"]
  F -->|"no"| H["append to log up to 2 MiB"]
  D --> I["stream ends or timeout"]
  I --> J["error or timed out lines added, id leaves live"]
  K["UI polls read id offset"] --> L["text from offset, new offset, done flag"]
```

1. Route returns `{id}` immediately; the job runs in the background (`pkg.startUpgrade` at `pkg.js:115`, `swapJob` at `index.js:553-559`).
2. `onData` (`runner.js:36-49`) turns chunks into lines/markers.
3. `read` (`runner.js:60-76`) is polled by the browser until `done`.

#### Gotchas and invariants
- Marker syntax is `@@UPPERCASE value` at the start of a line; scripts must never print such a line for other purposes.
- `live.delete` is in `finally`, so `done` becomes true even when the job throws.
- Job ids must pass `file()`; never build log paths elsewhere.
- Rejection of `run` is only possible for the synchronous `file()`/`writeFileSync` errors; stream failures resolve with `error`.

---

### sys.js

#### Role and collaborators
System metrics and inspection through a `Host`: CPU/memory/swap/load/network sampling for the Overview graphs, static system info, disks, processes (and killing them), listening ports. Parsers are pure functions so tests can feed them captured text.
Collaborators: `ServerRegistry.entry` creates one `Sampler` per server; `servers.info` calls `systemInfo`; routes in `index.js:362-411` (`/api/system`, `/api/metrics`, `/api/alerts`, `/api/processes`, `/api/processes/kill`, `/api/network/ports`).

#### Data it owns
| Thing | Shape |
|---|---|
| Sample point | `{t, cpu, cores[], mem:{used,total,percent}, swap:{used,total}, load[3], uptime, rx, tx}` (rx/tx = bytes per second summed over all non-`lo` interfaces) |
| `Sampler.history` | Ring of at most `length` points (`PANEL_HISTORY`, default 200), in memory only |
| Info | `{hostname, os, kernel, arch, cpuModel, cpuCount, interfaces[{name,address,family,mac,internal}], user}` |
| Disk | `{filesystem,type,total,used,available,percent,mount}` (bytes) |
| Process | `{pid,ppid,user,cpu,mem,rss,elapsed,state,name,command(<=300)}` |
| Listener | `{proto,state,local,peer,process,pid}` |

#### Function / method reference
| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `SNAPSHOT_SCRIPT` (sys.js:7) | One `sh` loop printing `@@stat`, `@@meminfo`, `@@loadavg`, `@@uptime`, `@@net/dev` sections from `/proc`. | One SSH round trip per sample instead of five. | Linux `/proc` only; BSD/macOS targets are not supported. |
| `sections(text)` (sys.js:9) | Splits text at `@@name` marker lines into `{name: body}`. | Shared by snapshot and info parsing. | A name containing `@@` at line start in the data would confuse it (not possible with these sources). |
| `parseCpu` (sys.js:20) | For lines `cpu`/`cpuN`, returns `{idle: idle+iowait, total: sum}`. | CPU% needs two snapshots; counters are cumulative. | Ignores steal/guest accounting nuance (counted in total). |
| `parseMem` (sys.js:27) | kB -> bytes; `available` = `MemAvailable` or fallback `MemFree+Buffers+Cached`; `used = total - available`; swap used from `SwapTotal - SwapFree`. | `MemAvailable` is the right "free for apps" number (matches what `free` reports as available); fallback for old kernels. | - |
| `parseNet` (sys.js:41) | Per-interface `{rx: bytes, tx: bytes}` from `/proc/net/dev` (field 0 and 8). | - | Counters can wrap or reset; the sampler clamps negatives to 0. |
| `Sampler` constructor (sys.js:54) | Stores host/interval (default 3000 ms)/length (200)/`idleMs` (60 s); empty history. | - | - |
| `Sampler.touch()` (sys.js:61) | Marks "someone is looking"; starts a `setInterval` (unref) if not running; the timer stops itself after `idleMs` without `touch`. If history is empty it takes two samples 400 ms apart. | "Samples only while someone is looking": no constant SSH traffic/CPU for unattended servers. Second sample gives a real CPU delta instantly so the first chart is not 0%. | After going idle, history stays but there is a gap; `prevCpu/prevNet` are reset by `stop()` so the first new sample shows 0 CPU. |
| `Sampler.stop()` (sys.js:77) | Clears timer and previous counters. | Prevents bogus deltas after a gap. | - |
| `Sampler.sample()` (sys.js:79) | Guard `running` (returns latest if a sample is in flight); runs the snapshot via `host.run('sh',['-c',script],{timeout 8000})`; empty stdout -> `httpError(502, ...)`; computes CPU % per total and per core from idle/total deltas (clamped 0-100), network rate from byte deltas / elapsed (skips `lo`, clamps negatives), pushes to `history`, trims to `length`. | The `running` guard prevents overlapping SSH commands when a server is slow. | Errors propagate to `touch()` callers (first sample) but are swallowed in the interval (`.catch(() => {})`). |
| `Sampler.latest()` (sys.js:122) | Last point or `null`. | Used by `/api/alerts` and `/api/system` (uptime). | - |
| `INFO_SCRIPT`, `parseInfo`, `systemInfo` (sys.js:127-164) | Runs hostname/os-release/uname/CPU model/`nproc`/`ip -o -4 addr`/`id -un` in one command and parses it; empty stdout -> 502. | Static info is one command and cached 30 s by the registry. | IPv4 addresses only; `mac` is always `''`. |
| `PSEUDO_FS`, `parseDf`, `disks` (sys.js:168-190) | `df -P -k -T` parsed; hides pseudo filesystems except `/` and mounts under `/proc`, `/sys`, `/dev/`; dedupes by `filesystem+mount`; sizes converted from KiB to bytes. | Overlay/tmpfs noise hides the real disks; `-P` gives stable one-line-per-fs output. | If `df` fails returns `[]` silently. |
| `parsePs`, `processes` (sys.js:194-211) | `ps -eo pid,ppid,user:20,pcpu,pmem,rss,etime,stat,comm,args --sort=-pcpu`; returns `{available,list}` or `{available:false,error}`. | `user:20` stops long user names being truncated to `+`. Sorted by CPU server-side. | Requires procps `ps` (GNU). `command` capped at 300 chars. |
| `SIGNALS`, `killProcess(host,pid,signal)` (sys.js:213-226) | Validates: integer pid > 1 (400 "Refusing to signal that PID"), not the panel's own pid for local hosts, signal in allow-list; runs `kill -s NAME pid` via `runPriv`; maps stderr to 404 "No such process", 403 "Permission denied", else 500. | PID 1 and the panel itself are protected; allow-list stops arbitrary args; sudo lets admins kill root processes. | `kill` only (no `killall`/by name). A pid on a remote host could still be the SSH daemon etc.: admin responsibility. |
| `parseSs`, `listeningPorts` (sys.js:230-245) | `ss -H -tulnp` (via `runPriv`, so process names are visible) -> `{proto,state,local,peer,process,pid}`; `ss` missing -> `{available:false}`. | Process names need root; hence `runPriv`. | Without sudo, `process` is empty for other users' sockets. |

#### Feature flows

##### Metrics sampling (Overview graphs)

```mermaid
flowchart TD
  A["Browser polls GET /api/metrics since t"] --> B["sampler.touch"]
  B --> C{"timer running?"}
  C -->|"no"| D["setInterval every PANEL_SAMPLE_MS"]
  C -->|"yes"| E["lastTouch updated"]
  D --> F{"history empty?"}
  F -->|"yes"| G["sample, wait 400 ms, sample again"]
  F -->|"no"| H["return"]
  I["timer tick"] --> J{"idle over 60 s?"}
  J -->|"yes"| K["stop timer, reset counters"]
  J -->|"no"| L["sample: one sh command reads /proc"]
  L --> M["compute cpu and net deltas, push, trim to 200"]
  G --> N["route returns points newer than since"]
  H --> N
```

1. Route `index.js:370-374`; `touch` `sys.js:61`; `sample` `sys.js:79`.
2. The browser keeps `since` so only new points are sent.
3. `/api/alerts` also calls `touch` (`index.js:377`) and compares `latest()` with thresholds.

##### Processes, kill and listening ports

```mermaid
flowchart TD
  A["Processes page"] --> B["GET /api/processes"]
  B --> C["ps -eo ... sorted by cpu, parsePs"]
  A --> D["POST /api/processes/kill pid signal"]
  D --> E{"pid integer above 1, not panel pid, signal allowed?"}
  E -->|"no"| X["400"]
  E -->|"yes"| F["runPriv kill -s SIG pid"]
  F -->|"No such process"| N["404"]
  F -->|"not permitted"| P["403"]
  F -->|"ok"| O["audit process_signal, ok true"]
  A --> G["GET /api/network/ports"]
  G --> H["runPriv ss -H -tulnp, parseSs"]
```

Steps: `index.js:404-411`, `sys.js:207-245`.

#### Gotchas and invariants
- Parsers are exported and tested with fixed text; keep `LC_ALL=C` assumptions (English `ps`/`df` output).
- The sampler must never run without a viewer (`touch` + idle stop); do not call `sample()` from a background timer elsewhere.
- Kill protections (pid <= 1, panel pid, signal allow-list) are security rules, not UX.
- Sampling history is in memory and lost on restart/drop (`ServerRegistry.drop` stops the sampler).

---

### ops.js

#### Role and collaborators
The grab-bag of server operations: systemd services, the whole Docker page (containers, images, volumes, networks, stats, exec shell, cleanup, limits, port tester), the file manager (`FileManager`), log reading (`LogReader`) and cron. Every function takes a `host`; all argument values are validated by allow-lists/regexes and passed as separate arguments (no shell string building) except where a fixed script is run through `bash -s`/`sh -c`.
Collaborators: routes in `index.js` (services 424-432, docker 443-518, files 605-653, logs 656-660, cron `/api/cron`); `ServerRegistry.entry` builds `FileManager`/`LogReader`; `docker run` helpers are also used by compose/deploy modules outside this part (`parseMemory` etc. are exported). Note: there is no terminal code in `ops.js`; the server Terminal is `host.runShell` (see host.js) and the container terminal is `dockerExec` below.

#### Data it owns
| Thing | Shape |
|---|---|
| Service | `{unit, load, active, sub, description, enabled}` |
| Container | `{id,name,image,state,status,ports,created,cpu,mem,net,pids,project}` |
| Image | `{id,repo,tag,size,created}` |
| Volume | `{name,driver,scope,project,unused,usedBy[]}`; sizes: `{kb, created}` |
| Network | `{id,name,driver,scope,internal,subnet,gateway,containers,containerNames,created,project,builtin}` |
| Limits | `{name,state,memory,memoryReservation,memorySwap,cpus,pidsLimit,restart:{name,maxRetries},project}` |
| File entry | see host.js; `FileManager` state: `host`, `fs`, `root`, `rootSep` |
| Crontab | `{available, content, now:{wall,zone,offset} or null, hint?}` |
| Persistence | None here; everything is read from or written to the managed server. |

#### Function / method reference: services

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `UNIT_RE`, `SERVICE_ACTIONS` (ops.js:9-10) | Unit names must end in `.service/.socket/.timer` with a safe charset; actions start/stop/restart/reload/enable/disable. | Allow-list: the unit becomes an argument to `systemctl` with sudo. | `.mount`, `.target` units are not manageable. |
| `parseUnits` (ops.js:12) | Parses `systemctl list-units --plain --no-legend` lines to `{unit,load,active,sub,description}`. | Pure parser. | - |
| `listServices` (ops.js:19) | `list-units --type=service --all` + `list-unit-files` for the enabled state, merged; systemd missing/failing -> `{available:false,error}`. | Two commands because `list-units` does not show enabled/disabled. | Units not in unit-files show `enabled:'unknown'`. |
| `serviceAction` (ops.js:31) | Validates unit/action (400), `runPriv systemctl <action> <unit>` (60 s); failure -> `httpError(500, stderr)`. | `runPriv` so non-root users with sudo can manage services. | Needs passwordless sudo; otherwise the sudo error is shown. |
| `serviceStatus` (ops.js:39) | `systemctl status unit --no-pager -n 30`, returns raw text. | Non-privileged `run`: status is readable without sudo. | A failed unit gives exit 3 but still has output; errors are not thrown. |

#### Function / method reference: Docker

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `DOCKER_ID_RE`, `DOCKER_ACTIONS`, `jsonLines` (ops.js:47-50) | Container/volume/network name/id validator (starts alphanumeric, <=128); actions start/stop/restart/pause/unpause/kill/rm; parse JSON-lines output skipping bad lines. | The leading alphanumeric blocks values that look like options (`-f`). `--format '{{json .}}'` is stable machine output. | `docker` output with other formatting is ignored. |
| `dockerOverview` (ops.js:52) | `docker ps -a` first (missing -> `{available:false, notInstalled:true}`; failure -> `error`), then `docker stats --no-stream` and `docker images` in parallel; joins stats by id and extracts the compose project label. | The not-installed state drives the "Install Docker" button; stats are optional. | `stats --no-stream` takes ~1-2 s. |
| `dockerAction` (ops.js:72) | Validated start/stop/restart/pause/unpause/kill/rm of one container; failure -> 500. | `rm` is the only action with a different arg shape. | `rm` has no `-f`: a running container must be stopped first. |
| `dockerLogs` (ops.js:80) | `docker logs --tail N --timestamps` (N 1-2000, default 200), stdout+stderr, last 500 000 chars. | Docker writes app output to both streams. | Not a follow/stream; poll to refresh. |
| `IMAGE_REF_RE`, `PORT_RE`, `ENV_RE`, `VOLUME_RE`, `RESTART_POLICIES`, `lines`, `imageRef` (ops.js:89-99) | Validators for image ref, port mapping (`[ip:]host:container[/proto]`), `NAME=value`, volume (`/path:/path` with optional `:ro` or `:rw`, or `volume:/path`), restart policy; `lines` splits arrays or newline text. | Whitelisting every field since values are passed as separate args to `docker run`. | `VOLUME_RE` forbids `:` inside paths (Windows-style paths, SELinux `:z` flags). |
| `dockerRunArgs(spec)` (ops.js:102) | Builds the `docker run -d`/`create` argument list: name, restart (default `unless-stopped`), ports, env, volumes, memory, cpus, image, then command words split by whitespace. Throws 400 with a specific message per field. | "No shell involved: every value is its own argument". Pure so it is unit-tested (`docker run` command injection is impossible). | Command is split on whitespace: no quoting/arguments with spaces; use an image entrypoint or compose for that. |
| `dockerRun` (ops.js:124) | Runs the args via `runPriv` (10 min timeout, because `run` may pull the image); returns `{ok,id}` (first 12 chars of the last output line); failure -> 400 with last 800 chars of stderr. | Last line because `docker run` prints pull progress before the id. | - |
| `dockerRemoveImage` (ops.js:131) | `docker rmi <validated ref>`. | - | An image in use fails with Docker's message (400). |
| `dockerImageScript({useSudo},spec)` (ops.js:138) | Returns a bash script for the live Runner: `docker pull <image>`, or build from `gitUrl` (https only, restricted charset) or from Dockerfile text (must contain `FROM`/`ARG`, <=64 KB, sent base64 through `printf` piped to `base64 -d` piped to `docker build -`). Checks docker/git are installed (`!! ...`). | Builds/pulls can take minutes and need live output; Dockerfile via base64 avoids quoting problems and temporary files. https-only git URL blocks `file://`, `ssh://` and shell metacharacters. | Docker build context is stdin (no `COPY` of local files). |
| `parseMountUsers`, `dockerVolumes`, `dockerVolumeSizes` (ops.js:163-197) | Maps volume/path -> container names from `docker ps -a --format` with `{{.Names}}`, a pipe, `{{.Mounts}}`; lists volumes with `unused` (dangling filter) and `usedBy`; sizes run a bash loop (`du -sk` per volume mountpoint, 20 s each, max 80 volumes) returning `{kb, created}`. | Sizes are slow (disk walk), so the page requests them separately; `usedBy` shows why a volume is not dangling. | `du` on a mountpoint needs root (`runPriv bash -c`); size is `null` if it fails. Capped at 80 volumes. |
| `dockerNetworks` (ops.js:199) | `network ls` + one `network inspect` for all ids; adds subnet/gateway/containers/builtin flags. | A single inspect call keeps it fast. | - |
| `dockerInspect` (ops.js:219) | `docker volume inspect <name>` or `docker network inspect <name>`, output cut to 200 000 chars; `kind` limited to volume/network. | Read-only detail view. | - |
| `dockerVolumeAction` (ops.js:227) | `prune` (with `-a` only if `spec.all === true`; retries without `-a` when old Docker says "unknown shorthand flag"), `create`, `rm`. | Docker 23+ prunes only anonymous volumes without `-a`; older versions prune every unused volume and do not know `-a` (comment at ops.js:230). | `prune -a` deletes named unused volumes: the UI must confirm (not enforced here). |
| `dockerNetworkAction` (ops.js:252) | `prune`, `create` (bridge, optional validated CIDR /<=30, `--internal`), `rm` (built-in `bridge/host/none` refused). | Subnet validated octet by octet. | Only bridge driver creation. |
| `dockerStats` (ops.js:289) | One-shot `docker stats --no-stream` (and optional `docker top`) for a container, numbers parsed; throws 400 if not running. | Charts are built in the browser from repeated calls; `withTop` only for admins (`index.js:476`). | Not a continuous stream. |
| `dockerExec` (ops.js:306) | Runs one command inside a running container: validates id, command (<=10 000), shell `sh` or `bash`, `user` (name/uid[:group]), `workdir`; runs `docker exec [-u][-w] id shell -c wrapper shell command` where wrapper = `exec 2>&1; trap 'print CWD marker' EXIT; eval "$1"`. Returns `{output, cwd, code, ms, timedOut}`; derives timeout from the marker being absent. | The container "terminal": `cd` carries over via the CWD marker (like host `runShell`). Command is passed as `$1` (an argument), not interpolated, so the host shell never sees it; EXIT trap works even if the command calls `exit`. | No TTY: no interactive programs. If the command `exec`s another program the marker is lost and the cwd is the `workdir` sent. |
| `PRUNE_TARGETS`, `dockerDiskUsage`, `dockerPruneArgs`, `dockerPrune` (ops.js:334-364) | `docker system df`; builds prune args for images/containers/builder/system (`-f`, optional `-a`, `--filter until=Nh` for 1-87600 hours); refuses a `volumes` option; returns reclaimed space parsed from output. | Volumes are deliberately excluded (error text at ops.js:349 explains: `system prune --volumes` only removes anonymous volumes and needs `-a`, which would also delete every unused image). | - |
| `parseMemory`, `parseCpus`, `parsePids` (ops.js:372-393) | `512m`/`2g`/`1.5g`/bytes -> bytes (min 6 MiB, max 1 PiB; empty/0/unlimited -> 0); CPUs 0.01-512; pids >=1 (0/-1/empty -> -1). | Docker refuses less than 6 MiB; early validation gives clear messages. | - |
| `dockerLimits` (ops.js:395) | `docker inspect` -> current memory/soft limit/swap/cpus/pids/restart policy. | Used for the editor and for validation in update. | - |
| `dockerUpdateArgs(spec,current)` (ops.js:417) | Builds `docker update` flags from present keys only. Refuses to "remove" an existing memory/soft/CPU limit (Docker silently ignores `--memory 0`), enforces soft <= hard, swap option keep/none/unlimited (`none` needs a memory limit), pids and restart policy (`on-failure:N` retries 1-1000); empty change -> 400 "Nothing to change". | Honest errors instead of a button that silently does nothing (comment at ops.js:413-416). | Removing a limit requires recreating the container. |
| `dockerUpdate` (ops.js:456) | `dockerLimits` -> `dockerUpdateArgs` -> `docker update`; adds a tip for the memory/memoryswap error; returns the new limits. | Reads current limits first so the validation can compare. | - |
| `PROBE_SCRIPT`, `classifyProbe`, `parseProcNetTcp`, `listenAdvice`, `dockerProbe` | See "Port test" flow below. | | |

##### dockerProbe pieces in detail
| Name | What it does | Why | Limits |
|---|---|---|---|
| `PROBE_SCRIPT(port)` (ops.js:469) | On the server: `curl` to `http://127.0.0.1:P/` (6 s), printing `http <rc> <code>`; on TLS-type errors (rc 35, 52, 56, 60) retries `https` with `-k`; without curl uses bash `/dev/tcp`. | Tests the published port from the server itself, separating "app problem" from "firewall problem". | `Number(port)` is interpolated: validated beforehand (1-65535). |
| `classifyProbe(lines)` (ops.js:480) | Pure: turns the probe lines into a verdict `{level: ok/warn/bad, code, message[, status]}` (open, ok, refused rc 7, timeout rc 28, noreply rc 52/56, tls rc 35/60, error, noresult). | Pure and exported for unit tests. | - |
| `parseProcNetTcp(text)` (ops.js:501) | Parses `/proc/<pid>/net/tcp(6)` for state `0A` (LISTEN) -> `[{port, loopback}]`; a port bound on any interface wins over loopback. | Shows what the app listens on INSIDE the container without needing tools in the image (reading the main process's network namespace from the host). | Needs root (`runPriv cat`); IPv4-mapped/IPv6 loopback detection is by address pattern. |
| `listenAdvice(listeners,hostPort,containerPort)` (ops.js:516) | Returns `{kind, text}`: none / loopback / nothttp / otherport. | Converts raw sockets to the most likely fix (listen on 0.0.0.0, use another port mapping). | Heuristic. |
| `dockerProbe(host,id,port)` (ops.js:527) | Orchestrates the "why can't I open this port?" test, see flow. | | |

#### Function / method reference: files (`FileManager`)

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| constructor (ops.js:589) | `root = posix.resolve('/', root or '/')`, `rootSep` = root + `/` (or root if it already ends with `/`). | A prefix compare with trailing slash prevents `/home/a` matching `/home/ab`. | Root is fixed at entry build; changing `fileRoot` drops the entry (`ServerRegistry.update`). |
| `inside(abs)` (ops.js:596) | `abs === root || abs.startsWith(rootSep)`. | - | - |
| `resolve(rel,{mustExist})` (ops.js:599) | Strips NULs, resolves the client path against the root (`posix.resolve(root, './'+rel)`), 400 "Path is outside the allowed root" if it leaves the root lexically; then `realpath`s the root (404 "File manager root ... does not exist") and the target (or its parent for new files) and rejects if the real path escapes the real root (400 "Path escapes the allowed root"). `realpath` errors: `EACCES` -> 403 "Permission denied", else 404 "Not found". Returns the absolute path. | Two layers: lexical (`..`) and physical (symlink) containment. Resolving the parent for not-yet-existing targets lets create/write/rename work. | A symlink swapped between the check and the use (TOCTOU) is not prevented; the final path is the lexical `abs`, not the real path (inferred from code). The root being `/` disables confinement. |
| `rel(abs)` (ops.js:614) | Path relative to root, shown with a leading `/`. | The UI never sees the real server root path in listings. | - |
| `list(rel)` (ops.js:616) | `resolve`, `stat` (400 "Not a directory"), `readdir`, sorted directories first then by name (`localeCompare`); returns `{path, root, entries}`. | `root` is returned for the "access strip" text. | No pagination for huge directories. |
| `read(rel,maxBytes=2 MiB)` (ops.js:625) | Only regular files (400), size limit (413 "download it instead"), reads the whole file, rejects content containing NUL (415 "Binary file; download it instead"), returns `{path,size,content}` utf8. | Editor is for text; avoids loading large/binary files into the browser. | NUL check is the only binary detection. |
| `write(rel,content)` (ops.js:635) | content must be a string; `resolve(mustExist:false)`; `fs.writeFile`. | Parent existence/containment is checked by the resolve. | Not atomic (direct overwrite); the route reads JSON up to 8 MiB (`index.js:608`). Local writes use default mode for new files. |
| `mkdir`, `rename`, `remove`, `chmod` (ops.js:642-668) | `mkdir` non-recursive; `rename` resolves source (must exist) and target (may not exist) and refuses the root; `remove` refuses the root, delegates to `fs.rm` (recursive); `chmod` accepts only 3-4 octal digits. | Root can never be moved/deleted. | `remove` of a non-empty directory deletes recursively with no extra confirmation here (UI asks). |
| `downloadStream(rel)` (ops.js:670) | File only; returns `{abs,size,name,stream}`. | Streaming keeps memory flat for big files (route sets `Content-Length` and `Content-Disposition`, `index.js:642-653`). | Size comes from `stat` before streaming. |
| `upload(dirRel,name,req,limit)` (ops.js:677) | Validates the file name (no `/ \ NUL`, not `.`/`..`), target dir; streams the request body through a counting `Transform` (413 "Upload too large" above `limit`, default 200 MB via `PANEL_MAX_UPLOAD_MB`) into `<target>.upload-<pid>-<ms>`, deletes the temp file on any error, then renames over the target. | Temp-then-rename: a failed or oversized upload never leaves a half-written file under the real name and never corrupts an existing file. Counting while streaming enforces the limit without buffering. | Overwrites an existing file with the same name silently. Request abort -> `counter.destroy(e)` -> cleanup. |

#### Function / method reference: logs and cron

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `filterLines(text,q)` (ops.js:707) | Case-insensitive substring filter, line-wise. | Server-side filter keeps responses small. | Substring, not regex. |
| `LogReader` constructor (ops.js:714) | Resolves the allowed directories (`PANEL_LOG_DIRS`, default `/var/log`). | - | - |
| `sources()` (ops.js:719) | `find <dir> -maxdepth 2 -type f -printf '%p\t%s\t%T@\n'` via `runPriv` for each dir, sorted by mtime, max 500, plus `journal: true` if `journalctl --version` works. | `runPriv` so root-only logs are listed. | Depth 2 only. |
| `file(p,lines,q)` (ops.js:733) | `realpath -e` (via `runPriv`) then requires the real path to be inside a log dir (403 "File is outside the allowed log directories"), rejects compressed logs (415), `tail -c 2 MiB`, filters, returns last N lines (1-5000, default 300). | Realpath-then-check defeats symlink escapes (`/var/log/x -> /etc/shadow`); tail of bytes bounds memory. | Only the last 2 MiB are searchable. Errors: `denied` -> 403. |
| `journal({unit,lines,priority,q,since})` (ops.js:745) | `journalctl --no-pager -o short-iso -n N` with allow-listed `-u`, `-p` (names or 0-7), `--since` (`1h`, `24h`, `7d` mapped to phrases); missing journalctl -> 501. | Allow-list and mapping avoid passing user text to `--since`. | - |
| `readCrontab` (ops.js:771) | `crontab -l` (missing -> `{available:false, hint: CRON_HINT}`), plus the server's current time/zone via `date` formatted as ISO time, zone and offset separated by pipes; empty content when the user has no crontab. | "Next run" must be computed in the server's clock/time zone, not the browser's (comment at ops.js:774). Hint explains cronie is not shipped with Amazon Linux 2023. | The crontab of the SSH user only (no sudo). |
| `validateCrontab(content)` (ops.js:780) | Line-by-line sanity check: blank/comment OK, `NAME=value` env lines OK, `@reboot`, `@daily` and similar lines need a command, otherwise 5 schedule fields (chars `0-9 * , / - letters ? L W #`) + a command. Returns an error list. | Fast feedback before replacing the whole crontab. | Syntax only; `crontab -` remains the final judge. |
| `writeCrontab(host,content)` (ops.js:795) | Validates (400, errors joined by newlines), normalises CRLF and the trailing newline, feeds it to `crontab -` on stdin; failure -> 400 with stderr. | Stdin (not a temp file) so nothing is left on disk; a trailing newline is required by some crons. | Replaces the whole table (no per-line edit). |

#### Feature flows

##### Files browser operations

```mermaid
flowchart TD
  A["Files page action"] --> B{"operation"}
  B -->|"list"| L1["GET /api/files/list path"]
  B -->|"read"| R1["GET /api/files/read path"]
  B -->|"write"| W1["PUT /api/files/write path content"]
  B -->|"upload"| U1["POST /api/files/upload path name, body is the file"]
  B -->|"download"| D1["GET /api/files/download path"]
  L1 --> RES["FileManager.resolve"]
  R1 --> RES
  W1 --> RES
  U1 --> RES
  D1 --> RES
  RES --> C1{"inside root lexically?"}
  C1 -->|"no"| E1["400 outside the allowed root"]
  C1 -->|"yes"| C2["realpath root and target or parent"]
  C2 -->|"EACCES"| E2["403 Permission denied"]
  C2 -->|"other error"| E3["404 Not found"]
  C2 -->|"real path escapes root"| E4["400 escapes root"]
  C2 -->|"ok"| OP["operation on host.fs: readdir, readFile, writeFile, writeFrom or createReadStream"]
  OP -->|"fs error with code"| EH["central handler maps ENOENT 404, EACCES 403, EEXIST 409"]
```

1. All routes are admin-only and scoped to one server (`index.js:605-653`); the `FileManager` was created with that server's `fileRoot`.
2. `resolve` (`ops.js:599-612`) is the single gate for every path.
3. List: `stat` must be a directory (`ops.js:618-619`), entries sorted (`ops.js:621`).
4. Read: file, <= 2 MiB, no NUL (`ops.js:625-633`). Write: `resolve(mustExist:false)` then `fs.writeFile` (`ops.js:635-640`).
5. Upload (`ops.js:677-699`): name check, counting Transform, `.upload-<pid>-<ms>` temp file, rename over target; on error the temp file is removed.
6. Download: `downloadStream` (`ops.js:670`), route sends headers and pipes (`index.js:642-653`); a stream error destroys the response.
7. Permission-denied path: SFTP status 3 -> `sftpError` code `EACCES` (`host.js:166`); local `fs` errors carry `EACCES` natively; `resolve` maps its own realpath failures (`ops.js:607`); the central handler turns any remaining `EACCES`/`EPERM` into HTTP 403 with the message "Permission denied" (`index.js:1415-1418`); the browser matches that exact message and opens the explanatory modal with a ready `sudo chown -R <user>: <path>` command to run in the Terminal (`public/app.js:1894-1907`).
8. The Files page deliberately does NOT use sudo (it uses `host.fs` / SFTP as the SSH user): reading and downloading works for what the user can read; writing to root-owned folders is refused instead of silently escalating (reason inferred from the modal text: "the Files page works as <user>").

##### Upload in detail (temp file then rename)

```mermaid
flowchart TD
  A["POST /api/files/upload"] --> B["validate name, resolve directory, must be dir"]
  B --> C["tmp = target.upload-pid-ms"]
  C --> D["req pipe counter pipe fs.writeFrom tmp"]
  D --> E{"size over limit or stream error?"}
  E -->|"yes"| F["rm tmp, throw 413 or error"]
  E -->|"no"| G["fs.rename tmp to target, overwrites existing"]
  G --> H["return ok and size"]
```

Steps: `ops.js:677-699`; `rename` overwrites via `posix-rename` on SSH (`host.js:365-372`).

##### Docker port test ("why can't I open this port?")

```mermaid
flowchart TD
  A["POST /api/docker/probe id port"] --> B["validate id and port"]
  B --> C["docker inspect: state, port bindings, image, pid"]
  C --> D{"running?"}
  D -->|"no"| V1["verdict notrunning"]
  D -->|"yes"| E{"port published?"}
  E -->|"no"| V2["verdict notpublished"]
  E -->|"yes"| F["bash -s PROBE_SCRIPT on server: curl http, retry https, or /dev/tcp"]
  F --> G["classifyProbe: ok, refused, timeout, noreply, tls"]
  G -->|"not ok"| H["docker logs tail 15 and image EXPOSE ports"]
  H --> I["cat /proc/pid/net/tcp and tcp6, parseProcNetTcp"]
  I --> J["listenAdvice: loopback only, other port, not http, none"]
  G -->|"ok"| K["advice: open the security group port"]
  V1 --> L["return verdict checks logs advice raw"]
  V2 --> L
  J --> L
  K --> L
```

1. Route `index.js:490-494`; function `ops.js:527-584`.
2. Checks array records each step ("Container is running", "Port N is published", "HTTP request from the server", "Ports the app listens on inside the container").
3. The HTTP test runs on the server against `127.0.0.1` (`ops.js:547`), so it tests the container/app, not the firewall; when it works the advice tells the user to open the inbound port in the security group (`ops.js:580-582`).
4. The inside-the-container view uses the container's main pid from `docker inspect` (`State.Pid`) and reads its kernel socket table (`ops.js:566-571`).
5. The image's `EXPOSE` list is read from the image (not the container), because publishing a port also adds it to the container's exposed list (comment at ops.js:557-558).

##### Container shell (`dockerExec`) and Terminal comparison

```mermaid
flowchart TD
  A["POST /api/docker/exec id command shell user workdir"] --> B["validate every field"]
  B --> C["host.runPriv docker exec -u -w id shell -c wrapper shell command"]
  C --> D["wrapper: merge stderr, trap EXIT prints CWD marker, eval command"]
  D --> E{"marker in output?"}
  E -->|"yes"| F["split output and new cwd"]
  E -->|"no, timed out"| G["return timedOut true"]
  E -->|"no, docker error on stderr"| H["400 with stderr"]
  E -->|"no, command exec replaced shell"| I["return output, old cwd"]
```

Steps: route `index.js:477-481`, function `ops.js:306-331`.

##### Services, logs, cron

```mermaid
flowchart TD
  A["Services page"] --> B["GET /api/services: list-units plus list-unit-files"]
  A --> C["POST /api/services/action unit action"]
  C --> D{"UNIT_RE and action in list?"}
  D -->|"no"| X["400"]
  D -->|"yes"| E["runPriv systemctl action unit"]
  F["Logs page"] --> G["GET /api/logs/sources: find in log dirs, journal flag"]
  F --> H["GET /api/logs/file path"]
  H --> I["realpath -e, must be inside log dirs, not compressed"]
  I --> J["tail -c 2 MiB, filter, last N lines"]
  F --> K["GET /api/logs/journal unit priority since q"]
  K --> L["journalctl with allow-listed flags"]
  M["Cron page"] --> N["GET /api/cron: crontab -l plus server date"]
  M --> O["PUT /api/cron content"]
  O --> P["validateCrontab then crontab - on stdin"]
```

Steps: services `ops.js:19-43`; logs `ops.js:713-765` (routes `index.js:656-660`); cron `ops.js:771-803` (routes `/api/cron`).

#### Gotchas and invariants
- Every identifier that reaches a command line is regex/allow-list validated (`UNIT_RE`, `DOCKER_ID_RE`, `IMAGE_REF_RE`, ...); keep new features consistent: validate, then pass as separate args to `run`/`runPriv`.
- The only raw-shell constructions are `dockerImageScript` (values `shq`-quoted), `PROBE_SCRIPT` (numeric port), `dockerVolumeSizes` (fixed script) and `dockerExec` (command passed as an argument and `eval`ed inside the container shell: that is the feature).
- `FileManager.resolve` is the only path gate; never call `host.fs` with client paths directly.
- Error `code`s (`ENOENT`, `EACCES`, `EEXIST`) from `host.fs` are part of the contract with `index.js:1415`.
- `FileManager` root `/` removes confinement (explicitly supported; test `filesroot.test.js`).
- Volumes are never pruned by the system cleanup (see `dockerPruneArgs`).
- Log reading is restricted to `PANEL_LOG_DIRS`, and logs are admin-only because they may contain secrets (`index.js` comment "logs (admin only; may contain secrets)").
- `dockerUpdateArgs` refuses to remove limits Docker cannot remove; do not "fix" this by sending 0.

---

### pkg.js

#### Role and collaborators
The Updates page backend for dnf-based hosts (Amazon Linux 2023 / Fedora family): list available updates with security severity, whether a reboot or service restarts are needed, run upgrades as a live job, and show dnf history.
Collaborators: routes `index.js:434-440`; `Runner` (`deploy.runner`); `host.run/runPriv/connect`.

#### Data it owns
| Thing | Shape |
|---|---|
| `busyHosts` | Module-level `Set` of host ids with an upgrade running (in memory, per panel process) |
| Update row | `{name, arch, version, repo, security (severity or ''), advisory}` |
| Result of `listUpdates` | `{available, updates, securityCount, rebootRequired (true/false/null), restartServices[], busy}` |
| History entry | `{id, command, when, actions, altered}` (max 12) |

#### Function / method reference
| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `PKG_RE` (pkg.js:4) | Package-name validator (`[A-Za-z0-9][A-Za-z0-9._+-]{0,127}`). | Names go on a dnf command line. | Rejects names with `:` or `*`, so no epochs/globs. |
| `parseCheckUpdate` (pkg.js:7) | Parses `name.arch version repo` lines of `dnf -q check-update`; stops at "Obsoleting Packages". | The obsoleting section has a different meaning and would add false rows. | Wrapped (multi-line) entries are not joined. |
| `parseSecurity` (pkg.js:18) | Parses `dnf updateinfo list --security` into `{pkgName: {advisory, severity}}`, stripping version-release.arch from the NEVRA to get the name; keeps the highest severity per package (Critical > Important > Moderate > Low). | Lets the table mark security updates and sort by severity. | Name stripping is heuristic (`-ver-rel`), fine for rpm naming. |
| `parseRestartServices` (pkg.js:34) | Collects `*.service` lines of `needs-restarting -s`, unique, max 50. | Shows services still running pre-update code. | Ignores non-service output. |
| `parseHistory`, `history` (pkg.js:44-58) | Parses `dnf history list` rows (pipe-separated), newest 12; `dnf` missing -> `{available:false}`. | `runPriv` because history is root-readable. | - |
| `listUpdates(host,{refresh})` (pkg.js:62) | `dnf -q check-update [--refresh]` (180 s). `missing` -> `{available:false,error}`. Exit code 100 = updates, 0 = none, anything else = `{available:true,error}`. Then in parallel: security list, `needs-restarting -r` (reboot), `needs-restarting -s` (services). `rebootRequired` = `exit code 1` or `null` if the tool is missing. Includes `busy: busyHosts.has(host.id)`. | dnf's documented exit codes; `--refresh` is optional because it is slow (metadata download); `null` instead of false when dnf-utils is absent (README: dnf-utils optional). | dnf only; apt/yum hosts report "dnf not found". Uses `runPriv` only for needs-restarting. |
| `upgradeScript(host,{packages,securityOnly})` (pkg.js:89) | Validates (array, <=200, each string matches `PKG_RE`; 400 "Invalid package list") and returns a bash script: defines `priv()` using `sudo -n` when not root, prints what it does, runs `priv dnf -y upgrade [--security] pkgs 2>&1`, prints `@@STATE ok` or `@@STATE failed` and exits with dnf's code. | Live job with machine-readable `@@STATE` marker (parsed by `Runner`, not logged). The failure message states that nothing is rolled back automatically. | `-y` non-interactive; no rollback logic; pkgs are validated, not quoted, which is safe only because of `PKG_RE`. |
| `startUpgrade(host,runner,opts)` (pkg.js:109) | 409 if a package operation is already running on this host; builds the script (validation first); `host.connect()` so connection errors surface in the HTTP response; creates a uuid; adds the host to `busyHosts`; starts `runner.run` (30 min timeout) in the background and removes the host from the set in `finally`; returns `{id}`. | Only one dnf at a time (dnf locks anyway and a second would fail confusingly); validating and connecting before returning means bad input or an unreachable host is an immediate error, not a job that silently fails. | `busyHosts` is per process: a second panel instance, or someone running dnf in the Terminal, is not detected. |

#### Feature flow: package updates

```mermaid
flowchart TD
  A["Updates page opens"] --> B["GET /api/packages refresh optional"]
  B --> C["dnf -q check-update"]
  C --> D{"exit code"}
  D -->|"127 or missing"| X["available false, dnf not found"]
  D -->|"other than 0 or 100"| Y["error from stderr"]
  D -->|"0 or 100"| E["parallel: updateinfo security, needs-restarting -r, needs-restarting -s"]
  E --> F["merge severity and advisory per package, reboot flag, restart services, busy flag"]
  F --> G["table shown"]
  G --> H["POST /api/packages/upgrade packages or securityOnly"]
  H --> I{"busyHosts has host?"}
  I -->|"yes"| Z["409"]
  I -->|"no"| J["upgradeScript validates names"]
  J --> K["host.connect then busyHosts add"]
  K --> L["runner.run 30 min in background, return id"]
  L --> M["UI polls log, sees @@STATE ok or failed"]
  M --> N["busyHosts delete, UI refreshes list and restart services"]
  G --> O["GET /api/packages/history, admin only"]
```

1. List: `pkg.js:62-86`; route is `user` role, upgrade and history are `admin` (`index.js:434-440`).
2. Upgrade request is audited before it runs (`index.js:436-437`).
3. The job log is read through `Runner.read`; the final marker `@@STATE` is captured in the `run` result (`runner.js:44`).

#### Gotchas and invariants
- Package names must pass `PKG_RE` before being embedded in the script text.
- Exit code 100 is success for `check-update`.
- `busyHosts` must be cleared in `finally` (otherwise the host is stuck "busy" until restart).
- The script uses `priv dnf ...`; `USE_SUDO` is baked in from `host.useSudo`.

---

### power.js

#### Role and collaborators
Reboot a managed server from the panel. Called by `POST /api/server/reboot` (admin; the user must type the server name, `index.js:1167-1173`). Collaborators: `host.run`, `host.disconnect`.

#### Data it owns
Constant `DELAY_SECONDS = 3`. No stored state.

#### Function / method reference
| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `reboot(host)` (power.js:7) | Refuses the local host (400, "Rebooting it would stop the panel ..."). Builds a script: checks `sudo -n true` (when sudo applies), then `nohup setsid [sudo -n] bash -c 'sleep 3; systemctl reboot \|\| /sbin/reboot' >/dev/null 2>&1 </dev/null &` and prints `scheduled`. Runs it via `bash -s` (20 s). If `scheduled` is not in stdout -> 400 "The reboot could not be started: <last line>". Schedules `host.disconnect()` after `DELAY_SECONDS + 1` seconds (timer `unref`'d) and returns `{ok:true, in:3}`. | Detached (`nohup setsid`, background, no stdio) with a delay: the SSH command returns and the HTTP answer reaches the browser before sshd dies (commit "Reboot server action ... delayed so the answer arrives, panel waits and reconnects"). Pre-checking sudo gives a clear error instead of a reboot that silently never happens. `systemctl reboot` with `/sbin/reboot` as fallback for non-systemd hosts. | Rebooting the panel's own host is blocked because it would kill the panel (test `power.test.js`). A host without passwordless sudo and non-root user cannot reboot. |

#### Feature flow: power action

```mermaid
flowchart TD
  A["Restart server button"] --> B["user types server name"]
  B --> C["POST /api/server/reboot confirm"]
  C --> D{"confirm equals host name?"}
  D -->|"no"| X["400 type the server name"]
  D -->|"yes"| E{"host.kind local?"}
  E -->|"yes"| Y["400 not offered for panel host"]
  E -->|"no"| F["bash -s script: sudo -n true check, nohup setsid sleep 3 then systemctl reboot"]
  F --> G{"stdout has scheduled?"}
  G -->|"no"| Z["400 could not be started"]
  G -->|"yes"| H["after 4 s host.disconnect, return ok in 3"]
  H --> I["server reboots, next request reconnects via connect"]
```

Steps: route `index.js:1167-1173`; `power.js:7-19`. Audit `server_reboot` is written after the call.

#### Gotchas and invariants
- The reboot must stay detached and delayed or the HTTP reply is lost.
- `host.disconnect()` (not `close`) is used so the host entry stays and the next request reconnects.
- The name confirmation is checked in the route, not here; `reboot()` itself trusts its caller.

---

### swap.js

#### Role and collaborators
Memory and swap card: read RAM/swap/disk facts and create or remove a single swap file `/swapfile`. Exists because ~1 GB instances freeze during `npm ci`/bundling without swap (commit "Freeze protection on small servers"). Collaborators: `scripts.js` (`PRIV` helper shell function), routes `index.js:552-565`, `Runner` (via `swapJob`).

#### Data it owns
| Thing | Shape |
|---|---|
| Constants | `SWAP_FILE='/swapfile'`, `MIN_MB 256`, `MAX_MB 16384`, `KEEP_FREE_MB 1024` |
| Status | `{memTotalMb, memAvailableMb, swapTotalMb, swapUsedMb, swaps[{name,type,sizeMb,usedMb}], swapFile:{exists,active,sizeMb}, diskFreeMb, recommendedMb, atRisk}` |
| On the server | `/swapfile`, an `/etc/fstab` line, `/etc/sysctl.d/99-panel-swap.conf` (`vm.swappiness=10`) |

#### Function / method reference
| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `parseStatus(text)` (swap.js:15) | Parses `key=value` lines and `swapon --show` rows into the status object; `atRisk` = RAM < 2048 MB and swap < 512 MB. | Pure, testable (`lowmemory.test.js`). | Disk free is for `/` only. |
| `recommendedSwapMb(memMb)` (swap.js:35) | RAM <= 2 GB: 2x RAM rounded up to 512, min 1024, max 4096; <= 8 GB: 2048; else 1024; unknown RAM -> 2048. | Small servers benefit most; large ones need only a safety net. | A recommendation only. |
| `STATUS_SCRIPT` (swap.js:41) | One script prints meminfo facts, whether `/swapfile` exists, free disk MB of `/` and `swapon --show --bytes`. | One round trip. | - |
| `checkSize(v)` (swap.js:47) | Integer MB between 256 and 16384 else 400. | Also called by the route before starting (`index.js:562`). | - |
| `createScript({useSudo},sizeMb)` (swap.js:54) | Script for the live runner: refuses if `/swapfile` exists; requires free disk >= size + 1024 MB; `dd` a zero-filled file (not `fallocate`), on failure removes it; `trap ERR` removes the partial file if `chmod/mkswap/swapon` fails; `chmod 600`, `mkswap`, `swapon`; then makes it permanent (fstab line if missing, `vm.swappiness=10` in `/etc/sysctl.d/99-panel-swap.conf` and applied). | `dd` because swap files must have no holes (XFS, comment at swap.js:53). Free-space guard "never fill the disk". Rollback trap leaves no half-made file. `chmod 600` is required by `swapon`. Swappiness 10 prefers real memory. | Only ever `/swapfile`: existing other swap is never touched. Zero-filling large files takes time (hence the 15 min job timeout in `swapJob`). |
| `removeScript({useSudo})` (swap.js:80) | Turns off and deletes `/swapfile`, removes its fstab line (`sed` delete) and the sysctl file; "nothing to remove" exit 0 if absent. | Mirrors create, idempotent. | Does not restore the previous `vm.swappiness` runtime value. |
| `status(host)` (swap.js:95) | Runs `STATUS_SCRIPT` via `bash -s`; if `memtotal=` is absent -> 400 "Could not read the memory information of this server"; returns `parseStatus`. | - | Linux only. |

#### Feature flow: swap management

```mermaid
flowchart TD
  A["Memory and swap card"] --> B["GET /api/swap: status script, parseStatus, recommended size, atRisk"]
  B --> C["Create swap file with size"]
  C --> D["POST /api/swap/create sizeMb"]
  D --> E["checkSize 256 to 16384"]
  E --> F["host.connect, uuid, deploy.runner.run script 15 min, return id"]
  F --> G["script: exists? free disk check? dd zero file"]
  G -->|"any check fails"| X["!! message, exit 1, nothing changed"]
  G --> H["chmod 600, mkswap, swapon, trap removes file on failure"]
  H --> I["fstab line and swappiness 10"]
  I --> J["UI polls job log"]
  K["POST /api/swap/remove"] --> L["swapoff, rm file, drop fstab line and sysctl file"]
```

Steps: routes `index.js:552-565`; `swapJob` (`index.js:553-559`) connects first (errors surface immediately), starts the job, writes the audit note and returns `{id}`; scripts `swap.js:54-93`.

#### Gotchas and invariants
- Only `/swapfile` is managed; never extend this to other swap devices.
- The script uses `set -euo pipefail` and the `ERR` trap; keep the trap until `swapon` succeeds (then `trap - ERR`).
- `KEEP_FREE_MB` check protects against a full disk.
- Size is interpolated into the script: it is only safe because `checkSize` forces an integer.

---

### netcheck.js

#### Role and collaborators
Diagnostics run from the panel host (the outside view): DNS records and verdicts for a domain, an HTTP/HTTPS probe with certificate details, and a plain TCP reachability test used for "is this port open to the internet?". All read-only. Collaborators: `/api/network/reach` (`index.js:413-421`) calls `tcpReach`; `dnsReport`/`httpReport`/`lookupAddresses` are used by the domain manager (outside this part). Uses Node `dns`, `http`, `https`, `net`.

#### Data it owns
No stored data. Result shapes: DNS report `{domain, expectedIps, verdict (ok/none/unknown/mismatch/error), resolvers[], records{ns,mx,txt,caa}, notes[]}`; HTTP report `{domain, via, http, https, notes}`; TCP result `{port, ms, ok, state, detail?}`.

#### Function / method reference
| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `settle(p)`, `sortIps` (netcheck.js:10-11) | Converts a promise to `{ok,value}` / `{ok:false,code}`; de-duplicates and sorts IPs. | One failed record type must not fail the whole report. | - |
| `defaultResolverFactory(server)` (netcheck.js:13) | `dns.promises.Resolver` with 4 s timeout, 2 tries; optional single server. | Injectable (`resolverFactory`) so tests can fake DNS. | - |
| `lookupAddresses(r,name)` (netcheck.js:19) | Resolves A, AAAA, CNAME in parallel; NODATA/NXDOMAIN are normal, other failures set `error`; `nxdomain` true when all three say so. | Distinguishes "no record" from "resolver problem". | - |
| `dnsReport(domain,{expectedIps,resolverFactory,includeRecords})` (netcheck.js:34) | Asks the system resolver plus Cloudflare 1.1.1.1 and Google 8.8.8.8; optionally NS/MX/TXT/CAA; derives a verdict vs the server's public IPs and notes (resolvers disagree = propagation, AAAA present, CAA not authorising letsencrypt.org). | Comparing several resolvers reveals propagation delays; CAA/AAAA are the classic reasons for failed certificate issuance. | The verdict uses the system resolver only; `expectedIps` empty -> `unknown`. |
| `friendly(e,scheme)` (netcheck.js:68) | Maps network errors to readable text (refused, no DNS, unreachable, reset during TLS, not TLS). | - | - |
| `request(scheme,domain,{port,resolveTo,timeout,path})` (netcheck.js:78) | One GET with `Host` header, `agent:false`, 8 s timeout, `rejectUnauthorized:false` for HTTPS (so it can still read an invalid cert), reads status, redirect location, server, HSTS and (HTTPS) certificate subject/issuer/names/expiry/`authorized`. `resolveTo` overrides DNS with a custom `lookup`. Never rejects: resolves `{ok:false,error}`. | `resolveTo` lets a new site be verified directly against the server's IP before DNS points to it. Accepting invalid certs is intentional: the point is to report the problem. | The test reports; it does not follow redirects. Self-signed certs are reported in notes (`authError`). |
| `httpReport(domain,{httpPort,httpsPort,resolveTo})` (netcheck.js:115) | Runs HTTP and HTTPS probes in parallel and writes notes: untrusted/expired/soon-expiring (<14 days) certificate, name mismatch (wildcard aware), HTTP not redirecting to HTTPS, failures with hints (security group, nginx). | - | - |
| `tcpReach(address,port,{timeout=5000})` (netcheck.js:138) | `net.connect` and classify: `open` (connected), `timeout` (no packets back: firewall/security group dropping), `refused` (machine answered, nothing listening), `unreachable` (no route), else `error` (+`detail`). Returns `{port, ms, ok, state}`. | The distinction refused vs timeout is exactly what tells a user "nothing listens" apart from "firewall blocks". | Tests only TCP; UDP is not checked. |

#### Feature flow: port reachability from outside

```mermaid
flowchart TD
  A["Network page: check ports"] --> B["POST /api/network/reach ports"]
  B --> C{"1 to 40 integer ports 1 to 65535?"}
  C -->|"no"| X["400"]
  C -->|"yes"| D{"host.address exists?"}
  D -->|"no, local host"| Y["400 a connection from here says nothing about the internet"]
  D -->|"yes, ssh host"| E["tcpReach address port for each, in parallel"]
  E --> F["net.connect with 5 s timeout"]
  F --> G{"event"}
  G -->|"connect"| H["open"]
  G -->|"ECONNREFUSED"| I["refused"]
  G -->|"timeout or ETIMEDOUT"| J["timeout"]
  G -->|"EHOSTUNREACH or ENETUNREACH"| K["unreachable"]
  H --> L["return address and results"]
  I --> L
  J --> L
  K --> L
```

Steps: route `index.js:413-421`; `tcpReach` `netcheck.js:138-149`; tests `network-reach.test.js`.

#### Gotchas and invariants
- Probing runs from the panel host, so it shows what the panel's network sees; for "from the internet" accuracy the panel must sit outside the server's network.
- `rejectUnauthorized:false` is only for diagnostics; never reuse `request()` for anything that sends data.
- Port list capped at 40 by the route (avoid using the panel as a port scanner; also admin-only).
- `tcpReach` settles once (`done` guard) and always destroys the socket.

---

### aws.js

#### Role and collaborators
Reads EC2 instance metadata (IMDSv2) from the managed server itself, so the Overview can show instance id/type/AZ/IPs/AMI. Collaborators: `ServerRegistry.awsMeta` (`servers.js:128`), `/api/system` (`index.js:362-368`).

#### Data it owns
Metadata object `{instanceId, instanceType, availabilityZone, region, localIp, publicIp, amiId}` cached on the registry entry (`e.aws`), or `null`.

#### Function / method reference
| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `SCRIPT` (aws.js:6) | On the target: PUT a token to `169.254.169.254/latest/api/token` (2 s timeout, TTL 60 s), exit 3 if none; then GET six metadata keys with the token header and print `key=value`. | IMDSv2 requires the token flow (Amazon Linux 2023 enforces it). Running ON the server means no AWS credentials or API are needed. | Needs `curl` on the server. |
| `SAFE` (aws.js:14) | Values must match `^[\w.:\/-]{1,64}$` else become `null`. | Metadata is untrusted data from the target; this prevents odd strings reaching the UI. | - |
| `parseMetadata(text)` (aws.js:16) | Builds the object; returns `null` unless `instance-id` looks like `i-<hex>`; region = availability zone minus the trailing letter. | Non-EC2 hosts (or error pages) are detected as "not EC2". | Region derivation fails for Local Zones with different suffixes (inferred). |
| `fetchInstanceMetadata(host)` (aws.js:30) | Runs the script (12 s), returns the parsed result or `null` on non-zero exit or any exception. | Never throws: the Overview must still load on non-AWS servers. | Failure and "not EC2" are indistinguishable. |

#### Feature flow: EC2 metadata on the Overview

```mermaid
flowchart TD
  A["GET /api/system"] --> B["servers.awsMeta entry"]
  B --> C{"e.aws undefined?"}
  C -->|"yes"| D["set e.aws null, start fetchInstanceMetadata in background"]
  C -->|"no"| E["return cached value"]
  D --> F["run SCRIPT on server: token PUT then six GETs"]
  F --> G{"exit ok and instance id valid?"}
  G -->|"yes"| H["e.aws equals metadata object"]
  G -->|"no"| I["e.aws stays null"]
  D --> J["return null now, later polls get the object"]
```

Steps: `index.js:362-368`, `servers.js:128-134`, `aws.js:30-35`.

#### Gotchas and invariants
- The metadata is fetched once per live entry (until `drop`); it is not refreshed (public IP changes need an entry rebuild).
- Never put more keys into `SCRIPT` without extending `SAFE`/`parseMetadata` (all values are validated before reaching the browser).


## Part 3 - App deployment

This part covers everything that gets an application from a Git repository onto a managed server and keeps it running, plus the operational
files that install or update the panel itself.

| Module | One line |
|---|---|
| `server/lib/presets.js` | The framework catalogue: build / start / serving mode / health defaults per framework, plus the detection snippets. |
| `server/lib/scripts.js` | Generates every bash script the deploy pipeline runs on the managed server (deploy, rollback, env apply, remove, detect, tool check, tool install). |
| `server/lib/deploy.js` | `DeployManager`: app records, validation, encrypted env/secrets, deploy/rollback orchestration, webhook, manifest/discover/restore, tool provisioning. |
| `server/lib/redeploy.js` | Bash for the in-place "Re-deploy" of an already installed Laravel app (pull, composer, migrate, caches, FPM reload). |
| `server/lib/laravel.js` | `LaravelManager`: adopt an existing Laravel folder, inspect it, whitelisted artisan, logs, `.env` editor, re-deploy records. |
| `server/lib/compose.js` | `ComposeManager`: Docker Compose projects (panel-managed and foreign). |
| `server/lib/registry.js` | `RegistryManager`: `docker login/logout` on a server, saved credentials, reading which registries a server is logged in to. |
| `deploy/auto-update.sh`, `deploy/install-al2023.sh`, `deploy/server-panel.service` | Installing / updating the panel on Amazon Linux 2023. |
| `Dockerfile`, `docker-compose.yml`, `deploy/docker/*`, `start-panel.sh` | Running the panel in Docker or from a checkout. |

### 3.0 Shared concepts (read this first)

**Where deploy state lives.** `store.data.apps` (one record per deployable app), `store.data.deploys` (history, newest first, capped at 300,
`deploy.js:324-330`), `store.data.laravel` (adopted Laravel apps, with `redeploys[]`), `store.data.registries` (saved registry logins).
Deploy and job **logs** are files under `<workDir or dataDir>/jobs/<uuid>.log` written by `Runner` (`server/lib/runner.js`, not part of this
part). In stateless mode the store is a per-browser in-memory tenant (see Part 0), so all of the above vanishes when the browser's state is dropped; this is
why the panel also writes `.panel-app.json` next to each app (3.3, "manifest").

**Layout on the managed server** (default `/srv/apps`, `PANEL_APPS_DIR`):

```
<baseDir>/<name>/
  releases/<YYYYMMDDHHMMSS-xxxx>/   one folder per deploy (no .git; .release-commit, .outdir inside)
  shared/                           .env  .env.sh  start.sh  home/  known_hosts  + the app's sharedPaths (e.g. storage)
  current  -> releases/<id>         atomic symlink (all modes)
  live     -> releases/<id>/<out>   atomic symlink (static and php modes only)
  .panel-app.json                   settings copy, no secrets
```
Service apps also get `<unitDir>/panel-app-<name>.service` (default `/etc/systemd/system`).

**Three run modes** (`presets.js`): `service` (a process on `$PORT` behind nginx reverse proxy, systemd unit), `static` (nginx serves a build
folder through the `live` symlink, no process), `php` (nginx + PHP-FPM serve `live`, no process).

**Script transport.** Every script is a string built in Node, sent as **stdin of `bash -s`** (`runner.js` runs `bash -s 2>&1` through `host.stream`).
Why: secrets (git token, deploy key, env values) then never appear in a process command line (`ps`) on the target; a command-line argument would. Every
interpolated value passes through `shq()` (single-quote escaping, `host.js:22`). Test `deploy.test.js:45` asserts this.

**Machine markers.** A script prints lines `@@KEY value`; `Runner` parses `^@@([A-Z]+) ?(.*)$` (uppercase keys), removes them from the log and returns
them as `markers`. Used: `COMMIT`, `MSG`, `HINT`, `STATE` (`ok` / `rolled_back` / `failed`) by deploy; `FROM`, `TO`, `KIND`, `HEALTH`, `HINT`, `STATE` by re-deploy;
`PRESET`, `PHPCHECK`, `PHPHAVE`, `ERROR` by detect (that one is read from `host.run` stdout directly, not through the Runner).

**Privilege helper.** Scripts define `priv() { if USE_SUDO=1 and uid != 0 then sudo -n "$@" else "$@" }`. `-n` = never prompt, fail at once when a password would be
needed (a prompt would hang a non-interactive SSH channel). `USE_SUDO` comes from `host.useSudo` (true when the SSH user is not root).

---

### 3.1 `server/lib/presets.js` - framework presets

**Role.** One table (`PRESETS`) describes each supported framework so the user picks a framework and everything else (install, build, start, serving mode,
health path/timeout, shared folders, release/after commands, required tools) is pre-filled. Raw commands on the app are only an override ("Advanced").
It also holds the bash snippets that recognise a framework inside a fresh checkout.
**Collaborators.** `deploy.js` (`P.BY_ID` validation, `P.resolve`, `P.publicPresets` through `GET /api/presets`, `index.js:704`), `scripts.js` (`detectScript`, resolved config for every
script), `index.js` (`require('./lib/presets').resolve` when a PUT changes the framework, `index.js:735`). Tests: `test/frameworks.test.js`.

**Data it owns.** Static, in code. A preset has: `id`, `label`, `group`, `mode` (`service|static|php`), `icon`, `tools[]` (runtimes that must exist: `node`, `java`, `php`, `composer`, `dotnet`, `go`, `python`),
`description`, `detect` (a POSIX test, run with cwd = checkout), `install`, `build`, `start`, `releaseCmd`, `afterCmd`, `reloadCmd`, `outputDir` (`auto` = search), `sharedPaths[]`,
`healthPath`, `healthTimeout`, `spa`, `phpCheck`. The app record only stores the **override** fields (`installCmd`, `buildCmd`, `startCmd`, `releaseCmd`, `afterCmd`, `outputDir`, `sharedPaths`, `healthPath`, `healthTimeout`, `spa`).

The 13 presets, in detection order (first match wins):

| id | mode | detect | Notable defaults |
|---|---|---|---|
| `laravel` | php | `[ -f artisan ] && [ -f composer.json ]` | composer install `--no-dev`, optional npm build, `config/route/view:cache`, `releaseCmd` = `php artisan migrate --force`, `afterCmd` = `queue:restart`, `outputDir` `public`, `sharedPaths` `['storage']`, `phpCheck` |
| `php` | php | `index.php` or `composer.json` | optional composer, `outputDir` `.` |
| `nextjs` | service | `"next"` in package.json | `npm run build`, `npm start` |
| `nestjs` | service | `"@nestjs/core"` | `node dist/main.js` |
| `nuxt` | service | `"nuxt"` | `node .output/server/index.mjs` |
| `static-spa` | static | react-scripts / vite / @angular/core / vue / @vue/cli-service / parcel, and NOT next / nest | `outputDir` `auto`, `spa: true` |
| `static-html` | static | `[ -f index.html ]` | no build |
| `node` | service | `[ -f package.json ]` | generic Express/Fastify |
| `spring` | service | pom.xml / build.gradle(.kts) | mvnw/mvn/gradlew build, `java -jar ... --server.port=$PORT --server.address=127.0.0.1`, `healthTimeout` 90 |
| `dotnet` | service | any `*.csproj` / `*.sln` within depth 3 (not under node_modules) | `dotnet publish`, `--urls http://127.0.0.1:$PORT`, `healthTimeout` 60 |
| `go` | service | `go.mod` | `go build -o app .`, `exec ./app` |
| `python` | service | requirements.txt / pyproject.toml / manage.py | venv + pip, `gunicorn app:app` |
| `custom` | service | `'false'` (never auto-detected) | all commands empty; the user supplies them |

#### Function / constant reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `NPM_INSTALL` (`presets.js:13`) | One shell `if` chain: skip when `node_modules` is non-empty (committed dependencies), else `npm ci` if `package-lock.json`, else `yarn --frozen-lockfile` / `pnpm --frozen-lockfile` when that lock file and tool exist, else `npm install`. All with `--no-audit --no-fund`. | Reproducible installs from lock files; the committed-`node_modules` branch exists so the panel can deploy itself with no registry access (README "Deploying the panel with the panel", commit `04480b9`). | Does not check that committed `node_modules` matches the platform. yarn/pnpm are used only if already installed (the panel does not install them). |
| `NPM_BUILD` (`:14`) | Runs `npm run build` only if `package.json` has a `scripts.build`, else prints "no build script". | Plain Node servers and small static sites often have no build step; a missing script must not fail the deploy. | Uses `node -e require('./package.json')`, so needs node on the server (tool check requires it for these presets). |
| `hasDep(name)` (`:15`) | `grep -q '"name"' package.json`. | Cheap detection without parsing JSON in bash. | Matches the string anywhere in the file (also in `scripts`, `devDependencies`, a description), so false positives are possible. |
| `PRESETS` (`:17-110`) | The table above. `laravel.build` deliberately has **one statement per line**. | Comment at `:23`: a failure inside an `A && B` chain does NOT stop a `set -e` script, and the build must fail the deploy (test `frameworks.test.js:73` forbids `&&` after dependency steps). | Because `as_app` runs the command with `bash -e`, a multi-line command stops at the first failing line. |
| `BY_ID` (`:112`) | `id -> preset` map. | Fast lookup/validation of the `framework` field (`deploy.js:95`). | Unknown ids are rejected on create, but `resolve()` silently falls back to `node` for stored unknown ids. |
| `resolve(app)` (`:118-136`) | Merges an app with its preset. `own(k)` treats `undefined`/`null`/`''` as "not set" for install/build/start/outputDir/healthPath/healthTimeout. `releaseCmd` / `afterCmd` are different: only `undefined`/`null` falls back, so an explicit `''` **switches the default off**. `sharedPaths`: the app's array if it is an array (even empty) else the preset's. `spa`: app value if defined. Returns `{preset, mode, tools, install, build, start, releaseCmd, afterCmd, reloadCmd, outputDir, sharedPaths, healthPath, healthTimeout, spa, phpCheck}`. | One resolved object is the single source of truth for scripts, status and the UI ("effective" settings in `publicApp`). The empty-string rule lets a Laravel user turn migrations off (test `frameworks.test.js:84`). | `start` defaults to `'npm start'` even for presets without a start (only used in service mode). Unknown framework -> `node` (comment: "fall back safely"). |
| `detectScript()` (`:139-142`) | Builds one bash `if/elif/.../else echo custom fi` from the `detect` of every preset except those with `detect: 'false'`; each arm echoes the id. | Single round trip: the script is embedded in `detectRepoScript` and runs inside the fresh clone on the server. | Order of `PRESETS` **is** the priority: `php` before `node` (a repo with `composer.json` and `package.json` is detected as PHP; with `artisan` + `composer.json` it is `laravel`, which is tested first); `static-spa` before `static-html` before `node` (so an Express repo that also has a root `index.html` is detected as `static-html`; user can override). |
| `publicPresets()` (`:144`) | All presets minus `detect`. | Test `frameworks.test.js:93` asserts detection snippets stay on the server. | n/a |

#### Feature flow: framework presets and detection

```mermaid
flowchart TD
  A["User opens New app, pastes repo URL"] --> B["POST /api/apps/detect"]
  B --> C["DeployManager.detect validates repo fields"]
  C --> D["detectRepoScript runs on server via bash -s"]
  D --> E{"git installed and clone ok"}
  E -- no --> F["@@ERROR message then HTTP 400"]
  E -- yes --> G["detectScript if/elif chain in checkout"]
  G --> H["@@PRESET id"]
  H --> I{"preset has phpCheck and composer.lock"}
  I -- yes --> J["composer check-platform-reqs to @@PHPCHECK json"]
  I -- no --> K["@@PHPHAVE php version"]
  J --> K
  K --> L["detect returns preset label mode and php problems"]
  L --> M["UI pre-fills the form from GET /api/presets"]
  M --> N["Create: resolve merges overrides with preset"]
```

1. The browser loads the catalogue with `GET /api/presets` (`index.js:704` -> `publicPresets`, `presets.js:144`) and, optionally, asks the server to look inside the repo with `POST /api/apps/detect` (`index.js:705`).
2. `DeployManager.detect` (`deploy.js:619`) validates only repo details, then runs `S.detectRepoScript` (`scripts.js:333`) which clones shallowly and evaluates `detectScript()` (`presets.js:139`).
3. The answer is mapped back through `P.BY_ID` and returned with `label`/`mode` (`deploy.js:630-632`). For PHP presets the `@@PHPCHECK` JSON is parsed into `php.problems` / `php.needs` so the form can offer "install PHP x.y" (`deploy.js:634-645`).
4. When the app is later deployed, `P.resolve(app)` (`deploy.js:313`) layers the user's overrides on the preset.

**Gotchas & invariants (presets).**
- Never chain dependency/build steps with `&&` in a preset (silently ignores failures under `set -e`; enforced by a test).
- `detect` order matters; add new presets before the more generic ones.
- The `framework` mode cannot change after creation (`deploy.js:209`), because the unit, folders and nginx shape depend on it.
- `releaseCmd: ''` means "off", not "use default"; do not "simplify" `resolve` to `||`.

---

### 3.2 `server/lib/scripts.js` - bash generators

**Role.** Pure functions that return bash text. No I/O. They are the whole "what happens on the server" of deploy, rollback, applying env, removing an app,
detecting a framework, checking installed tools and installing prerequisites with `dnf` (Amazon Linux 2023).
**Collaborators.** Called only from `deploy.js` (and `index.js` via `S.TOOLS_CHECK`/`installScript` through `DeployManager`). Uses `shq` (`host.js`) and `detectScript` (`presets.js`). Tests: `deploy.test.js`, `frameworks.test.js` (every preset's scripts pass `bash -n`).
**Data it owns.** None; inputs are the app record, the resolved preset `cfg`, and a `ctx` (`appDir, useSudo, unitDir, relId, ref, secrets.gitSecret, envFile, envShell, startSh, unit, appUser, fpmUnit, repoLabel, release, allowLocalRepos`).

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `PRIV` (`:13-14`) | Defines `priv()` and `step()` (`==> title` banner). | Shared header for all scripts. `-n` avoids hanging on a sudo password prompt. | `priv` re-runs without sudo when already root. |
| `envFileText(vars)` (`:17`) | `KEY="value"` lines; escapes `\`, `"`, newlines as `\n`. | Readable by systemd `EnvironmentFile=` and dotenv; this is `shared/.env`. | systemd's own parser differs subtly from dotenv for exotic values (inferred); values are limited to 8000 chars by `setEnv`. |
| `envShellText(vars)` (`:21`) | `export KEY='value'` using `shq`. | `shared/.env.sh` is *sourced* by the build wrapper so install/build see the app's variables (e.g. `NEXT_PUBLIC_*` at build time). A shell-safe copy avoids parsing dotenv in bash. | Two files must stay in sync; both are written together (`deploy script :227-229`, env apply `:310-312`). |
| `startScript(app,cfg,appDir)` (`:25-32`) | Returns `shared/start.sh`: optional `PATH` prefix (`extraPath`), for node-like apps a Node heap cap (when no `NODE_OPTIONS` and RAM < 4000 MB: half the RAM, clamped 256..1536 MB), `cd current`, `exec bash -c '<start cmd>'`. | systemd runs one stable script; the start command can change without rewriting the unit. Heap cap: comment `:27` - on a small server V8's heap grows until the machine is full, so collect earlier. `exec` makes the app the main PID so `Restart=always` and stop signals work. | Only applied when the start command looks like node/npm/yarn/pnpm/next or the preset's tools include `node`. The `exec bash -c` means the start cmd is a shell string (admin-supplied, by design). |
| `unitText(app,appDir,user)` (`:34-55`) | systemd unit: `User`, `WorkingDirectory=<appDir>/current`, `EnvironmentFile=-<appDir>/shared/.env` (the `-` = optional), `Environment=PORT=<port>`, `NODE_ENV=production`, `ExecStart=<appDir>/shared/start.sh`, `Restart=always`, `RestartSec=3`, `SyslogIdentifier`. | `PORT`/`NODE_ENV` are in `RESERVED_ENV` because systemd lets `EnvironmentFile=` values override `Environment=` ones: a user variable named `PORT` would otherwise silently win over the assigned port (inferred from the systemd rule). Header says "changes are overwritten on the next deploy". `After=network.target` only. | Hand edits to the unit are lost on the next deploy (only rewritten when the text differs, `:249`). No `WantedBy` hardening options (no `NoNewPrivileges`, etc.). |
| `healthFn(app)` (`:59-84`) | Emits bash `healthy_once()` and `wait_healthy()`. service: `curl` `127.0.0.1:$PORT$HEALTH` (3 s timeout), code must be non-000 and `<500` (or 200..399 when `healthStrict`), and `systemctl is-active`. static: `live/index.html` or `index.htm` exists. php: with `HEALTH_HOST`, curl port 80 with that `Host:` header; else `live/index.php` exists. `wait_healthy` polls once per second up to `HEALTH_TIMEOUT`. | Default "any answer below 500" because an API root may legitimately 404 (comment `:57`). php over nginx tests the real path web->FPM. | A static site can only be checked for "output exists", not served content. php without a host name only checks the file. `0xx` (connection refused) always counts as down. |
| `common(app,cfg,ctx)` (`:86-138`) | Header shared by deploy/rollback/env-apply: `set -euo pipefail`, `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, variables (`APP_DIR, MODE, UNIT, UNIT_DIR, PORT, HEALTH, HEALTH_HOST, HEALTH_TIMEOUT, KEEP, APP_USER, FPM_UNIT`), `TMP=$(mktemp -d)`, state vars, helper functions `as_app`, `put`, `activate`, `apply_release`, the health functions, and the `on_exit` trap. | `-e` aborts at the first failure; `-u` catches typos; `pipefail` so a failing producer in a pipe is not masked; `GIT_TERMINAL_PROMPT=0` so git fails instead of waiting for input. `TMP` is a private dir (mode 700 by `mktemp`) holding the askpass helper / key / unit copy and removed on exit. | Numeric fields are coerced with `Number()` and strings with `shq`, so nothing in the header is injectable. |
| `as_app` (`:105-110`) | Runs a command string in `$REL` as `$APP_USER` (via `sudo -n -u`) or as the SSH user: `bash -ec` that sources `shared/.env.sh` with `set -a`, sets `HOME=shared/home`, caps `NODE_OPTIONS` to 60% of RAM (max 1536 MB) when RAM < 3000 MB and `NODE_OPTIONS` is unset, `cd`s to the release and `eval`s the command. Prefixed with `nice -n 10` and `ionice -c3` when available. | Builds run as the app user so build output is owned by it; `shared/home` gives npm/composer caches that survive releases (README: "Build caches live in shared/home"); low priority + heap cap = "Freeze protection on small servers" (commit `49ee72f`). `PANEL_MEMINFO` env override exists for tests. | `${REL}` is read when `as_app` is called, so the after-deploy step can repoint `REL` to `current`. The command is `eval`ed: it is an admin-provided string by design. |
| `put(src,dst,mode)` (`:112`) | `install -m <mode>` with `-o $APP_USER` through `priv` when the app user differs, else plain `install`. | Used for `.env`/`.env.sh` (mode 600) so only the app user (and root) can read secrets. | Does not set the group. |
| `activate(r)` (`:114-121`) | `ln -sfn r current.new; mv -Tf current.new current`. For non-service modes also reads `r/.outdir` and does the same for `live` -> `r/<out>`. | Rename of a symlink is atomic: zero-downtime switch; `-T` stops `mv` from moving the link *into* the directory the old link points at. | `.outdir` missing -> `.`. Two separate renames (current, live): a crash between them leaves them pointing at different releases for a moment. |
| `apply_release()` (`:123-129`) | service: `systemctl restart $UNIT`; php: `systemctl reload $FPM_UNIT` (failure only prints a note about OPcache); static: nothing. | Restart is simplest and portable; reload of FPM clears OPcache so new code is served. | The service restart is not zero-downtime (the *symlink* switch is atomic, the process restart is not). |
| `on_exit` trap (`:131-136`) | On non-zero exit with no `STATE` yet: prints `@@STATE failed` and, if nothing was activated and `REL` set, `priv rm -rf -- $REL`. Always removes `$TMP`. | A failed clone/install/build leaves **nothing** behind and never touches what is live (README). `STATE` set means the health-failure branch already reported. | After activation (`ACTIVATED=1`) the folder is kept even on failure, because the health branch handles rollback. A first deploy that fails the health check therefore stays activated and broken (no previous release to return to). |
| `GIT_AUTH(app,secrets)` (`:140-151`) | token: writes a tiny `askpass` script into `$TMP` (answers username with `tokenUser`, anything else with the token), `GIT_ASKPASS`. key: writes the private key to `$TMP/key` under `umask 077` and sets `GIT_SSH_COMMAND` with `IdentitiesOnly=yes`, `StrictHostKeyChecking=accept-new`, `UserKnownHostsFile=$APP_DIR/shared/known_hosts`, `BatchMode=yes`. | Credentials exist only inside the script text on stdin and in the private temp dir for the clone (README "Secrets"). `GIT_ASKPASS` avoids putting the token in the URL (which would show in `.git/config` and `ps`). `accept-new` = trust on first use without prompting. | `known_hosts` in `shared/` persists TOFU between deploys. In `detectRepoScript` `APP_DIR` is the temp dir, so that folder does not exist; ssh then just cannot save the host (inferred, not tested). Git-over-SSH host keys are not pinned by the panel. |
| `PHP_PREFLIGHT` (`:154-175`) | For presets with `phpCheck`, if `composer.lock` exists and composer is present: `composer check-platform-reqs --lock --no-dev --format=json`, summarise failures with a tiny `php -r`, print a two-way fix message, emit `@@HINT php:<needed version>` and `exit 1`. | Fails **before** install/build with a human explanation instead of a cryptic composer error half way through; the hint lets the UI show an "install PHP x.y" button. | `php`/`composer` missing -> prints "no composer.lock: nothing to check" (the tools check in the same script already aborts if php/composer are required). |
| `TOOL_COMMAND` (`:177`) | Maps tool ids to the binary name (`python` -> `python3`). | `command -v` check names. | Other tools use their id. |
| `deployScript(app,cfg,ctx)` (`:180-279`) | The full pipeline - see flows below. | See flows. | See gotchas. |
| `rollbackScript` (`:282-302`) | Verifies `releases/<id>` exists, remembers current as `PREV`, `activate`, emits `@@COMMIT` from `.release-commit`, optionally prints the "migrations are NOT reverted" note when a release command exists, `apply_release`, `wait_healthy`; on failure re-activates `PREV`. | Same health-and-undo guarantees as a deploy. | Does not rewrite the unit file or `start.sh`: if the port or start command changed since that release, the rollback runs the **current** unit with the old code (inferred from code). Database changes are not reverted. |
| `envApplyScript` (`:305-317`) | static: prints a message + `@@STATE failed` + `exit 1` (static sites bake env at build time). Otherwise: requires `current`, resolves `REL=$(readlink -f current)`, writes `.env`/`.env.sh`, runs the preset's `reloadCmd` (Laravel: `config:cache && queue:restart`) via `as_app` (a failure only prints a note), `apply_release`, `wait_healthy`. | "Save & apply now" without a rebuild (README). | Cannot rebuild; static apps must redeploy. `reloadCmd` for Laravel is the only one using `&&`, which is fine because it is the last step and a failure is tolerated. |
| `removeAppScript(app,ctx)` (`:320-330`) | `set -uo pipefail` (no `-e`): stop, disable, remove the unit and `daemon-reload` (service apps), optionally `rm -rf -- appDir`, print `done`. | Best-effort cleanup: each step must run even when an earlier one fails (e.g. unit already stopped). | `deleteFiles` is opt-in; without it the folder (and `.panel-app.json`) stays so the app can be restored by discovery. |
| `detectRepoScript(app,ctx)` (`:333-349`) | Shallow clones into a temp dir (errors -> `@@ERROR <last 3 lines>` and `exit 0`), `cd`, prints `@@PRESET $(detectScript)`, `@@PHPCHECK` (composer check, `COMPOSER_ALLOW_SUPERUSER=1`, newlines stripped, 6000 bytes max) and `@@PHPHAVE`. | `exit 0` on handled errors so the panel reads the message instead of getting a generic failure. The same `GIT_AUTH` is reused so private repos work. | Clones the whole tip each time (depth 1); large repos take a moment. 120 s timeout in `detect`. |
| `TOOLS_CHECK` (`:351-376`) | Prints `name=version` / `name=missing` for git, node, npm, nginx, certbot, curl, openssl, java, dotnet, php, composer, go, python3, mvn, plus `nginx_active`, `certbot_timer`, `fpm_unit`, `fpm_user`, `user`, `sudo` (`root`/`yes`/`no`). `nopick` filters the JVM `Picked up JAVA_TOOL_OPTIONS` banner. | Drives the "Server readiness" card and the one-click Install. The banner filter fixes a real bug (commit `de5f73d`, test `frameworks.test.js:484`). | `sudo=yes` means `sudo -n true` works. |
| `TIMER_SERVICE`, `TIMER_UNIT` (`:378-395`) | systemd oneshot + timer for `certbot renew --quiet` at 03:17 and 15:17 with up to 1 h random delay, `Persistent=true`. | Amazon Linux has no certbot package, so the venv install needs its own renewal timer. Twice daily is certbot's recommendation; random delay spreads load. | Reload of nginx after renewal is handled elsewhere (domains module). |
| `COMPOSER_INSTALL` (`:397-403`) | Downloads the official installer + its published SHA-384 signature, compares with `hash_file`, aborts on mismatch, installs to `/usr/local/bin/composer` and symlinks `/usr/bin/composer`. | Verifying the installer signature is composer's documented method; `curl | php` without it would execute unverified code as root. | Requires php first (checked at `:495`). |
| `installScript(tools,ctx)` (`:406-520`) | Builds a `set -euo pipefail` script from the chosen tools using `want(t)`; ends with `@@STATE ok`. Details below. | One script, one live log, one marker. | Only `dnf` (Amazon Linux 2023): exits with a message when `dnf` is missing. The `tools` array order is irrelevant - parts are always emitted in the fixed order in the code. |

`installScript` parts: git; node (`nodejs22 nodejs22-npm`, fall back to 20); java (Corretto 21 devel); maven; .NET SDK 8; go; python3+pip;
**PHP** (`php82`, `php` = 8.3, `php84`): if another PHP minor is installed it first checks the packages exist (`dnf list --available`), refuses unless `REPLACE_PHP=1`
("affects EVERY PHP site"), stops php-fpm, removes `php$CUR*`, then installs php + fpm + extensions (`mbstring xml mysqlnd pdo gd intl bcmath opcache process`) + `unzip`, rewrites
`/etc/php-fpm.d/www.conf` so FPM runs as `nginx` and the socket is mode 0660, enables and restarts php-fpm; awscli; docker (`dnf install docker`, enable, add the SSH user to the `docker` group when not root);
docker compose plugin (distro package or the pinned `v2.29.7` release with checksum check); MariaDB (bound to 127.0.0.1, anonymous users and test DB removed, managed through root's socket so no admin password is stored); PostgreSQL (`--initdb`); composer; nginx (+ ACME webroot dir); certbot (venv in `/opt/certbot`, symlink, timer).
"Why not": no `curl | bash` installers except checked downloads; AL2023 keeps one PHP at a time, hence the explicit replace confirmation.

#### Feature flow: the full deploy pipeline (generated by `deployScript`)

The pipeline is shown in three charts. Each node maps to a `step "..."` in the script.

**Chart 1 - orchestration in the panel and pre-flight on the server**

```mermaid
flowchart TD
  A["POST /api/apps/deploy"] --> B["DeployManager.deploy validates ref, one deploy per app"]
  B --> C["host.connect fail fast 502"]
  C --> D["decrypt secrets and env in panel memory"]
  D --> E["build relId, startSh, unit and deployScript"]
  E --> F["record status running, running map set"]
  F --> G["Runner.run sends script on stdin to bash -s"]
  G --> H["Preparing app dir"]
  H --> I{"dir has foreign files and no releases"}
  I -- yes --> X1["abort nothing changed"]
  I -- no --> J["mkdir releases and shared, PREV equals readlink current"]
  J --> K["check git and preset tools installed"]
  K --> L["low memory and no swap warning"]
  L --> M["git clone depth 1 branch ref"]
  M --> N["record SHA, message, write .release-commit, remove .git"]
  N --> O["write shared .env and .env.sh mode 600"]
  O --> P["link shared folders"]
  P --> Q["chown release to app user"]
  Q --> R["continue in chart 2"]
```

1. `deploy()` (`deploy.js:443`) rejects a second concurrent deploy (409, `this.running`), validates the ref (`:447`), connects first so an unreachable server fails with no record (`:449`), decrypts the Git secret and env inside the panel (`:450-457`), builds `startSh`/`unit` for service apps (`:458`), generates the script (`:459`), writes the `running` record (`:460`) and starts the runner **without awaiting** (`:462`), so the HTTP request returns the record at once and the UI polls `GET /api/deploys/log`.
2. "Preparing" (`scripts.js:197-208`): if `$APP_DIR` exists, is not empty and has no `releases/`, the script stops (protects a hand-made site folder). If `mkdir` fails (parent owned by root) it creates `APP_DIR` with `priv` and hands it to the SSH user. `shared/home` is created and given to `APP_USER`.
3. `PREV` (`:208`) is the current release; it is what a health failure rolls back to.
4. Tool check (`:192,209`) turns "node missing" into a clear message pointing at Server readiness.
5. Memory warning (`:210-216`): < 2000 MB RAM and < 512 MB swap prints advice (commit `49ee72f`).
6. Clone (`:218-224`): `git clone --depth 1 --branch <ref> -- <url>`; `--` stops option injection; `GIT_ALLOW_PROTOCOL` is `https:ssh` (plus `file` only with `PANEL_ALLOW_LOCAL_REPOS`, used by tests). `@@COMMIT`/`@@MSG` markers become `rec.commit`/`rec.message`; `.git` is deleted so releases are small and cannot leak remote credentials.
7. Environment (`:226-230`): two files written via `put` with mode 600; `$REL/.env` is a symlink to `shared/.env`, so frameworks that read `.env` find it and a later env change needs no rebuild.
8. Shared folders (`:183-191`): if `shared/<p>` is missing it is seeded from the release's copy (or created empty), owned by the app user; then the release's path is replaced by a symlink. That is how Laravel's `storage/` survives releases.

**Chart 2 - install, build, release command, service**

```mermaid
flowchart TD
  A["PHP preflight composer check-platform-reqs"] --> B{"requirements met"}
  B -- no --> X["@@HINT php, exit 1, release removed"]
  B -- yes --> C["install step via as_app"]
  C --> D["build step via as_app"]
  D --> E{"mode is service"}
  E -- no --> F["find output dir, auto or fixed"]
  F --> G{"index.html found and dir exists"}
  G -- no --> X2["abort, release removed"]
  G -- yes --> H["write .outdir"]
  E -- yes --> I
  H --> I["release command before going live"]
  I -- fails --> X3["abort, release removed, live untouched"]
  I -- ok --> J{"mode is service"}
  J -- yes --> K["write shared start.sh and unit text"]
  K --> L{"unit differs from installed"}
  L -- yes --> M["install unit, daemon-reload"]
  L -- no --> N["service file unchanged"]
  J -- no --> O["go to chart 3"]
  M --> O
  N --> O
```

1. `phpCheck` presets run `PHP_PREFLIGHT` (`:234`, defined `:154`); a failure exits 1 with `@@HINT php:<ver>`.
2. `run('Installing dependencies', cfg.install)` and `run('Building', cfg.build)` (`:193,234`) call `as_app` (see table). A non-zero exit triggers `on_exit` which removes the not-yet-activated release.
3. static/php (`:234-244`): `OUTDIR=auto` searches `dist build out .output/public public` (depth <= 4, shortest path with an `index.html`), falls back to a root `index.html`, else aborts with a hint to set the output folder; fixed values must exist. Result stored in `$REL/.outdir` (used by `activate`).
4. The release command (`:245`, e.g. migrations) runs **before** the switch, so a failing migration cancels the deploy while the old release still serves (README).
5. service only (`:245-253`): `start.sh` is written to `shared/`, the unit is compared with `priv cmp -s`; `install` + `daemon-reload` only when changed (avoids needless reloads).

**Chart 3 - go live, health check, rollback, prune**

```mermaid
flowchart TD
  A["activate release, ACTIVATED equals 1"] --> B["systemctl enable unit for service"]
  B --> C["apply_release restart or reload FPM"]
  C --> D["wait_healthy up to HEALTH_TIMEOUT seconds"]
  D -- healthy --> E["after-deploy command, failure tolerated"]
  D -- unhealthy --> F["print journal tail for service"]
  F --> G{"PREV exists"}
  G -- no --> H["@@STATE failed, exit 1"]
  G -- yes --> I["activate PREV, apply_release"]
  I --> J{"previous release healthy"}
  J -- yes --> K["@@STATE rolled_back, exit 1"]
  J -- no --> L["app is DOWN, @@STATE failed, exit 1"]
  E --> M["prune old releases beyond KEEP"]
  M --> N["skip current and PREV"]
  N --> O["@@STATE ok"]
  O --> P["finish: manifest, livePort, repoint domains"]
  K --> Q["finish: status rolled_back"]
  H --> R["finish: status failed"]
  L --> R
```

1. `activate "$REL"; ACTIVATED=1` (`:255`). From now on the folder is never auto-deleted.
2. `systemctl enable` makes the service start at boot (service mode, `:256`); `apply_release` restarts it.
3. `wait_healthy` (`:257`). On failure the last 40 journal lines are printed (service), then the rollback block (`:260-267`). Both branches `exit 1`, so the SSH exit code is non-zero, and `STATE` is already set so `on_exit` does not overwrite it.
4. The after-deploy command (`:270`) sets `REL="$APP_DIR/current"` and runs it; a failure only prints a note ("the release is live anyway"), e.g. `queue:restart`.
5. Prune (`:271-276`): releases sorted newest first by mtime, everything after the first `KEEP` is removed except `current` and `PREV`, so the last working version is always retained.
6. `finish()` (`deploy.js:418`) maps `STATE` + exit code to `success | rolled_back | failed`, and on success does the bookkeeping (3.3).

**Gotchas & invariants (scripts).**
- Everything interpolated into a script must be `shq()`-quoted or `Number()`-coerced; secrets only in the script body on stdin, never as arguments.
- One statement per line for steps that must fail the deploy; `as_app` uses `bash -e`.
- The release command and build must happen **before** `activate`; only `activate` onwards may change what is live.
- `STATE` must be set before `exit 1` on paths that already reported; `on_exit` only fills the gap.
- `@@` lines are consumed by the Runner; user output starting with `@@UPPERCASE` would be swallowed.
- A first deploy that fails its health check cannot roll back and stays activated.
- `unitText` is regenerated every deploy: do not tell users to hand-edit the unit.

---

### 3.3 `server/lib/deploy.js` - `DeployManager`

**Role.** The brain of the Deploy page. It validates and stores app definitions, keeps secrets encrypted, turns a deploy request into a generated script, runs it
through the shared `Runner`, interprets the result, keeps history, serves status/log/releases queries, handles webhooks, mirrors settings to the server (manifest) and
can bring apps back from a server, and provisions tools/detection.
**Collaborators.** `auth.httpError/safeEq`, `host.shq`, `runner.Runner`, `scripts.js`, `presets.js`, `vault` (seal/encrypt/decrypt), `servers.entry(serverId).host`. Called by `index.js` routes (`index.js:685-812`, webhook `:1380`), by `BackupManager` and `DomainManager` (they hold a reference to the manager; `onPortChanged` is assigned in `index.js:99`). `LaravelManager` shares its `runner`.
**Data it owns.** An app record in `store.data.apps`:

| Field | Meaning |
|---|---|
| `id` (uuid), `serverId`, `name`, `unit` (`panel-app-<name>.service`, empty for static/php) | identity; `name` is immutable |
| `repoUrl`, `branch`, `authType` (`none/token/key`), `tokenUser`, `secretEnc` | Git source; `secretEnc` = vault-sealed token / private key (never returned) |
| `framework`, `installCmd`, `buildCmd`, `startCmd`, `releaseCmd`, `afterCmd`, `outputDir`, `sharedPaths`, `spa` | overrides over the preset |
| `port`, `livePort`, `healthPath`, `healthTimeout` (5-300), `healthStrict`, `healthHost` | service port; `livePort` = the port last made live |
| `keepReleases` (2-30, default 5), `baseDir`, `runAs`, `extraPath` | housekeeping / who runs it |
| `envEnc` | vault-encrypted JSON object of env vars (<=200 vars, 8000 chars each) |
| `webhookEnabled`, `webhookEnc` | auto-deploy switch and encrypted secret |
| `created`, `createdBy`, `fpmUnit` (optional) | audit |

A deploy record in `store.data.deploys`: `id, kind (deploy|rollback), appId, appName, serverId, status (running|success|failed|rolled_back|interrupted), trigger (manual|webhook), user, ref, release, commit, message, hint, startedAt, finishedAt`.
On the server: the layout in 3.0 and `.panel-app.json`.

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| module constants (`:11-15`) | `NAME_RE` 2-32 chars lowercase/digits/dash starting with a letter; `REF_RE` for branches/tags; `ENV_NAME_RE`; `RESERVED_ENV` (`PORT, NODE_ENV, PATH, HOME, USER, LD_PRELOAD, LD_LIBRARY_PATH`); `RELEASE_RE` `^\d{14}-[0-9a-f]{4}$`. | Names become unit names, folder names and shell words, so they are restricted to a safe alphabet. `LD_PRELOAD`/`PATH` are blocked: an env var could otherwise hijack the process. | A rejected env name is a 400, not silently dropped. |
| `checkRepo(url, allowLocal)` (`:17-25`) | Trims; rejects empty, > 300 chars, whitespace/control chars, `' " \` \\ $ ; | & < >`, a leading `-`, and `ext::` ; accepts only `https://host[:port]/path`, `git@host:path` / `ssh://user@host/path`, and `file:///path` only if `allowLocal`. 400 `Invalid repository URL` or `Repository URL must be https://host/path or git@host:path (ssh)`. | Blocks git option injection (`--upload-pack=...`) and the `ext::` transport (runs commands); `GIT_ALLOW_PROTOCOL` repeats the rule on the server (defence in depth). README "Security". | `http://` and `git://` are refused (no TLS). `file://` is a test hook (`PANEL_ALLOW_LOCAL_REPOS`). Credentials embedded in the URL are not matched by the https regex (userinfo not allowed), pushing people to token/key auth. |
| `cmd(v,label)` (`:27-31`) | Command strings: `<= 2000` chars, no NUL; trimmed. | Bounds size. Commands are *meant* to run as written (admin role is powerful, README security). | Not sandboxed. |
| `constructor` (`:34-43`) | Creates the `Runner` under `<workDir||dataDir>/jobs`, `running` map (appId -> deployId), `hookHits`; marks every stored deploy still `running` as `interrupted`; saves; prunes job logs. | A panel restart kills in-flight deploys; leaving `running` would block the app forever (the in-memory `running` map is empty anyway). | The remote script may actually have finished (the SSH channel closed with the panel) - status is "interrupted", not "failed". |
| `pruneJobLogs()` (`:46-56`) | Deletes `jobs/*.log` older than 14 days whose id is not a deploy record. | Provisioning/Compose/Docker jobs use the Runner with ad-hoc ids and have no record to cap them. | Errors ignored. |
| `find(id)` / `apps` / `appDir(app)` (`:58-68`) | Lookup (404 `Unknown app`), list, `<baseDir>/<name>`. | | |
| `clean(input,{partial,serverId,selfId})` (`:70-164`) | The validator used by create (full) and update (`partial`: only given keys). Validates name, repo, branch (`REF_RE`, no `..`), authType, `tokenUser`, framework (must be in `BY_ID`), five command strings, `outputDir` (relative, no `..`, not absolute, or `auto`/empty), `sharedPaths` (array or whitespace/comma list; each relative, no `..`, max 20), `healthHost`, `spa`, **port** (only when the framework's mode is `service`; 1024-65535; 409 if another app on the same server uses it), `healthPath` (starts with `/`, no shell chars), `healthTimeout` 5-300, `healthStrict`, `keepReleases` 2-30, `baseDir` (absolute; rejects `/dev,/proc,/sys,/run,/boot,/bin,/sbin,/lib,/lib64,/usr,/etc` with a specific hint for disk devices), `runAs` (`[a-z_][a-z0-9_-]{0,31}`), `extraPath`, `webhookEnabled`. | One validator = one place to audit what reaches scripts. Port rules: ports < 1024 need root; uniqueness per server avoids two units fighting for a port. System folders refused after a real mistake (commit `0e5a50a`: someone typed a disk device). | Port uniqueness only compares **panel apps**; a port already used by another program on the server is not checked here (the health check would fail). `selfId` lets an update keep its own port. When a partial update sets a framework it uses that mode; otherwise the stored app's framework (`:118`). |
| `publicApp(app,{admin})` (`:166-182`) | Projection for the API: ids, settings, `mode`, `effective` (resolved install/build/start/outputDir/sharedPaths/releaseCmd/afterCmd), `hasGitSecret`, `envNames` (names only), `deploying`, `lastDeploy`, and `webhookToken` **only for admins**. | The UI shows "what will actually run" and which variables exist without exposing values; viewers must not see webhook secrets (README). | Never returns `secretEnc`, `envEnc`. |
| `list(serverId, opts)` (`:184`) | Public apps of one server. | | |
| `create(serverId,input,user,{restoring})` (`:186-203`) | Validates, enforces unique `name` per server (409), builds the record (uuid, `unit`, defaults `healthTimeout` 30 / `keepReleases` 5, `webhookEnabled:false`). If `authType != none` requires `gitSecret` (400 with a specific message) and stores `vault.seal(secret)`. With `restoring` and no secret it allows creation (secret re-entered later). | `seal` (not `encrypt`) so a browser-vault reference (`bv:<uuid>`, secret kept only in the user's browser) is stored as the reference. | Does not touch the server: the folder and unit appear on the first deploy. |
| `update(id,input)` (`:205-218`) | Refuses while a deploy runs (409). Validates partially; framework may change only within the same mode; `name` and `baseDir` cannot change (400, explained); merges; replaces the secret if a new one is sent; `authType none` clears the secret; auth types needing a secret must have one. | Name/baseDir are baked into unit names and folders (comment `:210`). Mode change would require different nginx and units. | The user must create a new app instead. A changed port takes effect at the next deploy (unit rewrite, then `onPortChanged`). |
| `envOf(app)` (`:220`) | Decrypts `envEnc` to an object (or `{}`). | | |
| `setEnv(id, vars)` (`:223-240`) | Merge: `null` deletes, strings set. Checks name regex, reserved names, value type/size/NUL, total <= 200 vars. Stores re-encrypted JSON. Returns names. | Used by the API for single changes and by "use database in app". | Not applied to the server until the next deploy or `applyEnv`. |
| `replaceEnv(id, vars)` (`:243-257`) | Same checks but the submitted object **becomes** the whole environment. | The admin text editor submits the complete file; names not in it must vanish. | |
| `applyEnv(id)` (`:260-272`) | Refuses during a deploy (409). Connects, builds a ctx with `envFile/envShell`, runs `envApplyScript` via `host.run('bash -s')` (180 s), strips `@@` lines from the output, success only if stdout contains `@@STATE ok`, else 400 with the last 4 output lines and full `output`. | Synchronous, small job: no history record needed. | Not streamed (no live log); static apps always fail with the "deploy again" message. |
| `rotateWebhook(id, enable)` (`:274-280`) | Sets `webhookEnabled`; when enabling, always generates a **new** 24-byte base64url secret and stores it encrypted. | Re-enabling = rotating: the old URL stops working (test `deploy.test.js:305`). | Disabling keeps the old encrypted value but `webhook()` refuses while disabled. |
| `remove(id,{deleteFiles})` (`:282-295`) | 409 while deploying. Runs `removeAppScript` on the server (errors ignored: "server unreachable: still forget the app"), deletes the app's logs and deploy records, removes the app, and converts any nginx site whose upstream was this app into a plain `url` upstream on `127.0.0.1:<port>`. | The panel's own list must always be cleanable; domains must not point at a ghost app id. | A leftover unit on an unreachable server stays; the folder is kept unless `deleteFiles`. |
| `forgetServer(serverId)` (`:297-305`) | Drops deploys, apps, sites and Laravel apps of a server (called when a server is removed, `index.js:321,350`). | No orphan records. | Server files untouched. |
| `hostFor`, `ctxFor`, `serviceUser` (`:309-322`) | `ctxFor` returns `{cfg, ctx}` with `appDir`, `useSudo`, `unitDir`, `allowLocalRepos`, `appUser` (= `runAs`, else `nginx` for php apps, else empty), `fpmUnit` (default `php-fpm.service`). `serviceUser` = `runAs` or the SSH user. | PHP files must belong to the user PHP-FPM runs as. Services run as the SSH user by default so no extra user is needed. | Assumes the web user is `nginx` (AL2023 default; the PHP installer sets it). |
| `record(rec)` (`:324-330`) | `unshift` the deploy record, trim to 300 (deleting evicted logs), save. | Bounded history/disk. | |
| `manifestOf(app)` (`:336-341`) | Object `{v:1, savedAt, ...}` with the whitelisted settings (name, repoUrl, branch, framework, outputDir, sharedPaths, releaseCmd, afterCmd, healthHost, authType, tokenUser, installCmd, buildCmd, startCmd, port, healthPath, healthTimeout, healthStrict, keepReleases, baseDir, runAs, extraPath, spa); empty values omitted. | Comment `:333`: the panel remembers nothing server-side (the browser does), so the app folder carries a copy. | **No secrets**: not `secretEnc`, `envEnc`, `webhookEnc`, ids. |
| `writeManifest(app)` (`:343-349`) | Writes `<appDir>/.panel-app.json` over SSH: `cat >` if the folder is writable else `sudo -n tee`, then `chmod 644`; errors swallowed. | Best effort: an app works without it. `tee` under sudo because the folder may be owned by root. | If the folder does not exist yet (never deployed) the write silently fails. Called after each successful deploy (`:431`) and each app update (`index.js:738`). |
| `discover(serverId, baseDirs)` (`:352-371`) | For `appsBaseDir`, `/srv/apps`, `/var/www`, extra dirs and every existing app's baseDir (all regex-checked), one bash loop per base: every subfolder that has `releases/` is an app; reports manifest present, unit present (and the `PORT=` read from the unit), and (when `current/.git` exists) the git remote and branch. Output lines `APP|name|mf|unit|port|repo|branch` -> `{name, baseDir, hasManifest, hasUnit, port, repoUrl, branch, known}`. | Lets a re-added server get its apps back without any panel database. `releases/` is the marker of "deployed by the panel" because the panel's layout always has it. | Releases have `.git` removed (`:224` of scripts), so repo/branch are normally empty for apps deployed by this panel; they only help for layouts that kept a `.git`. Names must pass the app-name regex. |
| `sync(serverId,user)` (`:374-379`) | `discover` -> unknown apps with a manifest are restored automatically; the rest are returned as `pending`. | Called when the Deploy page opens and after a server is added (README). | Never overwrites known apps. |
| `restore(serverId,items,user)` (`:382-416`) | For each requested `{name, baseDir}`: must still be found (else skipped "Not found on the server") and not known ("Already in the panel"). Reads the manifest and `shared/.env` in one command. With a manifest: `create` from it (name/baseDir forced from the folder). Without: builds a minimal app from the discovered data (repo/branch from the item or discovery, framework `node` if a unit exists else `static`, port from the unit, `authType` `key` for `git@`/`ssh:` URLs else `none`). An unknown framework name is mapped to the closest preset (`/html/` -> `static-html`, `st*/spa/react/vite/cra/vue/svelte/angular` -> `static-spa`, else `node` if a unit exists else `static-spa`). Requires a repo URL (400 with a hint). Env vars parsed back from `shared/.env` (regex for `KEY="..."` with `\n`, `\"`, `\\` unescaped) are re-applied one by one with `setEnv` (reserved/invalid ones skipped). Returns `{restored:[{name, needsSecret, fromManifest, frameworkFixed?}], skipped:[{name, reason}]}`. | Each item is try/caught so one bad folder does not block the rest. `restoring:true` allows private repos without a secret (needs re-entry). The framework fixer was added because hand-written/older manifests had typos (commit `9aa017f`, test `app-restore.test.js:87`). | Secrets are never on the server, so private apps are restored as "needs secret". The fallback `framework: 'static'` is not a real preset id: it is converted by the fixer (the `frameworkFixed` note for a manifest-less app reads `null -> static-spa`, cosmetic). Port conflicts or invalid values become `skipped` with the validator's message. |
| `finish(rec, r)` (`:418-441`) | Maps `r.markers.STATE` to `success`/`rolled_back`/`failed`; a non-zero exit code downgrades `success` to `failed`. Copies `COMMIT`, `MSG`, `HINT` (40 chars). On success: sets `app.livePort = app.port`, writes the manifest, and if a **service** app's port differs from the previous `livePort`, calls `onPortChanged(app)` (repoint nginx sites) **before** marking success; failures are logged into the job log, not thrown. Sets `finishedAt`, clears `running`, saves. | "success" must mean everything is consistent: nginx already points at the new port (comment `:426`). | If a deploy is rolled back after the unit file already changed, `livePort` is not updated (inferred: the old release then runs on the new port while nginx still uses the old one). |
| `deploy(appId,{trigger,user,ref})` (`:443-464`) | See Chart 1. Returns the new running record immediately. `ref` overrides the branch for this one deploy (any branch/tag). Runner timeout 30 min. Runner failure -> `finish` with code 1. | Asynchronous so a long build does not hold an HTTP request. | The `ref` must be a branch or tag name (shallow clone `--branch`), not a commit SHA. |
| `rollback(appId,release,{user})` (`:466-479`) | Validates `RELEASE_RE` (so the id cannot contain path characters), 409 if running, connects, runs `rollbackScript` (10 min), record kind `rollback`. | Same record/log/status plumbing as deploy. | Only releases still on disk (kept by pruning). |
| `deploys`, `findDeploy`, `log` (`:481-487`) | History slice, lookup (404 `Unknown deploy`), `runner.read(id, offset)`. | Offset polling gives incremental logs. | Route also checks the deploy belongs to the server in the URL (`index.js:809-812`). |
| `releases(app)` (`:491-504`) | One `sh` command: in `releases/` list `ls -1t`, print `id|commit|mtime|isCurrent` (commit from `.release-commit`, current by comparing `readlink current`), filtered with `RELEASE_RE`. | Single round trip. Paths via `shq`. | `current` comparison is by full path string. |
| `status(app)` (`:506-530`) | For services: `systemctl is-active / is-enabled / show` (`ActiveEnterTimestamp, MainPID, MemoryCurrent, NRestarts`); for all: `readlink current` / `live`, `indexOk`. Returns `active` = unit state (service) or `serving` / `broken` / `not deployed` (static/php) plus pid, memory, restarts, current release, serving. | Cheap probe for the app page. | `MemoryCurrent` is `[not set]` without accounting -> `null`. |
| `service(app, action)` (`:532-539`) | `start|stop|restart` through `host.runPriv('systemctl', ...)`; 400 for static/php apps; 500 with stderr on failure. | Argument vector, never a shell string. | |
| `serviceLogs(app, lines)` (`:541-547`) | `journalctl -u unit -n N --no-pager -o short-iso`, N clamped 1-2000. | | static/php: 400 "see the domain's access and error logs". |
| `webhook(...)` (`:552-586`) | See flow below. | | |
| `toolsStatus(host)` (`:590-601`) | Runs `TOOLS_CHECK` and shapes `{tools:{git,node,...}, nginxActive, certbotTimer, fpmUnit, fpmUser, user, sudo}`. | | |
| `INSTALLABLE` (`:603`) | Whitelist of installable tools. | The API only accepts known ids. | |
| `install(serverId,tools,user,{replacePhp})` (`:605-616`) | Validates a non-empty subset of `INSTALLABLE` (400), connects, builds `installScript`, starts it in the runner (30 min) and returns `{id}` for the log viewer (not recorded in deploy history). | Live log for long `dnf` runs. | PHP replacement must be confirmed by `replacePhp: true` in the request. |
| `detect(serverId,input)` (`:619-647`) | See flow in 3.1. Validates via `clean({...input, name:'detect', framework:'static-html'})` so a port is not required; requires the secret for private repos (400); runs the script over `bash -s` (120 s); parses `@@ERROR`, `@@PRESET`, `@@PHPHAVE`, `@@PHPCHECK`. | | A missing git on the server surfaces as a handled `@@ERROR`. |

#### Feature flow: creating an app

```mermaid
flowchart TD
  A["Admin fills New app form"] --> B["optional Detect framework"]
  B --> C["POST /api/apps body size limit 256 KB"]
  C --> D["deploy.create"]
  D --> E["clean validates every field"]
  E --> F{"name unique and port free on this server"}
  F -- no --> X["409 conflict"]
  F -- yes --> G{"authType is token or key"}
  G -- yes --> H["require gitSecret, vault.seal"]
  G -- no --> I["no secret"]
  H --> J["push record, store.save"]
  I --> J
  J --> K{"body has env object"}
  K -- yes --> L["setEnv encrypts variables"]
  K -- no --> M["audit app_create, return publicApp admin"]
  L --> M
  M --> N["nothing on the server yet"]
  N --> O["first Deploy creates folders and unit"]
```

1. Route `POST /api/apps` (`index.js:719-724`) reads JSON (<= 256 KB), calls `create` (`deploy.js:186`), then `setEnv` for an optional `env` object (`index.js:722`) and writes an audit entry.
2. `create` validates with `clean` (`:70`), checks name uniqueness per server, derives `unit` from the preset mode (`:191`), seals the secret (`:198`).
3. Nothing is written on the managed server until the first deploy (script `Preparing` step).

#### Feature flow: deploy orchestration, rollback and status

```mermaid
sequenceDiagram
  participant Browser
  participant Panel
  participant Server
  Browser->>Panel: POST /api/apps/deploy
  Panel->>Panel: validate, decrypt secrets, generate script
  Panel->>Server: ssh bash -s, script on stdin
  Panel-->>Browser: running deploy record
  loop every poll
    Browser->>Panel: GET /api/deploys/log?offset=n
    Panel-->>Browser: new log bytes, done flag
  end
  Server-->>Panel: exit code and @@STATE markers
  Panel->>Panel: finish: status, livePort, manifest, repoint domains
```

Manual rollback is the same shape with `rollbackScript` (`deploy.js:466`) and a 10 minute limit.

#### Feature flow: webhook auto-deploy (URL token and GitHub HMAC)

```mermaid
flowchart TD
  A["POST /api/hooks/appId/token"] --> B["index.js finds tenant owning the app, reads raw body max 1 MB"]
  B --> C["deploy.webhook"]
  C --> D{"app exists, webhook enabled"}
  D -- no --> X1["404 not recorded"]
  D -- yes --> E["rate limit 30 per minute per ip and app"]
  E -- exceeded --> X2["429"]
  E -- ok --> F{"X-Hub-Signature-256 header present"}
  F -- yes --> G["compare sha256 HMAC of raw body with secret"]
  F -- no --> H["compare URL token with secret"]
  G --> I{"match, constant time"}
  H --> I
  I -- no --> X3["403"]
  I -- yes --> J{"X-GitHub-Event header"}
  J -- ping --> K["200 pong"]
  J -- other than push --> L["202 ignored event"]
  J -- push --> M{"deleted or ref is not the app branch"}
  M -- yes --> N["202 ignored"]
  M -- no --> O["deploy trigger webhook"]
  J -- none, plain CI call --> O
  O --> P{"deploy already running"}
  P -- yes --> Q["202 ignored a deploy is already running"]
  P -- no --> R["202 with deployId"]
```

1. `handleInner` (`index.js:1379-1387`) treats `POST /api/hooks/<appId>/<token>` before the cookie/CSRF checks (no cookie; the secret is the credential), reads the raw body (<= 1 MB, needed byte-exact for the HMAC), picks the tenant whose store holds that app id (stateless mode has one store per browser), then calls `webhook` and audits a short summary of the *response* (never the token).
2. Unknown or disabled app -> 404 **before** touching `hookHits`, so random ids cannot fill the rate-limit map (comment `:554`). Rate limit: 30 calls per 60 s per `ip|appId`; the map is swept when it exceeds 5000 keys (`:555-560`).
3. Authentication (`:561-566`): if the GitHub header is present only the HMAC counts (the URL token is ignored); else the URL token. `safeEq` is `crypto.timingSafeEqual` with a length check (`auth.js:30`). 403 on mismatch.
4. Event handling (`:568-577`): `ping` -> `pong`; any non-`push` event -> 202 ignored; `push` -> JSON parse (400 on invalid), ignore `deleted`, and ignore unless `payload.ref` is `refs/heads/<branch>` or `refs/tags/<branch>`. A call without a GitHub event header (generic CI) deploys the saved branch.
5. `deploy(app.id, {trigger:'webhook', user:'webhook'})` (`:580`); the `ref` is always the app's saved branch, never taken from the payload (an attacker holding the secret cannot deploy another ref). A 409 "already running" becomes 202 so GitHub does not mark the delivery failed and retry.

**Why not:** a signature-only scheme would not work for CI systems that cannot compute HMACs, hence the URL-token fallback; the secret is the same value for both. The URL token appears in access logs of any reverse proxy in front of the panel (limitation; HMAC avoids it).

#### Feature flow: app manifest `.panel-app.json`, discover, sync, restore

```mermaid
flowchart TD
  A["Successful deploy or saved settings"] --> B["writeManifest manifestOf app, no secrets"]
  B --> C["cat or sudo tee to appDir/.panel-app.json"]
  D["New browser, cleared data or server re-added"] --> E["Deploy page opens or server added"]
  E --> F["POST /api/apps/sync"]
  F --> G["discover scans base dirs for folders with releases/"]
  G --> H{"already in panel"}
  H -- yes --> I["ignored"]
  H -- no --> J{"has .panel-app.json"}
  J -- yes --> K["restore automatically"]
  J -- no --> L["listed as pending card"]
  L --> M["user types repo URL, POST /api/apps/restore"]
  M --> K
  K --> N["read manifest and shared .env"]
  N --> O["create app with restoring flag, fix unknown framework"]
  O --> P["re-apply env vars via setEnv"]
  P --> Q["result restored with needsSecret for private repos"]
```

1. Writing: `finish()` after success (`deploy.js:431`) and `PUT /api/apps` (`index.js:738`).
2. Reading: `sync` (`:374`) is `discover` (`:352`) filtered to unknown apps; ones with a manifest go straight to `restore` (`:382`); the others are returned as `pending` for the UI card (README "Apps already on the server come back").
3. `restore` re-creates the record with `restoring: true`, so a private repo needs its token/key typed again (`needsSecret`). Env vars come from `shared/.env` because the manifest never contains them.
4. `index.js:713-716` caps a manual restore request at 50 items and re-stringifies the fields.

#### Feature flow: removing an app and applying environment

```mermaid
flowchart TD
  A["DELETE /api/apps"] --> B{"deploy running"}
  B -- yes --> X["409"]
  B -- no --> C["removeAppScript: stop, disable, rm unit, daemon-reload"]
  C --> D{"deleteFiles"}
  D -- yes --> E["rm -rf app folder"]
  D -- no --> F["folder kept so it can be restored"]
  E --> G["delete deploy records and logs, remove app"]
  F --> G
  G --> H["domains that used the app become plain URL upstreams"]
```

`applyEnv` flow: `POST /api/apps/env/apply` -> `envApplyScript` writes both env files, runs the preset reload command, restarts (service) or reloads FPM (php), health-checks, and answers `ok` or a 400 with the log tail.

**Gotchas & invariants (deploy.js).**
- Secrets (`secretEnc`, `envEnc`, `webhookEnc`) are encrypted with the vault, decrypted only inside `deploy()`/`applyEnv()`/`webhook()` and never put in `publicApp`, audit entries or command lines.
- `this.running` is in memory; a second deploy is blocked by it (and by the 409 in update/remove/applyEnv). After a panel restart records are `interrupted` and the map is empty.
- `name` and `baseDir` are immutable by design; `framework` mode too.
- The order in `finish()` matters: repoint domains before status `success`.
- `RESERVED_ENV` must keep `PORT`/`NODE_ENV`: the unit sets them and the UI says so.
- `webhook()`: 404 check first, then rate limit, then secret check; `ref` comes from the app, not the request.
- The `.panel-app.json` allow-list in `manifestOf` is a security boundary: adding a field means it is written to the server in clear text.
- `install()` and `detect()` do not create deploy records; their logs are cleaned by `pruneJobLogs`.

#### Feature flow: self-deploy (the panel deploying the panel)

```mermaid
flowchart TD
  A["Admin creates app: framework Node, repo of this project, a port"] --> B["Deploy runs as for any Node app"]
  B --> C["NPM_INSTALL sees committed node_modules and skips download"]
  C --> D["build: package.json has no build script, skipped"]
  D --> E["unit sets PORT and EnvironmentFile shared .env"]
  E --> F["start: npm start runs server/index.js"]
  F --> G["config.port uses PANEL_PORT or PORT"]
  G --> H["config.dataDir: path matches app/releases/id, so app/shared/data"]
  H --> I["health check GET /api/session on the port"]
  I --> J["next deploy: new release, same shared/data keeps users and keys"]
```

1. No special code in the deploy pipeline: `server/config.js:12-18` (`defaultDataDir`) detects a path of the form `<app>/releases/<id>` and returns `<app>/shared/data`; `config.js:23` takes `PANEL_PORT` first, then the `PORT` the unit sets. Commit `04480b9` added both plus the "skip install when `node_modules` is committed" branch of `NPM_INSTALL`.
2. Test `test/self-deploy.test.js` deploys a copy of this very project twice against a real sshd and checks the data folder survives and `/api/session` answers on the assigned port.
3. Stateless is the command-line default of the deployed panel unless `PANEL_STATELESS=false` is set in its environment (the test sets it to exercise the data folder).
4. README warning: do not deploy a panel onto the machine that runs the deploying panel: the restart of the service would cut the deploy script's SSH session half way. Use `deploy/install-al2023.sh` (3.9) for that machine.

---

### 3.4 `server/lib/redeploy.js` - in-place Laravel re-deploy scripts

**Role.** For a Laravel app that was **adopted** (already lives in a git checkout, e.g. `/var/www/q-app`), generate the bash that updates it in place: fetch, fast-forward, composer, optional npm and migrations, caches, FPM reload, health check. Also a read-only preview script and its parser.
Unlike `deployScript` there are no release folders and no symlinks: it works on the live folder, so it is designed around not losing server-side work.
**Collaborators.** `laravel.js` (`redeployContext`, `redeployPreview`, `redeploy`), `host.shq`. Routes `POST /api/laravel/redeploy[/preview]` (`index.js:995-1007`). Tests: `test/redeploy.test.js`, `test/laravel-redeploy-api.test.js`.
**Data it owns.** None (scripts only). Output markers: `@@FROM`, `@@TO`, `@@KIND` (`branch|tag|commit`), `@@HEALTH`, `@@HINT`, `@@STATE`.

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `REF_RE`, `USER_RE`, `HOST_RE` (`:16-18`) | Branch/tag/commit, unix user and host name patterns. | Same alphabet idea as `deploy.js`. | `USER_RE` is also exported and used for `gitOwner`. |
| `cleanRef(ref)` (`:21-26`) | `''` for empty; else must match `REF_RE`, no `..`, not end with `/` or `.lock`; throws `Error('That is not a valid branch, tag or commit name')`. | Names reach a shell and git; `.lock` suffixes and `..` are invalid git ref forms. | Throws a plain Error; `laravel.js` converts it to a 400 (`:213`). |
| `PRELUDE(c)` (`:28-48`) | Common header: `set -eo pipefail` (no `-u`), `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, `priv`, `step`, `APP`, `GIT_USER` (defaults to the SSH user `ME`), `RUN_USER`; `as()` = `sudo -n -u user` when different; `BHOME` = git user's real home, or `/tmp/panel-home-<user>` if not writable; `LOW` = `nice -n 10`; `bld` = build command as the git user with that HOME at low priority; `g` = `bld git -c safe.directory='*' -c core.fileMode=false -C $APP`; `art` = `php artisan ... --no-interaction` as `RUN_USER`. | Two identities on purpose (header comment): git/composer/npm run as the owner of `.git` (it has the credentials and the files stay theirs); artisan runs as the owner of `storage/` (the PHP-FPM user) so caches/logs keep a writable owner ("permission denied on laravel.log" outage). `safe.directory='*'` because the SSH user is often not the folder owner (git would refuse "dubious ownership"). `core.fileMode=false`: a `chmod` must not look like an edit (commit `fec7d42`). | `safe.directory='*'` is applied per command only, not globally. No `-u`, so unset optional variables are tolerated (inferred). |
| `RESOLVE` (`:51-57`) | `resolve_target` sets `KIND` to `branch` (if `refs/remotes/origin/$T`), else `tag`, else `commit` (if `$T^{commit}` exists), else prints an error and returns 1. | One name can mean a branch, tag or SHA; the order is explicit. | A tag and a branch with the same name resolve to the branch. |
| `PREFLIGHT` (`:60-83`) | Before changing anything: extracts `composer.lock`/`composer.json` of the **target** commit with `git show $DEST:...` into a temp dir and runs `composer check-platform-reqs --lock --no-dev` there; on failure prints what is missing (max 8 lines), the two fix options, `@@HINT php:<version>` and exits 1 saying "NOTHING was changed". | Fail early, before maintenance mode or a checkout (commit `3a39d06`): a half-finished `composer install` on production is the worst outcome. | Only runs when composer and php exist and the lock files exist at the target. |
| `redeployScript(c)` (`:85-192`) | The pipeline described below. Flags from options: `maintenance`, `composer`, `npm`, `migrate`, `recache`, `discard`, `resume`, `noDev`. `healthHost`/`healthPath` sanitised again here. | | |
| `previewScript(c)` (`:195-224`) | `set +e`. Prints `key=value` lines: current branch, sha, subject, dirty count, fetch result, target, kind, targetSha, `behind`/`ahead` counts, whether `composer.*`, package/lock files, front-end sources or `database/migrations/` changed, number of files, and up to 15 commit lines. | The UI shows what a re-deploy will do (new commits, whether composer/npm/migrations are involved) before the user commits to it. It does fetch from origin (needed to know), but changes nothing else. | `set +e` and `exit 0` for errors (`error=...`) so the panel gets a message instead of a generic failure. |
| `parsePreview(text)` (`:226-242`) | Splits `key=value`, collects `commit` lines, turns counts into booleans/numbers; if `error` is set returns `{error}`. | Keeps the parsing out of the HTTP layer. | |

#### Feature flow: Laravel in-place re-deploy

```mermaid
flowchart TD
  A["Check app folder is git checkout with artisan"] --> B["@@FROM current sha"]
  B --> C{"tracked files edited on server"}
  C -- yes, no discard --> X1["stop, nothing lost"]
  C -- yes, discard --> D["git reset --hard"]
  C -- no --> E
  D --> E["git fetch --prune --tags origin"]
  E --> F["resolve_target: branch, tag or commit"]
  F --> G["PREFLIGHT composer.lock vs server PHP"]
  G -- fails --> X2["exit 1 nothing changed"]
  G -- ok --> H{"maintenance wanted"}
  H -- yes --> I["artisan down, DOWN_BY_US equals 1"]
  H -- no --> J
  I --> J["checkout: merge --ff-only for branch, detached for tag or commit"]
  J --> K["@@TO, CODE_CHANGED when sha differs"]
  K --> L["composer install as git owner"]
  L --> M["optional npm ci and build, heap capped"]
  M --> N["optional artisan migrate --force"]
  N --> O["optimize:clear, optional optimize, queue:restart, reload FPM"]
  O --> P["artisan up if we set it down"]
  P --> Q["optional HTTP check with Host header, @@HEALTH"]
  Q --> R["@@STATE ok"]
```

1. `LaravelManager.redeploy` (`laravel.js:209`) builds the script from options and the freshly inspected app, creates a record and runs it with a 40 min limit (3.5).
2. Safety rules from the header comment (`redeploy.js:7-12`): nothing is overwritten silently (a dirty tree stops the run unless `discard`; CRLF-only differences are named as safe), only a **fast-forward** is merged (`git merge --ff-only`, `:144`; a diverged branch stops the run with advice), tags/commits are checked out **detached**.
3. Failure handling is the `on_exit` trap (`:97-107`): any non-zero exit prints `@@STATE failed`. If this run switched maintenance on: when the code had **not** changed yet it runs `artisan up` ("nothing was changed"); once code changed it deliberately **leaves the app in maintenance mode** (a half-installed `vendor/` is worse than a maintenance page) and tells the user to fix and re-deploy or roll back, then use "Go live". `resume` = the previous run failed and left it down: this run switches it up at the end.
4. The migration step (`:172`) is opt-in; caches: `optimize:clear` always, `optimize` only when config was cached before (`recache`), `queue:restart`, FPM `reload` (failure only noted).
5. Health (`:182-188`): optional, only when the app has a domain (`healthHost`); HTTP 000 or 5xx is reported in the log and stored (`@@HEALTH`) but **does not fail the run and does not roll back**. This is the main difference from `deployScript`.
6. Rollback = re-deploy an older ref (a detached checkout of an earlier commit/tag); the UI's "Roll back" sets `opts.rollback` (a label only, `laravel.js:227`). Migrations are not undone.

**Gotchas & invariants (redeploy).**
- Never run git as root through the SSH user when the folder belongs to someone else: the git owner / artisan owner split must stay.
- Keep `--ff-only`; do not add `reset --hard` outside the explicit `discard`.
- `PREFLIGHT` must stay before the maintenance switch and before any checkout.
- The "leave in maintenance on failure after code changed" behaviour is intentional.
- `npm ci` is used only with a `package-lock.json`; the heap cap is `60%` of RAM (max 1.5 GB) when RAM < 3000 MB and `NODE_OPTIONS` is not set.
- Note the `MEM`/`SWAP` warning here reads `/proc/meminfo` directly (no `PANEL_MEMINFO` override as in `scripts.js`).

---

### 3.5 `server/lib/laravel.js` - `LaravelManager`

**Role.** Manage **existing** Laravel apps without deploying them: add (adopt) a folder, inspect it read-only, run a whitelisted set of artisan commands as the right user, tail logs, edit the raw `.env`, restart PHP-FPM, and drive the in-place re-deploy with a history.
**Collaborators.** `servers` (host lookup), `redeploy.js`, the shared `Runner` (passed in as `runner`), `auth.httpError`, `host.shq`. Routes `index.js:962-1027`; `index.js:1093` (database "use in app" writes the `.env`); `index.js:695-701` (`/api/jobs/log` attaches the re-deploy result via `redeployRecord`). Tests: `test/laravel.test.js`, `redeploy.test.js`, `laravellog.test.js`, `laravel-redeploy-api.test.js`.
**Data it owns.** `store.data.laravel[]`: `{id, serverId, type:'laravel', name, path, adopted:true, runUser, fpmUnit, branch?, created, createdBy, redeploys:[{id, at, user, ref, status (running|ok|failed), from, to, kind, migrate, npm, health, hint, rollback}]}` (the last 20 re-deploys). In memory only: `inspections` (a 15 s cache per app id) and `redeployBusy` (set of app ids). Files on the server: the app's own `.env` and `.env.panel-bak`.

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `ARTISAN` whitelist (`:23-39`) | Map command id -> `{args, label?, timeout?}`: `down`, `up`, `optimize`, `optimize:clear`, `config:clear|cache`, `route:clear|cache`, `view:clear|cache`, `cache:clear`, `queue:restart`, `storage:link`, `migrate:status`, `migrate` (adds `--force`, 300 s), `schedule:list`, `queue:failed`, `about`. | Header comment: no destructive commands (`migrate:fresh`, rollback, `db:wipe`, `db:seed`) are exposed. A whitelist means the API user cannot pass free text to artisan. | `migrate` can still change the schema (admin only). |
| `INSPECT(p)` (`:41-75`) | Bash that prints `key=value` facts: user, existence of artisan/vendor/.env, owner/group/mode of `storage`, PHP and composer and node versions, Laravel version (grep of `Application.php`), maintenance flag (`storage/framework/down`), config cached, newest log file, git facts (remote with credentials stripped by `sed`, branch, commit, subject, dirty count, `.git` owner), a fixed list of **non-secret** `.env` keys, PHP-FPM unit and user, queue workers / Horizon unit names, scheduler cron entries, size of `storage/logs`. | Header: "the inspection never executes the app; it only reads files" - no `php artisan` run, so a broken app cannot run code during adoption. `priv grep` because `.env` is often readable only by its owner. Only `APP_ENV, APP_DEBUG, APP_URL, DB_CONNECTION, QUEUE_CONNECTION, CACHE_STORE|DRIVER, SESSION_DRIVER` are read: never passwords/keys. | Remote URL tokens are scrubbed with `sed -E 's#(https?://)[^@/]*@#\1#'`; other secrets in the URL form are not possible with the regex used. |
| `constructor` (`:78-81`) | Stores deps, `inspections` map; marks any persisted re-deploy still `running` as `failed`. | A panel restart cut the job off. | The remote run may have completed. |
| `find/hostFor/list` (`:85-92`) | 404 `Unknown Laravel app`, host lookup, per-server list. | | |
| `inspect(host, path)` (`:96-121`) | Validates the absolute path (`PATH_RE`, no `..`, 400), runs `INSPECT` with `USE_SUDO` prepended on stdin (40 s), parses `key=value` (and the `envkey_` lines, unquoting `"` / `'` values), 404 with the script's `error=` message, and returns the structured report (`isLaravel`, versions, owner, `git{...}`, `env{...}`, `fpmUnit`, `fpmUser`, `workers[]`, `scheduler[]`, `logsKb`, ...). `git.owner` accepted only if it matches `USER_RE`. | The report feeds the "problems" list on the page (debug on in production, no vendor, storage owned by the wrong user, no worker...). | The parsing loops over the output twice (`:100-110`): the first pass stores `envkey_*` raw, the second overwrites with unquoted values; the first pass is redundant for env keys (harmless). |
| `adopt(serverId,{name,path},user)` (`:123-139`) | Validates name (400), rejects duplicates by name **or** path (409), inspects, requires `artisan` (400 "does not look like a Laravel app"), stores `{runUser, fpmUnit, adopted:true}` where `runUser` = owner of `storage/`, else the running FPM user; `fpmUnit` only if it looks like `*.service`, else `php-fpm.service`. Returns `{app, info}`. | "adopt an existing app as-is": it changes nothing on the server. `runUser` decides who artisan runs as. | Owner values must match `USER_RE` else null (then artisan runs as the SSH user). |
| `detail(app,{fresh})` (`:141-147`) | `inspect` result cached for 15 s unless `fresh`. | The page polls; inspecting every call would spawn a remote script each time. | Cache is per process, invalidated after artisan/redeploy/env writes. |
| `remove(id)` (`:149-154`) | Forgets the record (server untouched; the route audits "server files untouched"). | | |
| `artisan(app, command)` (`:159-173`) | 400 for non-whitelisted. Builds `cd <path> && php artisan <args> --no-interaction 2>&1` (all `shq`'d). If `app.runUser` differs from the SSH user it wraps in `sudo -n -u <runUser> sh -c ...`, and if there is no passwordless sudo and the SSH user is not root throws 400 explaining. Runs via `sh -c` (default 120 s, `migrate` 300 s, 4 MB buffer), returns `{ok, code, output (last 20 000 chars), ms, label}` and clears the inspect cache. | Header: artisan must run as the owner of `storage/`; running as root/ec2-user creates root-owned cache/log files that PHP-FPM cannot write (the classic laravel.log outage). | Does not use `runPriv`: the `sudo -u` target is the app user, not root. |
| `fpm(app, action)` (`:175-181`) | `reload` or `restart` of `app.fpmUnit` through `runPriv('systemctl', ...)`; 400/500 errors. | Argument vector, validated action. | |
| `redeployContext(app,{fresh})` (`:186-196`) | Inspects (fresh by default), requires a git checkout (400), determines `gitUser` (owner of `.git`, else `runUser`, else SSH user), checks sudo is possible for every foreign user, returns `{host, info, ctx}` with `path, useSudo, gitUser, runUser, fpmUnit`. | Applies the two-identity rule of 3.4. | |
| `redeployPreview(app, ref)` (`:199-206`) | Runs `previewScript` (90 s), parses, 400 on error, adds `savedBranch`. | Read-only look before deploying. | |
| `redeploy(app, opts, user)` (`:209-242`) | Refuses a second concurrent run per app (409, in-memory set). Cleans `ref` (400). Chooses `branch` (current branch unless detached, else saved) and requires a ref or branch. Sanitises `healthPath`/`healthHost` (the route passes the first linked domain). Defaults: maintenance on, composer on, npm/migrate off; `noDev` unless `APP_ENV` is `local/testing/development`; `recache` when config was cached; `resume` when the app is in maintenance and the last recorded run failed. Connects (so failures create no record), writes a `running` record (list capped at 20), starts the runner (40 min). On completion sets `status` (`ok` only if exit 0 and `STATE ok`), `from/to/kind/health/hint`, and on success with a branch updates `app.branch`. Returns `{id, record}`. | Live job with the same log viewer as other jobs. The record carries the markers so the UI can say "now at <sha>" and show the PHP hint. `Promise.resolve().then(...)` turns a synchronous throw into a handled failure. | Rollback is just another re-deploy of an older ref. A re-deploy cannot start while another is `running`, but nothing stops a manual artisan command at the same time. |
| `redeployRecord(id)` (`:245-248`) | Finds the record for a job id. | So `/api/jobs/log` can return `{status, hint}` with the log. | |
| `logFiles(app)` (`:252-256`) | `find <path>/storage/logs -maxdepth 1 -type f -name '*.log' -printf '%f\t%s\t%T@\n'` via `runPriv`; names re-validated; newest first. | `runPriv` because logs are owned by the web user. | |
| `logs(app,file,lines,q)` (`:258-267`) | Validates the file name `^[A-Za-z0-9][A-Za-z0-9._-]*\.log$` (so no path escape), reads the **last 2 MiB** with `tail -c`, optional case-insensitive substring filter, keeps the last `n` (<= 5000) lines. | Big logs must not be pulled over SSH whole. Test `laravellog.test.js` checks no path escapes. | Filtering happens in Node on the tail only; an old match outside the 2 MiB window is not found. |
| `envPath`, `readEnv(app)` (`:271-277`) | `cat <path>/.env` via `runPriv`; 404 if missing. | Values are revealed to the admin and audited by the route (`env_view`). | |
| `writeEnv(app, content, {apply, force})` (`:283-305`) | Validates size (<= 200 KB) and NUL. If the current file had `APP_KEY=` and the new text has none, refuses (400) unless `force`. Normalises line endings and trailing newline. Copies the current file to `.env.panel-bak` with `cp -p`, then **truncates and writes in place** with `tee`. With `apply`: `config:clear`, `config:cache` (only if config was cached), `queue:restart`, and reports each result and a `healthy` flag. | Comments and key order are preserved because the editor works on raw text (README). `tee` on the existing file keeps owner/mode (comment `:280`), unlike `mv`. `APP_KEY` guard: removing it breaks encrypted data and logs everyone out. | A write failure after the backup leaves the backup in place. No merge: the whole text replaces the file. |

#### Feature flow: Laravel manager (adopt, inspect, artisan, logs, env, FPM)

```mermaid
flowchart TD
  A["Add existing app: name and absolute path"] --> B["POST /api/laravel"]
  B --> C["inspect: read-only bash script"]
  C --> D{"artisan file exists"}
  D -- no --> X["400 not a Laravel app"]
  D -- yes --> E["store record with runUser from storage owner, fpmUnit"]
  E --> F["Detail page: GET /api/laravel/detail, 15 s cached inspection"]
  F --> G["problem hints from facts"]
  F --> H["artisan button: whitelist lookup"]
  H --> I["sudo -u runUser sh -c cd path and php artisan"]
  F --> J["Logs tab: logfiles then tail 2 MiB with filter"]
  F --> K["Env editor: read raw .env, audit reveal"]
  K --> L["save: APP_KEY guard, backup .env.panel-bak, tee in place"]
  L --> M{"apply"}
  M -- yes --> N["config:clear, config:cache if cached, queue:restart"]
  F --> O["PHP-FPM reload or restart"]
  F --> P["Re-deploy tab, see redeploy flow"]
```

1. Adopt (`laravel.js:123`), detail (`:141`), artisan (`:159`), logs (`:258`), env (`:273,283`), FPM (`:175`) are all admin-only routes except the read-only list/detail, which viewers may call (`index.js:972,979`).
2. `lvOf` (`index.js:962`) checks the app belongs to the server in the URL (404 otherwise).
3. `lvSites` links nginx sites whose upstream root is `<path>/public` so the page can show domains and the re-deploy health check uses the first one (`index.js:1001`).

#### Feature flow: re-deploy orchestration (Laravel)

```mermaid
flowchart TD
  A["Re-deploy tab: Preview"] --> B["POST /api/laravel/redeploy/preview"]
  B --> C["previewScript fetches origin, counts behind, ahead, changed files"]
  C --> D["UI shows commits and what changes"]
  D --> E["User chooses options and starts"]
  E --> F["POST /api/laravel/redeploy"]
  F --> G{"another run for this app"}
  G -- yes --> X["409"]
  G -- no --> H["inspect fresh, pick git user and run user"]
  H --> I["redeployScript from options"]
  I --> J["record running in app.redeploys max 20"]
  J --> K["Runner streams log, UI polls /api/jobs/log"]
  K --> L["done: markers FROM TO KIND HEALTH, status ok or failed"]
  L --> M["on success with branch: app.branch updated"]
```

**Gotchas & invariants (laravel.js).**
- Never add a destructive artisan command to `ARTISAN`; do not accept free-form arguments.
- Always run artisan as `runUser`; never as the SSH user when it differs.
- `INSPECT` must stay read-only and only print non-secret `.env` keys (a test checks secrets are not exposed).
- The `.env` is overwritten in place (truncate) to keep owner/mode; keep the `.panel-bak` copy and the `APP_KEY` guard.
- `redeployBusy` and `inspections` are memory only; a panel restart resets them (running records become `failed`).
- Log file names are validated with a strict regex before being used in a path.

---

### 3.6 `server/lib/compose.js` - `ComposeManager`

**Role.** Docker Compose projects on a managed server. Panel-managed projects live in `<composeDir>/<name>/` (`PANEL_COMPOSE_DIR`, default `/srv/compose`) as `compose.yaml` + `.env`
(mode 0600). Projects that are already running on the server (not created by the panel) are listed from `docker compose ls` and offered a small set of safe actions.
**Collaborators.** `host.runPriv` (all docker calls go through sudo when needed), `auth.httpError`, `host.shq`. Routes `index.js:568-588`; long actions run as jobs on `deploy.runner` (same log viewer). Templates (nginx, PostgreSQL+Adminer, WordPress, PHP-FPM + nginx) live in the frontend (`public/`), not here; `test/composetemplates.test.js` covers them.
**Data it owns.** Nothing in the panel store. On the server: `<composeDir>/<name>/compose.yaml`, `.env`. Projects returned by `list`: `{name, status, managed, files?}` (`status: 'not created'` for managed folders with no running containers).

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| constants (`:11-17`) | `NAME_RE` `^[a-z0-9][a-z0-9_-]{0,62}$` (compose project name rules), `SERVICE_RE`, `MAX_YAML` 256 KB, `MAX_ENV` 64 KB; `MANAGED_ACTIONS` = up, recreate, pull, build, down, stop, start, restart, delete; `FOREIGN_ACTIONS` = down, stop, start, restart. | Compose requires lowercase project names; limiting actions on foreign projects means the panel cannot edit or delete what it did not create. | Foreign projects cannot be pulled/built/rebuilt (their files are unknown). |
| `jsonRows(text)` (`:19-24`) | Parses either a JSON array or JSON-lines. | Different Compose versions print `ls`/`ps --format json` as an array or as one object per line (test `compose.test.js:39`). | Bad lines are dropped. |
| `projectName`, `serviceName` (`:26-36`) | Validate and return; 400 with a rule description. Empty service is allowed (= all). | Names reach command arguments and a folder path. | |
| `dir(name)` (`:41`) | `<composeDir>/<validated name>`. | The validation makes `rm -rf <dir>` in `delete` safe: no `..` or `/` in the name. | |
| `status(host)` (`:43-48`) | `docker compose version --short`; falls back to `docker --version` -> `{docker, compose, version}`. | Lets the page say "Install Docker" vs "Install Docker Compose". | |
| `isManaged(host,name)` (`:50-53`) | `test -f <dir>/compose.yaml` via `runPriv`. | The managed/foreign decision is made server-side by presence of the file the panel writes, not by a stored flag (nothing to go stale). | |
| `list(host)` (`:55-71`) | If compose is missing returns the status with no projects. Otherwise in parallel `docker compose ls --all --format json` and a bash loop over `<composeDir>/*/` printing names with a `compose.yaml`; merges into a map: managed folders first as `status 'not created'`, then running projects (marking those also found in the folder as `managed`). Sorted by name. | One view of both worlds. | Projects started from a folder the panel does not know appear as foreign even if the user "owns" them. |
| `ps(host,name)` (`:73-82`) | `docker compose -p <name> ps -a --format json`; maps to `{name, service, image, state, health, status, ports}`; ports from `Ports` or built from `Publishers` (`url:published->target/proto`). 400 with the last 500 chars of stderr. | Works from the project name alone (labels) so it also serves foreign projects. | `-a` includes stopped containers. |
| `readFiles(host,name)` (`:84-90`) | `cat` the YAML and `.env`; 404 "not managed by the panel" if no `compose.yaml`; missing `.env` -> `''`. | | Reveals `.env` values to admins (route is admin-only). |
| `saveFiles(host,name,{yaml,env,create})` (`:93-128`) | Checks empty/size/NUL in Node (400). Sends a script via `runPriv('bash -s')` that: creates (`create`: refuses an existing folder, exit 9 -> 409) or requires the project to exist; `mkdir`; `umask 077`; makes a private **staging dir** `$D/.stage.XXXXXX` holding the files under their real names (content passed as base64 literals and decoded); if `docker compose version` works, runs `docker compose -p <name> config -q` inside the staging dir (rejection: removes staging, removes the folder when newly created, prints compose's error with the staging path stripped, exit 8 -> 400 "Compose rejected the files, nothing was changed"); on success `mv`s both files into place, `chmod 644 compose.yaml`, `chmod 600 .env`, prints `validated=ok|skipped`. | Validate **before** overwriting: the old files stay if the new ones are rejected (comment `:92`). Staging under the real names (commit `c44277f`) because `env_file: .env`, `./.env` and `${VAR}` interpolation must resolve against the NEW contents, not the old ones. Base64 avoids any quoting/heredoc problem with arbitrary YAML. `.env` 0600 because it holds secrets. | If Docker Compose is absent the check is `skipped` and the files are saved unvalidated. Runs as root via sudo, so the files are root-owned. `config -q` checks syntax and interpolation, not that images exist. |
| `actionScript({useSudo}, name, action, {managed, service, removeVolumes})` (`:131-156`) | Validates name/service/action against the managed or foreign list (400 `Unknown action` / "Only down, stop, start, restart are available for projects the panel does not manage"). Builds a `set -e` script: checks `docker` and `docker compose` exist (clear `!!` messages), `cd <dir>` for managed projects, then `docker compose --ansi never -p <name>` + `up -d --remove-orphans`, `up -d --force-recreate ...`, `pull`, `build`, `down --remove-orphans [-v]`, `stop|start|restart [service]`; `delete` = `down ... [-v]` then `cd /` then `rm -rf -- <dir>`; ends with `Done.`. `sudo -n` prefix when `useSudo`. | Run through the live job runner for long operations. `--ansi never` keeps the log readable. `-p` always set so the same name is used for managed and foreign projects. `cd /` before deleting so the shell is not inside the folder. | `-v` (remove volumes) only when `removeVolumes === true`; the UI asks for a typed confirmation on delete (README). `rm -rf` target is the validated folder only. |
| `logs(host,name,{service,lines})` (`:158-165`) | `docker compose --ansi never -p <name> logs --no-color --timestamps --tail <n> [service]`, n 1-2000, output merged and cut to the last 500 000 chars. | Bounded response. | stdout+stderr merged. |

#### Feature flow: Docker Compose

```mermaid
flowchart TD
  A["Compose page opens"] --> B["GET /api/compose: status plus list"]
  B --> C{"compose installed"}
  C -- no --> D["Install Docker Compose button, installScript dockercompose"]
  C -- yes --> E["managed folders merged with docker compose ls"]
  E --> F["New project from template or blank"]
  F --> G["PUT /api/compose/file create true"]
  G --> H["saveFiles: stage under real names"]
  H --> I{"docker compose config accepts"}
  I -- no --> X["400 nothing changed, folder removed if new"]
  I -- yes --> J["mv into place, 644 and 600"]
  J --> K["Action button: POST /api/compose/action"]
  K --> L["isManaged decides allowed actions"]
  L --> M["actionScript run by Runner with live log"]
  M --> N["Logs and Shell per service"]
```

1. `PUT /api/compose/file` -> `saveFiles` (`compose.js:93`), audited as `compose_create` or `compose_save`.
2. `POST /api/compose/action` (`index.js:578-588`): `isManaged` is evaluated first (`:582`), then `actionScript` (`:583`), then the job is started and the id returned for polling; the audit line includes the service and whether volumes were removed.

**Gotchas & invariants (compose.js).**
- All names are validated before use in a path or `rm -rf`; keep `dir()` the only path builder.
- Validate in staging with the real file names; do not "simplify" to `config` on stdin or on the old folder.
- Foreign projects are limited to stop/start/restart/down; never extend to delete or file edits.
- `.env` must stay mode 0600.

---

### 3.7 `server/lib/registry.js` - container registry logins

**Role.** Log a server's Docker into a registry (`docker login --password-stdin`), log out, show which registries the server is logged in to, and optionally keep credentials (encrypted) in the panel so one login can be reused on several servers.
**Collaborators.** `vault` (`seal`, `reveal`, `decrypt`), `store.data.registries`, `host.runPriv`. Routes `index.js:521-548`. Tests: `test/registry.test.js`.
**Data it owns.** `store.data.registries[]`: `{id, name, registry ('' = Docker Hub), username, secretEnc, created}`. Never returned by the API (`list()` omits `secretEnc`). The server's own docker config (`~/.docker/config.json` of the user docker runs as; under `sudo` that is root's) is read but only registry + username are extracted.

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `HUB_KEY`, `HOST_RE`, `LOGOUT_RE`, `USER_RE`, `MAX_SECRET` (`:12-16`) | Docker Hub config key; patterns for a registry address (lowercase host, optional `:port`, up to 4 path segments), a logout argument (also allows scheme and mixed case, since it comes from the config file), usernames (`[A-Za-z0-9._@+\\/-]`, 1-256), and secret size 16 KB. | Values reach a command line (`docker login <registry> -u <user>`), so they are whitelisted; usernames allow `\` and `/` and `@` for ECR/Azure style names. | A username such as `-x` passes `USER_RE` but is always the argument of `-u`, so it cannot be read as an option (`-x y` is rejected because of the space). |
| `normalizeRegistry(v)` (`:19-24`) | Lowercases, strips `http(s)://` and trailing `/`; `''` and the aliases `docker.io`, `index.docker.io`, `registry-1.docker.io` mean Docker Hub -> `''`; otherwise must match `HOST_RE` (400 with examples). | `docker login` with no argument targets Docker Hub, so Hub is represented by the empty string. | A leading `-` fails the regex (no option injection; tested with `-x`, `a;id`, `$()`, newlines). |
| `checkLogin(registry,username,secret)` (`:25-33`) | Normalises, validates username, requires a non-empty secret <= 16 KB without NUL; returns the cleaned triple. | Fail before any command is built (test `registry.test.js:37` asserts invalid input never reaches docker). | |
| `label(reg)`, `display(key)` (`:34-35`) | Friendly names ("Docker Hub", stripped host). | | |
| `parseConfig(text)` (`:38-51`) | Parses a docker `config.json`; for each `auths` entry decodes the base64 `auth` **only** to take the username (before the first `:`), notes whether a credential helper/`credsStore` holds it, then adds helper-only entries; returns `{logins:[{registry, display, username, storedBy}], credsStore}`. The token is never copied out. Invalid JSON -> empty list. | Show login state without ever surfacing secrets (README, test: no token material in the output). | Entries stored in a helper have no username. |
| `RegistryManager.list()` (`:57`) | Saved logins without `secretEnc`. | | |
| `save({registry,username,secret,name})` (`:59-66`) | Validates (resolving a browser-vault reference with `vault.reveal`), upserts by `(registry, username)` (so rotating a token updates the entry), default name `"<Registry> (<user>)"` (max 60), stores `secretEnc = vault.seal(secret)`, saves; returns `{id}`. | Same registry+user = same entry (test `registry.test.js:56`). `seal` keeps a `bv:` reference as is (secret held only in the user's browser) else encrypts with AES-256-GCM. | Plain secrets are stored encrypted with the panel's vault key; if the master key is lost they cannot be decrypted. |
| `remove(id)`, `find(id)`, `secretOf(rec)` (`:68-101`) | Delete (404 `Unknown saved registry`), lookup, `vault.decrypt`. | | `secretOf` is only used server-side for a login request. |
| `logins(host)` (`:76-79`) | `runPriv('bash -c ...')`: finds the home of the current (sudo) user with `getent`, `cat ~/.docker/config.json` (failure ignored), then `parseConfig`. | The panel runs docker through sudo, so the relevant config is root's; reading it the same way shows exactly what `docker pull` in the panel will use. | A login done by hand as another user on the server is not shown. |
| `login(host,{registry,username,secret})` (`:81-91`) | Validates (reveals a reference if a vault exists), runs `docker login [registry] -u <user> --password-stdin` through `runPriv` with the secret as **stdin**. On failure returns 400 with the last 500 chars of output after replacing every occurrence of the secret with `***`. Returns `{ok, registry, username}`. | A command-line password would show in `ps`, shell history, journald and audit. `--password-stdin` is Docker's own recommendation. Scrubbing the error because some registries echo the credentials back. | The route also writes audit entries containing only registry and username. |
| `logout(host,registry)` (`:93-99`) | Accepts `''` (Hub) or a validated address (not starting with `-`); runs `docker logout [registry]` (Hub key -> no argument). | Config keys such as `https://index.docker.io/v1/` come from `parseConfig`, hence `LOGOUT_RE` allows scheme and path. | |

#### Feature flow: container registry logins

```mermaid
flowchart TD
  A["Docker page, Registry logins, admin"] --> B["GET /api/registry/logins"]
  B --> C["runPriv reads ~/.docker/config.json"]
  C --> D["parseConfig keeps registry and username only"]
  A --> E["Log in form or pick a saved login"]
  E --> F{"saved id given"}
  F -- yes --> G["registry.find then secretOf decrypts"]
  F -- no --> H["credentials from request body"]
  G --> I["checkLogin validates"]
  H --> I
  I --> J["runPriv docker login --password-stdin, secret on stdin"]
  J --> K{"success"}
  K -- no --> X["400 message with secret replaced by ***"]
  K -- yes --> L{"remember requested"}
  L -- yes --> M["registry.save vault.seal, audit registry_save"]
  L -- no --> N["done, audit registry_login"]
  M --> N
  A --> O["Logout: docker logout registry"]
```

1. `POST /api/registry/login` (`index.js:535-543`): with `savedId` the credentials come from the encrypted record; with `remember: true` and no `savedId` they are saved after a successful login only.
2. `POST /api/registry/saved` / `saved/delete` manage the vault entries and write `registry_save` / `registry_forget` audit lines with registry and username only (`index.js:522-533`).
3. These routes are **admin only**.

**Gotchas & invariants (registry.js).**
- The secret travels only as stdin; never as an argument, in a log line, in an error message or in an audit entry.
- `parseConfig` must never copy `auth` material into its result.
- Saved secrets are `secretEnc` only; keep `list()` free of it.
- Docker Hub is `''` everywhere in the panel but `https://index.docker.io/v1/` in `config.json`.

---

### 3.8 `deploy/auto-update.sh` - update the panel from Git

**Role.** A cron-driven script that keeps a panel installation current: every run checks whether `origin/<branch>` has new commits, applies them safely (fast-forward only, clean tree), restarts or reinstalls the panel, waits until it answers, and rolls back to the previous commit if it does not.
**Collaborators.** `git`, `systemctl` (or `deploy/install-al2023.sh` with `PANEL_REINSTALL=1`), `curl`, `flock`. Installed to `/usr/local/bin/server-panel-update` and run from `/etc/cron.d/server-panel-update` as root every 5 minutes (header comment, README "Update the panel automatically from Git").
**Data it owns.** None. Lock file `/tmp/server-panel-update.lock`; log (cron redirect) `/var/log/server-panel-update.log`.

**Settings (environment).**

| Variable | Default | Meaning |
|---|---|---|
| `PANEL_APP_DIR` | `/opt/server-panel` | the git checkout |
| `PANEL_UPDATE_BRANCH` | `main` | branch followed |
| `PANEL_SERVICE` | `server-panel` | unit to restart |
| `PANEL_HEALTH_URL` | `http://127.0.0.1:8080/api/session` | must answer after restart (change with `PANEL_PORT`) |
| `PANEL_HEALTH_WAIT` | `30` | seconds |
| `PANEL_GIT_USER` | owner of `.git` | who runs git |
| `PANEL_REINSTALL` | `0` | `1`: run the installer from the checkout instead of restarting the service |

#### Step by step

| Lines | What happens | Why |
|---|---|---|
| `:14` `set -uo pipefail` | Unset variables are errors and pipe failures count, but **no `-e`**. | The script must keep going after failures to roll back (`restart && up && ...`, `up && die ... || die ...`); every important command has its own explicit `|| die`. (inferred; the file does not say.) |
| `:15-22` settings | Defaults overridable by env. | Cron runs with an empty environment, so defaults have to work. | 
| `:24-25` `log`, `die` | Timestamped echo; `die` logs `ERROR:` and exits 1. | Cron mails/logs the output. |
| `:27` | Requires `$APP_DIR/.git`. | Clear error instead of git noise. |
| `:28` `exec 9>lock; flock -n 9 \|\| exit 0` | Opens fd 9 on a lock file and takes a non-blocking exclusive lock; if another run holds it, exit silently. | A slow update (reinstall) must not overlap with the next 5-minute tick. The lock disappears with the process. Lock in `/tmp`: world-writable directory (limitation). |
| `:30-33` | `OWNER` = owner of `.git` unless set; `as()` runs a command as that user via `sudo -n -u` when needed; `g()` = `git -C $APP_DIR`; `GIT_TERMINAL_PROMPT=0`. | The checkout belongs to a normal user who holds the git credentials; cron runs as root and must not leave root-owned files in the clone. |
| `:35` | `git fetch --quiet origin <branch>`, `die` on failure. | |
| `:36-37` | `OLD=HEAD`, `NEW=origin/<branch>`; equal -> `exit 0`. | **No output at all when nothing changed**, so the log stays empty and cron mail is silent. |
| `:38` | `git merge-base --is-ancestor OLD NEW` else `die` "diverged or ahead: not touching it". | Only fast-forward; never overwrite local commits. |
| `:39` | `git status --porcelain --untracked-files=no` must be empty. | Tracked local edits are never lost; untracked files are ignored. |
| `:41-42` | Logs `old -> new (subject)` and `git merge --ff-only`. | Only now is the working tree changed. |
| `:44` `up()` | Polls `curl -fs --max-time 3 $URL` once per second up to `WAIT`. `-f` makes HTTP >= 400 a failure. | `/api/session` is a public route that answers 200 whenever the server runs. |
| `:45-48` `restart()` | `REINSTALL=1`: `( cd $APP_DIR && ./deploy/install-al2023.sh ) >/dev/null`; else `systemctl restart $SERVICE` directly if root, else `sudo -n systemctl restart`. | Two deployment shapes: the service runs from a copy in `/opt/server-panel` made by the installer (reinstall to apply), or runs straight from the clone (restart is enough). stdout of the installer is dropped, stderr goes to the log. |
| `:50` | `restart && up && { log "updated and healthy"; exit 0; }` | Success path. |
| `:52-54` | Otherwise logs, `git reset --hard --quiet $OLD` (safe: the tree was clean), `restart` again, then `up && die "rolled back to OLD (the new version does not start)" \|\| die "rolled back but the panel is still down"`. | Automatic undo; both paths exit 1 so cron/log shows failure. After a rollback each tick will retry the same bad commit (limitation: no "skip this commit" memory). |

Note: `node_modules/` is committed (vendored), so there is deliberately **no `npm install`** step: it would replace the vendored copies (header `:12`).

```mermaid
flowchart TD
  A["cron every 5 minutes"] --> B{"APP_DIR is a git checkout"}
  B -- no --> X1["die"]
  B -- yes --> C{"flock lock free"}
  C -- no --> Y["exit 0 silently"]
  C -- yes --> D["git fetch origin branch"]
  D --> E{"OLD equals NEW"}
  E -- yes --> Z["exit 0 no output"]
  E -- no --> F{"OLD is ancestor of NEW"}
  F -- no --> X2["die diverged or ahead"]
  F -- yes --> G{"tracked files clean"}
  G -- no --> X3["die local edits"]
  G -- yes --> H["merge --ff-only"]
  H --> I["restart: installer or systemctl"]
  I --> J{"panel answers within WAIT"}
  J -- yes --> K["log updated and healthy"]
  J -- no --> L["reset --hard OLD, restart again"]
  L --> M{"answers now"}
  M -- yes --> N["die rolled back"]
  M -- no --> O["die still down, check journalctl"]
```

**Gotchas.** Updating restarts the panel: running deploy logs and terminals are interrupted (README); push only tested code to the followed branch. A rollback does not blacklist the bad commit, so it will be retried every run. The script needs root (or sudo without password for the service restart) unless `PANEL_REINSTALL=1`, which needs full root.

---

### 3.9 `deploy/install-al2023.sh` - install/upgrade the panel on Amazon Linux 2023

**Role.** Installs the machine that **runs** the panel (not a managed server): Node.js, an unprivileged `panel` user, the code in `/opt/server-panel`, config in `/etc/server-panel.env`, data in `/var/lib/server-panel`, a systemd unit and optionally narrow sudo rules so the panel can manage its own host. Re-running it upgrades the code and keeps data.
**Collaborators.** `dnf`, `systemctl`, `journalctl`, `visudo`; installs `deploy/server-panel.service`; called by `auto-update.sh` with `PANEL_REINSTALL=1`.
**Usage.** `sudo ./deploy/install-al2023.sh [--manage-local [--with-cron] [--with-docker]]`.

| Lines | What happens | Why / why not |
|---|---|---|
| `:15` `set -euo pipefail` | Stop at the first error, unset variable or failed pipe stage. | An installer must not continue half-way; a failed `cp` would leave a broken service. |
| `:17-29` options | `--manage-local`, `--with-cron`, `--with-docker`, `-h` (prints header lines 2-15 via `sed`), unknown option -> exit 2; `--with-*` without `--manage-local` -> exit 2. | Managing the local machine is **opt-in**: by default nothing is granted on this host. |
| `:31` | Must be root (`id -u`). | Creates users, writes `/etc`, `/opt`. |
| `:33-36` | Sources `/etc/os-release`; warns (does not stop) if it is not AL2023. | Other RPM distros may work. |
| `:38-41` | `SRC` = parent of the script's folder; `APP=/opt/server-panel`, `DATA=/var/lib/server-panel`, `ENVFILE=/etc/server-panel.env`. | |
| `:43-48` Node | If `node` is missing or older than 20: `dnf install nodejs22 \|\| nodejs20`. `NODE_BIN=$(command -v node)`. | Panel needs Node >= 20; the binary path is later written into the unit (nvm/other locations work). |
| `:50-52` | Creates the system user `panel` (home `$DATA`, shell `nologin`) if absent; `install -d -o panel -g panel -m 0700 $DATA`. | Least privilege; data dir private to the service user. |
| `:54-59` | Creates `/opt/server-panel`, `cp -a` of `server`, `public`, `node_modules`, `package.json`; verifies `node_modules/ssh2` exists; `chown -R root:root`. | Dependencies are vendored: no npm and no network needed. Root-owned code: a compromised panel process cannot rewrite its own code. `cp -a` merges, so files deleted in a newer version remain (limitation, inferred from `cp` semantics). |
| `:61-72` | If `/etc/server-panel.env` does not exist, writes defaults (`PANEL_HOST=127.0.0.1`, `PANEL_PORT=8080`, `PANEL_DATA_DIR`, commented `PANEL_SECURE_COOKIES`) mode 0640 group `panel`. | Never overwrites an existing config on upgrade. Listens on loopback only by default. |
| `:74-79` | If `PANEL_SECRET` is absent **and** `$DATA/master.key` does not exist, appends a random 32-byte hex `PANEL_SECRET`. | The vault key then lives outside the data directory (a copy of `/var/lib/server-panel` alone is useless). The `master.key` check prevents generating a secret on an install whose keys were already encrypted with the file key (they would become undecryptable). Back up `/etc/server-panel.env`. |
| `:81-113` `--manage-local` | Sets `PANEL_ENABLE_LOCAL=true` (idempotent via grep/sed); adds `panel` to `systemd-journal`; `--with-cron` installs and enables `cronie`; `--with-docker` installs and enables Docker and adds `panel` to `docker`; writes sudoers rules to a temp file, **validates with `visudo -cf`**, then installs it as `/etc/sudoers.d/server-panel` mode 0440: `systemctl start/stop/restart/reload/enable/disable *`, `journalctl --no-pager *`, `dnf -y upgrade [*]` for the `panel` user, with `!requiretty`. | Validate before install: a syntactically broken sudoers file would lock sudo for everyone. Absolute command paths from `command -v`. The header comment is explicit that a panel **admin** can therefore start/stop services, read the journal and run upgrades as root; the wildcards are intentionally broad. README: this does not cover deploy/domains, which need wider sudo. |
| `:115-121` | Installs the unit file, rewrites `ExecStart` to the discovered `NODE_BIN` (`sed -i "s#^ExecStart=...#"`), `daemon-reload`, `enable`, `restart`, `sleep 2`. | One template unit; node location differs per machine. |
| `:123-131` | Reads `PANEL_PORT` from the env file (default 8080), prints a short status, extracts the **first-run setup token** from the journal (`Setup token: ...` line) and prints it. | The admin account is created with that token (README). |
| `:132-144` | Prints how to reach a loopback-only panel: SSH port forward or SSM port forwarding, and a reminder that managed servers must allow SSH from this machine. | The panel is not exposed to the network by default. |

```mermaid
flowchart TD
  A["sudo ./deploy/install-al2023.sh with options"] --> B{"root and valid options"}
  B -- no --> X["exit with message"]
  B -- yes --> C["install Node 22 or 20 if missing or too old"]
  C --> D["create panel user and data dir 0700"]
  D --> E["copy server, public, node_modules, package.json to /opt/server-panel, root owned"]
  E --> F{"env file exists"}
  F -- no --> G["write defaults 0640 group panel"]
  F -- yes --> H["keep"]
  G --> I["generate PANEL_SECRET if none and no master.key"]
  H --> I
  I --> J{"--manage-local"}
  J -- yes --> K["enable local flag, optional cron and docker, validate then install sudoers"]
  J -- no --> L
  K --> L["install systemd unit, set ExecStart node path, enable, restart"]
  L --> M["print status and the first-run setup token, tunnel instructions"]
```

**Gotchas.** Re-running keeps `/var/lib/server-panel` and `/etc/server-panel.env` (never overwritten). Do not add `NoNewPrivileges=true` to the unit when using `--manage-local`. Back up `/etc/server-panel.env` (the secret). Sudoers rules are only written with `--manage-local`.

---

### 3.10 `deploy/server-panel.service` - systemd unit

| Line | Setting | Why |
|---|---|---|
| `:2-4` | `After=` / `Wants=network-online.target` | The panel connects to remote servers; start after networking is up. |
| `:7-8` | `User=panel`, `Group=panel` | Unprivileged service account created by the installer. |
| `:9` | `WorkingDirectory=/opt/server-panel` | Code location; `config.defaultDataDir()` would otherwise be `<root>/data`, so `PANEL_DATA_DIR` in the env file points to `/var/lib/server-panel`. |
| `:10` | `EnvironmentFile=/etc/server-panel.env` | All panel settings (`PANEL_*`, `PANEL_SECRET`). systemd reads it as root before dropping privileges. |
| `:11` | `ExecStart=/usr/bin/node /opt/server-panel/server/index.js` | Template path: the installer rewrites it to the real `node` binary (`install-al2023.sh:117`). |
| `:12-13` | `Restart=on-failure`, `RestartSec=3` | Restart after a crash, not after a clean stop. |
| `:14` | `PrivateTmp=true` | The panel's temp files are not shared with other services. |
| `:15-16` | Comment: no `NoNewPrivileges=true` with `--manage-local` | It would disable the sudo rules. Remote servers are unaffected. |
| `:18-19` | `WantedBy=multi-user.target` | Start at boot. |

Why not more hardening (e.g. `ProtectSystem`): not present in the file; (inferred) the `--manage-local` mode needs sudo and the panel writes to `/var/lib/server-panel`, and the file keeps the surface minimal.

---

### 3.11 Docker packaging: `Dockerfile`, `docker-compose.yml`, `deploy/docker/*`

**Role.** Run the panel as a container (optionally behind Caddy for automatic HTTPS) and back up / restore its data volume.
**Collaborators.** `server/index.js` `main()` refuses to listen on a non-loopback host without a login unless `PANEL_ALLOW_OPEN` is set (`index.js:1433`); `.env.example` for compose variables; README "Run the panel in Docker".

#### `Dockerfile`

| Line | What | Why |
|---|---|---|
| `:3` | `FROM node:22-alpine` | Small image with Node 22. |
| `:5-9` | `NODE_ENV=production`, `PANEL_HOST=0.0.0.0`, `PANEL_ALLOW_OPEN=true`, `PANEL_PORT=8080`, `PANEL_DATA_DIR=/data` | Inside a container the panel must listen on all interfaces so the published port works; `PANEL_ALLOW_OPEN` silences the "refuse to listen on 0.0.0.0 without login" guard because compose publishes it on `127.0.0.1` only by default (comment `:18`). |
| `:11-15` | `WORKDIR /app`; copy `package.json`, `node_modules`, `server`, `public` with `--chown=node:node` | Vendored dependencies: no `npm install`, no network at build time (comment `:2`). Tests and docs are not copied. |
| `:17-21` | `/data` created and owned by `node`; `VOLUME ["/data"]` | The volume matters only with `PANEL_STATELESS=false`; by default nothing is written to `/data` (comment `:17`). |
| `:22-23` | `USER node`, `EXPOSE 8080` | Not root. |
| `:25-26` | `HEALTHCHECK` every 30 s (5 s timeout, 10 s start period, 3 retries): a one-line `node -e` HTTP GET of `/api/session`, exit 0 if status < 500 | No curl/wget in alpine needed; the same public route the auto-update script uses. |
| `:28` | `CMD ["node","server/index.js"]` | Direct entry; no shell. |

#### `docker-compose.yml`

| Part | What | Why |
|---|---|---|
| `name: server-panel` (`:5`) | Compose project name | Gives the volume the stable name `server-panel_panel-data` used by `backup-data.sh`. |
| `panel` service (`:8-36`) | Builds the Dockerfile; env passthrough with defaults: `PANEL_STATELESS` default **true**, `PANEL_SECRET`, `PANEL_ADMIN_USER/PASSWORD` (both set = require a login), `PANEL_SECURE_COOKIES`, `PANEL_PUBLIC_URL`, `PANEL_SESSION_HOURS`, `PANEL_MAX_UPLOAD_MB`, `PANEL_ENABLE_EXEC` | Settings come from `.env` (`.env.example`). |
| ports (`:23-25`) | `${PUBLISH_ADDR:-127.0.0.1}:${PUBLISH_PORT:-8080}:8080` | Loopback only by default; exposing needs `PUBLISH_ADDR=0.0.0.0` **and** TLS in front (comment). |
| hardening (`:26-33`) | volume `panel-data:/data`, `read_only: true`, `tmpfs: /tmp`, `cap_drop: [ALL]`, `no-new-privileges:true` | A read-only root filesystem and no capabilities limit what a compromised panel can do; `/tmp` is the only writable path besides `/data`. |
| logging (`:34-36`) | `json-file`, 10 MB x 5 | Prevent unbounded container logs. |
| `caddy` service, profile `https` (`:38-56`) | `caddy:2-alpine`, ports 80/443, `depends_on: panel: condition: service_healthy`, `PANEL_DOMAIN` (default `localhost`), mounts `Caddyfile` read-only plus `caddy-data` (certificates) and `caddy-config` | Optional automatic Let's Encrypt HTTPS; starts only after the panel's HEALTHCHECK passes; used with `PANEL_SECURE_COOKIES=true` and `PANEL_PUBLIC_URL=https://<domain>`. Enabled with `--profile https`. |
| volumes (`:58-61`) | `panel-data`, `caddy-data`, `caddy-config` | Named volumes survive `docker compose up --build` upgrades. |

#### `deploy/docker/Caddyfile`
`{$PANEL_DOMAIN}` site block: `encode zstd gzip`, `reverse_proxy panel:8080` (service name on the compose network), headers `Strict-Transport-Security "max-age=31536000"` and `X-Content-Type-Options nosniff`. Caddy obtains and renews the certificate itself. No `includeSubDomains`/`preload` on HSTS (conservative, inferred).

#### `deploy/docker/backup-data.sh`
`set -euo pipefail`; `VOL=server-panel_panel-data`.
- **Backup** (default): runs a throw-away `alpine` container with the volume mounted **read-only** and the current directory mounted at `/out`, `tar czf /out/panel-data-<timestamp>.tar.gz -C /data .`, then `chmod 600` the archive (it holds encrypted keys and the audit log) and says to keep it with `PANEL_SECRET`.
- **Restore** `restore FILE.tar.gz`: mounts the volume writable and the archive's folder read-only at `/in`, deletes the volume contents (`rm -rf /data/* /data/.[!.]*`), extracts the archive, `chown -R 1000:1000 /data` (uid of the `node` user in the image), and tells you to `docker compose restart panel`.
- Why a helper container: works without knowing where Docker stores volumes and without root on the host filesystem. Limits: restore is destructive (wipes the volume first); the file name is interpolated into an `sh -c` string, so a name containing quotes would break it (unquoted `$(basename "$f")`).

```mermaid
flowchart TD
  A["docker compose up -d --build"] --> B["image from Dockerfile, vendored node_modules"]
  B --> C["panel container: node user, read only fs, caps dropped, port on 127.0.0.1"]
  C --> D["HEALTHCHECK GET /api/session"]
  D --> E{"profile https"}
  E -- yes --> F["caddy starts after panel healthy, gets certificate, proxies panel:8080"]
  E -- no --> G["reach via 127.0.0.1 or tunnel"]
  C --> H["optional volume panel-data used when PANEL_STATELESS is false"]
  H --> I["backup-data.sh tars the volume, restore replaces it"]
```

---

### 3.12 `start-panel.sh` - start from a checkout

Four lines: `cd "$(dirname "$0")" || exit 1` (works when launched from anywhere or by double-click), `command -v node` check with a friendly message ("Node.js 20 or newer is required"), then `exec node server/launch.js`. `exec` replaces the shell so signals reach Node. `server/launch.js` starts the panel and opens the browser; on first run it puts the setup token after the `#` of the URL (`#setup=<token>`), a fragment that browsers never send to a server, so the setup form is pre-filled without exposing the token in logs (`launch.js:1-17`). `PANEL_NO_BROWSER` disables opening it. No `set -e`: the two guarded commands exit explicitly. The Windows counterpart is `Start Server Panel.bat` (not covered here).

```mermaid
flowchart TD
  A["./start-panel.sh"] --> B["cd to script folder"]
  B --> C{"node installed"}
  C -- no --> X["print message, exit 1"]
  C -- yes --> D["exec node server/launch.js"]
  D --> E["main starts HTTP server"]
  E --> F["open browser with #setup token on first run"]
```

---

### 3.13 Cross-feature gotchas

- **Two different "apps" worlds.** `deploy.js` apps (`store.data.apps`, release folders, symlinks) vs `laravel.js` adopted apps (`store.data.laravel`, in-place `git pull`). They share the `Runner` and the `/api/jobs/log` viewer only.
- **Anything that reaches a shell** is validated and `shq`-quoted; anything secret travels on stdin. Reviewers should grep new script fragments for unquoted `${...}` interpolation.
- **Markers** (`@@KEY`) are the API between scripts and Node; renaming one means editing both `scripts.js`/`redeploy.js` and `deploy.js`/`laravel.js`.
- **Self-deploy and self-update are different mechanisms.** A panel deploying another panel uses the normal pipeline (3.3); keeping the panel that runs the deploys current uses `auto-update.sh` / `install-al2023.sh` (3.8, 3.9).
- **Not persisted anywhere on the server:** Git tokens/keys (only inside a script's stdin and a private temp dir for the clone), the app's `envEnc`, webhook secrets. What *is* persisted on the server: `shared/.env` (plain, mode 600, readable by the app user), `.panel-app.json` (no secrets), `known_hosts` for key-auth clones.


## Part 4 - Domains, DNS, security and backups

This part covers seven backend modules in `server/lib/`. All of them are created once per tenant in `makeTenant()` (`server/index.js:85-97`) and
are reached from the HTTP route table in `server/index.js` (domains 816-899, DNS and mail 902-960, backups 1103-1164, SSH 1176-1205, security
1208-1232, browser-held secrets 303-317). Almost everything they do on the managed server is done by sending a bash script or a single
command through the `host` object (`host.run`, `host.runPriv`, from `server/lib/host.js`). `runPriv` (`host.js:43`) runs `sudo -n <cmd>` when
`host.useSudo` is set and falls back to running the command directly if sudo itself is missing or refuses.

Conventions used below: "the server" means the managed server (the machine nginx/sshd run on), "the panel" means the Node process.
`httpError(status, message)` comes from `server/lib/auth.js`; its status becomes the HTTP status of the API answer. `shq()` (from
`host.js`) shell-quotes a value. Line numbers were checked against the working tree at the time of writing.

Module map:

| Module | One-line role |
|---|---|
| `domains.js` | Sites (domains) -> generated nginx files, certbot certificates, nginx file editor, adoption of hand-written sites, diagnostics |
| `nginxparse.js` | Read-only nginx config reader used to adopt existing sites |
| `dnsprovider.js` | DNS / mail-forwarding provider interface + the Cloudflare implementation + record/rule validators |
| `dnsmanager.js` | DNS accounts, zones, records, "subdomain -> app", mail rules, domain health check |
| `security.js` | Security check, SSH hardening shortcut, firewalld, fail2ban, dnf-automatic |
| `sshconfig.js` | Safe editing of sshd configuration and `authorized_keys` through one verified transaction with server-side rollback |
| `backups.js` | Backup jobs: a bash script + systemd timer on the server, manifests, S3 upload, retention, restore |

---

### `server/lib/domains.js`

#### Role and collaborators

Role: owns the list of "sites" (a primary domain plus aliases, what answers at `/`, optional extra paths) and turns each site into an nginx
configuration file on the managed server. It renders the file (a pure function, `renderNginx`), writes it, validates it with `nginx -t`, reloads
nginx, and rolls back on failure. It also issues/renews certificates with certbot, edits arbitrary nginx files, adopts hand-written sites,
and runs "why does this site not work" diagnostics. It never edits nginx in place with sed: the whole file is regenerated from the site record.

Collaborators:
- Uses `DeployManager` (`this.deploy.apps`, `deploy.appDir(app)`) and `presets.js` (`P.resolve(app)`, `P.BY_ID`) to know how an app is served (service on a port, static build, PHP).
- Uses `ServerRegistry` (`this.servers.entry(id).host`, `servers.awsMeta`) for the host object.
- Uses `netcheck.js` (`dnsReport`, `httpReport`) for the DNS/HTTP checks and `nginxparse.js` (`summarizeFile`) for adoption.
- Called by `DnsManager.assign()` (`domains.create`, `domains.serverIps`, `domains.sites`), by the route table, and by `deploy.onPortChanged` (`server/index.js:99-104`) which calls `domains.apply(site)` after an app's port changed.

#### Data it owns

`store.data.sites[]` (persisted in `panel.json`):

| Field | Meaning |
|---|---|
| `id`, `serverId`, `created`, `createdBy` | UUID, owning server, ISO time, username |
| `domain`, `aliases[]` | Primary host name (cannot be changed after creation) and up to 10 aliases |
| `upstream` | What answers at `/`: `{type:'app',appId}`, `{type:'url',url}`, `{type:'static',root,spa}`, `{type:'php',root,framework}`, `{type:'redirect',url,permanent}`, `{type:'none'}` (only when there are routes), or `{type:'external',kind,root,target}` (adopted site) |
| `routes[]` | Extra paths on the same domain: `{path, upstream, strip}` (max 12) |
| `forceHttps`, `hsts`, `maxBodyMb`, `customConfig` | Behaviour flags; `customConfig` is extra nginx text injected into the server block (max 8000 chars) |
| `rawConfig` | If non-empty the site is in "manual mode": this text IS the nginx file and nothing is generated |
| `tls` | `null`, or `{certName,email,staging,issuedAt}` (certbot issued), or `{certName,email:null,staging:false,adopted:true,issuedAt:null}` (adopted Let's Encrypt cert), or `{external:true,certFile,adopted:true}` (certificate the panel did not issue) |
| `adopted`, `confFile`, `originalSaved` | Set for adopted sites: the file name inside `conf.d`, and whether the original has been copied to `*.original-before-panel` |

Files on the managed server: `<nginxConfDir>/panel-<domain>.conf` (default `/etc/nginx/conf.d`), `<nginxConfDir>/00-panel-upgrade-map.conf`
(the WebSocket `map`), `<file>.panel-bak` (copy before a manual file save), `<file>.original-before-panel` (first overwrite of an adopted file),
`<acmeRoot>` (default `/var/www/letsencrypt`, webroot for certbot), `<letsencryptDir>/live/<certName>/`, `<nginxLogDir>/<domain>.{access,error}.log`.
Config keys come from `server/config.js` (`PANEL_NGINX_CONF_DIR`, `PANEL_ACME_ROOT`, `PANEL_PHP_SOCKET`, ...).

#### Function / method reference

Module-level constants and helpers:

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `HOST_RE`, `URL_RE`, `ROOT_RE` (`domains.js:11-13`) | Whitelist regexes for host names, upstream/redirect URLs, absolute folders | Values end up inside an nginx file and shell scripts, so only a strict alphabet is accepted (`README` "Security model": inputs validated and quoted) | `HOST_RE` refuses wildcards and single-label names (message says wildcards are not supported). `URL_RE` allows only `http(s)://host[:port][/path]`, so no query strings or credentials |
| `MAP_FILE`, `MAP_CONF` (`:15-21`) | The `map $http_upgrade $connection_upgrade` snippet written to `00-panel-upgrade-map.conf` | `Connection: upgrade` is sent only when the client asked for a WebSocket upgrade; otherwise `close`. The `00-` prefix makes nginx load it before the site files that use `$connection_upgrade` | One shared file for all sites; it is re-written by `apply()` only if its content differs (`:589`) |
| `cleanUpstream(u, {allowNone})` (`:24`) | Validates one upstream and returns a normalised copy. `app`: needs `appId`. `url`: `URL_RE` plus port <= 65535. `static`: `ROOT_RE`, no `..`. `php`: strips trailing `/`, framework must be php/laravel/symfony/codeigniter/wordpress. `redirect`: strips trailing `/`, `permanent` defaults true. `none` accepted only with `allowNone`. Throws 400 with a readable message | Returns a fresh object, so unknown keys sent by the browser are never stored | `none` is rejected for route upstreams (only the root may be "nothing") |
| `ROUTE_PATH_RE`, `MAX_ROUTES` (`:58-59`) | A route path is 1 to 4 segments of `[a-z0-9._~-]` | Keeps the path safe to place in a `location` and in a generated named location | Uppercase is lowercased by `cleanRoutes`; no regex/trailing slash |
| `cleanRoutes(list)` (`:60`) | `null/undefined` -> `[]`; not an array -> 400; > 12 -> 400. Per item: lowercase, strip trailing `/`, validate against `ROUTE_PATH_RE`, reject `.`/`..` segments, reject `/.well-known` and below, reject duplicates, run `cleanUpstream`, `strip: r.strip !== false` | `/.well-known` is reserved because the ACME challenge location owns it (`renderNginx` `acme`). Duplicate paths would produce duplicate `location` blocks and nginx would refuse the file | A route cannot itself be `none` |
| `cleanSite(input, {partial})` (`:76`) | Builds the clean record. Full mode requires `domain` and `upstream`; `partial` (used by `update`) only validates keys present. Handles `domain` (lowercase + `HOST_RE`), `aliases` (array or space/comma string, max 10, deduplicated), `upstream`, `routes`, `forceHttps`, `hsts`, `maxBodyMb` (integer 1-2048), `rawConfig` (max 100 KB, no NUL, CRLF -> LF, exactly one trailing newline, `null`/blank -> `''`), `customConfig` (max 8000, no NUL) | One validator for create and update, so both paths have identical rules. Returning only whitelisted keys means a browser cannot set `tls`, `id` or `serverId` through `update` | `customConfig` and `rawConfig` are deliberately free nginx text: an admin is *meant* to write directives (README: "nginx directives are meant to apply as written"). They are protected only by `nginx -t` and rollback |
| `routeLocation(r, ctx, proxyPass)` (`:122`) | Emits the nginx text for one extra path. Always starts with a comment `# ---- /path ----`. `redirect`: `location ^~ /p/` and `location = /p` returning 301/302 to `url$request_uri`. `proxy`: adds `X-Forwarded-Prefix`; with `strip` the target gets a trailing `/` so nginx replaces the matched prefix by `/`, without `strip` the URL is used unchanged. `static`: `alias <root>/` with `try_files`, SPA fallback to `<p>/index.html`. `php`: `alias` + nested `location ~ \.php$` with `fastcgi_pass`, `SCRIPT_FILENAME $request_filename`, dotfile deny, and a named location `@route_<slug>` that rewrites to `<p>/index.php` | `^~` makes the prefix location win over regex locations such as the root app's `location ~ \.php$` (standard nginx precedence; "inferred" as the reason, the code does not say). `location = /p` redirects the bare path to `/p/` (301, keeps the query string) so relative links in the app work. `alias` + `$request_filename` is used because `$realpath_root` does not work with `alias` (inferred) | Stripping means the app must not be built for a base path; `strip:false` is the escape hatch for apps that are (test: "an app built for its base path keeps the prefix"). No `gzip`/header tuning per route |
| `renderNginx(site, ctx)` (`:160`) | Pure function (no I/O): returns the complete nginx file text for a site. See the structure chart below. Context `ctx` carries everything environment-dependent: `ipv6`, `upstreamUrl`, `app` (static/php serving info), `routes`, `framework`, `tlsActive`, `letsencryptDir`, `acmeRoot`, `logDir`, `http2` (`'directive'` or `'listen'`) | Purity makes it unit-testable without nginx (`test/domains.test.js`, `test/domain-routes.test.js`) and lets `preview()` and `status()` compare the live file with what would be generated (drift detection) | See gotchas for the port-80 block with HTTPS on |

`DomainManager` methods:

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `constructor({store,servers,deploy,config})` (`:267`) | Stores collaborators | | |
| `get sites` / `find(id)` (`:269-275`) | The array in the store; `find` throws 404 "Unknown domain" | Callers in the router additionally check `site.serverId === ctx.srv.id` (`siteOf`, `index.js:816`) so a site of another server cannot be addressed | `find` itself does not check the server |
| `confPath(site)`, `mapPath()`, `certDir(site)` (`:277-279`) | Path of the site file (`site.confFile` for adopted, else `panel-<domain>.conf`), of the map file, of the live cert dir | `panel-` prefix = "managed by the panel" (`isManaged`) | `certDir` is based on `tls.certName`, not `tls.certFile` |
| `publicSite(site, admin)` (`:282`) | Copy of the site with `routes` defaulted, `manual` flag, `appName`, `upstreamLabel`; viewers get `rawConfig` and `customConfig` deleted | Raw nginx text can reveal internal addresses (comment above the function; README: viewers cannot see nginx text) | Viewers still see `upstream` (URLs of upstreams) in the record |
| `upstreamLabel`, `rootLabel` (`:288-298`) | Human text such as `app: shop (Node.js)`, `existing config (php: /var/www/x)`, plus ` + N paths (...)` | UI list text | `P.BY_ID[app.framework || 'node']` throws if a stored framework id is unknown (inferred risk) |
| `list(serverId, admin)` (`:299`) | Sites of one server through `publicSite` | | |
| `upstreamUrl(site)` (`:301`) | `url` -> the URL; `app` -> `http://127.0.0.1:<port>` when the app's run mode is `service`, else `null`; throws 400 if the app was deleted | `null` tells `renderNginx` that nginx serves files itself | Always `127.0.0.1`: apps are expected to listen locally |
| `routeCtx(site, fastcgi)` (`:313`) | Resolves each route to a kind: `proxy` (url or service app), `redirect`, `static`, `php`; app routes use `<appDir>/live` as folder; throws 400 if a route's app was deleted | Gives `routeLocation` plain data, no app lookups inside the renderer | |
| `frameworkOf(site)` (`:330`) | The framework id that shapes nginx: app's own (`node` default), PHP's framework, `static-html`, else `''` | Drives `proxyExtra`, hashed-asset caching and WordPress rules | Not applied to adopted/external sites |
| `appCtx(site, fastcgi)` (`:339`) | For `php` upstreams or `app` upstreams whose mode is not `service`: `{mode, root, spa, fastcgi}`; else `null` | nginx serves static/PHP apps straight from `<appDir>/live` | |
| `inspectFolder(serverId, folder)` (`:352`) | Runs a bash script on the server that tests which marker files exist and prints `key=value` lines; returns `{kind,label,root,mode,spa,note}`. Order: Laravel (`artisan` + `public/index.php`), Symfony (`bin/console`), CodeIgniter (`spark`), WordPress, plain PHP (`public/index.php` then `index.php`), Node (`package.json`; if `dist`/`build`/`out`/`public` has `index.html` it is `static-spa`), `index.html` -> static, else unknown/missing | The web root for PHP frameworks is the `public` folder, so source and `.env` are never exposed (note text says so). The folder is passed through `ROOT_RE` + `..` check, then `shq` | A Node app returns `mode:'proxy'` with advice instead of a root (it needs a port). `package.json` is read with `head -c 20000` to find the framework name only |
| `accessWarnings(site)` / `accessWarningsFor(site, root)` (`:391-423`) | For each folder nginx must read (upstream root, app root, route roots) walks every path component on the server: `missing:`, `enter:` (no `x` for the web user) or `read:`; returns readable warning strings; stops at the first permission problem | A parent folder nginx cannot enter is the classic cause of 403 (comment at `:390`). Uses `sudo -n -u <webUser> test` so the check is made *as nginx* | `config.webUser` default `nginx`; if that user does not exist the script exits silently (no warnings). A SELinux label problem is not detected here (see `diagnose`) |
| `fastcgiFor(host)` (`:428`) | When `phpSocketAuto` (env `PANEL_PHP_SOCKET` not set) reads the first `listen =` line of the PHP-FPM pool file; a path becomes `unix:<path>`, `host:port` is kept, anything else falls back to `config.phpSocket` | Distros differ (socket path or TCP) so the real address is read instead of assumed (commit 777c804) | Only the first `listen` line of one pool file (`config.phpFpmPool`) |
| `diagnose(site)` (`:438`) | Builds a list of checks `{id,title,status ok/warn/bad,detail,fix}`: nginx -t, nginx running, web root exists (`index.php`/`index.html`), folder access, PHP-FPM running / socket exists / web user may use socket / nginx uses the right address, SELinux enforcing, then a real `curl --resolve <domain>:<port>:127.0.0.1` request from the server to itself, plus one request per extra path. On a >= 400 answer appends the last 4 lines of the site's error log. Returns `{checks, ok}` | The request bypasses DNS and public routing so it tests nginx + app only. 404 at `/` is "ok" for `upstream.type === 'none'` (by design) | `curl -k` ignores certificate errors. Status >= 500 or no answer = bad; >= 400 = warn |
| `fixFpmSocketFor(serverId)` (`:500`) | Edits the PHP-FPM pool: backs it up once (`cp -n ... .before-panel`), sets `listen.owner`, `listen.group` to the web user and `listen.mode 0660` (replacing commented or active keys, appending if absent), restarts `php-fpm`. Throws 400 with the script's last 2 lines on failure | Only the socket's owner/group/mode change, not the user PHP runs as (docstring) | Restarts php-fpm (brief interruption). Route `/api/sites/fix-fpm-socket` is server-scoped, not site-scoped |
| `validateOwnership(serverId, v, selfId)` (`:516`) | 409 if a domain or alias of `v` already belongs to another site **on the same server**; 400 if an `app` upstream (root or route) is not an app of this server | Two sites with the same `server_name` on one nginx would conflict; the same name may exist on different servers | Does not check for a clash with names in hand-written, un-adopted nginx files |
| `nginxArgs(extra)` (`:534`) | Prepends `-c <config.nginxConf>` when configured | Test seam / non-standard installs (tests run a private nginx) | |
| `nginxVersion(host)` (`:536`) | Parses `nginx -v` into `[major,minor,patch]` or `null` | Needed to choose the HTTP/2 syntax | `null` is how "nginx not installed" is detected |
| `hasIpv6(host)` (`:543`) | `test -e /proc/net/if_inet6` | Hosts booted with `ipv6.disable=1` make nginx reject `listen [::]:80` (docstring) | |
| `nginxTest(host)` (`:548`) | Runs `nginx -t`; 400 "nginx is not installed" if the command is missing; returns `{ok, output}` (stderr+stdout) | | |
| `reload(host)` (`:554`) | `systemctl reload nginx`, falling back to `restart`; 500 "Configuration is valid but nginx could not be reloaded" | Reload keeps connections; restart is a fallback for cases where nothing is running yet | |
| `readFile(host,p)` / `writeFile(host,p,content)` (`:560-567`) | `sudo cat` (null if it fails) / `sudo tee` with the content on stdin; 500 on failure | Content goes through **stdin**, never through the command line, so no quoting problems and no size limit of an argument list | |
| `apply(site)` (`:570`) | The core write path: see flow 1. Returns `{config, test}` | Writes first, tests the real file in its real place (nginx includes depend on the directory), restores on failure | Does not save the store; callers decide |
| `removeConfig(site)` (`:600`) | `rm -f` the file; if `nginx -t` then passes, reloads (errors ignored) | If the remaining configuration is broken for another reason it is not reloaded | |
| `preview(site)` (`:607`) | The text `apply` would write (the stored `rawConfig` in manual mode); version defaults to 1.28.0 if nginx cannot be queried | Used for the config viewer and drift detection | The http2 comparison is written slightly differently from `apply` (`:611` vs `:575`); same result for nginx 1.x |
| `mainConfPath()`, `isManaged(name)` (`:618-619`) | `config.nginxConf` or `/etc/nginx/nginx.conf`; managed = `panel-*.conf` or the map file | Managed files are read-only in the file editor | |
| `filePath(name)` (`:622`) | `nginx.conf` or a plain `*.conf` directly in `conf.d` (regex, no folders); else 400 | Blocks path traversal; the editor can only touch these files | No sub-directories (`sites-enabled`, `conf.d/x/`) |
| `listFiles(serverId)` (`:629`) | `find <confDir> -maxdepth 1 -type f -name '*.conf' -printf '%f\t%s\t%T@'`; returns `nginx.conf` first, then files with size, mtime, `managed` | | |
| `readConfFile` (`:641`) | 404 if missing, else `{name, managed, content}` | | |
| `saveConfFile(serverId,name,content)` (`:649`) | Max 500 KB, no NUL, refuses managed files (400, "change it from the domain's page"); backs up to `<file>.panel-bak`, writes, `nginx -t`, restores or removes the new file on failure, reloads; if the file belongs to an adopted site (`confFile === name`) also updates that site's `rawConfig`. Returns `{ok, created, test}` | Same transaction shape as `apply`. Updating `rawConfig` keeps the "in sync" check honest | Only the previous version is kept (`.panel-bak` is overwritten each save) |
| `deleteConfFile` (`:669`) | Refuses `nginx.conf` and managed files; removes the file, tests, and restores the content if nginx now fails | A file that other files depend on (e.g. a map) cannot be deleted by accident | An adopted site whose file is deleted this way keeps its store record (inferred) |
| `discover(serverId)` (`:686`) | Reads every unmanaged `*.conf`, runs `summarizeFile`, skips files without `server` blocks, files with only default servers and files without names; returns `{file,size,names,kind,root,target,https,redirectsToHttps,cert,laravelPath,adopted}` | Shows which existing sites could be taken over. `laravelPath` = root minus `/public` for PHP sites | Only reads; nothing changes |
| `adopt(serverId,file,user)` (`:707`) | Validates the file name (409 if already managed), reads it, takes valid host names (first = domain, rest = aliases), checks ownership clash, maps `ssl_certificate` under `<letsencryptDir>/live/<name>/fullchain.pem` to `tls:{certName,adopted:true}` or else `tls:{external:true,certFile}`, creates a site with `upstream.type 'external'` and `rawConfig` = the file text byte for byte | "Nothing is rewritten, the panel just starts managing it" (docstring). `rawConfig = text` is assigned twice on purpose: the second assignment (`:730`) keeps the exact bytes so the "in sync" comparison cannot lie | Not applied or reloaded at adoption. Names failing `HOST_RE` are dropped. The renderer ignores `tls.certFile`, see gotchas |
| `create(serverId,input,user)` (`:738`) | `cleanSite` -> reject `none` without routes -> `validateOwnership` -> builds record (`forceHttps:true`, `maxBodyMb:10`, `tls:null`) -> `apply` -> push + save | "Validates against the real nginx before anything is saved" (`:746`) | If `apply` fails nothing is stored; if it succeeds and `store.save()` then fails, a file would exist unreferenced (inferred, unlikely) |
| `update(id,input)` (`:752`) | Partial update. Rejects (409) a new `upstream` or `routes` on a manual-mode site unless `rawConfig` is part of the same request; rejects domain change (400). Applies to a **copy** (`next = {...site, ...v}`) and only after nginx accepts it does `Object.assign(site, v)` and save | "A hand-written nginx file is never silently replaced" (comment `:755`). Applying a copy means a rejected change leaves the record untouched | Primary domain cannot be renamed: add a new domain instead |
| `remove(id,{removeCert,keepFile})` (`:768`) | Adopted sites are only forgotten (file left) unless `keepFile === false`; otherwise `removeConfig`. Optionally deletes the certificate (`certDelete`, errors ignored). Removes from the store | "An adopted site is only forgotten by default: its nginx file is left exactly as it was" | Route maps `?deleteFile=1` to `keepFile:false` |
| `certInfo(site)` (`:779`) | `openssl x509 ... -enddate -issuer -subject -ext subjectAltName` on `tls.certFile` or `fullchain.pem`; returns `{present, validTo, daysLeft, issuer, names, staging}` or `{present:false,error}` | Reads the real file on the server instead of trusting the stored `issuedAt` | |
| `issue(id,{email,staging})` (`:794`) | See flow 4. 400 for external certs, bad email, or a manual config without an ACME location; runs `certbot certonly --webroot -w <acmeRoot> --cert-name <domain> -d ... --email --agree-tos --no-eff-email --non-interactive --deploy-hook 'systemctl reload nginx'` (+`--staging`, +`--config-dir` for non-default dir), timeout 240 s | Webroot mode needs no nginx downtime; the challenge location is served by every generated file. Deploy hook makes automatic renewals reload nginx | Wildcard certificates are not possible (webroot/HTTP-01 and `HOST_RE`). A failed request changes nothing |
| `renew(id)` (`:818`) | `certbot renew --cert-name <name> --force-renewal --non-interactive`, then reload (error ignored); 400 for external certs | "Renew now" button should always renew; `--force-renewal` skips the "not due yet" check | Counts against Let's Encrypt rate limits when used repeatedly |
| `certDelete(site)` (`:832`) | `certbot delete --cert-name ...`, 400 with the last 800 chars of output | | |
| `removeCert(id)` (`:840`) | Sets `tls=null`, applies (HTTP-only config), then deletes the certificate (error ignored), saves; on apply failure `tls` is restored | Serve HTTP first, delete the certificate second, so nginx never references a missing file | |
| `nginxStatus(serverId)` (`:852`) | In parallel: version, `nginx -t`, `is-active nginx`, `is-active certbot-renew.timer`; returns `{installed,version,configOk,configOutput,active,renewalTimer}` | `certbot-renew.timer` is installed by the Deploy "Prepare server" step (`server/lib/scripts.js:510-515`) | |
| `serverIps(serverId)` (`:864`) | Public IPs of the server: AWS metadata public IP and the host address (IP literal or `resolve4` of the name) | Used by checks and by `DnsManager.assign` to know where a name must point | For a server behind NAT with a private address this list may be empty or wrong; the UI then asks for an IP |
| `status(site)` (`:877`) | `{configPresent, inSync, certificate}`; `inSync` = live file text equals `preview(site)` | Drift detection ("Re-apply to server") | In manual mode `preview` is the stored `rawConfig` |
| `dns(site)` / `http(site)` (`:885-900`) | Call `dnsReport` / `httpReport` (module `netcheck.js`), `http` also runs the same test straight to the server IP (`resolveTo`) | Lets the owner verify a site before DNS points at it (README "Checks") | `config.dnsResolverFactory` / `httpCheckOptions` are test seams |
| `logs(site,kind,lines)` (`:902`) | `tail -n N` of the access or error log; `kind` must be `access`/`error`; N clamped 1-2000 | | Log file names depend on the primary domain |

#### Feature flows

**Flow 1 - create a site (generate, write, test, reload, roll back)**

```mermaid
flowchart TD
  A["POST api sites"] --> B["cleanSite validates input"]
  B --> C{"upstream none and no routes"}
  C -->|"yes"| X1["400 add at least one path"]
  C -->|"no"| D["validateOwnership"]
  D -->|"clash or foreign app"| X2["409 or 400"]
  D --> E["build site record tls null"]
  E --> F["apply site"]
  F --> G["nginx -v gives version"]
  G --> H["choose http2 syntax and read fastcgi address"]
  H --> I["renderNginx or stored rawConfig"]
  I --> J["read previous file prev"]
  J --> K["write map file if different"]
  K --> L["write new file with tee"]
  L --> M{"nginx -t ok"}
  M -->|"no"| N["restore prev or remove file"]
  N --> X3["400 nginx rejected the configuration"]
  M -->|"yes"| O["systemctl reload nginx"]
  O --> P["push site and store save"]
```

1. The route calls `domains.create` (`index.js:846-852`; body max 256 KB). `cleanSite` (`domains.js:76`) returns only whitelisted, normalised fields.
2. `create` (`:738`) refuses a site that answers nothing (`upstream none` and no `routes`), then `validateOwnership` (`:516`).
3. The record gets safe defaults (`forceHttps:true`, `hsts:false`, `maxBodyMb:10`, `tls:null`), `apply` is run **before** the record is pushed (`:746-748`).
4. `apply` (`:570`): `nginxVersion` decides `http2` (`directive` = `http2 on;` for nginx >= 1.25.1, otherwise `listen ... http2`, `:575`); `fastcgiFor` is skipped in manual mode (`:576`); `renderNginx` is called with the context (`:577`).
5. The previous file text is read (`:582`). If the site is adopted, not manual, and the original was not yet saved, `cp -n` makes `<file>.original-before-panel` (`:584-587`); the suffix is not `.conf`, so nginx ignores it.
6. `acmeRoot` is created, the map file is written when its text differs (`:588-589`), then the new file (`:590`).
7. `nginxTest` (`:591`). On failure the old content is written back (or the new file removed when there was none) and a 400 with nginx's output is thrown (`:592-595`): "nothing was changed".
8. `reload` (`:596`). Only then does `create` store the site (`:747-748`). The route then adds `accessWarnings` (`index.js:851`).

Update uses the same path (`update`, `:752`): it validates, builds `next = {...site, ...v}`, calls `apply(next)` and only on success mutates the stored record.

**Flow 1b - what `renderNginx` produces**

```mermaid
flowchart TD
  A["renderNginx site ctx"] --> B["names, v6, tls flag"]
  B --> C["build proxyPass with framework extras"]
  C --> D["routeBlocks from ctx routes"]
  D --> E["rootLocation"]
  E --> E1{"upstream type"}
  E1 -->|"none"| E2["location slash returns 404"]
  E1 -->|"redirect"| E3["location slash returns 301"]
  E1 -->|"php or static app"| E4["appLocations try_files fastcgi"]
  E1 -->|"app url static"| E5["optional hashed assets location plus proxy or root"]
  E2 --> F["proxyLocation is routeBlocks then rootLocation"]
  E3 --> F
  E4 --> F
  E5 --> F
  F --> G{"tls active"}
  G -->|"no"| H["one server block on port 80"]
  G -->|"yes"| I["port 80 block with acme plus redirect or content"]
  I --> J["port 443 block with ssl settings and content"]
```

Walk-through: `renderNginx` (`:160`) builds the proxy snippet with framework extras (`:170-181`: Spring/.NET buffers, forwarded host/port), prepends route locations to the root location (`:242`), then either one HTTP server (`:245-247`) or an HTTP server (ACME location + `return 301 https://$host$request_uri` when `forceHttps !== false`, else the real content, `:250-251`) plus an HTTPS server (`:252-262`) with `ssl_protocols TLSv1.2 TLSv1.3`, session cache, tickets off and optional HSTS `max-age=31536000`.

**Flow 2 - several apps under one domain (multi-path routing)**

```mermaid
flowchart TD
  A["site with upstream and routes list"] --> B["cleanRoutes checks every path"]
  B -->|"bad path or duplicate or well-known"| X["400 error"]
  B --> C["routeCtx resolves each route"]
  C --> D{"route upstream type"}
  D -->|"url"| E1["kind proxy"]
  D -->|"app in service mode"| E2["kind proxy to 127.0.0.1 port"]
  D -->|"app static or php"| E3["kind static or php with appDir live"]
  D -->|"static or php folder"| E4["kind static or php"]
  D -->|"redirect"| E5["kind redirect"]
  E1 --> F["routeLocation per route"]
  E2 --> F
  E3 --> F
  E4 --> F
  E5 --> F
  F --> G["location equals path redirects to path with slash"]
  F --> H["location caret-tilde path slash does the work"]
  G --> I["all route blocks placed before location slash"]
  H --> I
  I --> J["same text goes into 80 and 443 blocks where content is served"]
```

1. The browser sends `routes:[{path:'/laravel', upstream:{type:'app',appId}, strip:true}, ...]`; `cleanRoutes` (`domains.js:60-74`) normalises and validates (max 12, unique, not `/.well-known`).
2. `routeCtx` (`:313-326`) maps each upstream to what nginx needs; a service app becomes `proxy` to `http://127.0.0.1:<port>`; a static/PHP app is served from `<appDir>/live`.
3. `routeLocation` (`:122-157`) emits a `location = /p` redirect to `/p/` and a `location ^~ /p/` block. For `proxy` + `strip` the `proxy_pass` target ends in `/`, which makes nginx remove the `/p` prefix before the app sees the request; `X-Forwarded-Prefix` tells the app what it was mounted under.
4. `renderNginx` puts all route blocks first and the root location last (`:242`). A site may have `upstream.type 'none'`: `/` then answers 404 (`:241`), and `diagnose` treats 404 at `/` as correct (`:488`).
5. `apply`/`update` then use Flow 1. `cleanSite` accepts `routes` only if the key is present (`:91`); `update` refuses routes on manual-mode sites (`:758`).

**Flow 3 - HTTPS with certbot (issue, renew, remove)**

```mermaid
flowchart TD
  A["issue id email staging"] --> B{"external cert or bad email or manual config without acme location"}
  B -->|"yes"| X1["400 explanatory message"]
  B -->|"no"| C["apply site so port 80 serves acme path"]
  C --> D["certbot certonly webroot with deploy hook"]
  D -->|"missing"| X2["400 certbot not installed"]
  D -->|"exit not 0"| X3["400 Certificate request failed with output"]
  D -->|"ok"| E["site.tls set certName email staging issuedAt"]
  E --> F["apply site again TLS config with 443 block"]
  F -->|"fails"| G["site.tls back to null and error thrown"]
  F -->|"ok"| H["store save and return output"]
  R["renew id"] --> R1["certbot renew force-renewal"]
  R1 --> R2["reload nginx"]
  T["removeCert id"] --> T1["tls null and apply HTTP only"]
  T1 --> T2["certbot delete ignoring errors"]
```

1. `issue` (`domains.js:794`) rejects externally managed certificates (`:796`), validates the email with a regexp that forbids whitespace, quotes and backslashes (`:797`), and, for manual-mode sites, requires the text `.well-known/acme-challenge` to be present (`:798-800`).
2. `apply(site)` (`:807`) is executed first so that nginx currently serves `/.well-known/acme-challenge/` from `acmeRoot` on port 80 (generated files always contain the ACME `location`, `:199-202`).
3. certbot runs with a 240 s timeout (`:808`). Output is trimmed to the last 6000 chars; the error shows the last 1800 (`:810-811`). The deploy hook `systemctl reload nginx` is stored by certbot, so the timer-driven automatic renewal also reloads nginx.
4. On success `site.tls` is set and `apply` is run again so `renderNginx` emits the TLS block (`:812-813`); the cert path is `<letsencryptDir>/live/<certName>/fullchain.pem|privkey.pem` (`:164`, `:253-254`). `site.tls` is reset to `null` if that second apply fails (it is not restored to a previous certificate).
5. Automatic renewal is done by the `certbot-renew.timer` installed by Deploy (see `scripts.js:510-515`), twice a day per README; `nginxStatus` reports whether that timer is active (`:856`). Manual renewal is `renew` (`:818`).
6. `removeCert` (`:840`) first re-applies HTTP-only config, then deletes the certificate.

**Flow 4 - nginx config parsing and adoption of existing sites**

```mermaid
flowchart TD
  A["GET nginx discover"] --> B["listFiles in conf.d"]
  B --> C["keep unmanaged files only"]
  C --> D["read each file"]
  D --> E["summarizeFile uses nginxparse"]
  E --> F{"has servers and not only default and has names"}
  F -->|"no"| G["skip file"]
  F -->|"yes"| H["return file names kind root target https cert laravelPath adopted"]
  H --> I["admin picks a file"]
  I --> J["POST sites adopt"]
  J --> K{"file name valid and not managed and not yet adopted"}
  K -->|"no"| X["400 or 409"]
  K -->|"yes"| L["read text and summarizeFile"]
  L --> M["names filtered by HOST_RE and ownership checked"]
  M --> N["tls mapped from ssl_certificate path"]
  N --> O["site record upstream external rawConfig equals file text"]
  O --> P["store save no write to server"]
```

1. `discover` (`domains.js:686-704`) lists files, reads each with `readFile`, parses it with `summarizeFile` (see `nginxparse.js` below) and drops default-server-only or nameless files.
2. `adopt` (`:707-734`) re-validates everything server-side (does not trust the discover result): file-name regex and `isManaged` (`:708`), duplicate adoption (`:709`), host names via `HOST_RE` (`:714`), ownership (`:717`).
3. TLS mapping (`:718-722`): a certificate under `<letsencryptDir>/live/<name>/fullchain.pem` is treated as certbot-managed (`certName`) so renew works; any other path becomes `{external:true,certFile}` and the panel will not renew it (`issue`/`renew` refuse, `:796`, `:821`).
4. The site is stored with `rawConfig` equal to the file bytes (`:730`). From now on `status()` compares the live file with `rawConfig`; no `apply` is done, so nothing on the server changes until the admin edits or re-applies.
5. Later, leaving manual mode is done through `update` with an empty `rawConfig`; the first generated write saves the original (`apply`, `:584-587`).

**Flow 5 - editing nginx files directly (file editor)**

```mermaid
flowchart TD
  A["PUT nginx file name content"] --> B{"size ok and not managed file"}
  B -->|"no"| X1["400"]
  B --> C["read previous text"]
  C --> D["cp -p to name.panel-bak"]
  D --> E["write new text"]
  E --> F{"nginx -t"}
  F -->|"fail"| G["restore previous or remove new file"]
  G --> X2["400 nginx rejected"]
  F -->|"ok"| H["reload nginx"]
  H --> I["owner site rawConfig updated if file belongs to an adopted site"]
```

Steps: `saveConfFile` (`domains.js:649-667`). Deleting (`deleteConfFile`, `:669-681`) removes the file, runs `nginx -t`, and writes the previous text back if the test fails.

**Flow 6 - diagnose a site**

```mermaid
flowchart TD
  A["GET sites diagnose"] --> B["nginx -t check"]
  B --> C["nginx active check"]
  C --> D{"site has a web folder"}
  D -->|"yes"| E["index file exists and folder access check"]
  D -->|"no"| F["skip"]
  E --> G{"PHP site"}
  F --> G
  G -->|"yes"| H["PHP-FPM active socket owner web user access address match SELinux"]
  G -->|"no"| I["skip"]
  H --> J["curl resolve to 127.0.0.1 for the site"]
  I --> J
  J --> K["tail error log if status 400 or more"]
  K --> L["one curl per extra path"]
  L --> M["return checks and ok flag"]
```

Steps: `diagnose` (`domains.js:438-497`). The `fix` field of the socket-permission check points at `fpm-socket`; the UI offers `fixFpmSocketFor` (`:500`).

#### Gotchas and invariants

- `apply()` must stay "write, `nginx -t`, then reload", and must restore the previous file on failure (`:592-595`). Never reload before the test.
- Order inside a file: `routeBlocks` before the root location (`:242`), and `00-panel-upgrade-map.conf` must exist before any file that uses `$connection_upgrade`; `apply` writes it before the site file (`:589-590`).
- Port-80 block when HTTPS is on and `forceHttps` is false: it contains only `server_name`, `access_log`, the ACME location and `proxyLocation`; it does **not** include `client_max_body_size`, gzip or `customConfig` (those live in the `common` fragment, used only for the 443 block, `:194-198` vs `:250-251`).
- Generated files embed a header comment "Managed by Server Panel ... manual changes are overwritten" (`:244`). `status().inSync` is a byte comparison, so any change to the renderer shows every site as "out of sync" until re-applied.
- In manual mode (`rawConfig` set) nothing is generated: upstream, routes, aliases and so on have no effect, which is why `update` refuses them (409) unless `rawConfig` changes in the same call.
- Observation: `renderNginx` always builds certificate paths from `tls.certName` (`:164`). For an adopted site with `tls.external` (no `certName`) switching back to a generated configuration would produce `.../live/undefined/...`; `issue` is blocked for external certs, so this path is only reachable by switching an adopted external-cert site to generated mode. Not covered by tests.
- Observation: if `issue` is used again on a site that already has a certificate and the second `apply` fails, `site.tls` becomes `null` (`:813`), not the old value. It is not saved (`store.save()` is after), but the in-memory record stays `null` until restart.
- `validateOwnership` only compares against panel-known sites, not against names in other nginx files.
- Everything user-controlled that reaches a shell script is validated by a regexp or passed through `shq`; free nginx text is passed by stdin (`tee`), never interpolated into a command.
- Viewers must never receive `rawConfig`/`customConfig` (`publicSite`, `:285`).

---

### `server/lib/nginxparse.js`

#### Role and collaborators

Role: a small, read-only reader for nginx configuration text. It understands comments, quoted strings and nested `{ }` blocks well enough to find
`server` blocks and the few directives that matter for adoption. It never rewrites text (docstring: "adoption keeps the original file text verbatim").
Collaborator: only `domains.js` (`summarizeFile` in `discover` and `adopt`). Exports `parseTree`, `parseNginxSites`, `summarizeFile`, `tokenize`.

#### Data it owns

Nothing is stored. Shapes: token `{t:'word',v}` or `{t:';'|'{'|'}'}`; tree node `{name, args[], children|null}`;
server summary `{names, listen, root, fastcgi, proxy, sslCert, sslKey, https, redirectsToHttps, defaultServer, kind}` with
`kind` in `php | proxy | static | redirect | other`; file summary `{servers, names, kind, root, fastcgi, proxy, sslCert, sslKey, redirectsToHttps, onlyDefault}`.

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `tokenize(text)` (`:8`) | Character scanner: `#` comments run to end of line; `"` or `'` quoted strings become one word (a backslash escapes the next char, quote marks are removed); `;`, `{`, `}` are their own tokens; whitespace separates words. An empty quoted string still yields a word (`quoted` flag) | Hand-written scanner instead of a regex split so that `;` or `#` inside quotes, and comments, do not confuse parsing | `{` and `}` are always tokens, so nginx variables written as `${var}` are split (inside quotes they survive). An unterminated quote swallows the rest of the file |
| `parseTree(text)` (`:34`) | Recursive `block()`: collects words until `;` (directive) or `{` (block, children parsed recursively); returns on `}` | Produces a generic tree: no directive knowledge needed | A stray `}` at top level ends parsing early; `if (...) {` blocks are parsed like any block (arguments are just words) |
| `walk(nodes)` (`:53`) | Generator over the whole tree depth first | Lets directive lookup ignore nesting depth | |
| `IP_RE` (`:57`) | Dotted IPv4 | Server names that are IPs are not domains | IPv6 literals in `server_name` are not filtered by this regexp |
| `parseNginxSites(text)` (`:60`) | For each `server` block anywhere in the text (also inside `http {}`): names from all `server_name` args minus `_`, regex names (`~`), wildcards (`*`), `localhost`, IPs; `listen`, `fastcgi_pass`, `proxy_pass`, `ssl_certificate(_key)`; `root` only from **direct** children of the server (not from `location`); `redirectsToHttps` = a `return 301/302/307/308 https:...`; `defaultServer` = a `listen ... default_server`. Kind precedence: fastcgi -> `php`, proxy -> `proxy`, root -> `static`, https redirect -> `redirect`, else `other` | Matches the way people write sites. Restricting `root` to the server level avoids picking up an `alias`-like location root | Does not follow `include` files; `proxy_pass` to an upstream group name is returned as is |
| `summarizeFile(text)` (`:90`) | Merges all servers of a file: union of names; the "primary" server is the highest-ranked kind (`php` and `proxy` = 4, `static` 3, `redirect` 1, `other` 0; first one wins on ties); root, fastcgi, proxy from it (root falls back to any server's root); the first `ssl_certificate` of any server; `redirectsToHttps` if any server has it; `onlyDefault` if every server is a default server or has no names | The typical file has an HTTP redirect server and an HTTPS content server; ranking picks the content server | Mixed files (several different sites in one file) are summarised as one, which is why `adopt` takes the first name as the primary domain and the rest as aliases |

#### Feature flows

```mermaid
flowchart TD
  A["file text"] --> B["tokenize comments quotes braces semicolons"]
  B --> C["parseTree nested nodes"]
  C --> D["walk finds every server node"]
  D --> E["per server collect names listen root fastcgi proxy ssl return"]
  E --> F["classify kind php proxy static redirect other"]
  F --> G["summarizeFile merges servers and picks primary by rank"]
  G --> H["result used by discover and adopt"]
```

Walk-through: `tokenize` (`:8`) -> `parseTree` (`:34`) -> `walk` (`:53`) -> per-server extraction (`:60-85`) -> `summarizeFile` (`:90`). Consumers: `domains.js:693`, `:713`.

#### Gotchas and invariants

- Read only: never turn the tree back into text. Adoption stores the original text (`domains.js:730`).
- Adding a new directive to extract is safe; changing `rank` or `kind` precedence changes what `discover`/`adopt` report and the label shown to the user.
- The parser is tolerant, not validating: `nginx -t` remains the only authority on validity.

---

### `server/lib/dnsprovider.js`

#### Role and collaborators

Role: the provider layer for DNS and mail forwarding. It defines (in a comment, not in code) the small interface a provider must implement,
contains the only implementation (`CloudflareProvider` + `CloudflareMail`), and the two input validators `cleanRecord` and `cleanRule`.
Collaborator: only `dnsmanager.js` (`PROVIDERS`, `cleanRecord`, `cleanRule`, `EMAIL_RE`); the router (`index.js:938-943`) also calls provider methods directly for the health route.
No outside network library: it uses global `fetch` (injected through `opts.fetch` in tests).

#### Data it owns

Nothing persisted. Normalised shapes returned to the manager:
zone `{id,name,status,accountId,nameServers[]}`; record `{id,type,name,content,ttl,proxied,priority,comment}`;
mail rule `{id,name,enabled,catchAll,address,to,action}`; address `{id,email,verified}`; status `{enabled,status,name}`.

#### The provider interface

The header comment (`dnsprovider.js:5-12`) lists `verify()`, `zones()`, `records()`, `createRecord/updateRecord/deleteRecord` and an optional `mail` object
(`status, enable, rules, saveRule, deleteRule, catchAll, saveCatchAll, addresses, addAddress, deleteAddress`).
In practice `DnsManager` also needs `zoneName(zoneId)` (`dnsmanager.js:67`) and `zones()` entries with `nameServers` (`index.js:940`), which the header does not mention.
`PROVIDERS` (`:205`) is the registry: `{ id, label, create(token, opts) }`. `DnsManager.add` accepts only keys of `PROVIDERS` (`400 Unknown DNS provider`).

```mermaid
flowchart TD
  M["DnsManager"] --> R["PROVIDERS registry id label create"]
  R --> P["provider object"]
  P --> V["verify"]
  P --> Z["zones and zoneName"]
  P --> REC["records create update delete"]
  P --> ML["optional mail object"]
  ML --> ML1["status enable"]
  ML --> ML2["rules saveRule deleteRule"]
  ML --> ML3["catchAll saveCatchAll"]
  ML --> ML4["addresses addAddress deleteAddress"]
  P -.-> CF["CloudflareProvider is the only implementation"]
  CF --> CALL["call method with Bearer token"]
```

To add a provider: implement the object, register it in `PROVIDERS`; the manager checks `p.mail` before using mail features (`dnsmanager.js:151`).
Why an interface, per the header: "so another one (a self-hosted PowerDNS, Postfix aliases ...) can be added without touching the panel". Limit: the UI
(`public/dns.js`) and `GET /api/dns/accounts` (`index.js:902`) hard-code only the Cloudflare entry, and the token regexp in `DnsManager.add` is
Cloudflare-shaped, so a second provider would need small changes there.

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `RECORD_TYPES`, `LABEL_RE`, `EMAIL_RE`, `IPV4_RE` (`:19-22`) | Allowed types A, AAAA, CNAME, TXT, MX, NS, SRV, CAA; host label pattern (allows `*` and `_`); strict email; strict IPv4 | Underscore labels are needed for `_dmarc`, `_domainkey`, SRV | `LABEL_RE` is used for relative names and for CNAME/MX/NS targets |
| `cleanRecord(input, zone)` (`:25`) | Validates a form record per type and returns `{type,name,content,ttl[,priority][,proxied][,comment]}`. Name: lowercase, trailing dot removed, `@`/empty = zone, relative names get `.<zone>` appended; relative part must match `LABEL_RE`; total <= 253. Content required, <= 2048, no CR/LF/NUL. A: IPv4. AAAA: hex/colon only. CNAME/MX/NS: lowercased, trailing dot removed, host-name check. Bare-domain CNAME refused. TTL: empty or 1 = automatic (1), else integer 60-86400. MX priority default 10, 0-65535. `proxied` only for A/AAAA/CNAME. Comment cut to 100 | Everything is made absolute so the same function works for "shop" and "shop.example.com"; sends Cloudflare exactly the shape it expects | TXT/SRV/CAA content is only length/line checked (provider validates the rest). AAAA check is loose (no full IPv6 parser). A name outside the zone is silently placed inside it (`x.other.com` becomes `x.other.com.<zone>`) |
| `cleanRule(input, zone)` (`:59`) | Parses a forwarding rule: `to` list (array or separated by whitespace/comma/semicolon), exactly one destination (400 otherwise), valid email; `address` `*` or empty -> `{catchAll:true,to,enabled,name:'Catch-all'}`; a bare local part gets `@<zone>`; the address must end with `@<zone>`; `enabled` default true; name <= 60 chars | One destination per rule matches the Cloudflare rule shape the panel builds (`CloudflareMail.body`) | Addresses must be in the zone's own domain |
| `CloudflareProvider` constructor (`:74`) | Keeps the token, `fetch` (default global), `base` URL (default `https://api.cloudflare.com/client/v4`, trailing slashes removed), a `accounts` Map zoneId -> accountId, and `this.mail = new CloudflareMail(this)` | `fetch`/`base` are test seams (`config.dnsFetch`, `config.dnsApiBase`), so tests need no network | |
| `call(method, p, body, {raw})` (`:82`) | One authenticated JSON request with `AbortSignal.timeout(20000)`. Network failure -> 502 "Could not reach Cloudflare (code / timed out / network error)". Not ok or `success:false` -> message from `errors[0]` (with code). Status 401 -> **400** "Cloudflare rejected the API token"; 403 -> 403 "token does not have permission ... add the missing permission"; other 5xx -> 502; other 4xx -> 400 `Cloudflare: <msg>`. Returns `result` (or the whole body with `raw`) | The token is only in the header and never in an error text (header comment). Remapping 401 to 400 keeps a bad Cloudflare token from looking like an expired panel login to the browser (inferred; the frontend treats panel 401 specially) | No retries, no rate-limit handling |
| `list(p)` (`:104`) | GET with `per_page=100&page=N`, follows `result_info.total_pages`, max 20 pages | Cloudflare paginates | Hard cap of 2000 items |
| `verify()` (`:115`) | `GET /user/tokens/verify`; 400 "The token is <status>" unless `active`; returns `{ok:true,detail}` | Cheap proof that the token is valid before anything is saved | A user-token verify endpoint: account-owned tokens may need a different endpoint (inferred; not in code) |
| `zones()` (`:121`) | Lists zones, fills the `accounts` Map, returns normalised zones with `nameServers` | The account id is needed later for email addresses, which belong to the account, not the zone | |
| `zoneName(zoneId)` (`:127`) | `GET /zones/<id>` (id URI-encoded), caches the account, returns the zone name | The panel learns the zone name from the provider instead of trusting the client | One extra request per operation (providers are rebuilt per call) |
| `accountOf(zoneId)` (`:133`) | Cached account id, fetching via `zoneName` if unknown | | |
| `static record(r)` (`:138`) | Maps a Cloudflare record to the normalised one (`proxied` coerced to boolean, comment default `''`) | Keeps the UI independent of Cloudflare field details | |
| `records`, `createRecord`, `updateRecord`, `deleteRecord` (`:142-145`) | `GET/POST /zones/<z>/dns_records`, `PUT .../<id>` (full replace), `DELETE .../<id>`; all ids go through `encodeURIComponent` | Prevents path injection through a crafted id | `updateRecord` uses PUT, so every field must be sent (the form does) |
| `CloudflareMail.zp(zoneId)` (`:151`) | `/zones/<id>/email/routing` base path | | |
| `status(zoneId)` (`:153`) | `GET` base; `{enabled,status,name}` | | |
| `enable(zoneId)` (`:158`) | `POST <base>/dns` then status | "Turns Email Routing on and lets Cloudflare add the MX + SPF records" (docstring); this is also the "Repair DNS records" action | Cloudflare adds the records, the panel does not write them |
| `static rule(r)` (`:160`), `rules(zoneId)` (`:165`) | Normalises a rule: first matcher (`all` = catch-all, `literal` = address), first action's first value = destination; id is `r.id` or `r.tag` | Cloudflare returns `tag` on some responses | Only one matcher/action per rule is understood |
| `static body(rule)` (`:166`), `saveRule(zoneId,rule,id)` (`:173`) | Builds the Cloudflare body (matcher `all` or `literal field to`, action `forward [to]`) and PUTs (existing id) or POSTs a rule | | |
| `deleteRule` (`:178`) | `DELETE .../rules/<id>` | | |
| `catchAll(zoneId)` / `saveCatchAll(zoneId,rule)` (`:180-186`) | GET/PUT `.../rules/catch_all`; `rule.drop` sends action `drop` (reject mail), otherwise forwards | The catch-all is a special singleton rule in Cloudflare | |
| `addresses(zoneId)` (`:189`) | Lists destination addresses of the **account** (`/accounts/<acc>/email/routing/addresses`), `{id,email,verified}`; 400 if the account cannot be determined | Destinations belong to the account and each has to be confirmed from an emailed link (docstring) | Needs the "Account - Email Routing Addresses - Edit" token permission (header) |
| `addAddress(zoneId,email)`, `deleteAddress(zoneId,id)` (`:194-202`) | POST / DELETE on that collection | Adding makes Cloudflare send the confirmation email | |
| `PROVIDERS` (`:205`) | Registry (see above) | | |

#### Feature flows

**Flow: one provider request (`call`)**

```mermaid
flowchart TD
  A["call method path body"] --> B["fetch with Bearer token and 20 s timeout"]
  B -->|"network error"| X1["502 Could not reach Cloudflare"]
  B --> C["parse JSON if possible"]
  C --> D{"http ok and success"}
  D -->|"yes"| E["return result or raw body"]
  D -->|"no"| F{"status"}
  F -->|"401"| G["400 token rejected"]
  F -->|"403"| H["403 missing permission with Cloudflare message"]
  F -->|"5xx"| I["502 Cloudflare message"]
  F -->|"other"| J["400 Cloudflare message"]
```

Steps: `call` (`dnsprovider.js:82-102`). Token validation, zone lists and record CRUD (listed in the manager section) are all built on it; paging is `list` (`:104`).

#### Gotchas and invariants

- The token must never be returned or put in an error message (header comment; `test/dns-api.test.js`: "stores the token encrypted and never returns it").
- Ids from the client are always `encodeURIComponent`-ed before going into a URL path.
- Cloudflare-specific values (`ttl` 1 = automatic, `proxied`, `matchers`, `cf2024-1._domainkey` in the manager) are isolated here or in `dnsmanager.health`; a new provider must translate to the normalised shapes above.

---

### `server/lib/dnsmanager.js`

#### Role and collaborators

Role: "Domain control" (file docstring): DNS accounts (a provider API token kept in the vault), DNS records, "subdomain -> app" in one step, mail
forwarding rules and a domain health check. The provider does the work; the manager adds the panel's rules (which zone, which server, rollback).
Collaborators: `dnsprovider.js` (`PROVIDERS`, `cleanRecord`, `cleanRule`, `EMAIL_RE`), `Vault` (`seal`, `reveal`, `decrypt`), `DomainManager` (`sites`, `serverIps`, `create`), Node `dns.promises.Resolver`.
All routes are admin only (`index.js:902-955`).

#### Data it owns

`store.data.dnsAccounts[]` (created empty in the constructor, `:21`): `{id, provider, name, token, created, createdBy}`.
`token` is either `v1.<base64>` (AES-256-GCM sealed by the vault) or a browser-held reference `bv:<uuid>` (see the section on browser-held secrets below).
`publicAccount` (`:25`) returns only `{id, provider, label, name, created}`: the token never leaves the manager.

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `defaultResolver()`, `settle(p)` (`:15-16`) | `new dns.promises.Resolver({timeout:4000,tries:2})`; `settle` turns a promise into `{ok,value}` or `{ok:false,error}` | `settle` lets `health` and `mailState` run many lookups in parallel and still report per-item errors | |
| `constructor({store,vault,domains,config})` (`:19`) | Stores deps, ensures `store.data.dnsAccounts` is an array | Existing `panel.json` files without the key keep working | |
| `accounts`, `publicAccount`, `list()` (`:24-26`) | Array accessor; the safe projection; list of safe accounts | See "Data" | |
| `provider(accountId)` (`:28`) | 404 "Unknown DNS account"; builds a provider with `vault.decrypt(a.token)` and the `dnsFetch`/`dnsApiBase` seams | A provider is created per call, so the plain token exists only for the duration of one operation and is never kept on the manager | Decrypting a locked `bv:` reference throws 409 `vault-locked` (see below) |
| `add({provider,name,token}, user)` (`:34`) | Unknown provider -> 400. `tok = vault.reveal(rawToken)` (works for plain tokens and unlocked refs), must match `/^[A-Za-z0-9_-]{20,200}$/` (else 400 with instructions to create a token in Cloudflare). Creates the provider, `verify()`s, loads `zones()`, and only then stores `{id,provider,name (<=60, default label),token: vault.seal(rawToken),created,createdBy}`. Returns `{account, zones: count}` | Nothing is saved for a wrong token ("a wrong token is refused and nothing is saved", test). `seal` keeps a `bv:` reference as is and encrypts anything else | The regexp is Cloudflare-shaped. `seal(rawToken)` on a ref calls `reveal` first, so a locked vault is refused (409) at this point |
| `remove(id)` (`:49`) | Removes the account from the store; returns it (for the audit note) | Only forgets the token; nothing at the provider is touched (UI confirm text says so) | Does not delete the browser-held secret from the browser vault (the browser prunes later via `/api/secrets/referenced`) |
| `zones()` (`:58`) | For every account `{account, zones}` or `{account, zones:[], error}` | "One broken account does not hide the others" (docstring) | Serial per account is avoided: `Promise.all` |
| `zone(accountId, zoneId)` (`:65`) | Builds the provider and asks it for the zone's name; returns `{p, name}` | A client-supplied zone id that does not belong to the account fails at the provider (Cloudflare error) instead of acting on another zone | One extra provider request per operation |
| `records`, `saveRecord`, `deleteRecord` (`:73-85`) | List `{zone, records}`; `saveRecord` runs `cleanRecord(input, zoneName)` then `updateRecord` (with `id`) or `createRecord`; delete | Server-side validation before anything reaches the provider | |
| `assign({serverId,accountId,zoneId,sub,upstream,ip,proxied,replace}, user)` (`:93`) | "Subdomain -> app": see flow. Checks label (`SUB_RE`), builds `fqdn` (empty `sub` = the zone apex), 409 if a site for `fqdn` already exists on this server, picks the target IP (`ip` or `domains.serverIps`), requires IPv4, looks at existing A/AAAA/CNAME records for that name: an identical A record is kept; any other existing record needs `replace` (else 409 with `reason:'record_exists'`) and is deleted; creates the A record, then `domains.create`; if that fails the A record created by this call is deleted again | One step for the user, "nothing half-done" (docstring) | Rollback removes only the record **created** by this call: records deleted because of `replace` are not recreated. The check `label !== '@'` is unreachable for `@` because `SUB_RE` already rejects it; the apex is requested with an empty `sub`. No certificate is issued here: the user does that from the domain page after DNS spread |
| `subdomains(serverId, accountId, zoneId)` (`:126`) | Combines DNS records (A/AAAA/CNAME) with this server's sites: items for records that point at this server (A with an IP in `serverIps`) or that have a site; plus sites inside the zone that have no record yet (`missing:true`); also `taken` (all A/AAAA/CNAME names) for a live conflict check | Shows what belongs to this server and which sites still lack DNS (UI offers "Create DNS record") | Only A records are compared against the server IP; CNAME targets are not followed |
| `mailState(accountId, zoneId)` (`:149`) | 400 if the provider has no `mail`. Returns `{status, rules, catchAll, addresses}`. If routing is disabled: empty. Otherwise rules (catch-all rule filtered out of the list), catch-all, addresses are read in parallel; each rule gets `destinationConfirmed` (true/false) when addresses could be read | A failing address lookup (missing permission) should not break the whole tab: `addressesError` is returned instead | |
| `enableMail` (`:159`) | `p.mail.enable(zoneId)` | Cloudflare writes MX/SPF/DKIM | |
| `saveRule(accountId, zoneId, input, id)` (`:163`) | `cleanRule`, then reads destination addresses: not known -> `addAddress` and return `{needsVerification:true,address,sent:true}`; known but unverified -> `{needsVerification:true,sent:false}`; verified -> catch-all rules go through `saveCatchAll`, others through `saveRule(rule,id)` | "The destination has to be confirmed from a link Cloudflare emails; ask for it instead of failing on the rule" (comment) | The rule is not created until the destination is confirmed; the user saves again |
| `dropCatchAll(accountId, zoneId, enabled)` (`:174`) | Catch-all with action `drop` (reject all other addresses) | | |
| `deleteRule`, `resendAddress` (`:178-185`) | Delete a rule; `resendAddress` validates the email, deletes the existing destination entry and adds it again | Cloudflare has no "resend" call; re-adding triggers a fresh confirmation mail (inferred) | Deleting the destination also removes confirmation state |
| `health(domain, {serverIps, zoneNameServers, mailEnabled})` (`:190`) | Resolves NS, A, AAAA, MX, TXT, `_dmarc` TXT, CAA and `cf2024-1._domainkey` TXT in parallel with the system resolver (or `config.dnsResolverFactory(null)` in tests), then builds `checks[]` with `{id,label,status ok/warn/bad/info,detail,fix?}`: **ns** (none = bad; mismatch with zone name servers = bad), **a** (missing = warn/info with a fix A record; not this server = warn, "fine behind Cloudflare's proxy"), **aaaa** (warn if present), **mx** (missing with mail on = bad; not Cloudflare = warn), **spf** (several = bad; missing; no Cloudflare include with mail on = warn; fix `v=spf1 include:_spf.mx.cloudflare.net ~all`), **dmarc** (missing = info with fix `v=DMARC1; p=none`), **dkim** (only with mail on), **caa** (only if CAA exists: blocks Let's Encrypt = bad). `worst` = highest severity | The `fix` objects match the record form so the UI offers one-click "Add record" (`public/dns.js:265`) | `cf2024-1` DKIM selector and `mx.cloudflare.net` are hard-coded, so the mail checks are Cloudflare Email Routing specific. Uses the panel host's resolver, so results can differ from what other networks see |
| `SUB_RE` (`:11`) | Dot-separated DNS labels | | Exported for tests |

#### Feature flows

**Flow 1 - connect an account (token validation)**

```mermaid
flowchart TD
  A["POST api dns accounts provider name token"] --> B{"provider known"}
  B -->|"no"| X1["400 Unknown DNS provider"]
  B -->|"yes"| C["vault reveal token plain or bv reference"]
  C -->|"ref locked"| X2["409 vault-locked"]
  C --> D{"matches 20 to 200 token characters"}
  D -->|"no"| X3["400 does not look like an API token"]
  D -->|"yes"| E["provider create and verify"]
  E -->|"fail"| X4["400 or 403 from Cloudflare"]
  E --> F["zones list for count"]
  F --> G["vault seal token keeps ref or encrypts"]
  G --> H["push account and store save"]
  H --> I["return public account and zone count"]
```

1. `add` (`dnsmanager.js:34`). The raw value from the browser is either the token or a `bv:` reference (the browser wrapped it earlier; see the browser-secrets section).
2. `reveal` (`:38`) gives the plain value for validation only. The regexp (`:39`) prevents obviously wrong pastes.
3. `p.verify()` (`dnsprovider.js:115`) and `p.zones()` run before saving (`:41-42`).
4. Storage uses `seal(rawToken)` (`:43`), never the plain value. The route writes an audit note with label and name only (`index.js:905`).

**Flow 2 - zones and records CRUD**

```mermaid
flowchart TD
  A["GET dns zones"] --> B["for each account decrypt token and call zones"]
  B --> C["return accounts with zones or error text"]
  D["records request account zone"] --> E["provider then zoneName"]
  E --> F{"operation"}
  F -->|"list"| G["provider records"]
  F -->|"create or update"| H["cleanRecord with zone name"]
  H --> I["createRecord or updateRecord"]
  F -->|"delete"| J["deleteRecord"]
```

Steps: `zones()` (`:58`), `zone()` (`:65`), `records/saveRecord/deleteRecord` (`:73-85`). Routes: `index.js:909-925` (the record is audited as `TYPE name`).

**Flow 3 - subdomain to app in one step**

```mermaid
flowchart TD
  A["POST api dns subdomain"] --> B["zone name from provider"]
  B --> C["validate sub and build fqdn"]
  C --> D{"site already on this server"}
  D -->|"yes"| X1["409 already set up"]
  D -->|"no"| E["target ip from request or serverIps"]
  E -->|"none or not IPv4"| X2["400"]
  E --> F["read existing A AAAA CNAME for fqdn"]
  F --> G{"identical A record"}
  G -->|"yes"| K["keep it"]
  G -->|"no"| H{"other records and not replace"}
  H -->|"yes"| X3["409 record_exists"]
  H -->|"no"| I["delete old records then create A record"]
  K --> L["domains create site"]
  I --> L
  L -->|"fails"| M["delete the A record this call created"]
  M --> X4["rethrow error"]
  L -->|"ok"| N["return fqdn record site"]
```

Steps: `assign` (`:93-123`). `domains.create` is Flow 1 of the domains module (generate, test, reload); the DNS record is created **before** the site so the DNS change can start spreading, and removed again if nginx rejects the site (`:116-121`).

**Flow 4 - mail forwarding rule with destination confirmation**

```mermaid
flowchart TD
  A["PUT or POST api mail rules"] --> B["cleanRule validates address and one destination"]
  B --> C["read account destination addresses"]
  C --> D{"destination known"}
  D -->|"no"| E["addAddress and return needsVerification sent true"]
  D -->|"yes unverified"| F["return needsVerification sent false"]
  D -->|"yes verified"| G{"catch-all rule"}
  G -->|"yes"| H["saveCatchAll"]
  G -->|"no"| I["saveRule create or update"]
```

Steps: `saveRule` (`dnsmanager.js:163-173`). Status/rules/addresses are read by `mailState` (`:149`); enabling is `enableMail` (`:159`) which also serves as "Repair DNS records".

**Flow 5 - health check**

```mermaid
flowchart TD
  A["GET api dns health domain account zone"] --> B["route validates domain text"]
  B --> C["optional zone name servers and mail enabled from provider"]
  C --> D["health runs 8 DNS lookups in parallel"]
  D --> E["build checks ns a aaaa mx spf dmarc dkim caa"]
  E --> F["attach fix record when the problem has one"]
  F --> G["worst severity and checks returned"]
```

Steps: route `index.js:933-944`, `health` `dnsmanager.js:190-238`. The fix objects are posted back to `POST /api/dns/records`.

#### Gotchas and invariants

- Never keep a decrypted token in a field of the manager; `provider()` builds a fresh provider per call.
- `publicAccount` is the only projection sent to the browser. Do not add `token` to it.
- `assign` must create the DNS record before the site and undo only what it created. If this order changes, a failed nginx apply could leave a DNS record pointing at a site that does not exist.
- A locked browser-held token surfaces as HTTP 409 with `reason:'vault-locked'` from `Vault.reveal` (`vault.js` `reveal`), on any operation that builds a provider (zones, records, mail, subdomains, health).
- The audit log records labels and names, never tokens (`index.js:905`, test "changes are in the audit log without secrets").
- Mail features exist only if the provider exposes `mail`; check `p.mail` before using it.

---

### `server/lib/security.js`

#### Role and collaborators

Role: "Server security tools, all behind buttons" (docstring): a security check, SSH hardening, firewalld, fail2ban and automatic security updates.
Everything runs as bash scripts sent to the managed server (`host.run('bash',['-s'],{stdin})`), assuming an RPM-based distribution (`dnf`, `firewall-cmd`, `rpm`, `dnf-automatic`; Amazon Linux 2023 is the reference per README).
Collaborators: `ServerRegistry` (host), `SshConfigManager` (`this.ssh.applySettings`, which owns the SSH transaction), `config` keys (`sshdDropinDir`, `dnfAutomaticConf`, `fail2banJailDir`). Constructor also receives `domains` but does not use it.
Routes: `index.js:1208-1232`, admin only.

#### Data it owns

No store data. On the server it writes: the SSH drop-in `00-panel-hardening.conf` (through `SshConfigManager`), `<fail2banJailDir>/panel.local`, edits `<dnfAutomaticConf>`, and uses firewalld's permanent configuration.

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `DROPIN_NAME`, `IP_RE`, `PRIV` (`:14-17`) | Drop-in file name (same value as `DROPIN` in `sshconfig.js`, duplicated); a loose IPv4/IPv6 pattern; the `priv()` shell function (`sudo -n` unless root or `USE_SUDO=0`) | `priv` is defined inside each script because every script runs in a fresh `bash -s` | `IP_RE` for IPv6 is only "hex and colons, 2-39 chars"; the value is also `shq`-quoted before use |
| `statusScript(cfg)` (`:19`) | One read-only bash script that prints `key=value` lines: SSH effective settings from `sshd -T` (port, permitrootlogin, passwordauthentication, pubkeyauthentication, kbdinteractiveauthentication, maxauthtries, x11forwarding), whether the panel drop-in exists, count of keys in `~/.ssh/authorized_keys`; firewall installed/running/services/ports; fail2ban installed/active/jail present/banned IPs/total; dnf-automatic installed/timer/type/apply; accounts with UID 0 other than root and with empty password (`/etc/shadow`); failed SSH logins in the last 24 hours with the top 5 source IPs; current user; `SSH_CLIENT` address | A single round trip collects every fact; key=value output is trivial to parse and cannot be confused by spacing | The 24 h filter is applied to journald only (`--since '24 hours ago'`); `/var/log/secure` is read as its last 5000 lines without a time filter, so the "last 24 hours" number can include older entries on hosts that log to that file |
| `list(s)` (`:56`) | Comma-separated string -> trimmed non-empty array | | |
| `SecurityManager` constructor, `hostOf(id)`, `cfg()` (`:59-61`) | Wiring; host object; the config subset passed to scripts | | |
| `facts(serverId)` (`:63`) | Runs `statusScript` with `USE_SUDO` prepended (60 s timeout) and parses lines at the first `=` into an object | Shared by `status`, `setSsh` and `firewall` | Values are trimmed strings; missing = `undefined` |
| `status(serverId)` (`:71`) | Builds `{ssh, firewall, fail2ban, autoUpdates, accounts, attacks, checks[], me, client}`. Checks (id: rule): `ssh` warn if sshd settings unreadable; `ssh-root` bad if `PermitRootLogin yes`, ok for `no` and for key-only values; `ssh-password` warn unless `no`; `firewall` warn unless running; `fail2ban` warn unless active with the sshd jail; `auto-updates` warn unless the timer is enabled; `accounts-root` / `accounts-empty` bad if found; `attacks` warn above 500 attempts. Each check has a `fix` id the UI maps to a button | Findings and one-click fixes in one answer (README "checkup with one-click fixes") | `port` falls back to `host.port` or 22. The firewall check text reminds that an AWS Security Group may filter traffic anyway |
| `setSsh(serverId,{permitRootLogin,passwordAuth})` (`:102`) | Values must be `keep`/`no`/`default` (400 otherwise). Reads facts; 400 if sshd settings unreadable. For SSH-kind hosts refuses `permitRootLogin:'no'` when the panel connects as root and `passwordAuth:'no'` when the SSH user has no key in `authorized_keys`. Converts to `{set, unset}` and calls `ssh.applySettings`. Returns `{ok, permitRootLogin, passwordAuth}` (from the managed drop-in, `default` if absent) | These two buttons are the common 90 % case; they reuse the generic transaction (below) so they inherit validation, verification and server-side rollback (commit 6dfd6be "all behind one verified transaction") | These guards run **before** the transaction; the transaction has its own, stricter guards too |
| `fwScript(host, body)` (`:120`) | `set -u`, the `priv` function, `USE_SUDO=<0|1>`, then the body | Shared wrapper for firewall, fail2ban and updates | No `set -e`: a failing command inside the body does not abort the script, and the script's exit code is that of its last line (`echo ok`). See gotchas |
| `firewall(serverId, action, {port,proto,service,rule})` (`:122`) | `keep` = {sshd port from facts, `host.port`}. `install`/`enable`: installs firewalld if missing (`dnf -y install firewalld`), enables and starts it, adds permanent rules for each `keep` port, http and https, reloads (timeout 900 s). `disable`: stop + disable. `open`/`close`: by `service` (whitelist http, https, ssh, mysql, postgresql, smtp, ftp; closing `ssh` refused) or by `port` (1-65535) + `proto` tcp/udp (closing a `keep` port refused), runs `firewall-cmd --permanent --add/remove-...` and `--reload`. Unknown action -> 400. Non-zero exit of the script -> 400 with its last 2 lines | "SSH and the panel's own connection can never be closed from here" (docstring). Using `--permanent` plus `--reload` makes rules survive reboot and apply at once | The service/port values are validated against a whitelist or integer range before being put in the script. `rule` parameter is accepted but unused. Documentation of the order: see gotchas |
| `fail2ban(serverId, action, {ip,maxRetry,banMinutes})` (`:166`) | `enable`: attempts 2-20 and block time 1-100000 min (400 otherwise); installs fail2ban if missing with an explicit message when the repository lacks it; writes `<fail2banJailDir>/panel.local` containing `[DEFAULT] ignoreip = 127.0.0.1/8 ::1 <client address>` and `[sshd] enabled = true, backend = systemd, maxretry, findtime = 10m, bantime`; enables and restarts the service; checks the jail. `disable`: removes `panel.local`, restarts. `unban`: `IP_RE` then `fail2ban-client set sshd unbanip <ip>` | `ignoreip` includes `$SSH_CLIENT` (the address the panel connects from) so the panel can never ban itself (README). `.local` files in `jail.d` override package defaults without touching packaged files. `backend = systemd` because journald is the log source on these hosts (inferred) | If the panel is behind NAT, the whitelisted address is the NAT address. Only the `sshd` jail is managed |
| `autoUpdates(serverId, action, {type})` (`:202`) | `type` is `security` or `default` (400 otherwise). `enable`: installs `dnf-automatic` if absent, fails with a message if its config file does not exist, `sed`s `upgrade_type = <type>` and `apply_updates = yes`, enables and starts `dnf-automatic.timer`. `disable`: stops and disables the timer. Unknown action -> 400 | "security updates only" by default (README). Edits the two keys in place instead of replacing the whole file | RPM/dnf only; `sed` only changes keys that already exist uncommented in the file |

#### Feature flows

**Flow 1 - security status check**

```mermaid
flowchart TD
  A["GET api security"] --> B["facts runs statusScript on the server"]
  B --> C["parse key value lines"]
  C --> D["build ssh firewall fail2ban autoUpdates accounts attacks objects"]
  D --> E["evaluate rules into checks with status and fix id"]
  E --> F["return objects checks me client"]
```

Steps: `facts` (`:63`) -> `status` (`:71-98`); the script is `statusScript` (`:19-54`).

**Flow 2 - SSH hardening shortcut**

```mermaid
flowchart TD
  A["POST api security ssh"] --> B{"values keep no or default"}
  B -->|"no"| X1["400 Invalid SSH setting"]
  B --> C["facts read sshd -T"]
  C -->|"unreadable"| X2["400 needs passwordless sudo"]
  C --> D{"panel connects over SSH"}
  D -->|"root and disabling root login"| X3["400 refuse"]
  D -->|"disabling passwords and no key"| X4["400 refuse"]
  D --> E["map to set and unset"]
  E --> F["SshConfigManager applySettings"]
  F --> G["transaction with verify and rollback"]
  G --> H["return managed values"]
```

Steps: `setSsh` (`security.js:102-116`) then `applySettings` and `transaction` (`sshconfig.js:138`, `:80`), which hold the real safety logic.

**Flow 3 - firewall actions**

```mermaid
flowchart TD
  A["POST api security firewall action"] --> B["facts gives ssh port"]
  B --> C["keep set equals ssh port and panel connection port"]
  C --> D{"action"}
  D -->|"install or enable"| E["install firewalld if missing then enable and start"]
  E --> E2["permanent add keep ports and http https then reload"]
  D -->|"disable"| F["stop and disable firewalld"]
  D -->|"open or close"| G{"service or port"}
  G -->|"service not whitelisted"| X1["400 Unknown service"]
  G -->|"close ssh service"| X2["400 cannot close SSH"]
  G -->|"port invalid or protocol invalid"| X3["400"]
  G -->|"close a keep port"| X4["400 cannot close"]
  G --> H["firewall-cmd permanent add or remove then reload"]
```

Steps: `firewall` (`security.js:122-162`).

**Flow 4 - fail2ban and automatic updates**

```mermaid
flowchart TD
  A["POST fail2ban action"] --> B{"action"}
  B -->|"enable"| C["validate attempts and minutes"]
  C --> D["install package if missing else explicit message"]
  D --> E["write jail.d panel.local with ignoreip of panel address"]
  E --> F["enable and restart fail2ban then check sshd jail"]
  B -->|"disable"| G["remove panel.local and restart"]
  B -->|"unban"| H["IP_RE check then fail2ban-client unbanip"]
  U["POST auto-updates"] --> U1{"enable or disable"}
  U1 -->|"enable"| U2["install dnf-automatic then sed config then enable timer"]
  U1 -->|"disable"| U3["stop and disable timer"]
```

Steps: `fail2ban` (`:166-198`), `autoUpdates` (`:202-218`).

#### Gotchas and invariants

- SSH and the panel's own port must never be closeable: keep the `keep` set logic and the `service === 'ssh'` refusal (`:127-128`, `:149`, `:155`).
- The firewall `install`/`enable` script starts firewalld first and adds the permanent SSH/panel ports afterwards, followed by a `--reload` (`:134-140`); the in-code comment says the ports are opened "BEFORE the firewall starts". On distributions whose default zone already allows `ssh` (port 22) this is harmless; for a non-22 SSH port there is a short window between start and reload. Observation, not covered by tests.
- Because `fwScript` has no `set -e` and ends in `echo ok`, a failing `firewall-cmd` or `fail2ban-client status sshd` does not make the call fail; only explicit `exit 1` paths (missing package, missing dnf-automatic config) and bash-level errors are reported. The 400 message branch (`!r.ok`) therefore rarely fires for firewall commands.
- Every value interpolated into a script is validated (integers, whitelists) or `shq`-quoted (`ip`, file paths).
- The SSH drop-in name is duplicated in `security.js` and `sshconfig.js`; keep them equal.
- All of this is admin only and every call is audited by the route (`note(ctx, 'security_*', ...)`).

---

### `server/lib/sshconfig.js`

#### Role and collaborators

Role: edit the SSH server safely. One transaction (`transaction`) is the single place that changes SSH files: back up, write, validate with `sshd -t`,
verify with `sshd -T`, reload, prove the panel can still open a **new** connection, and only then cancel a server-side undo timer. The module offers
a settings form (one managed drop-in), raw file editing and `authorized_keys` management on top of it. The port is never changed (docstring).
Collaborators: `ServerRegistry` (host: `run`, `runPriv`, `disconnect`, `connect`, `kind`, `username`, `port`), `keys.js` (`fingerprintOf`), `SecurityManager` (calls `applySettings`). Routes `index.js:1176-1205`.

#### Data it owns

No store data. Files on the server: `<sshdDropinDir>/00-panel-hardening.conf` (`DROPIN`, mode 600), `<sshdMainFile>` (main file, mode 644), backups `<dir>/.<name>.panel-bak` (hidden, no `.conf` suffix),
the confirmation flag `<dir>/.panel-ssh-confirm`, `~/.ssh/authorized_keys` of the SSH user with `.panel-new` and `.panel-bak` companions. `config.sshRollbackSeconds` (default 90, env `PANEL_SSH_ROLLBACK_SECONDS`) is the undo delay.

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `SETTINGS` (`:24`) | The whitelist and description of editable sshd keys: PermitRootLogin, PasswordAuthentication, PubkeyAuthentication, KbdInteractiveAuthentication, PermitEmptyPasswords, AllowUsers, AllowGroups, DenyUsers, MaxAuthTries, MaxSessions, LoginGraceTime, MaxStartups, ClientAliveInterval, ClientAliveCountMax, TCPKeepAlive, X11Forwarding, AllowTcpForwarding, AllowAgentForwarding, StrictModes, UseDNS, LogLevel, PrintMotd, Banner. Each has `type` (enum/list/int/pattern), `group`, `help`, ranges | "This list is also the whitelist for the generated file" (comment): nothing outside it can be written through the form | `Port` is intentionally absent. `Match` blocks and other keys need the raw file editor |
| `BY_KEY`, `NAME_RE` (`:49-50`) | Lookup by key; user/group name pattern `[A-Za-z0-9._@+-]{1,64}` | | |
| `cleanValue(spec, raw)` (`:52`) | Trims; refuses CR/LF/NUL; enum must be one of `values`; int must be digits within `min..max`; pattern must match `re`; list: split on spaces/commas, 1-50 names, each `NAME_RE` (a leading `!` allowed); returns the normalised string. 400 with the key name | Stops newline injection into the config file | `Banner` pattern: `none` or an absolute path; `MaxStartups` `n` or `n:n:n` |
| `constructor`, `hostOf`, `dir()`, `mainFile()` (`:63-66`) | Wiring and config accessors (`sshdDropinDir`, `sshdMainFile`) | | |
| `facts(host)` (`:68`) | Runs `sshd -T` (via `priv`) and parses lines `key value` into an object with lower-case keys, **first occurrence wins** | `sshd -T` prints the effective configuration after all includes; that is what must be verified, not the file text | Empty object means sshd missing or no sudo |
| `transaction(serverId, {file, content, expect})` (`:80`) | See flow 1. `content === null` deletes the file. Returns `{ok:true}` or throws 400 `SSH settings were NOT changed: ...` / 502 | The only function allowed to modify SSH files | A SSH-kind host reconnects in the middle (the in-flight session is replaced) |
| `overview(serverId)` (`:126`) | Returns `{settings (without regex), effective, managed (from the drop-in), port, user, readable, files, sshHost}` | One call fills the whole settings page; `re` is stripped because RegExp is not JSON | `user` falls back to the OS user for the local host (commit 333ed75) |
| `applySettings(serverId, {set, unset})` (`:138`) | Reads the current drop-in, applies `set` (validated by `cleanValue`, unknown key -> 400) and `unset`, builds the file text (header comment + `Key value` lines; `null` = delete file when empty), computes `expect` for every key except AllowUsers/AllowGroups/DenyUsers/Banner, and runs the transaction on `<dir>/00-panel-hardening.conf`. Returns `{ok, managed}` | One managed file is easy to reason about and easy to undo ("Delete this file to go back to the server defaults", header comment). The `00-` prefix makes it win over later drop-ins because sshd uses the first value it reads | List-type keys and Banner are not compared after the change because `sshd -T` reformats them (inferred) |
| `listFiles(serverId)` (`:153`) | `sshd_config` (main) plus `sshd_config.d/*.conf` with a `managed` flag for the drop-in | | |
| `resolve(name)` (`:160`) | `sshd_config` or `sshd_config.d/<name>.conf` (regexp), else 400 | Same traversal protection as the nginx editor | Other include locations are not editable |
| `readFile(serverId,name)` (`:167`) | `sudo cat`; 404 if missing | | |
| `writeFile(serverId,name,content)` (`:174`) | Max 100 KB, no NUL; normalises line endings; runs the transaction without `expect` | Raw edits get the same validation and undo timer | Without `expect`, a raw edit is only checked by the generic guards (port, key login, AllowUsers, DenyUsers, root) |
| `deleteFile(serverId,name)` (`:182`) | Refuses `sshd_config`; transaction with `content:null` | | |
| `keysPath(host)` (`:190`) | `printf %s "$HOME"` on the server; must be an absolute safe path, else 400 | The panel edits the authorised keys of the user it connects as | |
| `parseKeys(text, panelFp)` (`:197`) | Per line (comments and blanks skipped): regexp for optional options + key type (ed25519, rsa, ecdsa nistp256/384/521, sk-ed25519, sk-ecdsa) + base64 + comment; computes the SHA-256 fingerprint with `fingerprintOf`; marks the key whose fingerprint equals the panel's (`panel:true`). Lines that do not match are `valid:false` with a hash-based id | The fingerprint is the key's identity in the UI and in the delete API | Options such as `command=` are parsed (`options`) |
| `panelFingerprint(serverId)` (`:209`) | `keyFingerprint` from the server registry record | Used to protect the key the panel logs in with | Null for password-only servers |
| `keys(serverId)` (`:211`) | `{path, user, keys[]}` without raw lines | | |
| `writeKeys(host,p,lines)` (`:219`) | `mkdir -p` + `chmod 700` the `.ssh` folder, writes to `authorized_keys.panel-new` (mode 600), copies the old file to `.panel-bak`, then `mv` over the original; 500 on failure | A temp file plus `mv` replaces the file in one step | The `mv` is after a `;`, so it still runs if writing the temp file failed (observation) |
| `addKey(serverId,key)` (`:226`) | One line, <= 4000 chars; must parse as a valid key **without options** (so no `command=` or `from=` can be smuggled in); no control chars in the comment; 409 if the fingerprint exists; appends | Helps the user authorise a new key without a shell | Paste only public keys; a private key is refused by the regexp |
| `removeKey(serverId,fingerprint)` (`:242`) | 404 if absent; 400 if the target is the panel's own key; 400 if it would leave no valid key; rewrites the file from the remaining original lines | Prevents locking the panel or everyone out | Also removes every duplicate line with that fingerprint |

#### Feature flows

**Flow 1 - the verified SSH transaction with server-side rollback**

```mermaid
flowchart TD
  A["transaction file content expect"] --> B["facts sshd -T must not be empty"]
  B -->|"empty"| X0["400 cannot read SSH settings"]
  B --> C["build guard checks port pubkey root AllowUsers DenyUsers and expect values"]
  C --> D["one bash script on the server"]
  D --> E["backup file to dot name panel-bak and remove old confirm flag"]
  E --> F["write new content or delete file"]
  F --> G{"sshd -t"}
  G -->|"invalid"| R1["restore backup and report invalid"]
  G -->|"valid"| H["EFF equals sshd -T"]
  H --> I{"every guard satisfied"}
  I -->|"no"| R2["restore backup and report reason"]
  I -->|"yes"| J["start detached timer sleep delay then undo if no confirm flag"]
  J --> K["systemctl reload sshd or ssh"]
  K --> L["print STATE applied"]
  L --> M["panel parses STATE"]
  M -->|"not applied"| X1["400 SSH settings were NOT changed"]
  M -->|"applied"| N["panel disconnects and opens a brand-new connection"]
  N -->|"fails"| X2["502 the server will undo within delay seconds"]
  N -->|"ok"| O["touch confirm flag on the server"]
  O --> P["timer wakes finds flag and only cleans up"]
```

1. `facts` (`sshconfig.js:68`) must return something; otherwise 400 (`:82-83`).
2. Guards are assembled as bash lines (`:88-95`). Port: the effective port must remain the same (applies to every host kind). For SSH-kind hosts: `pubkeyauthentication yes` must hold; if the panel's user is root, `permitrootlogin no` is refused; `AllowUsers` (if present) must still include the panel's user (or `user@...` or `*`); `DenyUsers` must not contain it. `expect` pairs require `key value` to appear in `sshd -T` output, which catches a setting overridden by another file or not understood by this sshd. Every failing guard calls `restore` and prints `@@STATE <reason>` plus a message.
3. The script (`:97-113`): create the directory, remove a stale confirm flag, copy the file to the hidden backup (or remove a stale backup when the file is new), define `restore`, write the content with `printf '%s' <shq(content)> | tee` (mode 600, or 644 for the main file) or `rm -f` for a delete, then `sshd -t`, then `EFF=$(sshd -T)` and the guards.
4. The undo timer (`:110`): `nohup setsid bash -c 'sleep <delay>; if no confirm flag then restore the old file and reload sshd; remove flag and backup'`, started **before** the reload, so it also protects against the reload itself breaking the panel's connection. `setsid` + `nohup` detach it from the SSH session that dies.
5. After `@@STATE applied` the panel closes its connection and opens a new one (`host.disconnect(); await host.connect()`, `:118`) - proof that a fresh login works under the new rules - and `touch`es the confirm flag (`:119`). Failure of either gives a 502 that says the server will undo by itself within `sshRollbackSeconds`.
6. The local host kind (panel host managed without SSH) skips the key/user guards and the reconnect, but keeps the port guard and the timer.

**Flow 2 - settings form**

```mermaid
flowchart TD
  A["POST api ssh config set unset"] --> B["read current drop-in lines of known keys"]
  B --> C["apply set values through cleanValue"]
  C --> D["apply unset"]
  D --> E{"any keys left"}
  E -->|"yes"| F["file text header plus Key value lines"]
  E -->|"no"| G["content null so file is deleted"]
  F --> H["expect list all keys except lists and Banner"]
  G --> H
  H --> I["transaction on 00-panel-hardening.conf"]
  I --> J["return managed values"]
```

Steps: `applySettings` (`sshconfig.js:138-149`); the form definition is `SETTINGS` (`:24`), the display data come from `overview` (`:126`).

**Flow 3 - authorised keys**

```mermaid
flowchart TD
  A["add key"] --> B["one line and no options and valid type"]
  B --> C{"fingerprint already present"}
  C -->|"yes"| X1["409"]
  C -->|"no"| D["append line and writeKeys atomically"]
  R["remove key by fingerprint"] --> R1{"found"}
  R1 -->|"no"| X2["404"]
  R1 -->|"yes"| R2{"is panel key"}
  R2 -->|"yes"| X3["400 would lock panel out"]
  R2 -->|"no"| R3{"last valid key"}
  R3 -->|"yes"| X4["400 would lock everyone out"]
  R3 -->|"no"| R4["writeKeys remaining lines"]
```

Steps: `addKey` (`:226-240`), `removeKey` (`:242-255`), `writeKeys` (`:219-224`).

#### Gotchas and invariants

- Guard order in the script matters: backup -> write -> `sshd -t` -> `sshd -T` -> guards -> start timer -> reload. The timer must be started before the reload.
- The confirm flag is only created after a fresh connection works. Do not move the `touch` before the reconnect.
- Backups and the confirm flag are hidden files without a `.conf` suffix inside `sshd_config.d`, so sshd's `Include ...*.conf` ignores them.
- The port can never be changed from the panel: the guard compares the effective port after the change (`:88`).
- All content reaches the server through `shq` or stdin; the file name comes from the `resolve` whitelist.
- Sudo is mandatory: without passwordless sudo the transaction refuses to start.
- The managed drop-in is named `00-...` so it is read first; because sshd keeps the first value it sees for most keywords, it overrides later drop-ins. If `sshd -T` shows another value, the `expect` guard rolls back.

---

### `server/lib/backups.js`

#### Role and collaborators

Role: scheduled or on-demand backups of databases, folders and deployed-app data, kept on the server and optionally copied to S3. The backup itself is
a **bash script stored on the server** and started by a **systemd timer**, so backups continue when the panel is closed (docstring). The panel only
writes/updates the script, shows results (each run writes `manifest.json` beside its files, so the server is the source of truth) and drives restores.
Collaborators: `DatabaseManager` (`ENGINES`, static `dumpCommand`, `restoreFromFile`), `DeployManager` (`apps`, `appDir`, `runner`), `Vault` (`isRef`, `seal`, `decrypt`), `ServerRegistry`, the job runner (`deploy.runner.run`) that streams the run log. Routes `index.js:1103-1164`, admin only.

#### Data it owns

`store.data.backups[]` (created empty if absent, `:43`), one job:

| Field | Meaning |
|---|---|
| `id` | 12 hex characters (`crypto.randomBytes(6)`) |
| `serverId`, `name`, `created`, `createdBy`, `installed`, `lastRunId` | Owner, unique-per-server name, metadata, whether the script is on the server, last run id |
| `sources[]` | `{type:'db',engine,name}`, `{type:'path',path}`, `{type:'app',appId}` (an app means its `<appDir>/shared` folder) |
| `excludes[]` | Up to 20 tar exclude patterns |
| `keep` | Number of complete backups to keep (1-365, default 7) |
| `schedule` | `{kind:'manual'|'hourly'|'daily'|'weekly', hour, minute, weekday}` |
| `s3` | `null` or `{bucket,prefix,region,endpoint,accessKey}` |
| `s3SecretEnc` | The S3 secret key: `v1.` ciphertext or a `bv:` reference |

In memory: `this.running` Map jobId -> run id (so a restart forgets running jobs, though the script itself keeps going on the server).
On the server (defaults from `server/config.js`): `<backupRoot>/<jobId>/` (default `/var/backups/panel/jobs`) with one folder per run named `YYYYMMDDHHMMSS` containing the artifacts, `manifest.json` and a `.complete` marker; `<backupRoot>/<jobId>/last.json`;
`<backupScriptDir>/<jobId>.sh` and `<jobId>.env` (default `/opt/panel-backups`, mode 700 / 600); `<unitDir>/panel-backup-<jobId>.{service,timer}`;
restore staging folders `<backupRoot>/_restored/<name>-<run>-<slug>` (`backups.js:410`, directly under `backupRoot`, next to the job folders) and safety archives `<jobDir>/before-restore-<run>-<ts>.tar.gz`.

Artifact names: `db-<engine>-<name>.sql.gz` and `files-<n>-<slug>.tar.gz`.

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| Regexes (`:19-28`) | `NAME_RE` job name, `PATH_RE` absolute folder, `DB_RE`, `RUN_RE` (14 digits), `FILE_RE`, `EXCLUDE_RE`, `BUCKET_RE`, `KEY_RE` (S3 keys), `FORBIDDEN_PATHS` `/ /proc /sys /dev /run /boot /tmp` | Strict alphabets because values end up in a bash script and in file paths | `/var`, `/etc`, `/home` are allowed; only the listed system roots are refused |
| `onCalendar(s)` (`:30`) | systemd `OnCalendar` text: hourly `*-*-* *:MM:00`, daily `*-*-* HH:MM:00`, weekly `Day *-*-* HH:MM:00`, manual `''` | | Server's local time zone, not the panel's |
| `slug(p)` (`:38`) | Path to a file-name-safe slug (<= 60 chars, `root` if empty) | Artifact and staging folder names | Different paths can map to the same slug; the running index `files-<n>-` keeps archive names unique |
| `constructor` (`:41`) | Ensures `store.data.backups`, takes `deploy.runner`, creates the `running` Map | Reuses the deploy runner for streaming logs | |
| `jobs`, `find`, `forServer`, `hostOf`, `jobDir`, `scriptPath`, `envPath`, `unitName` (`:48-55`) | Accessors and path builders (`panel-backup-<id>`) | One place for every server path | |
| `clean(input,{serverId,partial,selfId})` (`:59`) | Validates a job. `name` unique per server (409). `sources` 1-20; `db`: engine known, name `DB_RE`, system databases refused; `path`: `PATH_RE`, no `..`, not forbidden; `app`: must be an app of this server; otherwise 400. `excludes` max 20 `EXCLUDE_RE`. `keep` 1-365 (default 7). `schedule` kind, hour 0-23, minute 0-59, weekday 0-6 (default 02:30, Sunday). `s3`: disabled -> `null`; enabled needs valid bucket, optional prefix (trimmed `/`), region like `eu-west-1` (default `us-east-1`), endpoint `https://...` only, access key and secret shape; a secret that is a `bv:` reference is accepted unchecked; returns the secret in a temporary `_s3secret` field | Shared by create and update (`partial`). The temporary `_s3secret` keeps the plain secret out of the stored object: callers `delete` it | A path or DB that does not exist is not checked here: the script reports it as a failed item at run time |
| `publicJob(job)` (`:128`) | Browser view: the job without `s3SecretEnc`; `s3` as `{enabled, bucket, prefix, region, endpoint, accessKey, hasSecret}`; adds `running`, `runningId` | The secret never leaves the panel; `hasSecret` lets the form show "unchanged" | The access key id is returned (not secret) |
| `create(serverId,input,user)` (`:136`) | `clean` -> new job -> with S3 requires access key and secret key (400) and stores `vault.seal(secret)` -> pushes the job -> `install` (script, env file, timer) -> on any error removes the job again -> saves | The job is saved only if it could be installed on the server | A browser-held secret must be unlocked now: `seal` calls `reveal` |
| `update(id,input)` (`:147`) | 409 if running; `clean` partial; saves a `structuredClone` as `before`; merges; `s3:null` clears the secret; a new secret is sealed; S3 without a secret -> restore + 400; `install` again, restored on failure | The old state is restored when the server could not be updated | The run/edit race is prevented only by the in-memory `running` map |
| `remove(id,{deleteFiles})` (`:162`) | 409 if running; stops and disables the timer, deletes unit files, script and env file, `daemon-reload`, optionally `rm -rf -- <jobDir>`, removes the job | Backup files are kept unless explicitly deleted ("Nothing was deleted from your server") | Stale `last.json` etc. remain when files are kept |
| `resolveSources(job)` (`:179`) | Turns `app` sources into `path` sources `<appDir>/shared` with a label; 400 if the app no longer exists | "App data" means the persistent `shared` folder, not releases | Releases/code are not backed up (they are in Git) (inferred) |
| `script(job, owner)` (`:188`) | Returns the whole bash script text (see flow 2) | The script has no dependency on the panel: it can run from the timer alone | Editing the generated file is pointless; the panel rewrites it (header comment) |
| `install(job)` (`:255`) | `host.connect()`; creates `<backupScriptDir>` and the job folder, `chown` to the SSH user, `chmod 700`; writes the script (mode 700); with S3 writes the env file (mode 600) containing `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (decrypted), `AWS_DEFAULT_REGION`, else removes it; for `manual` schedule stops/disables/removes the timer units; otherwise writes `.service` (`Type=oneshot`, `ExecStart=/bin/bash <script>`, `Nice=10`, `IOSchedulingClass=idle`) and `.timer` (`OnCalendar`, `Persistent=true`, `RandomizedDelaySec=60`), `daemon-reload`, `enable`, `start`; sets `job.installed` | Everything the timer needs lives on the server. `Persistent=true` runs a missed backup after downtime; the random delay avoids many jobs starting at the same second; low CPU/IO priority protects the production workload. The directory is `chmod 700` before secrets are written, so the file is never readable by others even in the moment between `tee` and `chmod` (inferred) | `vault.decrypt` of a locked `bv:` secret throws 409, so saving or running a job with a browser-held S3 secret needs the vault unlocked (README says scheduled runs keep working because the key is copied to the env file) |
| `timerState(job)` (`:291`) | `{scheduled:false}` for manual; else `systemctl is-active` of the timer, `OnCalendar` text, and next elapse / server's current time as wall-clock strings | Both in the server's clock, so the UI can show "next in ..." without time-zone errors | Parsing the `NextElapseUSecRealtime` format is best effort |
| `run(id,user)` (`:308`) | 409 if running; connects; `install` again (so the server has the current script); creates a run id, remembers it in `running` and `job.lastRunId`, saves; starts `sudo -n bash <script>` (no sudo when root or `useSudo` false) through `deploy.runner.run` with a 6 h timeout, `finally` removes the running flag; returns `{id, user}` immediately | The browser follows the log through the runner; the job keeps going on the server if the panel dies | A panel restart loses the `running` flag; a second run could start while the first still runs on the server (inferred) |
| `runs(id)` (`:324`) | Server script loops over run folders newest first, prints each `manifest.json` (or a synthetic `incomplete` line); the panel parses line by line and skips damaged lines | The server's manifests are the truth; the panel keeps no history | |
| `manifest(job, run)` (`:335`) | `RUN_RE` check then finds the manifest from `runs`; 404 if retention removed it | | |
| `download(id,run,file)` (`:342`) | Validates `RUN_RE` and `FILE_RE`, stats the file through the host's filesystem layer, returns `{size, name, stream}` | Streams large dumps without buffering. The route sets `Content-Type: application/gzip` and `attachment` | `FILE_RE` has no `/`, so no traversal |
| `diskInfo(serverId)` (`:353`) | `df -P -m` and `du -sm` on the backup root; `{totalMb, freeMb, usedMb, mount}` or `null` | Shows free space before a big backup | |
| `verify(id,run,file)` (`:365`) | `gzip -t` (and `tar -tzf` for `.tar.gz`/`.tgz`) on the server, 10 min timeout; returns `{ok, ms, message}` | `gzip -t` reads every byte and checks the checksum | Proves the file is readable, not that the application data is consistent |
| `removeRun(id,run)` (`:377`) | `rm -rf -- <jobDir>/<run>` (409 while running) | | |
| `restore(id,{run,file,confirm,inPlace})` (`:387`) | See flow 4. Only files listed in the manifest with status `ok` can be restored | Using the manifest as the whitelist means a request cannot name an arbitrary path | Restores only from the **local** copy; there is no download from S3 in this module |
| `s3Check(serverId)` (`:420`) | Is `aws` installed and which version | The UI offers "Install AWS CLI" when it is missing | |

#### Feature flows

**Flow 1 - create or edit a job (schedule installation)**

```mermaid
flowchart TD
  A["POST api backups"] --> B["clean validates name sources excludes keep schedule s3"]
  B --> C{"S3 enabled"}
  C -->|"yes"| D["require access key and secret then vault seal"]
  C -->|"no"| E["no secret"]
  D --> F["push job"]
  E --> F
  F --> G["install on the server"]
  G --> G1["mkdir script dir and job dir chmod 700"]
  G1 --> G2["write job id dot sh mode 700"]
  G2 --> G3{"S3 job"}
  G3 -->|"yes"| G4["write job id dot env mode 600 with decrypted secret"]
  G3 -->|"no"| G5["remove env file"]
  G4 --> H{"schedule manual"}
  G5 --> H
  H -->|"yes"| I["stop disable and remove timer units"]
  H -->|"no"| J["write service and timer units then daemon-reload enable start"]
  I --> K["job installed true and store save"]
  J --> K
  G -->|"error"| X["remove job from list and rethrow"]
```

1. `create` (`backups.js:136-145`); validation `clean` (`:59`).
2. `install` (`:255-289`) writes the script via `runPriv tee` with the content on stdin and then `chmod`.
3. The timer unit uses `onCalendar` (`:30`): e.g. daily at 02:30 is `*-*-* 02:30:00`.
4. `update` (`:147`) repeats `install`, which rewrites the script, env file and units, so every edit is reflected on the server; on failure the previous record is restored.

**Flow 2 - one backup run on the server (dump, upload, retention)**

```mermaid
flowchart TD
  A["timer or Run now starts script as root"] --> B["TS equals date stamp and OUT is ROOT slash TS"]
  B --> C["for each source call item"]
  C --> D{"source type"}
  D -->|"db"| E["dumpCommand mysqldump or pg_dump piped to gzip into OUT file"]
  D -->|"path or app"| F["tar czf with excludes then tar tzf check"]
  E --> G{"command ok"}
  F --> G
  G -->|"no"| H["mark item failed remove partial file FAILED equals 1"]
  G -->|"yes"| I["sql gz files get gzip -t"]
  I --> J["add item json with bytes and status"]
  H --> J
  J --> K{"all items ok and S3 configured"}
  K -->|"yes"| L["load env file then aws s3 cp recursive to bucket prefix job TS"]
  L -->|"fail or no aws"| M["UPLOADED failed local copy kept"]
  L -->|"ok"| N["UPLOADED yes"]
  K -->|"no"| O["UPLOADED n slash a"]
  M --> P["write manifest json status ok or failed or ok-not-uploaded"]
  N --> P
  O --> P
  P --> Q["touch complete marker if no item failed"]
  Q --> R["retention loop"]
  R --> S["copy manifest to last.json and chown to SSH user"]
```

1. `script(job, owner)` (`:188-252`) builds one script per job. Header: `set -uo pipefail`, `umask 077` (backups are private), `ROOT`, `KEEP`, `TS=$(date +%Y%m%d%H%M%S)`, `OUT=$ROOT/$TS`.
2. The function `item <type> <file> <source>` (`:215-226`) reads the command from a **quoted heredoc** (`<<'DUMP'` / `<<'TAR'`, `:195`, `:199`), so nothing in it is expanded by the generating script; it is run in a subshell with `$1` set to the output file (`set -- "$OUT/$file"; eval "$cmd"`). Stdout is discarded, stderr is captured as the error text. On failure the partial file is deleted (`rm -f`); `.sql.gz` files are checked with `gzip -t`.
3. DB items use `DatabaseManager.dumpCommand` (`databases.js:228`): `mysqldump --single-transaction --quick --routines --triggers --events <db> | gzip -c > "$1"` or `sudo -n -u postgres pg_dump --no-owner --clean --if-exists <db> | gzip`. `pipefail` makes a failing dump visible even though `gzip` succeeds. Path items run `tar -czf "$1" -C / <excludes> -- <path without leading slash>` and accept tar exit code 1 ("file changed while reading") but then verify the archive with `tar -tzf` (`:199`).
4. Upload (`:228-236`) happens only if **no item failed**: `aws s3 cp "$OUT" s3://<bucket>/<prefix>/<jobId>/<TS>/ --recursive --only-show-errors [--endpoint-url ...]` after sourcing the root-only env file. A missing AWS CLI or a failed upload sets `UPLOADED=failed` and keeps the local copy.
5. Status: `ok`, `failed` (any item failed) or `ok-not-uploaded` (backup fine, upload failed). The manifest is one JSON line with `job, run, time, status, uploaded, bytes, items[]` (`:239`); `.complete` is created only when nothing failed (`:240`).
6. Retention (`:241-245`): run folders `[0-9]*/` newest first; the newest `KEEP` complete runs stay, older complete runs are removed; failed/incomplete runs beyond the 5 newest are removed. Files such as `last.json`, `before-restore-*.tar.gz` do not match `[0-9]*/` and are never touched by retention.
7. Finish: copy the manifest to `last.json`, `chown -R` to the SSH user so the panel (non-root) can read and stream files, print `@@STATE <status>`, exit non-zero if an item failed. Message: "Nothing was deleted from your server" on failure.
8. `run` (`:308-322`) is the on-demand variant: `install` first (current script), then the runner executes `sudo -n bash <script>` and streams output; the timer path runs the same file via the systemd service.

**Flow 3 - retention (summary)**

```mermaid
flowchart TD
  A["list run folders newest first"] --> B{"folder has complete marker"}
  B -->|"yes"| C["count complete runs"]
  C --> D{"count above KEEP"}
  D -->|"yes"| E["delete folder"]
  D -->|"no"| F["keep"]
  B -->|"no"| G["count failed runs"]
  G --> H{"count above 5"}
  H -->|"yes"| E
  H -->|"no"| F
```

Steps: `backups.js:242-245`. Manual removal of one run is `removeRun` (`:377`).

**Flow 4 - restore**

```mermaid
flowchart TD
  A["POST api backups restore run file confirm inPlace"] --> B{"job running"}
  B -->|"yes"| X1["409"]
  B -->|"no"| C["manifest run must exist"]
  C --> D{"file is an ok item of the manifest"}
  D -->|"no"| X2["400 not part of this backup"]
  D -->|"yes"| E{"item type"}
  E -->|"db"| F{"confirm equals database name"}
  F -->|"no"| X3["400 type the database name"]
  F -->|"yes"| G["databases restoreFromFile with safety dump first and automatic rollback"]
  E -->|"folder"| H{"inPlace"}
  H -->|"no"| I["extract to backupRoot slash _restored slash name run slug"]
  H -->|"yes"| J{"confirm equals folder"}
  J -->|"no"| X4["400 type the folder"]
  J -->|"yes"| K["tar current files to before-restore archive"]
  K -->|"fails"| X5["500 nothing restored"]
  K --> L["tar extract backup over root"]
  L -->|"fails"| X6["500 old files are in the safety archive"]
  L --> M["return path and savedAs"]
```

1. `restore` (`backups.js:387-416`). The `run` id is validated by `manifest()` (`:335`, `RUN_RE` + lookup). The file name is accepted only if it is a manifest item with `status 'ok'` (`:391`).
2. Database: the item `source` is `engine:name` (`:396`); the user must type the database name. `DatabaseManager.restoreFromFile` (`databases.js:270`) makes a safety export first and puts the old contents back if loading fails (README: "safety copy first, automatic rollback").
3. Folder, default: unpack into `<backupRoot>/_restored/<job>-<run>-<slug>`; the returned path is the staging copy, nothing existing is overwritten.
4. Folder, `inPlace`: confirm by typing the folder; the current files are archived to `<jobDir>/before-restore-<run>-<ts>.tar.gz` **before** extraction (tar's "Removing leading" / "file changed" warnings are tolerated); then `tar -xzf <backup> -C /` (archives hold paths relative to `/`). If extraction fails the message points at the safety archive.

**Flow 5 - verify, download, list**

```mermaid
flowchart TD
  A["GET backups runs"] --> B["server script prints each manifest json"]
  B --> C["panel parses lines skipping damaged ones"]
  D["verify run file"] --> E["gzip -t and tar -tzf on the server"]
  F["download run file"] --> G["stat file then stream to the browser as attachment"]
```

Steps: `runs` (`:324`), `verify` (`:365`), `download` (`:342`).

#### Gotchas and invariants

- The generated script, not the panel, performs backups. Any change to `script()` only reaches servers when a job is saved or run again (`install`).
- The command bodies sit inside **quoted heredocs** and are `eval`ed with `$1` as the output file. Keep them free of values that are not `shq`-quoted (`s.path`, `ex`, DB names via `shq`).
- Secrets: the S3 secret is sealed in the panel store (or a `bv:` reference) and in cleartext only in `<jobId>.env` (mode 600, folder mode 700) on the server. `publicJob` never returns it (`hasSecret` only). Test: "keeps secrets out of the API and off world-readable disk".
- A failed item never deletes anything from the server and prevents the upload; `.complete` is only written for fully successful runs so partial runs do not push good backups out of the retention window.
- `RUN_RE` and `FILE_RE` guard every path built from a request; restore additionally restricts `file` to manifest items.
- Job names are unique per server; `running` is in memory only.
- Uploads are one-way (no S3 listing/restore in the panel). Schedules use the server's local time.

---

### Browser-held secrets (`bv:` references) in `dnsmanager.js` and `backups.js`

The README section "Where a server is kept: panel or this browser" ("Tokens and passwords too") describes the option: a secret the user chooses to keep only
in the browser (encrypted vault in `localStorage`) is stored on the panel as a reference `bv:<uuid>`; the panel holds the plain value only in memory
while the browser's vault is unlocked. The logic lives in `server/lib/vault.js` (class `Vault`) and the two modules above only call it.

Vault helpers used here:

| Helper | Behaviour |
|---|---|
| `Vault.isRef(v)` | True for strings matching `^bv:[0-9a-f-]{36}$` |
| `vault.hold(owner,id,value)` | Browser-supplied value is kept in memory (`held` Map) with its owner session and `lastUsed`; value 1 byte to 64 KB (called by `POST /api/secrets`, `index.js:303-307`) |
| `vault.reveal(v)` | Plain values pass through; a ref is looked up, `lastUsed` is refreshed; if not held: **409 `vault-locked`** "This secret is kept in your browser vault and is locked. Unlock it with your passphrase (Servers page) and try again." |
| `vault.seal(v)` | For a ref: checks it can be revealed and stores the ref as is; otherwise encrypts with AES-256-GCM (`v1.` prefix) |
| `vault.decrypt(blob)` | For a ref: `reveal`; otherwise decrypts |

Release: `release`, `dropOwner` (sign-out/lock), `sweepHeld(alive, idleMs)` (login session gone or unused for a while), and
`POST /api/secrets/referenced` (`index.js:310-317`) which scans `JSON.stringify(store.data)` for each id and releases/prunes the ones no longer referenced.

```mermaid
sequenceDiagram
  participant Browser
  participant Panel
  participant Vault
  participant Server
  Browser->>Panel: POST api secrets id bv and value after unlock
  Panel->>Vault: hold owner id value in memory
  Browser->>Panel: POST api dns accounts token bv id
  Panel->>Vault: reveal then verify with Cloudflare
  Panel->>Vault: seal keeps the bv reference
  Panel-->>Browser: account saved reference only on disk
  Browser->>Panel: GET api dns zones later
  Panel->>Vault: decrypt reference gives held value
  Vault-->>Panel: 409 vault-locked if not held
  Browser->>Panel: POST api backups with S3 secret as bv reference
  Panel->>Vault: seal then install decrypt
  Panel->>Server: write env file mode 600 with real secret
  Server->>Server: timer runs backups without the panel
```

How the two modules use it:

1. **DNS token** (`dnsmanager.js`):
   - `add` (`:37-43`) reveals the value for the regexp and the Cloudflare `verify`, then stores `vault.seal(rawToken)`: for a `bv:` reference the store keeps only the reference. Test (`test/dns-api.test.js:196`): an unregistered ref is refused with 409 `locked`, `panel.json` contains the ref but never the token.
   - `provider` (`:28-31`) calls `vault.decrypt(a.token)` on every operation. With the vault locked, every DNS, subdomain, mail and health call fails with 409 `vault-locked` until the browser unlocks and re-registers the secret via `/api/secrets`. This is the intended "locked" behaviour; it is not worked around with a cached copy.
2. **S3 secret** (`backups.js`):
   - `clean` (`:121`) lets a `bv:` ref through the "looks wrong" regexp (`Vault.isRef`); the access key id is not secret and is stored in the job.
   - `create`/`update` call `vault.seal(secret)` (`:139`, `:155`), storing a ref or a ciphertext in `s3SecretEnc`.
   - `install` (`:271`) calls `vault.decrypt(job.s3SecretEnc)` and writes the real value into `<jobId>.env` (mode 600, root-only folder). From then on the systemd-started script reads the env file; the panel, the browser and the vault are not needed, so **scheduled backups keep running while the vault is locked** (README: "Backup jobs copy their S3 key to the server's own root-only environment file when the job is saved").
   - The same `install` also runs on `run` (`:313`) and `update`, so "Run now", editing a job, or recreating it needs the vault unlocked when the secret is a reference.
3. Why not store browser-held values on the panel: the point of the option is that a copy of `panel.json` (or a compromised panel host at rest) never contains the secret; the in-memory copy disappears on lock, sign-out, restart or idle timeout (`vault.js` comments). Why the S3 secret is the exception: a timer must work while nobody is logged in, so the server holds a copy by design.

Gotchas: references from `bv:` must be detected with `Vault.isRef` only (do not test string prefixes by hand); a new code path that needs a stored secret must go through `vault.decrypt`/`reveal` so the locked state yields the 409 `vault-locked` error instead of a wrong-format error; ids that remain in `panel.json` are what keeps a secret in the browser vault (`/api/secrets/referenced`), so deleting an account or job should remove the reference.


## Part 5 - Databases and the MySQL panel

This part covers two different ways the app talks to databases, plus the client library the second one needs.

| Module | Talks to | Transport | Authenticates as |
|---|---|---|---|
| `server/lib/databases.js` (`DatabaseManager`) | MariaDB/MySQL and PostgreSQL **installed on a managed server** | SSH: runs `mysql` / `psql` / `mysqldump` / `pg_dump` shell commands on the server, SQL on stdin | the OS superuser (root's unix socket, or the `postgres` OS user). No database admin password exists anywhere |
| `server/lib/mysqlpanel.js` (`MysqlPanel`) | any MySQL/MariaDB reachable over TCP (WAMP/XAMPP on the panel's computer, or a server through an SSH tunnel) | MySQL wire protocol | a saved user + password (stored encrypted) |
| `server/lib/mysqlclient.js` (`MysqlConnection`) | the MySQL wire protocol itself | TCP / TLS / an SSH channel stream | whatever `MysqlPanel` passes in |

Routes: `databases.js` is exposed as `/api/db/*` (index.js:1028-1092, all `scoped(...,'admin')`, i.e. per managed server), `mysqlpanel.js` as `/api/mysql/*` (index.js:1234-1317, all `route(...,'admin')`). Both are admin only; the audit entries written by the route layer never contain SQL text or passwords (test `admin only, and the audit log never holds passwords or SQL text`).

Tests: `test/databases.test.js` (needs a real MariaDB/PostgreSQL, skipped otherwise), `test/mysqlpanel.test.js` (needs a MariaDB on localhost, skipped otherwise).

---

### server/lib/databases.js

#### Role and collaborators

**Role.** Database administration on a managed server with buttons only: status of both engines, overview (databases, users, who can use what), create/drop database, create/drop user, reset password, grant/revoke, export to a gzip file on the server (and download it), import that replaces a database, and the settings an app needs to use a database. The same dump/restore building blocks are reused by the Backups feature.

**Collaborators.**
- Called by: the `/api/db/*` routes in `server/index.js`; `BackupManager` (`server/lib/backups.js:195` uses `DatabaseManager.dumpCommand`, `backups.js:398` uses `restoreFromFile`); `/api/db/use-in-app` (index.js:1085) uses `DatabaseManager.connectionEnv`.
- Calls: `servers.entry(serverId).host` (an SSH or local `Host`, see host.js) and its `run`, `runPriv`, `fs.stat`, `fs.createReadStream`, `fs.writeFrom`, `fs.rm`; `httpError` from auth.js; `shq` (shell quoting) from host.js; `config.exportDir`.

#### Data it owns

Nothing is stored in the panel (`store.data` is not touched). All state lives on the managed server:

| Thing | Where | Shape |
|---|---|---|
| Databases, users, grants | inside MariaDB / PostgreSQL | as the engines define them |
| Export files | `config.exportDir` on the server (`PANEL_EXPORT_DIR`, default `/var/backups/panel/exports`, server/config.js:63), dir mode 700, files mode 600 | `<db>-<YYYYMMDDHHMMSS>.sql.gz` |
| Upload staging files | same directory | `import-<12 hex>.sql[.gz]`, deleted in a `finally` |
| `ENGINES` constant | module | `{mysql:{label,port,systemDbs,systemUsers}, postgres:{...}}`; MySQL system users include `''`, `root`, `mysql`, `mariadb.sys`, `mariadb`, `PUBLIC`; PostgreSQL system DBs `postgres, template0, template1`, system user `postgres` |
| Return shapes | API | `overview` -> `{engine, databases:[{name,sizeMb,tables|owner,system}], users:[{name,host,databases,system}]}`; `createDatabase` -> `{name,user,password,host:'127.0.0.1',port}` (password returned **once**); `exportDatabase` -> `{file,path,bytes}`; restore -> `{ok,safetyDump}` |

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `NAME_RE` (17), `PASS_RE` (18) | Names: letter first, then letters/digits/underscore, max 32 chars. Passwords: 12-128 chars from letters, digits and ``! @ # % ^ * _ + = . , : ; ? ~ -`` | Header comment (1-12): names are validated against a strict pattern and then quoted; only generated or pattern-checked passwords are ever placed in SQL. The password alphabet contains no quote, backslash, backtick, `$` or space, so it is inert inside a single-quoted SQL literal in both engines and inside the shell heredocs | Prepared statements are not available: `mysql`/`psql` read SQL from stdin, so validation is the only defence. Names are narrower than what the engines allow (no `$`, `-`, no leading digit) on purpose |
| `genPassword(n=24)` (24) | Random string from `crypto.randomBytes`, alphabet without look-alike characters (`I l O 0 1`) | Cryptographically random; readable when a human has to copy it | `b % chars.length` has a tiny modulo bias (256 is not a multiple of 54); irrelevant for 24 chars (inferred) |
| `checkName(kind, v)` (30) | Throws `400 "<kind> name: 1-32 characters..."` unless `NAME_RE` matches; returns the string | One place for the injection defence; every method that interpolates a name calls it first | |
| `checkEngine(e)` (35) | `400 "engine must be mysql or postgres"` for anything else | The engine string also indexes `ENGINES`, so it must be whitelisted | |
| `checkPassword(pw)` (39) | Empty/undefined -> generated password; otherwise must match `PASS_RE` else `400` | The UI lets the admin leave the field empty and get a strong password | A user-chosen password with spaces or quotes is refused rather than escaped |
| `STATUS_SCRIPT` (45) | Shell script (sent on stdin to `bash -s`) printing `key=value` lines: `m_installed`, `m_client`, `m_version`, `m_dump`, `p_installed`, `p_client`, `p_version`, `p_dump`. Defines `priv()` (sudo -n when `USE_SUDO=1` and not root) | One SSH round trip for everything; the `${USE_SUDO:-0}` is escaped in the JS template literal so bash, not JS, expands it | MariaDB version is read with `priv mysql`, so a server where the SSH user has no passwordless access to the unix socket looks "not running" (running is derived from a non-empty version) |
| `class DatabaseManager` constructor (58), `hostOf(serverId)` (60) | Stores `servers`, `config`; `hostOf` resolves the `Host` object via `servers.entry(id)` | Every method is per server; the host abstraction hides SSH vs local | `servers.entry` throws for unknown ids (error comes from the server registry) |
| `sql(host, engine, sql, {db})` (64) | Runs SQL on the server and returns rows as arrays of strings. MySQL: `host.runPriv('mysql', ['-N','-B', ('-D',db)])`; PostgreSQL: `host.run('sudo',['-n','-u','postgres','psql','-q','-v','ON_ERROR_STOP=1','-X','-At','-F','\t','-d',db||'postgres'])`; SQL is passed as `stdin`, timeout 120 s. On failure maps stderr to `400` messages: not installed (`r.missing` / "command not found"), PostgreSQL needs passwordless sudo (`sudo: ` in output), installed but not running (`Can't connect`, `Connection refused`, `could not connect`, `No such file or directory`), else the first line of the engine error with the `ERROR ...:` prefix stripped | SQL on stdin, never in argv: so it does not show in `ps`, shell history or logs (header comment). `ON_ERROR_STOP=1` makes psql exit non-zero on the first error so `r.ok` is meaningful; `-X` ignores the user's `~/.psqlrc`; `-At -F \t` and `-N -B` give tab-separated machine-readable output | Rows are split on `\n` and `\t`, so a value containing a tab/newline would corrupt parsing (only names and numbers are read this way). Every failure is a `400`, including internal ones; the message may echo part of the statement (inferred) |
| `status(serverId)` (80) | Runs `STATUS_SCRIPT`, parses `key=value`, returns `{engines:[{engine,label,installed,client,running,version,dump}, ...], sudo}`; `installed` is true when the binary exists **or** a version answered | Lets the UI decide between "Install", "Start" and the management view | `sudo` flag is `host.useSudo || username==='root'`; PostgreSQL probing always uses `sudo -n -u postgres` |
| `overview(serverId, engine)` (92) | MySQL: three queries (schemata+tables sizes, `mysql.user`, `information_schema.schema_privileges` grouped), merges grants by user name. PostgreSQL: `pg_database` + sizes + owner, login roles (`rolcanlogin`, not `pg_*`), "databases" of a role are the ones it **owns**. Marks `system` DBs/users from `ENGINES` (PostgreSQL superusers also flagged system) | Gives the UI one object per engine | MySQL grants are schema-level only and keyed by user name (host ignored); PostgreSQL shows ownership, not granted access |
| `createDatabase(serverId, {engine,name,user,password})` (120) | Validates, refuses reserved names (lower-cased check against `systemDbs`) and reserved user names; creates the DB (`utf8mb4` / `utf8mb4_unicode_ci`, or PostgreSQL `UTF8` from `template0`); optionally creates a dedicated user with `ALL PRIVILEGES` on it (MySQL user is `'<u>'@'localhost'`); returns `{name,user,password,host:'127.0.0.1',port}` | Password is returned once so the UI can show it; user bound to `localhost` so the database port never needs to be opened. Compensating actions: if MySQL user creation fails the new DB is dropped; if PostgreSQL `CREATE DATABASE` fails the just-created role is dropped. PostgreSQL then `REVOKE ALL ... FROM PUBLIC` because PostgreSQL lets everybody connect by default (comment at 141) | No transaction across the two statements, so rollback is best-effort (`.catch(() => {})`). The `REVOKE` failure is not rolled back. Return value lies on `host` for apps on other machines (always `127.0.0.1`) |
| `dropDatabase(serverId, {engine,name,confirm})` (147) | Needs `confirm === name` (`400 "Type the database name to confirm"`), refuses system DBs, runs `DROP DATABASE` (PostgreSQL: `WITH (FORCE)`) | Typed-name confirmation is the app-wide rule for destructive actions | `WITH (FORCE)` needs PostgreSQL 13+. MySQL users granted on it keep their (now dangling) grants |
| `createUser(serverId, {engine,name,password,database})` (159) | `CREATE USER ... @'localhost'` / `CREATE ROLE ... LOGIN`, then optional `grant()` for `database`; returns `{name,password}` | Same checks as `createDatabase` | If the grant fails the user stays created (no rollback here) |
| `resetPassword(serverId, {engine,name,password})` (175) | `ALTER USER` / `ALTER ROLE ... WITH PASSWORD`; system users refused (`400`) | Generated password if empty, returned once | |
| `grant(serverId, {engine,user,database,action})` (185) | `action` must be `grant` or `revoke`. MySQL: `GRANT/REVOKE ALL PRIVILEGES ON db.* ... ; FLUSH PRIVILEGES`. PostgreSQL grant: database privileges, then (executed **inside** the database via `{db}`) schema `public`, all tables, all sequences and `ALTER DEFAULT PRIVILEGES` for future objects. PostgreSQL revoke: first hands the database, its tables and sequences over to `postgres` if the user owns them (an owner keeps every right), then revokes schema/table/sequence/database rights | Comment at 199: owners cannot be revoked, so ownership is moved first | PostgreSQL `GRANT ALL ON ALL TABLES` only covers existing tables; `ALTER DEFAULT PRIVILEGES` only affects objects created later by the role that ran it (here the admin). System users and system DBs are refused |
| `dropUser(serverId, {engine,name,confirm})` (208) | Typed-name confirm; system users refused. MySQL: `DROP USER '<u>'@'localhost'`. PostgreSQL: refuses if the role owns databases (lists them), else `DROP OWNED BY` in every connectable non-template database, then `DROP ROLE` | PostgreSQL refuses `DROP ROLE` while the role still has privileges/objects, hence `DROP OWNED BY` per database | MySQL accounts with a host other than `localhost` (created by hand) cannot be dropped here even though `overview` lists them |
| `static dumpCommand(engine, db)` (228) | Returns a shell fragment: `priv mysqldump --single-transaction --quick --routines --triggers --events <db> \| gzip -c > "$1"` or `sudo -n -u postgres pg_dump --no-owner --clean --if-exists <db> \| gzip -c > "$1"`; `$1` is the output path | One definition shared by manual export (`exportDatabase`) and scheduled backups (`backups.js:195`) | The caller must define `priv()` and use `set -o pipefail`, otherwise a failing dump piped into `gzip` would look successful. `--single-transaction` gives a consistent InnoDB snapshot but not for MyISAM |
| `exportDatabase(serverId, {engine,name})` (235) | Builds a bash script (`set -euo pipefail`): creates the export dir (mode 700, owned by the SSH user), runs `dumpCommand` into `<db>-<timestamp>.sql.gz`, `chmod 600`, verifies with `gzip -t`, deletes all but the 5 newest exports of that DB, prints the size. Timeout 10 min. Failure -> `500 "Export failed: <last two stderr lines>"`. Returns `{file,path,bytes}` | Dump runs on the server and is streamed to disk there: nothing large travels through the panel. `gzip -t` catches a truncated dump. Mode 600/700 because dumps contain data | A failed dump leaves a partial file (no cleanup) that still counts for retention. The 5-newest rule is shared with safety dumps taken before imports (same directory and name pattern), so imports can evict older manual exports |
| `exportStream(serverId, file)` (258) | Validates `file` against `^[A-Za-z][A-Za-z0-9_]{0,31}-\d{14}\.sql\.gz$` (`400 "Invalid export name"`), stats it (`404` if missing "may have been replaced by a newer one"), returns `{size,name,stream}` from `host.fs.createReadStream` | The strict regex is the path-traversal guard: only a bare file name inside `exportDir` can be requested. Streaming the file avoids buffering it in the panel | The route (index.js:1070) sets the headers and pipes; a stream error destroys the response |
| `importDatabase(serverId, {engine,name,confirm,req,filename,limit})` (268) | Needs typed confirm, non-system DB, filename ending `.sql` or `.sql.gz` (`400`). Streams the HTTP request body through a size-counting `Transform` (`413 "Upload too large"` when over `limit`) into a temp file `import-<hex>` in `exportDir` on the server via `host.fs.writeFrom`, then calls `restoreFromFile`, returns `{ok,safetyDump,bytes}`; the temp file is removed in `finally` (and on upload failure) | Streaming keeps memory flat for large dumps; the temp file lives on the server so the restore is one local pipeline. Extension check only - the file is not sniffed | `req.on('error')` destroys the counter so an aborted upload fails cleanly. The temp dir is created with `runPriv mkdir` and `chown` to the SSH user but not `chmod 700` here (export does) |
| `restoreFromFile(serverId, {engine,name,file,gz})` (291) | Takes a safety dump with `exportDatabase` (failure swallowed -> `null`), runs `restoreScript` (timeout 30 min). If it fails, runs the same script again with the safety dump, then throws `400 "Import failed: <last 3 lines>. <outcome>"` where the outcome is "restored to its previous contents", "previous contents are saved as <file>", or "No safety copy could be made" | README: "restores it automatically if the file is bad". A bad file never leaves the database empty or half loaded. Public so Backups can restore through the same safe path | If the safety dump could not be made (for example the DB did not exist yet) the import still proceeds; the error text says so. The rollback itself can fail, which is reported |
| `static restoreScript(engine, db, file, gz, useSudo)` (308) | Generates the bash script that drops and recreates the database and loads the file (`gunzip -c` or `cat`). MySQL: `DROP DATABASE IF EXISTS; CREATE DATABASE ...utf8mb4`, then `reader \| priv mysql <db>`. PostgreSQL: remembers the owner and the roles with `CONNECT` (`aclexplode(datacl)`), `DROP DATABASE ... WITH (FORCE)`, recreate with the same owner, load as `postgres` (dump was made with `--no-owner`), reassign every table and sequence to the owner, `REVOKE ... FROM PUBLIC`, give each previous grantee its rights back, finally `exit $LOAD` | MySQL grants are stored by database name in `mysql.db`, so they survive a drop/create and nothing needs restoring. PostgreSQL drops the ACL with the database, so it is captured first and replayed. `LOAD` is recorded instead of exiting immediately so ownership/ACL are repaired **before** the caller decides to roll back | MySQL: file content is executed as root-equivalent admin SQL; a dump can contain anything. The heredoc uses `\\$\\$` in the JS template so the shell gets `\$\$` and emits `$$` |
| `static connectionEnv(engine, {database,user,password})` (339) | Returns `DB_CONNECTION` (`mysql`/`pgsql`), `DB_HOST=127.0.0.1`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`, `DATABASE_URL` (password through `encodeURIComponent`) | Laravel variable names plus a URL covers most frameworks; "Use in app" writes this into an app's `.env` / environment so nobody copies passwords around | Always `127.0.0.1`: the app must run on the same server |

#### Feature flows

**1. Every database operation on a managed server (generic path through SSH).**

```mermaid
flowchart TD
  A["Browser request to api db route"] --> B["scoped route checks admin role and resolves the server"]
  B --> C["DatabaseManager method"]
  C --> D["checkEngine and checkName validate all inputs"]
  D --> E{"Destructive action?"}
  E -->|"yes"| F["confirm must equal the typed name"]
  E -->|"no"| G["hostOf returns SSH Host"]
  F --> G
  G --> H["sql builds SQL text with quoted names"]
  H --> I{"Engine"}
  I -->|"mysql"| J["host.runPriv mysql with SQL on stdin"]
  I -->|"postgres"| K["host.run sudo -u postgres psql with SQL on stdin"]
  J --> L{"Exit code ok?"}
  K --> L
  L -->|"no"| M["Map stderr to a 400 message"]
  L -->|"yes"| N["Split stdout into rows and fields"]
  N --> O["Method shapes the JSON result"]
  O --> P["Route writes an audit note and replies"]
```

1. The route (index.js:1028-1066) authenticates, requires `admin`, resolves `ctx.srv` and calls the manager.
2. The manager validates first (`checkEngine` 35, `checkName` 30, `checkPassword` 39, reserved-name checks, typed `confirm`), so nothing unvalidated reaches an SQL string.
3. `hostOf` (60) gives the host; `sql` (64) sends the statement on stdin (`mysql` through `runPriv`, which uses `sudo -n` unless root or `useSudo` is off, host.js:43; PostgreSQL always through `sudo -n -u postgres`).
4. `sql` converts failures to a readable 400 (lines 68-74) and returns rows (75).
5. The route records an audit note (name of action and target only).

**2. Create database (with optional user) and its compensation.**

```mermaid
flowchart TD
  A["createDatabase"] --> B["Validate engine name user password"]
  B --> C{"Engine"}
  C -->|"mysql"| D["CREATE DATABASE utf8mb4"]
  D --> E{"User requested?"}
  E -->|"yes"| F["CREATE USER and GRANT and FLUSH"]
  F -->|"fails"| G["DROP DATABASE then rethrow"]
  E -->|"no"| Z["Return name user password host port"]
  F -->|"ok"| Z
  C -->|"postgres"| H{"User requested?"}
  H -->|"yes"| I["CREATE ROLE LOGIN PASSWORD"]
  H -->|"no"| J["CREATE DATABASE"]
  I --> J
  J -->|"fails"| K["DROP ROLE IF EXISTS then rethrow"]
  J -->|"ok"| L["REVOKE ALL on database from PUBLIC"]
  L --> Z
```

1. Checks at databases.js:121-130 (reserved DB name, reserved user, password generated when empty).
2. MySQL branch 131-136: DB first, then user+grant in one stdin script; failure drops the DB (135).
3. PostgreSQL branch 137-143: role first so `OWNER` can reference it; failure drops the role (140); the `REVOKE` closes the default "everyone may connect" (142).
4. The password is returned only here (144); it is not stored.

**3. Users, grants and dropping.**

```mermaid
flowchart TD
  A["grant or revoke"] --> B{"Engine and action"}
  B -->|"mysql"| C["GRANT or REVOKE ALL on db star plus FLUSH"]
  B -->|"postgres grant"| D["GRANT on database"]
  D --> E["In that db grant schema tables sequences and default privileges"]
  B -->|"postgres revoke"| F["If user owns db move owner to postgres"]
  F --> G["Move owned tables and sequences to postgres"]
  G --> H["REVOKE schema tables sequences"]
  H --> I["REVOKE database privileges"]
  J["dropUser"] --> K{"Engine"}
  K -->|"mysql"| L["DROP USER at localhost"]
  K -->|"postgres"| M{"Owns databases?"}
  M -->|"yes"| N["400 drop or reassign first"]
  M -->|"no"| O["DROP OWNED BY in each database"]
  O --> P["DROP ROLE"]
```

Steps map to databases.js:192-204 (grant) and 214-221 (dropUser). Revoke in PostgreSQL is multi-step because ownership gives implicit full rights (comment line 199).

**4. Export, download.**

```mermaid
flowchart TD
  A["exportDatabase"] --> B["Validate then build bash script"]
  B --> C["mkdir export dir mode 700"]
  C --> D["dumpCommand piped to gzip"]
  D --> E["chmod 600 then gzip -t"]
  E --> F["Delete all but the 5 newest of this database"]
  F --> G["Print size"]
  G --> H["Return file path bytes"]
  H --> I["Browser requests download"]
  I --> J["exportStream checks file name pattern"]
  J --> K["fs.stat then createReadStream"]
  K --> L["Pipe to HTTP response as attachment"]
```

Lines 241-255 (script), 258-265 (download), index.js:1070-1078 (headers and pipe). A non-zero exit anywhere in the script (it runs with `set -euo pipefail`) becomes `500 Export failed` (254).

**5. Import with safety dump and automatic rollback (managed server).**

```mermaid
flowchart TD
  A["importDatabase"] --> B["Check confirm system db and file extension"]
  B --> C["Stream upload through size counter to temp file on server"]
  C -->|"too big or error"| X["Remove temp file and fail"]
  C --> D["restoreFromFile"]
  D --> E["exportDatabase as safety dump"]
  E --> F["Run restoreScript with the uploaded file"]
  F --> G{"Exit ok?"}
  G -->|"yes"| H["Return ok and safetyDump name"]
  G -->|"no"| I{"Safety dump exists?"}
  I -->|"yes"| J["Run restoreScript with the safety dump"]
  I -->|"no"| K["Report no safety copy"]
  J --> L["400 Import failed with restore outcome"]
  K --> L
  H --> M["Remove temp file"]
  L --> M
```

1. `importDatabase` 268-288; `restoreFromFile` 291-305.
2. The temp file is removed in `finally` (287) regardless of outcome.
3. The same `restoreFromFile` is what Backups call to restore a backup in place (backups.js:398), so backup restores inherit the safety dump and rollback.

**6. Re-owning in PostgreSQL restore (inside `restoreScript`).**

```mermaid
flowchart TD
  A["Read OWNER and CONNECT grantees"] --> B["DROP DATABASE WITH FORCE"]
  B --> C["CREATE DATABASE with the old owner"]
  C --> D["Load file as postgres, remember failure in LOAD"]
  D --> E["Reassign tables and sequences to OWNER"]
  E --> F["REVOKE database from PUBLIC"]
  F --> G["GRANT database and public schema rights to each old grantee"]
  G --> H["exit with LOAD"]
```

Lines 312-335. Because the repair steps run even when loading failed, the follow-up rollback (flow 5) starts from a database whose ownership model is intact.

#### Gotchas and invariants

- Never put user input in SQL without `checkName`/`checkPassword`; names are interpolated unescaped between quotes.
- SQL must stay on stdin; do not move it to command-line arguments (visible in `ps` and logs).
- `dumpCommand` and `restoreScript` assume `priv()` / `pipefail` are defined by the surrounding script; Backups compose their own script around `dumpCommand`.
- The export filename regex (258) must stay in step with the name produced at 240 and with `NAME_RE`, or downloads break; it is also the traversal guard.
- Export retention (5 per database) is shared by manual exports and import safety dumps.
- The password is never stored; losing the one-time display means `resetPassword`.
- MySQL users are created as `@'localhost'`; the code never creates remote-capable accounts.
- PostgreSQL management requires passwordless sudo for the SSH user (explicit error at line 71).
- Nothing here validates dump contents; a malicious `.sql` runs with admin rights. Access is protected by the admin role and the typed confirmation, not by content scanning.

---

### server/lib/mysqlclient.js

#### Role and collaborators

**Role.** A dependency-free MySQL/MariaDB client implementing the text protocol: TCP connect (or a supplied duplex stream), handshake v10, the `mysql_native_password` and `caching_sha2_password` login methods (including RSA full authentication and cleartext-inside-TLS), optional TLS upgrade, `COM_QUERY` with result sets, OK/ERR packets, plus SQL quoting helpers and a script statement splitter.

**Why hand-written rather than a dependency.** Stated in the header comment (1-7): the panel must talk to a database "over TCP: WAMP / XAMPP on the panel's own computer, or any server through an SSH tunnel" with no dependencies. The wider project vendors its SSH library and avoids npm installs (inferred from "vendored ssh2" in the repo layout); a small purpose-built client keeps the install self-contained. It also gives exactly the hooks needed: an already open `stream` (an SSH channel from `host.forward`) instead of a socket, strings-only values (no precision loss), a hard row cap, a per-query timeout that kills the socket, and error messages rewritten for this UI. **Why not** `mysql2`/`mysql`: a new dependency, no easy way to feed it an SSH channel in older versions (inferred), and a large surface for a feature that needs only simple queries.

**Collaborators.** Used only by `MysqlPanel` (`open`, `q`, `exportSql`, `console`, ...), which imports `MysqlConnection, MysqlError, quote, ident, splitStatements`. Node built-ins: `net`, `tls`, `crypto`.

#### Data it owns

| Thing | Shape |
|---|---|
| Connection options `this.o` | `{host, port=3306, user, password, database, tls, tlsVerify, timeoutMs=15000, queryTimeoutMs (default 120000 in queryNow), stream}` |
| Connection state | `sock`, `buf` (unparsed bytes), `waiters` (queue of pending `read()` promises), `err`, `seq` (packet sequence id), `closed`, `queue` (promise chain serialising queries), `serverVersion`, `threadId`, `ready` |
| Query result (result set) | `{columns:[{name,table,schema,type,binary,numeric,flags,unsigned,notNull,primaryKey,autoIncrement}], rows:[[string\|null,...]], truncated}` |
| Query result (OK packet) | `{affectedRows, insertId, warnings, info}` |
| `MysqlError` | `Error` with `.code` (number = server error code such as 1045, or string such as `ETIMEDOUT`, `ECLOSED`, `EQTIMEOUT`, `EPROTO`, `ETLS`, `EAUTH`, `EVALUE`, `ETOOBIG`) and `.sqlState` |
| Constants | `CAP` capability flags, `TYPES` column type ids, `BLOBS` (types hex-encoded when binary charset), `NUMERIC` |

#### Function / method reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `MysqlError` (21) | Error subclass carrying `code` and `sqlState` | `MysqlPanel.wrap` decides the HTTP status from `code` (number vs string) | |
| `sha1`, `sha256`, `xor` (25-27) | Hash helpers over several buffers; XOR cycles the second operand | Building blocks of the scramble formulas | |
| `scrambleNative(password, nonce)` (30) | `SHA1(pw) XOR SHA1(nonce[0..20] + SHA1(SHA1(pw)))`; empty password -> empty buffer | Defined by `mysql_native_password`: the password never crosses the wire | SHA-1 is weak but mandated by this plugin |
| `scrambleSha2(password, nonce)` (36) | `SHA256(pw) XOR SHA256(SHA256(SHA256(pw)) + nonce)` | Fast-auth token of `caching_sha2_password` | Only valid if the server has the user cached, else full auth follows |
| `encryptPassword(password, nonce, pem)` (42) | NUL-terminated password XOR nonce, encrypted with the server's RSA public key (OAEP, SHA-1) | Full authentication without TLS must not send the cleartext password | Requires a key the server hands over on request; the key is not verified (an active attacker could substitute one) |
| `lenenc(n)` (47) | Encodes a length-encoded integer up to 3 bytes (`<251`, `0xfc`+2, `0xfd`+3) | Only used for the auth token length (20 or 32), so larger forms are not needed | Wrong for values >= 16 M |
| `class Reader` (49) | Cursor over a Buffer: `u8,u16,u32,skip,bytes,cstr,rest,eof,lenint,lenbuf` | `lenint` returns `null` for the `0xfb` NULL marker and handles 1/2/3/8-byte forms; `lenbuf` returns `null` for NULL or a sub-buffer | 8-byte lengths computed as `hi*2^32+lo` lose precision above 2^53 (irrelevant for packet sizes) |
| `new MysqlConnection(o)` (73) | Stores options (defaults `port 3306`, `timeoutMs 15000`) and initial state; `queue = Promise.resolve()` | | |
| `onData(d)` / `pump()` (82, 83) | Append received bytes to `buf`, then give every waiting `read()` a complete packet while one is available | Decouples TCP chunking from protocol framing: a packet can arrive split or several together | Unbounded buffering; an unexpectedly huge result is bounded only by `maxRows` handling above this layer |
| `take()` (95) | Parses packet framing: 3-byte little-endian length, 1-byte sequence id, payload; loops while the length is `0xffffff` and joins continuation packets; stores `seq = (id+1)&255`; returns `null` if more bytes are needed | The protocol splits payloads of 16 MB-1 or more into several packets | Does not validate the received sequence id |
| `read()` (109) | Promise for the next logical packet; rejects immediately if the connection already failed | A FIFO `waiters` list makes request/response code linear (`await this.read()`) | There is no per-read timeout (see `connect`/`queryNow` for the timeouts that exist) |
| `fail(e)` (90) | Records the first error, marks closed, rejects all waiters | One error is kept (`err = err \|\| e`) so later socket events do not overwrite the real cause; a later `read()` rejects with it | |
| `write(payload, seq)` (116) | Frames and sends a packet. Rejects payloads >= 16 MB with `ETOOBIG`. `seq` defaults to the running counter; commands pass `0` | Sequence ids restart at 0 for every command and continue during the handshake | Multi-packet **sending** is not implemented, hence the 16 MB statement limit ("That statement is larger than 16 MB...") |
| `static parseErr(pkt)` (122) | Decodes an ERR packet: code (u16), optional `#`+5-char SQLSTATE, message | Produces a `MysqlError` with the server's code so callers can map codes (e.g. 1045) | |
| `connect()` (131) | (1) open the transport: TCP `net.connect` or adopt `o.stream`, with a `timeoutMs` timer (`ETIMEDOUT "Timed out connecting to host:port"`) and friendly errors for `ECONNREFUSED` ("Nothing is listening on ... Is MySQL/MariaDB started?") and `ENOTFOUND`; (2) `bind()` listeners; (3) read the server greeting; (4) optional TLS upgrade; (5) send handshake response; (6) loop over authentication packets until OK. See flow 4 | The auth loop handles a plain success, an auth switch, and `caching_sha2_password` more-data packets, because servers can add round trips | The timer covers only the TCP connect, not the handshake reads. Unsupported plugins (`sha256_password`, `ed25519`, `mysql_clear_password`, ...) are rejected with an explicit `EAUTH` message. Compression, `LOCAL INFILE`, prepared statements, multi-statement packets are not requested |
| `authError(e)` (199) | Rewrites messages: 1045 -> "Access denied for user 'x': wrong user name or password (no password was sent)"; 1049 -> "Unknown database 'x'"; 1130 -> "This server does not accept connections from this address. ..."; 1044 left as is | The raw server text is cryptic for the UI | Message rewriting mutates the error |
| `afterAuth(ok)` (206) | Sets `this.ready = true` | Hook for an OK packet; the contents are not needed | `ready` is not read elsewhere in these files |
| `bind()` (208) | Attaches `data`, `error`, `close` handlers of the socket; `error`/`close` call `fail` (`ECLOSED "The connection to the database was closed"`) | Any transport loss rejects whatever is waiting | |
| `upgradeTls()` (214) | Removes the plain `data` listener, wraps the existing socket in `tls.connect({socket: raw, rejectUnauthorized: !!o.tlsVerify, servername})`, waits `secureConnect`, swaps `this.sock`, clears `buf`, re-attaches handlers | MySQL TLS starts **inside** the protocol: the client sends a 32-byte SSL request packet and only then upgrades. Wrapping the existing socket (or SSH channel) keeps the same transport | `tlsVerify` is never set by `MysqlPanel`, so certificates are **not verified**: TLS gives encryption against passive sniffing only, not against an active man-in-the-middle. `servername` is omitted for IP literals |
| `query(sql, {maxRows=100000})` (227) | Serialises statements through `this.queue` (`p = queue.then(run, run)`; `queue = p.catch(...)`) and returns the result | The protocol is strictly request/response on one socket; two overlapping queries would interleave packets | One statement per call; concurrency needs more connections |
| `queryNow(sql, maxRows)` (234) | Rejects if closed; starts a timer (`queryTimeoutMs`, default 120 s) that calls `fail(EQTIMEOUT)` and **destroys the socket**; sends `COM_QUERY` (byte `3` + UTF-8 SQL) with seq 0; decodes the response (flow 5); clears the timer in `finally` | A hung query must not hang the HTTP request forever; destroying the socket is the only way without a second connection | The timeout does not send `KILL`; the server notices the dropped connection (inferred). The connection is unusable afterwards (the pool reopens it) |
| `ping()` (273) | `SELECT 1` | | Not called by the two modules documented here |
| `close()` (274) | Marks closed, tries to send `COM_QUIT` (byte `1`, seq 0), `end()` + `destroy()` the socket | Polite shutdown; errors ignored because the peer may be gone | Does not reject pending waiters directly; the socket `close` event does (`fail`) |
| `quote(v)` (285) | SQL literal: `null/undefined` -> `NULL`; finite number -> as is (`EVALUE` for NaN/Infinity); boolean -> `1/0`; strings in single quotes with `\0 \n \r \\ ' " \x1a` escaped | The text protocol has no parameters (section title), so escaping is the injection defence. The handshake announces charset 45 (utf8mb4), so multi-byte escaping tricks do not apply (inferred) | Assumes the server does not use `NO_BACKSLASH_ESCAPES`; with that SQL mode backslash escaping is wrong. Do not use for identifiers |
| `ident(name)` (293) | Backtick-quotes an identifier, doubling inner backticks; rejects empty, >128 chars, NUL/CR/LF with `EVALUE` | Standard identifier quoting; callers additionally validate names | MySQL limits identifiers to 64 chars; the server enforces that |
| `splitStatements(text)` (303) | Splits an SQL script into statements: honours `'`, `"` and backtick strings (backslash escapes except in backticks, doubled quotes), `-- ` and `#` line comments, `/* */` comments, the `DELIMITER x` client command, and keeps executable comments `/*!...*/` and `/*M!...*/`; comments before a statement are dropped, comments inside it are kept; returns trimmed statements without the delimiter | The server cannot run a multi-statement script in one `COM_QUERY` (multi-statements are not enabled), and mysqldump/phpMyAdmin files use `DELIMITER $$` for triggers and routines (the panel's own export writes them, mysqlpanel.js:344) | No handling of `$$` quoting beyond `DELIMITER`; a `DELIMITER` line is only recognised when no statement text is pending; an unterminated quote swallows the rest of the file |

#### Feature flows

**1. The handshake and authentication sequence.**

```mermaid
sequenceDiagram
  participant P as Panel client
  participant S as MySQL server
  P->>S: open TCP, or use the SSH channel stream
  S->>P: Greeting v10 with version thread id nonce capabilities plugin name
  alt TLS requested
    P->>S: SSL request 32 bytes with SSL capability flag
    P->>S: TLS handshake on the same socket
  end
  P->>S: Handshake response with user token database plugin name
  alt Server sends an auth switch 0xfe
    S->>P: Switch to plugin name with new nonce
    P->>S: New scramble for that plugin
  end
  alt caching_sha2_password fast path
    S->>P: More data 0x01 0x03
    S->>P: OK packet
  else caching_sha2_password full authentication
    S->>P: More data 0x01 0x04
    alt TLS active
      P->>S: Password in clear plus NUL, inside TLS
    else no TLS
      P->>S: Request public key byte 2
      S->>P: RSA public key PEM
      P->>S: Password XOR nonce encrypted with RSA OAEP
    end
    S->>P: OK packet
  else mysql_native_password
    S->>P: OK packet
  end
  Note over P,S: ERR packet at any step becomes MysqlError via parseErr and authError
```

Walk-through (all in `MysqlConnection.connect`, mysqlclient.js:131-197):

1. Transport (133-143): either adopts `o.stream` (an SSH channel) or `net.connect`; the connect timer (`timeoutMs`) is cleared as soon as the transport is up.
2. `bind()` (144), then `read()` the greeting (145). `0xff` -> `parseErr`. Protocol byte must be 10 (`EPROTO` otherwise, 149). Parsed: server version string, thread id (`threadId`, later used by `kill` to protect the panel's own connection), first 8 nonce bytes, capabilities (low 16 + high 16 bits), auth-data length, remaining nonce bytes (`max(13, alen-8)`), the first 20 nonce bytes in total, and the plugin name (defaults to `mysql_native_password` if the server does not advertise `PLUGIN_AUTH`) (150-156).
3. Client capabilities (157): `LONG_PASSWORD | LONG_FLAG | PROTOCOL_41 | TRANSACTIONS | SECURE_CONNECTION | PLUGIN_AUTH | PLUGIN_AUTH_LENENC_CLIENT_DATA`, plus `CONNECT_WITH_DB` when a default database is configured. `CLIENT_DEPRECATE_EOF` is not requested, which is why the result-set reader expects an EOF packet after the column definitions.
4. TLS (160-166): if `tls` is requested and the server lacks `CAP.SSL`, fail with `ETLS` ("This server does not offer TLS. Turn the TLS option off..."). Otherwise send the 32-byte SSL request (flags, max packet 0x1000000, charset 45) and `upgradeTls()`.
5. Handshake response (167-170): 32-byte header, `user\0`, length-encoded token from the scramble of the **server-advertised plugin**, `database\0` if any, `plugin\0`. Same packet layout regardless of TLS; sequence numbers continue from the counter.
6. Auth loop (172-196): `0x00` OK -> done; `0xff` -> error through `authError`; `0xfe` -> auth switch: read plugin name and new nonce (a trailing NUL is stripped), reject plugins other than the two supported ones (`EAUTH`), send the new scramble; `0x01` -> `caching_sha2_password` more-data: byte 3 = fast auth success (an OK follows), byte 4 = full auth, either cleartext+NUL over TLS or request the public key (`0x02`), RSA-encrypt with `encryptPassword` using the latest nonce.

**2. Packet framing in and out.**

```mermaid
flowchart TD
  A["Socket data event"] --> B["onData appends to buf"]
  B --> C["pump loop"]
  C --> D{"Any waiting read?"}
  D -->|"no"| E["Keep bytes in buf"]
  D -->|"yes"| F["take parses header 3 byte length plus seq"]
  F --> G{"Whole packet in buf?"}
  G -->|"no"| E
  G -->|"yes"| H{"Length is 0xffffff?"}
  H -->|"yes"| F
  H -->|"no"| I["Join parts and resolve the oldest waiter"]
  I --> C
```

`take` (95-108) returns `null` without consuming anything until a complete logical packet is present, so partial TCP segments are safe. Sending (`write`, 116-121) builds `[len3][seq][payload]`.

**3. Query execution and result decoding.**

```mermaid
flowchart TD
  A["query sql"] --> B["Chain on this.queue to serialise"]
  B --> C["queryNow checks closed"]
  C --> D["Start query timer"]
  D --> E["write COM_QUERY seq 0"]
  E --> F["read first packet"]
  F --> G{"First byte"}
  G -->|"0xff"| H["throw parseErr MysqlError"]
  G -->|"0x00"| I["OK packet: affectedRows insertId warnings info"]
  G -->|"other"| J["Column count"]
  J --> K["Read one definition packet per column"]
  K --> L["Read and ignore the EOF packet"]
  L --> M["Read row packets"]
  M --> N{"Packet kind"}
  N -->|"0xfe and short"| O["End of rows"]
  N -->|"0xff"| H
  N -->|"row"| P{"Already maxRows rows?"}
  P -->|"yes"| Q["Discard and set truncated"]
  P -->|"no"| R["Decode each cell with lenbuf"]
  R --> M
  Q --> M
  O --> S["Return columns rows truncated"]
  S --> T["finally clear timer"]
  I --> T
```

1. `query` (227) wraps `queryNow` so statements run one at a time even when callers use `Promise.all`.
2. Timer (236-237) and command packet (239). Sequence id 0 starts every command.
3. Column definition decoding (249-254): skips catalog, reads schema, table, (org table), name, (org name), a fixed-length block, charset (u16), column length (u32), type (u8), flags (u16). `binary = charset === 63 && type in BLOBS` (so `BINARY`, `VARBINARY`, `BLOB`, `BIT`, `GEOMETRY` are binary, text columns are not); `numeric` from `NUMERIC`; flag bits decoded (`unsigned 32`, `notNull 1`, `primaryKey 2`, `autoIncrement 512`).
4. Row decoding (257-268): text protocol, every cell is a length-encoded string; `NULL` -> `null`; binary column -> `"0x<hex>"`; else UTF-8 string. Numbers stay strings (no precision loss for BIGINT/DECIMAL, comment at 8).
5. Row cap: rows past `maxRows` are still **read and dropped** (261) so the connection stays in sync, and `truncated` is set. A short `0xfe` packet (< 9 bytes) is the EOF marker; a long packet that starts with `0xfe` is a row.

**4. Timeouts overview.**

```mermaid
flowchart TD
  A["connect"] --> B["Connect timer 15 s default"]
  B -->|"expires"| C["ETIMEDOUT and socket destroyed"]
  B -->|"transport up"| D["Timer cleared"]
  D --> E["Handshake reads have no timer"]
  F["queryNow"] --> G["Query timer 120 s default"]
  G -->|"expires"| H["fail EQTIMEOUT and socket destroyed"]
  G -->|"result arrives"| I["clearTimeout in finally"]
```

Panel code passes `timeoutMs: 15000, queryTimeoutMs: 120000` (mysqlpanel.js:82).

#### Gotchas and invariants

- Sequence ids: every command starts at `0`; handshake packets continue from the counter updated in `take()`. Break this and the server answers "Got packets out of order".
- One in-flight query per connection; always go through `query()`, never `queryNow()` directly.
- After `EQTIMEOUT` or a socket error the instance is dead (`closed = true`); `MysqlPanel` detects `conn.closed` and reconnects.
- Values are strings; callers (e.g. `exportSql`) must decide how to quote them again using `columns[i].numeric` / `.binary`.
- Escaping in `quote` depends on default SQL mode (no `NO_BACKSLASH_ESCAPES`) and on the connection charset being utf8mb4 (announced in the handshake, charset id 45).
- `lenenc` writes at most 3 length bytes; do not use it for large payloads.
- MariaDB is covered by tests; the README states the MySQL 8 `caching_sha2_password` path "follows the protocol but has only been verified by unit tests".

---

### server/lib/mysqlpanel.js

#### Role and collaborators

**Role.** A phpMyAdmin-like manager inside the panel: saved connections, connect (directly or through an SSH tunnel), server info, database/table browsing and editing, SQL console, export/import, users and privileges. It owns the pool of live connections and turns client errors into HTTP errors.

**Collaborators.**
- Called by: the `/api/mysql/*` routes (index.js:1234-1317); `public/mysql.js` is the page. `closeAll()` is invoked on dispose (index.js:105).
- Calls: `MysqlConnection`, `MysqlError`, `quote`, `ident`, `splitStatements` (mysqlclient.js); `servers.entry(id).host` and `host.forward(dstHost, dstPort)` (host.js:236, an SSH `forwardOut`); `vault.seal/decrypt/reveal` (vault.js); `store.save()`; `httpError`; `fs`, `zlib`, `path`, `crypto`.

#### Data it owns

Saved connection records live in `store.data.dbconns` (array, created in the constructor at line 30):

| Field | Meaning |
|---|---|
| `id` | `crypto.randomUUID()` |
| `name` | unique (case-insensitive), 1-48 chars `[A-Za-z0-9 _.()-]` |
| `host`, `port` | default `127.0.0.1`, `3306`; host validated by `HOST_RE` (name, IPv4 or bracketed IPv6) |
| `user` | default `root`, max 80, no NUL/CR/LF |
| `database` | optional default schema, `[A-Za-z0-9_$-]{1,64}` |
| `tls` | boolean |
| `via` | id of a managed server to tunnel through, or `''` |
| `passEnc` | `vault.seal(password)`: either AES-256-GCM text `v1.<base64>` or a browser-held vault reference; `null` for no password |
| `created`, `createdBy` | ISO time, panel user name |

Runtime only (not persisted): `this.pool` = `Map<connectionId, {conn, timer}>`. Files: safety exports in `<config.workDir || config.dataDir>/db-safety/*.sql.gz` (directory mode 700, files mode 600). Passwords are never returned: `publicConn` (61) exposes `hasPassword` instead.

Constants: `SYSTEM_DBS` (`mysql, information_schema, performance_schema, sys`), `SYSTEM_USERS`, `PRIVS` (whitelist of privilege names), `OPS` (filter operators to SQL).

#### Function / method reference

**Errors, validation, saved connections**

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `wrap(e)` (25) | If `e` is a `MysqlError`: `httpError(400, message)` when `e.code === 'EAUTH'` or `typeof e.code === 'number'` (a real MySQL error), otherwise `httpError(502, message)`; anything else is returned unchanged | MySQL error codes (syntax error, access denied, duplicate key) are the **user's** problem -> 400; transport/protocol problems (refused, timeout, closed, TLS) are an upstream failure -> 502 (the test `through an SSH tunnel` expects 502 for a closed port) | `ETLS`, `EVALUE`, `ETOOBIG`, `EPROTO` also become 502 although some are caller problems. Non-Mysql errors (e.g. `httpError` from `forward`, vault `409`) pass through with their own status; anything without `.status` ends as 500 "Internal server error" in index.js:1415-1418 |
| constructor (28) | Stores deps, ensures `store.data.dbconns`, creates the pool | | |
| `conns` getter (33), `find(id)` (34) | `find` throws `404 "Unknown database connection"` | Routes call `find` first so a bad id fails before any work | |
| `clean(input, {partial,selfId})` (38) | Validates and normalises a connection record. `partial` (updates) only validates fields present. Name uniqueness -> `409`. Host/port/user/database errors -> `400`. `via` must be a known server (`servers.entry`) else `400 "Unknown server for the SSH tunnel"` | Validation at the boundary; strict patterns keep names out of anything dangerous (they end up in file names and audit lines) | The `test()` method calls it without `selfId` (see gotchas) |
| `checkPassword(p)` (59) | Rejects passwords > 256 chars or containing NUL | The wire protocol sends C-strings | Other characters are allowed (it is the real DB password, escaping is not involved at login) |
| `publicConn(c)`, `list()` (61, 62) | Safe view: no `passEnc`; adds `hasPassword` and `open` (is there a pooled connection) | The UI must never be able to read a stored password | |
| `create(input, user)` (64) | Cleans, stores `passEnc = vault.seal(password)`, `createdBy`, saves the store | `seal` keeps a browser-vault reference as is, or AES-GCM-encrypts (README: connection passwords stored encrypted; stateless mode keeps them in the browser vault) | Returns the raw record `c` (routes pass it through `publicConn`) |
| `update(id, input)` (70) | Partial update; password: `undefined`/`null`/`'__keep__'` keeps the old one, `''` clears it, other values are re-sealed; closes the pooled connection; saves | Editing without retyping the password is the normal case; closing the pool entry makes the new host/credentials take effect at once | |
| `remove(id)` (77) | Closes the pooled connection, deletes the record, saves | | |

**Live connections**

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `open(rec, password)` (81) | Builds client options (`timeoutMs 15000`, `queryTimeoutMs 120000`). If `rec.via` is set: for a `local` host kind connect directly (the panel's own computer); otherwise `o.stream = await host.forward(rec.host, rec.port)`. If forwarding fails with "refused" and the host is `127.0.0.1`/`localhost`, appends a long explanation about the reverse tunnel. Then `new MysqlConnection(o).connect()`; on failure closes and `wrap`s the error | The database port never has to be open to the internet; the destination is resolved **from the managed server** (so `127.0.0.1` means that server). The extra message (commit "MySQL: explain a refused SSH tunnel") covers the scenario where the DB runs on the user's PC and the reverse tunnel is down | `tlsVerify` is never passed, so TLS does not verify certificates. The forward error is already an `httpError(502)` from host.js and is not wrapped again |
| `passwordOf(c)` (96) | `vault.decrypt(c.passEnc)` or `''` | Decrypt only at connect time | Throws `409 vault-locked` when the secret lives in a locked browser vault |
| `conn(id)` (98) | Returns the pooled connection (resetting its 5-minute idle timer) or opens and pools a new one; a pooled but closed connection is dropped first | One long-lived connection per saved connection avoids a TCP+auth+SSH-forward round trip per click; idle timer (unref'd so it never keeps Node alive) frees server threads | No lock around opening: two concurrent calls with a cold pool both open a connection and the second overwrites the first in the map, leaving the first un-timed (reading of the code, not tested). Session state (`USE`, `SET`, open transactions) persists on this shared connection between requests |
| `closeConn(id)`, `closeAll()` (108, 109) | Clear the timer, `conn.close()` (sends COM_QUIT), delete from pool | `closeAll` runs on shutdown/dispose | |
| `test(input)` (112) | Tries a connection without saving: validates with `clean({name:'test',...input})`, resolves the password (`vault.reveal` of a supplied password, the saved one when `id` is given and the password is `'__keep__'`/absent), `open`s, runs `SELECT VERSION(), CURRENT_USER(), @@hostname, @@port`, always `close()`, returns `{ok,version,currentUser,hostname,port,ms}` | Same code path as real connections, so SSH/TLS/auth problems show up exactly as they will later; `reveal` lets a not-yet-saved vault reference work | `clean` is called without `selfId`, so testing an existing connection with its real name returns `409 "A connection with that name already exists"` (the saved-list Test button avoids this by sending `name: '(test)'`, public/mysql.js:47; the edit form sends the real name, public/mysql.js:116). Reading of the code: not exercised by the tests |
| `detectLocal()` (126) | For ports 3306-3309 on `127.0.0.1`: raw TCP probe (800 ms timeout), then `test()` as `root` with an empty password; returns `[{port,user,password:'',ok,version|error}]` | WAMP/XAMPP/MAMP defaults (README); an empty root password is their default | Sequential, so up to ~3 s when ports are filtered. Only the panel's own computer is probed. The empty password it reports is a hint for the form, not stored |
| `q(id, sql, opts)` (139) | `(await conn(id)).query(...)` with `wrap` | Single choke point turning client errors into HTTP errors | Does not drop the pooled connection on errors (the pool notices `closed` next time) |
| `rowsOf(r)` (140) | Rows as objects keyed by column name | Handy for `SHOW` results | Duplicate column names collapse |

**Server views**

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `info(id)` (144) | One `SELECT` of version, current user, hostname, port, datadir, charset, collation, sql_mode, version comment, max_connections, plus `SHOW GLOBAL STATUS WHERE Variable_name IN (...)` (uptime, threads, questions, slow queries, bytes, buffer pool counters, ...) | Cheap dashboard in two round trips | Status values are strings |
| `variables(id, like)` (151) | Filter must match `^[A-Za-z0-9_%]{1,60}$` (`400 "Invalid filter"`), then `SHOW GLOBAL VARIABLES LIKE <quoted>` | Whitelisted pattern plus `quote` | |
| `processes(id)` (156) | `SHOW FULL PROCESSLIST` mapped to `{id,user,host,db,command,time,state,info}`, `info` cut at 500 chars | SQL text of other sessions can be huge | Needs the PROCESS privilege to see others |
| `kill(id, pid)` (157) | Integer check, refuses the panel's own `threadId` (`400`), runs `KILL n` | The `threadId` captured in the handshake protects the connection the panel is using | Can kill any thread the account may kill |

**Databases and tables**

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `databases(id)` (165) | Schemata with charset, collation, table count and bytes from `information_schema`; `system` flag via `SYSTEM_DBS` | Column aliases (`AS name`, ...) because MySQL 8 returns upper-case information_schema column names otherwise (inferred) | Size is data+index length (estimates for InnoDB) |
| `charsets(id)` (169) | Lists collations with charset and default flag; reads both lower- and upper-case keys | Handles MySQL 8 vs MariaDB column-name casing (inferred) | |
| `dbName(n)` (170) | `400 "Invalid database name"` unless `DB_RE` matches | Every database name goes through it before `ident()` | Stricter than the server |
| `createDatabase(id, {name,charset,collation})` (171) | Validates; refuses system names; charset `^[a-z0-9_]{1,32}$` and collation `^[a-z0-9_]{1,64}$` are appended **unquoted** | `CHARACTER SET` / `COLLATE` take bare words, so a whitelist regex replaces quoting | Lower-case only |
| `dropDatabase(id, {name,confirm})` (179) | Typed confirm, refuses system DBs, `DROP DATABASE` | Typed-name rule | |
| `tables(id, db)` (185) | Table list with type, engine, row estimate, bytes (data+index), auto_increment, collation, comment, create/update times; `view` flag | | `rows` is the engine estimate (may be inaccurate) |
| `tbl(db, t)` (190) | `` `db`.`table` `` via `dbName` + `ident` | Every table-level statement uses it | |
| `structure(id, db, table)` (192) | Runs `SHOW FULL COLUMNS`, `SHOW INDEX`, `SHOW CREATE TABLE` and a foreign-key query on `information_schema.key_column_usage` with `Promise.all`; groups index rows by `Key_name`; returns `{columns, indexes, foreignKeys, createSql}` | | `Promise.all` gives no real parallelism: the client serialises queries on one connection (`queue`) |

**Rows**

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `columnsOf(id, db, table)` (208) | `SHOW COLUMNS` -> `{name,type,key,extra,binary}` (`binary` when type matches blob/binary/bit) | The authoritative column whitelist for every row operation | |
| `lit(col, v)` (212) | Value to SQL: `null` or `{null:true}` -> `NULL`; `{default:true}` -> `DEFAULT`; for binary columns a `0x...` hex string is emitted unquoted (`0x` alone -> `''`); otherwise `quote(String(v))` | The UI has explicit NULL/DEFAULT choices; hex literals are how binary values come back from the client | A text value that looks like `0x..` in a binary column is treated as hex |
| `where(cols, filters)` (219) | Builds `WHERE` from `{col,op,value}`; column must exist (`400 Unknown column`), operator from `OPS`; `IS NULL`/`IS NOT NULL` take no value; values quoted as strings | Column names come from the live column list and are `ident`-quoted, operators are whitelisted | Values are compared as strings (MySQL converts) |
| `browse(id, db, table, {page,pageSize,sort,dir,filters})` (228) | Page size clamped 1-500; sort column must exist; runs the page query (`LIMIT size OFFSET`), a capped count `SELECT COUNT(*) FROM (SELECT 1 ... LIMIT 1000001)` and a table-type lookup concurrently; returns columns, `types`, rows, `total`, `totalIsExact` (<= 1,000,000), `primaryKey`, `editable` (has a primary key and not a view) | The capped count keeps huge tables fast; `editable` tells the UI which tables can be edited by key | `OFFSET` paging is slow for very deep pages |
| `keyWhere(cols, key)` (244) | Row identity: must contain **exactly** the primary-key columns (`400` otherwise; `400` with advice to use the SQL console when no PK); `NULL` key -> `IS NULL` | Prevents updating/deleting more than the intended row | |
| `insertRow` (251), `updateRow` (258), `deleteRow` (266) | Check column names against `columnsOf`; build `INSERT (...) VALUES (...)` (or `() VALUES ()`), `UPDATE ... SET ... WHERE <key> LIMIT 1`, `DELETE ... WHERE <key> LIMIT 1`; return `{affectedRows,insertId}` / `{affectedRows,info}` | `LIMIT 1` is a second safety net behind the key check | Nothing to change -> `400 "Nothing to change"` |
| `tableAction(id, db, table, {action,confirm,newName})` (271) | `truncate`, `drop`, `optimize`, `analyze`, `check`, `repair`, `rename`. System schemas cannot be dropped/truncated/renamed; truncate and drop need the table name typed. Rename stays inside the same database (`RENAME TABLE T TO db.newName`) | Typed-name rule; `ident` quoting of both names | Maintenance actions (optimize/repair) are allowed on system schemas |

**SQL console**

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `console(id, {sql,db,maxRows})` (284) | Splits the script (`splitStatements`), 1-500 statements, per-statement row limit clamped 1-5000 (default 1000); optional `USE db`; runs statements one by one; for each returns `{sql (cut at 400 chars), columns, rows, truncated}` or `{affectedRows,insertId,warnings,info}` plus `ms`; on the first error it records `error`/`errorCode`, returns `{results, stoppedAt}` (HTTP 200, error inside the result) and, for non-MySQL, `ECLOSED` or `EQTIMEOUT` errors, closes the pooled connection | Per-statement results map to the grids in the UI; stopping at the first error mirrors the mysql client; bigger scripts go through Import (error text at 287) | Not a sandbox: DDL, `DROP`, `GRANT` all run with the connection's account. `USE`/session variables/open transactions persist on the shared pooled connection. The route logs only statement verbs, never SQL (index.js:1283) |

**Export / import**

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `exportSql(id, db, {tables,structure,data,dropTable}, write)` (311) | Streams SQL through `write(string)`: header + `SET NAMES utf8mb4`, `FOREIGN_KEY_CHECKS=0`, `UNIQUE_CHECKS=0`, `SQL_MODE='NO_AUTO_VALUE_ON_ZERO'`; for each base table `DROP TABLE IF EXISTS` + `SHOW CREATE TABLE`, then data in batches of 500 rows (`ORDER BY primary key` when it has one) written as multi-row `INSERT`s, flushed at ~400,000 characters; then views (`SHOW CREATE VIEW`), triggers (`SHOW CREATE TRIGGER`, wrapped in `DELIMITER $$`), and, for a full-database export only, procedures and functions; finally restores the checks | Bounded memory (page + chunk), a writer callback that works for HTTP, gzip or file targets, the same `DELIMITER` form that `splitStatements` and mysqldump use, session settings that make re-import fast and order-independent | `OFFSET` paging is O(n^2) for huge tables, and without a primary key the row order is not guaranteed; there is no snapshot/transaction, so concurrent writes can produce an inconsistent export. Users and grants are not exported. Events are not exported. Views are written in name order, not dependency order. Triggers/routines that the account may not read are skipped silently |
| `safetyDir()` (353) | Creates `<workDir or dataDir>/db-safety` (mode 700) | In stateless mode `workDir` is a temporary folder (README line 118: database safety dumps go to a temporary folder deleted on exit) | |
| `safetyExport(id, db)` (356) | `exportSql` -> gzip -> file `<connection name sanitised>-<db>-<timestamp>.sql.gz` (mode 600); on failure removes the partial file; keeps the 15 newest `.sql.gz` in the folder (all connections together); returns the file name | A safety copy before a destructive import | Retention is global, not per connection |
| `importSql(id, db, text, {safety,confirm})` (371) | Typed confirm (`400`), splits the script (`400` if empty), takes a safety export first when the database already has tables and `safety` is not false (failure of the safety export is ignored and the import goes on without), then `USE db`, `FOREIGN_KEY_CHECKS=0`, `SET NAMES utf8mb4`, runs each statement with `maxRows:1`, sums `affectedRows`; at the first error restores `FOREIGN_KEY_CHECKS=1` and throws `400 "Import stopped at statement N of M: <error> <first 200 chars of statement> [safety file note]"` with `done` and `safetyFile` attached; on success returns `{ok,statements,affectedRows,ms,safetyFile}` | Tells the user exactly where it stopped, and where the pre-import copy is | **No automatic rollback** (unlike `DatabaseManager.restoreFromFile`): statements already run stay applied, and DDL cannot be rolled back anyway. The route reads the whole upload into memory (`readBody`, gunzip with a 1 GiB output cap, index.js:1302-1309) and a single statement over 16 MB fails with `ETOOBIG`. There is no `SYSTEM_DBS` check here: importing into `mysql` is allowed after typing its name |

**Users and privileges**

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `acct(user, host)` (400) | Validates user (`[A-Za-z0-9_.@$-]{1,80}`) and host (`[A-Za-z0-9_.%:-]{1,60}`, default `%`), returns `'user'@'host'` using `quote` | Accounts are two quoted literals | |
| `users(id)` (406) | `mysql.user` rows with `plugin`; `system` is true for `SYSTEM_USERS` except `root` | `root` is shown as manageable (password/grants) but cannot be dropped | Needs read access to `mysql.user` |
| `grants(id, user, host)` (410) | `SHOW GRANTS FOR ...` as text lines | | |
| `createUser` (411), `setPassword` (416) | `CREATE USER ... IDENTIFIED BY <quoted>`; `ALTER USER ... IDENTIFIED BY`. Create requires a non-empty password (`400`) | | `setPassword` allows an empty password |
| `dropUser(id, {user,host,confirm})` (421) | Typed user name; refuses the account the panel is connected as (`CURRENT_USER()` comparison) and `SYSTEM_USERS` including `root` (message explains it can lock everyone out); then `DROP USER` | README: "The root and system accounts cannot be dropped from the panel" | The self check compares `user@host` text; if `host` is omitted it compares with `undefined` while `acct` defaults to `%` |
| `scope(database, table)` (428) | `*.*`, `` `db`.* `` or `` `db`.`table` `` | | |
| `grant(id, {user,host,database,table,privileges,grantOption,revoke})` (433) | Privileges must all be in `PRIVS` (default `ALL PRIVILEGES`); builds `GRANT ... ON scope TO acct [WITH GRANT OPTION]` or `REVOKE ... FROM acct`, then `FLUSH PRIVILEGES` (errors ignored) | Whitelisted privilege names go in unquoted | There is no system-user check here (revoking from `root` is possible); `*.*` grants are allowed; `if (!revoke \|\| true)` at 438 is always true |

#### Feature flows

**1. Connection lifecycle: direct, via SSH, pool, idle close.**

```mermaid
flowchart TD
  A["Route calls a MysqlPanel method with id"] --> B["q calls conn id"]
  B --> C{"Pooled and open?"}
  C -->|"yes"| D["Reset 5 minute idle timer and reuse"]
  C -->|"no"| E["Drop stale entry then find record"]
  E --> F["passwordOf decrypts passEnc"]
  F --> G["open rec password"]
  G --> H{"rec.via set?"}
  H -->|"no"| M["Direct TCP to host and port"]
  H -->|"yes"| I{"Host kind"}
  I -->|"local"| M
  I -->|"ssh"| J["host.forward gives a stream"]
  J -->|"fails"| K["Explain tunnel and throw 502"]
  J -->|"ok"| L["Client uses the stream as socket"]
  M --> N["MysqlConnection.connect handshake"]
  L --> N
  N -->|"fails"| O["close and wrap error"]
  N -->|"ok"| P["Store in pool with 5 minute timer"]
  P --> D
  D --> Q["query runs"]
  R["Timer fires or update or remove or shutdown"] --> S["closeConn sends COM_QUIT and deletes entry"]
```

1. `q` (139) -> `conn` (98). Hit path 100; stale entry closed 101; miss path 102-106.
2. `open` (81) chooses transport: no `via` or a `local` host -> direct TCP from the panel process; an SSH host -> `host.forward` (host.js:236) opens an SSH `forwardOut` channel to `rec.host:rec.port` **as seen from the server**.
3. After `connect()` succeeds the connection is pooled with a 5-minute idle timer, re-armed on each use. `update`, `remove`, `closeAll` and the timer all call `closeConn` (108).
4. Errors go through `wrap` (25).

**2. Test a connection (without saving) and detect local databases.**

```mermaid
flowchart TD
  A["POST api mysql test"] --> B["clean validates input"]
  B --> C["Resolve password: supplied, saved via id, or empty"]
  C --> D["open record password"]
  D -->|"error"| E["wrap and return error"]
  D -->|"ok"| F["SELECT VERSION CURRENT_USER hostname port"]
  F --> G["close in finally"]
  G --> H["Return ok version user ms"]
  I["GET api mysql detect-local"] --> J["For ports 3306 to 3309"]
  J --> K{"TCP connect within 800 ms?"}
  K -->|"no"| J
  K -->|"yes"| L["test as root with empty password"]
  L --> M["Add ok version or error to list"]
  M --> J
```

Lines 112-123 (`test`) and 126-137 (`detectLocal`). `test` never pools; `finally { conn.close() }`.

**3. Browse and edit rows.**

```mermaid
flowchart TD
  A["browse request"] --> B["columnsOf: SHOW COLUMNS"]
  B --> C["where: columns and operators whitelisted"]
  C --> D["Page query plus capped count plus table type"]
  D --> E["Return rows total editable primaryKey"]
  F["update or delete request"] --> G["keyWhere needs exactly the primary key"]
  G -->|"no key"| H["400 use the SQL console"]
  G -->|"ok"| I["UPDATE or DELETE with LIMIT 1"]
  I --> J["Return affectedRows"]
```

Lines 208-270. Every identifier is `ident`-quoted and every value is `quote`d (`lit`), because the text protocol has no parameters.

**4. SQL console.**

```mermaid
flowchart TD
  A["console sql db maxRows"] --> B["splitStatements"]
  B --> C{"0 or more than 500 statements?"}
  C -->|"yes"| D["400"]
  C -->|"no"| E["conn id and USE db"]
  E --> F["Run next statement with row limit"]
  F --> G{"Error?"}
  G -->|"no"| H["Record rows or affectedRows and ms"]
  H --> I{"More statements?"}
  I -->|"yes"| F
  I -->|"no"| J["Return results with stoppedAt null"]
  G -->|"yes"| K["Record error and code"]
  K --> L{"Closed or timeout or non MySQL error?"}
  L -->|"yes"| M["closeConn"]
  L -->|"no"| N["Keep connection"]
  M --> O["Return results with stoppedAt"]
  N --> O
```

Lines 284-306. Errors are data here, not HTTP errors, so statements that ran before the failing one still show their results.

**5. Export (stream) and import with safety export.**

```mermaid
flowchart TD
  A["GET api mysql export"] --> B["Headers sent then optional gzip"]
  B --> C["exportSql writes header and SET lines"]
  C --> D["Per table: DROP IF EXISTS and CREATE then 500 row INSERT batches"]
  D --> E["Views then triggers then routines in a full export"]
  E --> F["Restore session checks and end stream"]
  G["POST api mysql import"] --> H["Route reads body and gunzips"]
  H --> I["importSql: confirm and split"]
  I --> J{"Database has tables and safety on?"}
  J -->|"yes"| K["safetyExport to db-safety folder"]
  J -->|"no"| L["USE db and disable FK checks"]
  K --> L
  L --> M["Run statements one by one"]
  M --> N{"Error?"}
  N -->|"yes"| O["Enable FK checks and 400 with statement number and safety file"]
  N -->|"no"| P["Enable FK checks and return statements affectedRows ms"]
```

1. Export route (index.js:1286-1301) writes headers first, then streams; a failure after that is appended to the file as `-- EXPORT FAILED: ...` (index.js:1297) because the status line is already sent. (The route comment at 1292 says the first chunk is built before the headers; the code writes the headers first.)
2. `exportSql` 311-351; `safetyExport` 356-368; `importSql` 371-396.
3. Safety copy rule: `safety && existing.length` (379), failure ignored (`.catch(() => null)`), file name reported in the error text and result.

**6. Reverse-SSH-tunnel scenario: database on the user's own computer, panel on a server.**

```mermaid
flowchart TD
  A["Panel runs on a server and cannot see the PC"] --> B["User runs ssh -N -R 127.0.0.1:13306:127.0.0.1:3306 user at server on the PC"]
  B --> C["sshd on the server listens on 127.0.0.1:13306 and relays to the PC"]
  C --> D["User saves a connection: host 127.0.0.1 port 13306 via that server"]
  D --> E["Panel open: host.forward to 127.0.0.1:13306 on the server"]
  E --> F{"Tunnel running?"}
  F -->|"no"| G["Server refuses the forward"]
  G --> H["Error text adds hint: run the ssh -R command and keep it open"]
  F -->|"yes"| I["SSH channel reaches the PC database"]
  I --> J["MySQL handshake over the channel as normal"]
```

1. The `ssh -R` command is produced by the MySQL page (public/mysql.js:86): `ssh -N -o ExitOnForwardFailure=yes [-i key] -R 127.0.0.1:<remote>:127.0.0.1:<local> [-p port] user@host`. `ExitOnForwardFailure` makes the command exit instead of silently running without the forward; binding to `127.0.0.1` on the server keeps the port off the internet (README line 232: "closing the tunnel ends access").
2. The connection record has `via = <managed server id>`, `host = 127.0.0.1`, `port = 13306`.
3. `open` (81-91) forwards through that server's existing SSH connection (`host.forward`). The destination is evaluated on the server, i.e. its own loopback, where sshd listens for the reverse tunnel.
4. If nothing listens, sshd refuses; host.js:241 turns it into `502 "The server refused the tunnel to ..."`, and `open` (87) appends the hint (only when the target host is `127.0.0.1` or `localhost`). The hint also covers "the tunnel ended on another server" and "the database is on the managed server itself but not running".
5. Why this design: the panel is a server application and cannot dial into a home network; the reverse tunnel is initiated from the PC, which can reach the server (commits 84ee33a, da4ea2a).

**7. Error wrapping (`wrap` / `MysqlError` to HTTP status).**

```mermaid
flowchart TD
  A["Error thrown in client or panel"] --> B{"Is it a MysqlError?"}
  B -->|"no"| C["Returned unchanged"]
  C --> D{"Has status property?"}
  D -->|"yes"| E["HTTP status such as 502 from forward or 409 vault locked"]
  D -->|"no"| F["500 Internal server error and logged"]
  B -->|"yes"| G{"code is EAUTH or a number?"}
  G -->|"yes"| H["400 with the message"]
  G -->|"no"| I["502 with the message"]
```

- `wrap` is at mysqlpanel.js:25; the status mapping at the end is index.js:1415-1418 (`err.status`, else ENOENT/EACCES/EEXIST, else 500 with a generic message).
- Numeric codes come from the server (`parseErr`, mysqlclient.js:122): syntax errors, duplicate keys, 1045 access denied, 1049 unknown database -> **400**. String codes come from the client or network (`ETIMEDOUT`, `ECONNREFUSED`, `ENOTFOUND`, `ECLOSED`, `EQTIMEOUT`, `EPROTO`, `ETLS`, `EVALUE`, `ETOOBIG`) -> **502**; `EAUTH` (unsupported login plugin) is the one string code treated as 400.
- Where it is applied: `open` (93), `test` (122), `q` (139), `console` (291, statement errors are returned as data instead), `exportSql` (`q1`, 315), `importSql` (381; statement failures are converted to their own 400 at 392).

#### Gotchas and invariants

- Never concatenate values or identifiers into SQL without `quote` / `ident` / a whitelist regex: the client has no parameter binding. `createDatabase` appends charset/collation unquoted and relies on its regexes.
- Passwords: store only `passEnc`; `publicConn` must keep omitting it; audit notes must keep omitting SQL text and passwords (route layer, tested).
- `update()` closes the pooled connection; changing host/credentials must never leave an old connection in `pool`.
- The pooled connection is shared by every request for that connection id: session state (`USE`, `SET`, transactions) leaks between calls; `importSql` resets `FOREIGN_KEY_CHECKS` in both the success and failure paths for that reason.
- Cold-pool race in `conn()` (see table) can leak a connection; keep the first request of a page sequential or add an in-flight promise if this matters.
- `test()` with the name of the connection being edited returns 409 (no `selfId`); the saved-list Test button works around it with a dummy name.
- `wrap` decides the HTTP status; changing a client error code from number to string (or back) changes 400 vs 502.
- Typed-name confirmations: databases, tables (drop/truncate), users, imports. `SYSTEM_DBS` is enforced for create/drop database and table drop/truncate/rename, but not for `importSql`, console, grants or maintenance actions.
- Safety exports are kept per panel data folder (15 newest overall); in stateless mode that folder is temporary.


## Part 6 - Frontend shell: public/app.js, index.html, style.css, browser vault

The frontend is plain `<script>` files with no build step and no modules. Every file declares top-level `function`/`const` names that the others use as globals (`h`, `api`, `modal`, `state`, `render`, ...). `index.html` fixes the load order, so a name can only be used at call time (inside functions) by files loaded earlier, or by files loaded later at any time. `app.js` ends with an async `boot()` IIFE that starts everything; pages from other files (`deploy.js`, `domains.js`, `dns.js`, `databases.js`, `backups.js`, `security.js`, `mysql.js`, `sshconfig.js`, `cheatsheet.js`) are referenced from the `NAV` table in `app.js` by `page: () => pageXxx()`, which is why those scripts load after `app.js` and still work (the arrow function is only called on render).

Files in this part: `public/app.js` (2958 lines), `public/index.html` (31), `public/style.css` (372, structure only), `public/browservault.js` (127), `public/cronlib.js` (219), `public/ports.js` (83), `public/pins.js` (91), `public/cheatsheet.js` (328). Helpers that app.js uses but that live in `deploy.js`: `tabs()` (deploy.js:23), `copyRow()` (deploy.js:46), `logModal()` (deploy.js:109).

### public/index.html

**Role.** The only HTML document. An empty `<div id="app">` (the whole UI is rendered into it by `render()`), a `<div id="toasts" aria-live="polite">` (toast container), and the script tags. No inline script, no inline style, so a strict CSP is possible (inferred; the file simply has none).
**Collaborators.** `/style.css`; scripts in this order: `ports.js, cronlib.js, pins.js, browservault.js` (pure helpers, also `require`d by node tests), then `app.js`, then the page scripts, `cheatsheet.js`, `sshconfig.js`, `mysql.js` (index.html:13-29).
**Data it owns.** None. The favicon is an inline `data:` SVG (index.html:7) so no extra request is made.

| Name | What it does | Why | Why not / limits |
|---|---|---|---|
| `<script src=...>` order | Pure libs first, `app.js` second, pages last. | `app.js` defines `h`, `api`, `modal`, `state`, `NAV`; page files only define functions that are called later, so they can load after. `pageDeploy` etc. are looked up lazily by `NAV[].page`. | Not `defer`/`type=module`: modules would not share globals and `test/*.test.js` load the same files in a `vm` sandbox expecting globals. |
| `lang`, viewport meta | `lang="en"`, `width=device-width`. | Phone layout is a first-class target (see style.css media queries). | No `maximum-scale`; zoom stays allowed. |

### public/style.css (structure and tokens only)

One stylesheet, 372 lines, no preprocessor. Structure, in file order:

| Lines (approx.) | Block | Notes |
|---|---|---|
| 1-30 | Design tokens | `:root` custom properties: `--bg --panel --panel2 --text --muted --line --accent --accent-text --ok --warn --bad --ok-bg --warn-bg --bad-bg --code --code-text --shadow`. Dark values are defined twice: inside `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {...} }` and in `:root[data-theme="dark"]` (lines 7-18). This is what `toggleTheme()` relies on: it sets `document.documentElement.dataset.theme` to `light` or `dark`, which overrides the OS preference in both directions. |
| 31-50 | Shell | `.shell` is a 2-column grid (220px sidebar + content); `.side` sidebar with `.nav`, `.nav-group`, `.nav-title`; `.brand`, `.logo`. |
| 78-135 | Tables, badges, output, modal, toast, auth | `.tablewrap`, `.badge(.ok/.warn/.bad)`, `pre.out` / `.terminal-out` (dark code panel), `.modal-bg`/`.modal`, `.toast`, `.auth`. |
| 140-150 | `@media (max-width: 820px)` | Sidebar becomes an off-canvas drawer (`.side` fixed, `transform`; `.side.open` slides in), toggled by the `menu-btn` button in `render()`. |
| 157-160 | `.tabs` | Tab strip used by `tabs()` and the Docker page. |
| 192-194 | `.cmdtip`, `.cmdtip-head`, `.cmdtip-body` | The "what does this button run" tooltip (see Cheat sheet section). |
| 220-226 | `.strip` | The summary bar above lists; `.warn`/`.bad`/`.hidden` variants. |
| 229-259 | `@media (max-width: 640px)` | `table.stack` turns each table row into a card (matches `dataTable`'s `class: 'stack'`, `data-label`, `st-title`, `st-hide`). |
| 260-327 | `.seg`, `.pills`, `.item` cards (`.items` grid), `.proc`/`.clamp`, `.logview`, `.tblock` (terminal blocks), pinned items | One block per reusable component built by the helper library. |

**Why tokens + two dark definitions:** the `@media` rule alone cannot be overridden by a user toggle; the `[data-theme]` selector alone ignores the OS. Having both gives "follow the OS until the user clicks Toggle theme" (the choice is saved in `localStorage['panel-theme']` and re-applied at the top of `boot()`, app.js:2949). **Limits:** the chart colours in `pageDashboard` (`#2563eb`, `#16a34a`, `#f59e0b`) are hard-coded in JS, not tokens, so they do not change with the theme.

### public/app.js

**Role.** The application shell: helper library, the router/render loop, login / setup / gate screens, browser-vault integration (stateless mode and browser-only servers), and the built-in pages (dashboard, processes, services, updates, docker, compose, network, files, logs, cron, terminal, servers, users, audit). Pages for deploy, domains, DNS, databases, MySQL, backups, security and ssh live in other scripts and are not documented here.
**Collaborators.** Calls every `/api/*` route through `api()`. Uses `BrowserVault` (browservault.js), `parseCrontab/formatCrontab/describeCron/buildSchedule/checkSchedule/inferPreset/escapeCommand/unescapeCommand/nextRun/describeNext` (cronlib.js), `parsePublishedPorts/portUrl/mergeSockets` (ports.js), `pins*` helpers and `PIN_DEFAULT_GROUP` (pins.js), `tabs/copyRow/logModal` (deploy.js).
**Data it owns.** In-memory `state` (app.js:358): `{ gate, user, features, setupRequired, page, servers, server }` plus `setupHelp` and `version` set by `boot()`. `state.features` comes from `/api/session` (flags used in this file: `loginless`, `stateless`, `exec`, `vault`). `state.servers[]` rows: `{id, name, kind: 'local'|'ssh', host, port, username, fileRoot, useSudo, hostKey, keyType, keyFingerprint, keyComment, status, lastError, private}`. `stl = {rev, timer, busy, reclaiming}` (app.js:272) is the stateless-sync bookkeeping. `cleanups[]` (app.js:372) is the per-page teardown list. `termSessions` (app.js:2374) keeps terminal blocks per server. Browser storage keys used here: `localStorage`: `panel-theme`, `panel-server`, `panel-nav-collapsed`, `panel-docker-tab`, `panel-linkhost-<serverId>`, `panel-pin-group-<serverId>`, `panel-pin-collapsed-<serverId>`, plus the vault key `panel.servers.v1`. `sessionStorage`: `panel-cwd-<serverId>`, `panel-files-hidden`, `panel-logprefs`, `panel-hist`, `logs.unit`, `audit.user`, `cheat.prefill`, `cheat.cat`. Nothing in the app is persisted by this file on the panel except through API calls.

#### Helper library (app.js:4-267)

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `h(tag, props, ...children)` (7) | Element factory. SVG tags (a fixed list) are created with `createElementNS`. Props: `undefined/null/false` skipped; `cmd` becomes `data-cmd` + `aria-description="Runs: ..."` and is consumed (not set as attribute); `class` via `setAttribute`; `onxxx` functions via `addEventListener(k.slice(2))`; `style` object via `Object.assign(el.style)`; for HTML elements, a prop that exists as a DOM property (except `list`) is assigned as a property (so `value`, `checked`, `disabled` work live), else `setAttribute` (`true` becomes `''`). Children are flattened (`flat(Infinity)`), null/false skipped, `Node`s appended, everything else becomes a text node. | File header (app.js:2): "All DOM is built with textContent (no innerHTML) to stay XSS-safe." Strings become text nodes, so server data (container names, log lines, file names) can never inject markup. Property assignment keeps inputs reactive. | No innerHTML anywhere: you cannot pass markup in a string. `list` is excluded because `input.list` is read-only (datalist binding needs the attribute). SVG elements use attributes only. |
| `$(sel, root)` (25) | `querySelector` shortcut. | Brevity. | Single match only. |
| Patched `Element.prototype.append/prepend/replaceChildren` (29-32) | Filters `null/undefined/false` before calling the native method. | Comment at app.js:27: the native methods stringify those to "null"/"undefined"/"false" text. Pages pass `cond ? el : null` everywhere; fixing it once here avoids a filter at each call. | Global monkey-patch of a built-in prototype: any code (incl. libraries) sees the changed behaviour. `0` and `''` still become text. |
| `commandTips()` IIFE (35-58) | Single floating `.cmdtip` div. On `mouseover`/`focusin` of anything inside `[data-cmd]` it builds a tooltip: header "Panel action (no command runs on the server)" when the text starts with `panel:`, "SQL sent to the database" for `sql:`, else "Runs on the server". Body: `panel:`/`sql:` prefix stripped; otherwise each line is prefixed `$ ` unless it starts with `#` or `SFTP`. Positioned below the element, flipped above if it would overflow, clamped horizontally. Hidden on mouseout elsewhere, `focusout`, `mousedown`, `scroll` (capture), `Escape`. | The "what does this button run?" feature (README "Cheat sheet and what does this button run?", commit 9803e7f). One delegated listener on `document` instead of per-button handlers; works for dynamically created buttons. `aria-description` (set by `h`) makes the same text available to screen readers. | `browser:` prefix is used in two places (app.js:2781) but is not special-cased, so it shows as `$ browser: ...` under "Runs on the server" (cosmetic inconsistency). Touch devices have no hover, so the tip appears only via focus. |
| `fmt` (60-75) | `bytes(n,d)` (1024 base, B..PB, `–` for non-finite), `rate`, `pct`, `uptime(s)` ("2d 3h 5m"), `date(ms)` (`toLocaleString`). | Single formatting vocabulary across pages. | `bytes` is binary (1024) but labelled KB/MB/GB, while the Docker pages' `sizeBytes`/`bytes` parsers use decimal 1e3 multipliers for Docker's own decimal output (app.js:1347, 1528). |
| `level(p, warn=75, bad=90)` (77) | Returns `'bad'`, `'warn'` or `''` for a percentage; used as the CSS class of `.bar`. | Shared thresholds for CPU/memory/disk bars. | These are display thresholds only; the alert thresholds are server-side (`thresholdDialog`). |
| `GLOBAL_API` + `withServer(path)` (79-83) | Appends `server=<state.server>` to every API path unless there is no selected server or the path matches the global list (`session, setup, login, logout, account, users, audit, servers, alerts/thresholds, mysql, dns/(accounts|zones|records), mail`). | The panel manages many servers; every server-scoped route needs to know which one. Doing it in one place means pages never pass the server id. Global routes (users, audit, server list...) must not be scoped. | A new global route must be added to this regex or it will be sent with a `server=` parameter (harmless for most but wrong). `withServer` is also called directly for download links (app.js:2025, 2078) because `<a href>` cannot go through `api()`. |
| `api(path, {method, body, raw, _retried})` (85-107) | See "api() error handling" flow below. Sends `X-Panel-Request: 1` and `credentials: 'same-origin'`; JSON body unless `raw` (used for file upload, a `File` object). Parses JSON (ignores failure), calls `noteState(res)`, then handles 409 state-not-loaded, 401, two special 404 messages, and finally throws `Error(data.error || 'Request failed (status)')` with `err.reason` copied. | `X-Panel-Request` is the CSRF guard header (a custom header cannot be sent cross-site without a CORS preflight; the server side check is documented in the server part). Centralised retries mean no page has to know about restarts or expired sessions. | `_retried` is stuffed into `opts` (which is passed to `fetch`, ignored there) and also re-passed explicitly; a second failure is never retried again (no loops). The "page is newer / panel is older" messages are heuristics on `No such API endpoint` / `Not found` for a short list of path prefixes (`sites/diagnose`, `security`, `backups`, `db/`, `cheat`); they tell the user to restart the panel and Ctrl+F5 (message mentions "Start Server Panel.bat", the Windows launcher). |
| `toast(msg, bad)` / `fail(e)` (109-114) | Appends `.toast` to `#toasts`; removed after 3 s (6 s when `bad`). `fail` = `toast(e.message, true)`. | Non-blocking feedback for all actions. | Auto-dismiss means long errors can be missed; important failures are also written into the dialog's `err` box on forms. |
| `modal(title, content, {wide, actions, beforeClose})` (116-128) | Builds `.modal-bg > .modal` (`role=dialog aria-modal aria-label`), `h2` title, content, optional action buttons (`{label, cls, cmd, onclick(close)}`), appends to `body`, focuses first `input/textarea/select/button.primary`, returns `close()`. Backdrop `mousedown` (only when the target is the backdrop itself) and `Escape` call `tryClose`, which consults `beforeClose()` (returns false to veto). | `beforeClose` exists for the file editor (unsaved changes, app.js:2080). Using `mousedown` not `click` avoids closing when a text selection drag ends on the backdrop (inferred). | Several modals can stack; `confirmDialog`/`promptDialog` detect "closed by backdrop" using a global check `!document.querySelector('.modal-bg')`, so a dialog opened over another one would not resolve until all modals are gone (known quirk). The Escape handler is on the backdrop element, so it only fires when focus is inside the modal. |
| `confirmDialog(title, message, label, danger=true)` (130-144) | Promise<boolean>. Cancel -> false, confirm -> true; backdrop/Escape closing is detected by a `MutationObserver` on `body` and resolves false. Confirm button class is `danger` (or `primary` when `danger=false`). | Promise style lets callers `if (!(await confirmDialog(...))) return;` (used for every destructive action). | Observer approach rather than wiring into `modal` (which has no "closed" callback). |
| `promptDialog(title, label, value, {type})` (146-161) | Promise<string|null>; Enter submits; Cancel/backdrop -> null. `type: 'password'` used for passwords. | Replaces `window.prompt`, which cannot mask input or be styled. | Returns `''` for OK with empty input (callers test truthiness). |
| `act(btn, fn)` (164-169) | Returns an async handler that disables `btn`, runs `fn`, shows `fail(e)` on error, re-enables in `finally`. | One pattern for busy state + error toast; prevents double submit. | Does not show a spinner; the button is just disabled. |
| `sortable(rows, key, dir)` (171-178) | Copy-sort: numbers numerically, everything else via `String(x ?? '').localeCompare`; `desc` reverses. | Used by `dataTable`. | Reverse of an ascending sort also reverses ties. |
| `dataTable({columns, rows, sort, rowActions, filterText, empty, limit, onShowAll})` (183-207) | Builds `<div.tablewrap><table.stack>`. Column spec `{key,label,num,wrap,render,phone,sortable}`. Header cells are clickable (calls `sort.onSort(key)`) unless `sortable:false` or no `sort`. Filtering: case-insensitive substring across `String(r[c.key])` of all columns (render functions are NOT consulted). Empty result returns `.empty` div (string or node). `limit`: first N rows and a "Show all N" button, but only when not filtering. `phone`: `'title'` = card heading on narrow screens (default first column), `'hide'` = hidden on phones. | One table component for all lists; the `stack` class + `data-label` cells give a card layout on phones (style.css 229+) instead of horizontal scroll. Filtering on raw values keeps it cheap and predictable. | Filter ignores rendered content (a column whose displayed text differs from `r[key]` is searched by the raw key). Rows are re-created on every draw (no virtual DOM); `limit` is the mitigation for 1000+ row lists (processes, audit). |
| `actionMenu(items, label, text)` (211-227) | `<details class="menu">` with a `summary` button and a `.menu-list` of `menuitem` buttons (null items filtered). On `toggle` it closes other open menus and positions the list with `position: fixed`: below the summary if there is room, else above, right-aligned. Clicking an item closes the menu then runs `onclick`. Global listeners close open menus on outside click and Escape (228-229). | Fixed coordinates so scrolling `.tablewrap` containers cannot clip the menu (comment at 210). `details` gives keyboard/accessibility behaviour for free. Rare actions go here so rows stay short (e.g. "Remove", "Kill"). | Menu is not re-positioned on scroll/resize while open. Items accept `cmd` so the tooltip also works inside menus. |
| `itemCard({title, badge, sub, meta, actions})` (232-238) | Card with head, sub line, label/value `meta` pairs, action row. Falsy entries removed. | "Used where a table would need 5+ columns" (comment 231): servers page. | Not sortable. |
| `lineChart({series, max, format, height})` (241-267) | Returns `{el, update(points)}`: an SVG `viewBox 600xH`, 5 grid lines with labels, per series an area `polygon` and a `polyline` (`vector-effect: non-scaling-stroke`). `max` may be a function of the points; values clamped to 0..1 of `top`; needs >= 2 points to draw lines. | Hand-written SVG instead of a chart library: no dependency, no build, small. `preserveAspectRatio="none"` so the chart stretches to the card. | No axes for time, no tooltips. Colours hard-coded. |
| `icon(name, size)` + `ICONS` (391-425) | 24x24 stroke icons as arrays of `[tag, attrs]`; unknown name falls back to the dashboard icon. | One consistent line-icon set with `currentColor`, inline so no network requests. | No sprite sheet; each call builds new nodes. |
| `fmt`-adjacent `sessionStorageGet/Put` (2130-2131) | try/catch wrappers around sessionStorage. | Storage can throw (private mode, blocked). | Silent failure. |

#### State, router and render loop (app.js:357-530)

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `state` (358) | The single mutable app state object. | Plain object, `render()` re-reads it; no framework. | No reactivity: code must call `render()` after changing `user`, `gate`, `servers`. |
| `loadServers()` (360-365) | `GET /api/servers`; on error sets `servers = []`. Chooses `state.server` from `localStorage['panel-server']` if it still exists, else the first server, else null. | A remembered selection survives reloads; falling back avoids a dangling id after a server is removed. | Errors are swallowed (an empty list triggers the "No servers connected yet" screen). |
| `currentServer()`, `selectServer(id)` (366-371) | Lookup; `selectServer` stores the id and calls `render()`. | Picker `<select>` in the sidebar. | Re-renders the page entirely (pollers restart). |
| `cleanups`, `onLeave(fn)` (372-373) | Teardown functions registered by the page being built. `render()` runs and clears them first. | Pages create `setInterval`s and long loops; without teardown they would keep polling after navigation. | `tabs()` splices out per-tab cleanups so switching a tab only stops that tab's pollers. |
| `setBanner(msg)` (374-379) | Writes into `#conn-banner` (created by `render`) with a warning sign, toggles `.hidden`. | Poll failures show as a banner instead of a toast every few seconds. | One banner for the whole page. |
| `poll(fn, ms)` (380-389) | Runs `fn` immediately (returned promise) and every `ms` while `document.hidden` is false; errors go to `setBanner`, success clears it; stops via `onLeave`. | Live pages without WebSockets; paused in background tabs to spare the SSH connection and the panel. | Fixed interval, no back-off; slow calls can overlap (no in-flight guard) except where a page adds one. |
| `NAV_GROUPS`, `NAV` (428-460) | Menu definition. Each item `{id, label, icon, group, admin?, page}`. `admin: true` hides it from viewers. 23 entries: dashboard (ungrouped), then System (processes, services, packages "Updates", network, logs, cron, files, terminal), Apps (deploy, domains, dns), Containers (docker, compose), Data (databases, mysql, backups), Security (security, ssh), Panel & help (servers, users, audit, cheatsheet). | Data-driven nav; `test/cheatsheet.test.js` greps this table for ids (`{ id: '...', label: '...', icon`) to validate `p:<page>` links in the cheat sheet, so keep that literal shape. | Admin gating here is UI only; the server enforces roles per route. |
| `navCollapsed()/saveNavCollapsed()` (463-464) | Folded group ids kept in `localStorage['panel-nav-collapsed']`. | Remembered per browser. | Group of the open page is always shown open (see `sideNav`). |
| `currentRoute()`, `routeArgs()` (467-468) | Route = `location.hash` minus `#/`, default `dashboard`. `routeArgs` = path segments after the first. | Hash routing needs no server-side routes or history API; works under any static host. | `routeArgs` is defined but not used in app.js (other page files may use it). |
| `sideNav(items, active, onPick)` (471-492) | Builds the `<nav>`: ungrouped items first, then each group with a toggle button (`aria-expanded`, `aria-controls`), persisting collapse state. A group with the active page is forced open. | Keeps long menu manageable on small screens. | Collapse state is saved even for the active group toggle but overridden on next render. |
| `render()` (494-530) | Runs `cleanups`, empties `#app`, then picks one of: setup screen (`state.setupRequired`), login (`!state.user`), gate screen (`state.gate`), or the shell. Shell: filters `NAV` by role and hides `users` when loginless; selects the item by the first hash segment (unknown -> first item); builds sidebar (brand, version, server picker, nav, account link, Lock panel (stateless admin), Toggle theme, Sign out) and main; appends `#conn-banner` and `vaultBanner()` (not on the servers page); if the page needs a server (all but `servers`, `users`, `audit`) and none exists shows `noServerState()`, else `item.page()` inside try/catch ("Failed to load: ...") . | Whole-page rebuild is simple and is cheap with this DOM size; every transition (login, gate, server switch, route change) is the same code path. The try/catch prevents one broken page from blanking the app. | Switching server or route destroys page state (filters, scroll). Async errors inside a page are not caught here (only the synchronous construction). |
| `noServerState()` (532-538) | Empty state with "Add your first server" for admins (navigates to `#/servers`, then opens `addServerDialog` after 50 ms). | Onboarding. | The 50 ms timeout is a race workaround (inferred). |
| `toggleTheme()` (540-545) | Flips `data-theme` between light/dark based on current effective theme and stores it. | See style.css tokens. | Never returns to "follow OS". |
| `pageHeader(title, sub, ...right)` (547-549) | Title block plus a right-aligned `.row` of controls. | Consistency. | none |
| `boot()` (2948-2958) | Applies saved theme, `GET /api/session` (user, setupRequired, setupHelp, features, version); warns if the server omitted `version` ("panel program is old"); if signed in runs `runGate()` then `loadServers()`; registers `hashchange -> render`; first `render()`. | One request decides which screen to show. `version` is shown in the sidebar and is how a stale panel process is detected after files were updated. | Errors become a toast and then `render()` shows the login screen. |

##### Flow: page load and routing

```mermaid
flowchart TD
  A["Browser loads index.html"] --> B["scripts run in order, globals defined"]
  B --> C["boot starts"]
  C --> D["apply panel-theme from localStorage"]
  D --> E["api GET /api/session"]
  E --> F{"user signed in?"}
  F -->|no| K["hashchange listener, render"]
  F -->|yes| G["runGate"]
  G --> H["loadServers"]
  H --> K
  K --> L["render: run cleanups, empty app"]
  L --> M{"setupRequired?"}
  M -->|yes| N["authScreen setup"]
  M -->|no| O{"user?"}
  O -->|no| P["authScreen login"]
  O -->|yes| Q{"state.gate?"}
  Q -->|yes| R["gateScreen"]
  Q -->|no| S["build shell, pick NAV item from hash"]
  S --> T{"page needs a server and none?"}
  T -->|yes| U["noServerState"]
  T -->|no| V["item.page builds DOM and starts pollers"]
```

1. `boot()` (app.js:2948) is an IIFE, so it runs as soon as the script is parsed. 2. `/api/session` (2951) is a global route (no `server=`). 3. `runGate()` (2954) only does something in stateless mode (see Gate flow). 4. `render()` (494) is the only function that touches `#app`; it is re-run on every `hashchange` (2956), on server switch, on login/logout and after dialogs that change structure. 5. Order of checks (498-500) is setup, login, gate; `gateScreen` therefore never shows for an anonymous user. 6. `item.page()` (528) runs synchronously and returns a node; async loaders inside the page start immediately and call `poll()`/`onLeave()`.

#### Authentication screens, loginless mode and the unlock gate (app.js:269-355, 551-679)

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `setupTokenHelp()` (553-563) | Collapsible help "Where do I find the setup token?". Text depends on `state.setupHelp.how` (`env`, `systemd`, `docker`, else console). Includes copy buttons for the `journalctl` / `docker compose logs` command. | A first-run admin needs a one-time setup token (printed at start); where it is depends on how the panel was started. | Text only; the panel cannot read its own log from the browser. |
| `authScreen(setup)` (565-593) | Form: username, password, hidden 2FA code box (shown after the server answers `needs2fa`), plus setup token in setup mode. A token in the URL hash (`#setup=<alnum>`) pre-fills the field and is then removed with `history.replaceState`. Submit calls `/api/setup` or `/api/login` with `{username, password, setupToken, code}`; on success sets `state.user`, clears `setupRequired`, then `await runGate(); await loadServers(); render()`. | Setup token in the hash (not query string) is never sent to the server in a request line or referrer; removal because it is single use. 2FA is a second step in the same form so the password is not retyped. `autocomplete` hints help password managers. | Minimum length (10) is only stated in text; the server enforces it. |
| `rebootDialog()` / `waitForReboot(name)` (596-629) | Reboot needs typing the server name. Calls `POST /api/server/reboot {confirm}`; then a modal polls `/api/system` every 4 s after a 6 s delay: reports "restarting" on failure, closes and toasts "back online" when it answers after having gone down (or after 90 s), gives up after 10 min or "Stop waiting". | Typed confirmation prevents accidental reboot; the reboot is started 3 s after confirm by the server (tooltip text) so the HTTP answer arrives first. | If the server never goes down from the panel's view (very fast reboot) the "back online" message appears after 90 s. Only offered for `kind === 'ssh'` (dashboard, packages pages). |
| `twoStepSection()` (631-666) | Inside the account dialog: set up (password prompt -> `/api/account/2fa/start` returns a base32 `secret` shown in groups of 4 -> user enters a code -> `/enable` returns `recovery[]` shown once) or turn off (password + code -> `/disable`). | TOTP setup needs the secret displayed once; recovery codes are shown only at enable time. | No QR code (user types the key) (inferred: no QR lib). |
| `accountDialog()` (668-679) | "Change password" modal (`/api/account/password {current, password}`) containing the two-step section. | | Hidden in loginless mode (`render` omits the link). |
| **Stateless / vault gate** | See below. | | |
| `isStateless()` (273) | `!!state.features.stateless`. | The server tells the browser which mode it is in. | |
| `rawState(method, body)` (275-280) | `fetch('/api/state', ...)` bypassing `api()`. Throws `Error(data.error)` on non-OK. | The state endpoints must not trigger the 409-reclaim logic in `api()` (it would loop: reclaim itself calls state) and must not go through `noteState`. | No `withServer`, no retry. |
| `noteState(res)` (281-286) | After every `api()` response: when stateless, unlocked and signed in, reads `X-Panel-State` and `X-Panel-Rev`. If state header exists and is not `mine` -> `reclaimState()` (the panel forgot this browser's state). If `rev` differs from `stl.rev` -> `scheduleStateSync()`. | The panel adds `X-Panel-Rev` (the revision counter of this browser's tenant state) and `X-Panel-State` (`mine`/`none`) to every API response (server/index.js:1409). Piggy-backing on normal traffic means no extra polling. | Only noticed on the next request; a state change made by another tab of the same browser is picked up on that tab's next call. |
| `scheduleStateSync()` / `pullState()` (287-295) | Debounce 400 ms, then `GET /api/state`; if `mine` and the vault is unlocked: `BrowserVault.setState({data, key, rev})` (re-encrypts to localStorage) and `stl.rev = s.rev`. Guarded by `stl.busy`; errors are ignored ("the next response will trigger another attempt"). | Debounce collapses bursts of changes into one pull+encrypt (PBKDF2 is not run here, the key is already derived, but AES + localStorage write is). | If a pull fails the revision stays stale and the next response retries. |
| `reclaimState()` (297-309) | Single-flight (`stl.reclaiming`). Sends the vault's state to the panel (`POST /api/state {data, key}`, or `{data:null}` for a brand-new vault), stores returned `rev`; for a new vault pulls state back (the panel generated the key in memory that must be kept); then `loadServers(); render()`. Errors set `state.gate` to the message. | Panel restart or idle wipe loses memory; the browser's encrypted copy is the source of truth and is handed back. Single-flight stops many parallel failing requests each starting a reclaim. | Race: requests sent before the reclaim completes may fail with 409 (handled by `api()` retry). |
| `runGate()` (311-329) | Returns nothing; sets `state.gate`. Only for stateless + admin. Checks `BrowserVault.storageOk()` (needs Web Crypto and localStorage, i.e. HTTPS or localhost) else gate message. `GET /api/state`. If the vault is locked, `passphraseDialog` (create if none exists, else unlock); cancel -> `gate='locked'`. If the panel still has this session's state (`s.mine`, e.g. page reload) -> `pullState()` and take its rev; else hand over the vault state like `reclaimState`. | The gate is "unlock before anything is shown". On a page reload the panel still has the state, so no re-upload (cheaper, avoids overwriting newer in-memory state). | Viewers (non-admin) skip the gate. Error messages are displayed verbatim in the gate screen. |
| `reopenSession()` (330-342) | Single-flight. `GET /api/session` raw, restore `state.user/features`, `runGate()`, `loadServers()`, `render()`. | Loginless mode has no credentials: a 401 only means the panel restarted or the session cookie expired, so silently open a new session (see `api`). | If it fails it does nothing; the next request tries again. |
| `lockPanel()` (343-347) | `BrowserVault.lock()` first ("so the next response is not taken for a wipe"), then `POST /api/state/clear`, reset `stl.rev`, empty servers, `gate='locked'`, `render()`. | Order matters: `noteState` treats a missing state as a wipe and would call `reclaimState`; locking first makes `unlocked()` false so `noteState` returns early. | |
| `gateScreen()` (348-355) | Card with a message (locked text or the gate error), "Unlock" (re-runs gate, then `loadServers` and `render`) and, with real logins, "Sign out". | Only way out of a failed gate. | |

##### Flow: unlock and gate

```mermaid
flowchart TD
  A["after login or boot"] --> B{"stateless and admin?"}
  B -->|no| Z["no gate"]
  B -->|yes| C{"storageOk? Web Crypto and localStorage"}
  C -->|no| G1["gate = HTTPS or localhost message"]
  C -->|yes| D["rawState GET /api/state"]
  D --> E{"vault unlocked in memory?"}
  E -->|no| F["passphraseDialog create or unlock"]
  F --> F2{"ok?"}
  F2 -->|no| G2["gate = locked"]
  F2 -->|yes| H
  E -->|yes| H{"panel says mine?"}
  H -->|yes| I["pullState then take rev"]
  H -->|no| J["POST /api/state with vault state"]
  J --> K["stl.rev = returned rev"]
  K --> L{"vault had no state?"}
  L -->|yes| M["pullState to keep panel made key"]
  L -->|no| Z
  M --> Z
  I --> Z
```

1. `runGate()` app.js:311. 2. Storage check 314 (`bvStorageOk`, browservault.js:49). 3. `passphraseDialog` 2524; `BrowserVault.create/unlock` do the PBKDF2 work. 4. `s.mine` branch 321, else the hand-over 323-327 (identical to `reclaimState` 299-303). 5. After the gate a caller runs `loadServers(); render()`.

##### Flow: state sync with X-Panel-Rev and X-Panel-State

```mermaid
sequenceDiagram
  participant Page
  participant API as api
  participant Panel
  participant Vault as BrowserVault
  Page->>API: api POST /api/anything
  API->>Panel: fetch with X-Panel-Request
  Panel-->>API: response with X-Panel-Rev and X-Panel-State
  API->>API: noteState checks headers
  alt state is not mine
    API->>Panel: POST /api/state data and key
    Panel-->>API: rev
  else rev differs from stl.rev
    API->>API: scheduleStateSync after 400 ms
    API->>Panel: GET /api/state
    Panel-->>API: data key rev
    API->>Vault: setState re-encrypt to localStorage
  end
```

1. Headers are set only when the panel runs stateless (server/index.js:1409). 2. `noteState` (app.js:281) runs for every `api()` response, success or error. 3. A changed rev means another request (maybe from this page) mutated the panel's in-memory state, so the encrypted copy in this browser is out of date and is refreshed (`pullState` 288). 4. `X-Panel-State != mine` means the panel holds no state for this session (restart or idle wipe) so the browser re-sends its copy (`reclaimState` 297).

##### Flow: api() request, error handling, 409 retry and 401 handling

```mermaid
flowchart TD
  A["api path opts"] --> B["withServer adds server param"]
  B --> C["fetch with X-Panel-Request, same-origin"]
  C --> D["parse JSON, ignore failure"]
  D --> E["noteState res"]
  E --> F{"409 and reason state-not-loaded and vault unlocked and not retried?"}
  F -->|yes| G["await reclaimState"]
  G --> H["api again with _retried"]
  F -->|no| I{"401 and signed in and not a login call?"}
  I -->|yes| J{"loginless and not retried?"}
  J -->|yes| K["await reopenSession"]
  K --> H
  J -->|no| L["state.user = null, render login"]
  I -->|no| M{"404 No such API endpoint?"}
  L --> M
  M -->|yes| N["throw: page newer than panel, restart"]
  M -->|no| O{"404 Not found on newer path prefixes?"}
  O -->|yes| P["throw: panel older than page"]
  O -->|no| Q{"res.ok?"}
  Q -->|no| R["throw Error data.error or Request failed, copy reason"]
  Q -->|yes| S["return data"]
```

1. app.js:86 server scoping. 2. 94-97: the server answers 409 `{reason:'state-not-loaded'}` for any non-GET request when it holds no state for this session (server/index.js:1402); the browser reclaims (hands the vault state back) and repeats the same request once. GETs are not blocked server-side. 3. 98-102: a 401 on a non-login path while `state.user` is set means the session is gone. In loginless mode this is not an error, a new session is opened silently; otherwise `state.user = null; render()` shows the login screen (the original request then still falls through and throws its own error). 4. 103-104: version-skew messages. 5. 105: all other failures throw an `Error`; callers show it with `fail(e)` or an inline `err` box.

#### Dashboard, processes, services, updates (app.js:681-1051)

| Name | What it does | Why | Why not / limits |
|---|---|---|---|
| `pageDashboard()` (682-765) | Builds stat cards, three `lineChart`s (CPU, memory, network), per-core bars, busiest processes, disks, system info table, alerts box. Three pollers: `tickMetrics` 3 s (`/api/metrics`: `points[]` with `t, cpu, mem{percent,used,total}, load[], cores[], swap, rx, tx`), `tickTop` 6 s (`/api/processes`, top 5 by CPU and by memory), `tickSlow` 15 s (`/api/system`, `/api/alerts`, `/api/services` in parallel; failed services merged into the alert box with a link). CPU stat bar uses `max(cpu, load/cores*100)`. Admins on ssh servers get "Reboot server..." and "Alert thresholds". | Different cadences: metrics are cheap and sampled server-side into a history array so the chart is filled on first load; system info/alerts change slowly. Load per core ("a load of 1.0 on one core is full") gives a more honest CPU bar than instantaneous CPU alone (comment at 719). | Three independent pollers can overlap; `api('/api/services').catch(() => null)` keeps the dashboard working without systemd. |
| `thresholdDialog()` (767-778) | Loads `/api/alerts` thresholds, edits cpu/mem/disk %, `PUT /api/alerts/thresholds` (global route). | Warning levels per panel, not per server. | Values are converted with `Number()`; range validation is server-side. |
| `pageProcesses()` (781-867) | Table of `/api/processes` refreshed every 4 s. Views: All / Busy (cpu>=1 or mem>=2) / Stuck or zombie (state starts with Z or D). User filter, text filter, sort, pause button, "group by program" switch. Row actions: Stop (SIGTERM) and menu Kill (SIGKILL) via `confirmDialog` then `POST /api/processes/kill {pid, signal}`; grouped rows can "Stop all N" (sequential SIGTERM calls, partial success toasted). Rows capped to 60 (25 on phones) with "Show all". Full command line expandable per PID (`expanded` Set survives refresh). | `paused` stops the automatic redraw so a row doesn't jump under the cursor while you click. Grouping aggregates cpu/mem/rss by program name. | Signal names are fixed to SIGTERM/SIGKILL in the UI. Kill by PID can race with PID reuse (inherent). |
| `pageServices()` (870-942) | systemd units from `/api/services` every 10 s. Filter chips All/Active/Failed/Inactive with counts, a "key services" row of status dots (nginx, php-fpm, mariadb, mysqld, postgresql, docker, sshd, crond, fail2ban, firewalld, redis, chronyd), sorted failed first. `act_(unit, action)` confirms for stop/disable/restart with extra text from `RISKY` and `RISK_TEXT` (sshd, NetworkManager, systemd-networkd warn about lock-out); `POST /api/services/action`. Status modal (`/api/services/status`), journal modal (`/api/logs/journal`) with "Open in Logs" (passes the unit through `sessionStorage['logs.unit']`). | Stopping sshd would cut the panel's own connection, hence the explicit warnings and `danger` styling only for the self-lockout cases. | Non-systemd hosts show a notice. `RISK_TEXT[base] ? '' : ''` at 888 is a no-op leftover. |
| `pagePackages()` (945-1051) | dnf updates: `/api/packages` (`?refresh=1` forces metadata refresh), banner for busy/reboot-required, strip with counts, security-only filter, checkbox selection ("Update selected"), per-package Update, "Install security updates", "Update everything". Upgrades run as a background job: `POST /api/packages/upgrade {securityOnly|packages|{}}` returns `{id}` and `logModal` follows `/api/jobs/log?id=`. `restartBox` lists services still running old code; history from `/api/packages/history`. Severity ordering Critical, Important, Moderate, Low; `RESTART` regex flags kernel/glibc/systemd/openssl... "needs restart"; Amazon Linux advisories link to alas.aws.amazon.com. | Job + log viewer instead of a blocking request: dnf can run minutes and survives closing the page (comment 962). | Only dnf (Amazon Linux/RHEL family). The `alas.aws.amazon.com` link is the only external URL opened (with `noopener noreferrer`). |

#### Docker and Compose pages (app.js:1053-1779)

| Name | What it does | Why | Why not / limits |
|---|---|---|---|
| `linkHost()`, `linkHostLine(onChange)`, `portCell(text, container)`, `urlsForPortLines(text)`, `probePort(container, port, btn)` (1055-1109) | Turn published ports (`0.0.0.0:8080->80/tcp`) into clickable URLs. Host used = `localStorage['panel-linkhost-<id>']` if set, else `location.hostname` for the local server or the server's `host`. 127.0.0.1 binds show "(local only)". Admins get a Test button that calls `POST /api/docker/probe {id, port}` and renders verdict/checks/logs in a modal. `urlsForPortLines` pre-computes the URLs from the create form. | Servers behind private addresses or DNS need a different public address than the SSH address, so it is configurable per server (per browser). | Links are plain HTTP/HTTPS guesses (`portUrl` picks https for 443/8443). Port must be open in firewall/security group (tooltip says so). |
| `shellModal(c)` (1113-1141) | One-command-at-a-time `docker exec` (`POST /api/docker/exec {id, command, shell, user, workdir}`); remembers the working dir returned as `r.cwd`; up/down history; shows exit code and ms. | "No TTY, 30 s timeout" (placeholder). Each command is a separate process, so `cd` is emulated by the server returning `cwd`. | No vim/top/interactive programs. Only offered when `state.features.exec`. Commands are recorded in the audit log (message in the modal). |
| `pageDocker()` (1144-1611) | Six tabs: Containers, Images, Volumes, Networks, Cleanup, Registries (admin only). Only the open tab loads its data (`loadTab`); the last tab is remembered in `localStorage['panel-docker-tab']`. `poll(load, 8000)` fetches `/api/docker` (containers + images) always. Details below. | Tabbed so a host with hundreds of volumes does not pay for `docker volume ls` and size scans unless you look. | Docker absent: Containers tab shows "Docker is unavailable" with an "Install Docker" button (`/api/provision/install {tools:['docker']}` job). |
| Containers (1520-1558) | Strip with counts, views All/Running/Stopped/Problems (`problemOf`: restarting, dead, unhealthy, exited with non-zero code), sorted problems first. Row buttons: Logs (`/api/docker/logs`), Restart/Start, menu: Stats, Shell, Limits, Stop/Remove. `dact` confirms stop/kill/rm/restart and posts `/api/docker/action {id, action}`. | Everyday actions are buttons, rarer ones in `actionMenu`. | Restart is not `danger` styled; kill/rm are. |
| Create container (1159-1186) | Form -> `POST /api/docker/run`; ports one per line `host:container` or `127.0.0.1:host:container`; command "split on spaces; quotes are not interpreted" (field hint). After create shows toast with the URLs of the published ports. | Mirrors `docker run -d`; no shell string is built in the browser. | Quotes in command are not supported (hint). |
| Create image (1187-1204) | Pull a registry image, build from pasted Dockerfile (no build context: COPY/ADD of local files unavailable) or from a Git URL (`#branch`). `POST /api/docker/image` then `logModal` job log. | Build/pull can be long: job log. | Build context limitation documented in the hint. |
| `statsModal(c)` (1210-1233) | Loop every 2 s calling `/api/docker/stats?id=`; keeps last 90 points; CPU and memory charts, tiles, `docker top` text for admins. Stops when the modal is closed (`document.body.contains(body)`). | Live view without a persistent connection. | Own loop instead of `poll` because it must stop on modal close, not on page leave. |
| Registries (1234-1294, `loginForm`, `loadRegistries`) | Login form with presets (Docker Hub, GitHub ghcr.io, GitLab, ECR, Google, Quay) that fill the hint text. Secret goes to `POST /api/registry/login {registry, username, secret, remember}`; "Remember in the panel (encrypted)" stores it for other servers; saved logins can be re-used (`{savedId}`) or forgotten. Uses `secretOption('the remembered login')`. | The secret is "sent to the server on stdin, never in a command line" (modal text). | Docker keeps it in `~/.docker/config.json` base64 unless a credential helper exists (modal text). |
| Cleanup (1295-1355, `loadUsage`, `pruneImages`, `systemCleanup`, `doPrune`) | `docker system df` table (cached 60 s via `usageAt`), risk badges (Build Cache "safe", Images/Containers "check", Volumes "careful"), prune images/containers/build cache, "System cleanup" with checkboxes. Deleting unused volumes requires typing `delete volumes`; an age filter disables the volumes option. | Volumes hold data; typed confirmation matches the severity. | `bytes()` parses decimal units from Docker's text. |
| `limitsModal(c)` (1357-1388) | Reads `/api/docker/limits?id=`, edits memory, soft limit, swap, CPUs, pids, restart policy (+ retries for `on-failure`), `POST /api/docker/update`. Warns when the container belongs to a compose project (changes are lost on recreate). | `docker update` applies live. | Docker cannot remove an existing memory/CPU limit from a running container (field hint). |
| Volumes / Networks (1389-1500) | Volumes: used-by chips, sizes fetched separately (`/api/docker/volumes/sizes`, admin, refreshed at most per 60 s, shown when they arrive), anonymous (64-hex) volumes hidden by default, remove disabled while in use, create/prune. Networks: containers attached, built-in badge, prune, create (name, subnet, internal). `dockerObj(kind, body, ok)` posts `/api/docker/<kind>`. | Size scan reads every volume folder so it is slow; split into a second request. | |
| Images (1560-1581) | `inUse` heuristic matches `repo:tag`, `repo` for `latest`, or an id prefix; dangling (`<none>`) flagged "leftover"; Run opens the create form pre-filled. | Docker lists container image as name, id or name without tag, so matching is heuristic. | Heuristic can mislabel images referenced by digest. |
| `COMPOSE_TEMPLATES` (1614-1668) | `blank, nginx, postgres, phpfpm, wordpress` with `{label, yaml, env}`. The php-fpm template documents `$$` (compose escape) and the shared `code` volume. | Quick start; `${VAR:?message}` forces the user to set secrets in `.env`. | |
| `pageCompose()` (1670-1779) | Projects list from `/api/compose` (10 s poll), per-project detail via `/api/compose/ps`. Managed projects (stored by the panel) get Up, Recreate, Pull, Build, Restart, Stop, Start, Edit files, Down, Delete (type the project name); unmanaged projects only Restart/Stop/Start/Down. Actions run as jobs: `POST /api/compose/action {name, action, ...}` then `logModal`. Editor `PUT /api/compose/file {name, yaml, env, create}`; "validated with `docker compose config` before it replaces the file". Everyday buttons kept, the rest moved into `actionMenu` by re-using the buttons' `data-cmd`. | Jobs show live output and survive page closing. `Delete` removes volumes and the project folder, so a typed name is required. | Moving buttons into a menu by calling `b.click()` is a trick that relies on button text (`KEEP` list) (1729-1733). |

#### Network page (app.js:1781-1854)

`pageNetwork()` lists interfaces (from `/api/system`) and listening sockets (`/api/network/ports`, merged by `mergeSockets` in ports.js). Rows are classified `public` (0.0.0.0/::/non-private), `private`, `local`; sensitive ports (databases, Docker API, RDP, VNC, Redis...) that are public get an "exposed" badge and a warning strip. For SSH servers admins can press "Test"/"Test public ports", which calls `POST /api/network/reach {ports}` (the panel tries TCP connects from where it runs) and shows open / timeout / refused / unreachable. **Why:** tells you whether a firewall or cloud security group is really blocking. **Limits:** for the local server the test button is disabled ("a test from here proves nothing about the internet"); max 40 ports per test; a cloud group may behave differently for the panel than for the internet (shown in the result note).

#### Files page (app.js:1856-2131)

| Name | What it does | Why | Why not / limits |
|---|---|---|---|
| `pageFiles()` (1857) | The whole file manager. State: `cwd` (virtual path inside the server's `fileRoot`, remembered in `sessionStorage['panel-cwd-<id>']`), `loaded`, `lastListing`, pin groups. | Paths shown to the user are virtual (relative to the file root) while pins and copy-path use real server paths. | |
| `virt(real)` / `toReal(v)` (1872, 1911) | Convert between real server paths and root-relative paths; `virt` returns null for a path outside the root. | A pin survives a change of file root because it stores real paths (pins.js header). | Pins outside the root are shown disabled with an explanation. |
| `PLACES`, `drawPlaces()` (1870-1881) | Quick-links: Home (SSH user's home or the root for local), `/var/www`, `/srv`, `/mnt`, `/var`, `/opt`, `/etc`, `/tmp`; disabled when outside the root. | Where people look for web/data folders. | `homeReal` is guessed (`/root` or `/home/<user>`). |
| `accessStrip` (1882-1893) | When the root is not `/`: SSH servers get "Allow the whole server" (`PUT /api/servers {id, fileRoot:'/'}`); the local panel host is told to start with `PANEL_FILES_ROOT=/`. | The default file root is restrictive. | Even with `/`, operations run as the SSH user. |
| `permissionHelp(vpath)` / `ffail` (1895-1907) | On error message exactly `Permission denied` open a modal with a `sudo chown -R <user>: <path>` copy row and a button that pre-fills the Terminal (`sessionStorage['cheat.prefill']`). | A bare "Permission denied" is useless; the chown fix is the usual answer. | Matched by string equality of the message (fragile). |
| Pins (1909-1995): `savePins`, `togglePin`, `groupDialog`, `openPin`, `drawPinned` | Pin groups loaded from `GET /api/files/pins` and saved as a whole with `PUT /api/files/pins {groups}`. Uses `pinsAdd/pinsRemove/pinsMove/...`. Drag and drop of pins between groups/positions (HTML5 DnD with `text/plain` = path). Last used group remembered per server. Collapsed state in localStorage. | Server stores the pins (per server, in the panel state) so they follow you across browsers. Pure functions + whole-list PUT keep the server a dumb validator (`pinsValidate`). | A failed save still redraws (`drawPinned(); redrawList(); drawCrumbs()` after the try). |
| `visibleRows(r)`, `renderList(r)` (2003-2035) | Filter by name and "Hidden" (dotfiles) toggle (`sessionStorage['panel-files-hidden']`), folders first then chosen sort column. Name links open dirs or the editor; actions: star pin, Download (`/api/files/download?path=` link built with `withServer`), menu: pin to group, Copy path, Open terminal here, Rename (`/api/files/rename`), Permissions (`/api/files/chmod`, octal), Delete (`/api/files/delete`). Tooltips show SFTP, not shell, commands. | Files are operated over SFTP, not by shell commands, so the tooltips say `SFTP ...` and the `commandTips` leaves lines starting with SFTP without `$`. | `rows` get `_ord` so `dataTable`'s own sorter keeps the folders-first order. |
| `go(path)` (2038-2045) | `GET /api/files/list?path=`, sets `cwd`, remembers it, redraws. On error shows `ffail`; before the first successful listing falls back to `/`. | A stale remembered folder (deleted) must not trap the page. | |
| `edit(path)` (2055-2083) | `GET /api/files/read` into a textarea modal (wide). Shows line/column/size, "unsaved changes" badge, wrap switch, Tab inserts a tab, Ctrl/Cmd+S saves (`PUT /api/files/write {path, content}`), Download link. `beforeClose` asks `window.confirm` when dirty. Save button is prepended into the modal's action bar after creation (`document.querySelector('.modal .actions').prepend(save)`). | Plain textarea editor, no dependency. | Text files only (server refuses binaries/too large, error is shown). `document.querySelector('.modal .actions')` finds the first modal in the DOM, which is wrong if another modal is already open (known fragility). |
| `rename`, `chmod`, `del`, `newItem`, `upload(files)` (2084-2110) | Prompt/confirm then the matching API call and `go(cwd)`. Upload posts each file raw: `POST /api/files/upload?path=<cwd>&name=<file>` with `raw: File`. Drag and drop onto the page shows a dropzone. | Raw body upload avoids multipart parsing. | Files are uploaded one by one in the browser; no progress bar. |
| `openTerminalAt(real)` (2046) | Sets `termSessions[serverId].cwd = real` and goes to `#/terminal`. | The Terminal page picks that cwd up on construction. | Only for admins with `features.exec`. `isAdminUser()` is defined in another script file. |

##### Flow: files page

```mermaid
flowchart TD
  A["pageFiles builds toolbar, listBox"] --> B["go cwd from sessionStorage or /"]
  A --> C["GET /api/files/pins, draw pinned"]
  B --> D["GET /api/files/list path"]
  D --> E{"error?"}
  E -->|yes| F{"Permission denied?"}
  F -->|yes| G["permissionHelp modal"]
  F -->|no| H["toast, if not loaded fall back to /"]
  E -->|no| I["renderList, folders first"]
  I --> J{"click"}
  J -->|folder| B
  J -->|file| K["edit: GET /api/files/read"]
  K --> L["textarea modal, Ctrl+S"]
  L --> M["PUT /api/files/write"]
  J -->|menu action| N["rename chmod delete via API then go cwd"]
  J -->|upload or drop| O["POST /api/files/upload raw File, then go cwd"]
  J -->|star| P["PUT /api/files/pins whole groups"]
```

1. `pageFiles` 1857; `go(cwd)` 2126 and pins load 2127 start in parallel. 2. List/permission handling 2038-2045 and 1907. 3. Editor 2055-2083. 4. Mutations 2084-2110 all end in `go(cwd)` to refresh. 5. Pin changes go through `savePins` 1918.

#### Logs page (app.js:2133-2209)

Source toggle journal / log files, level (All, Info+, Warnings+, Errors mapped to journald priority), time range (any, 1h, 24h, 7d), service name, line count (200..3000), search (debounced 350 ms, filtering is done on the server via `q=`), wrap and "Follow" (3 s poll while checked). `lineNode()` splits an ISO or syslog timestamp, host and `unit[pid]:` prefix into spans, colours error/warn by regex (`levelOf`: words like err/fail/panic or HTTP 5xx/4xx in access logs), highlights matches with `<mark>`. Preferences are kept in `sessionStorage['panel-logprefs']`; "Open in Logs" from Services/Cron passes the unit through `sessionStorage['logs.unit']`. Download saves the shown text as `.txt` via a Blob URL. **Why server-side search:** only the needed lines travel. **Limits:** the auto-scroll sticks to the bottom only if the user was already near the bottom (< 40 px).

#### Cron page (app.js:2211-2370, with cronlib.js)

`pageCron()` GETs `/api/cron` (`{available, hint, content, now:{wall, zone}}`), parses with `parseCrontab`, and edits as a list of jobs or raw text. Every change calls `persist(next)` = `PUT /api/cron {content: formatCrontab(next)}` (on failure reloads). The job dialog offers presets (every 5/15 minutes, hourly, daily, weekdays, weekly, monthly, every minute, at reboot, custom), previews the English description and the final crontab line, validates single-line commands and the schedule (`checkSchedule`), escapes `%` (`escapeCommand`), and suggests appending output to a log file when the command has no redirect. Extra: enable/disable switch (writes the line commented out), duplicate, "Run now" (`POST /api/exec` with `timeoutMs: 120000`, as the same user but cron's PATH differs), "Recent activity" (journal of `crond`, falling back to `cron`), warning strip if the cron daemon is not active (with "Start it": start then enable), "Next run" column computed in the browser from the server's clock (`serverNow.wall` kept ticking by `wallNow()`, redrawn every 30 s). **Why preserve lines:** comments, `MAILTO=` and odd spacing in an existing crontab must survive an edit. **Limits:** next-run preview does not support `L W # ?` (shows a dash); `Run now` only for admins with `exec`.

#### Terminal page (app.js:2372-2439)

`pageTerminal()` is a command runner, not a PTY. Each command is `POST /api/exec {command, cwd, timeoutMs}` (30/60/120 s selector) and the server returns `{output, code, signal, ms, timedOut, truncated, cwd}`; the returned `cwd` is stored so `cd` carries over. Output appears as blocks (command, exit badge, "Copy", "Again", long output collapsed after 80 lines with "Show all"). `termSessions[serverId]` keeps up to 60 blocks and the cwd while the page is open (module-level object, survives navigation, lost on reload). History (100 entries) in `sessionStorage['panel-hist']`; up/down arrows; `clear` is handled locally; quick-command pills (disk, memory, load, ports, top memory, docker). `TERM_DANGER` regex asks for confirmation for `rm -r(f) /`, `mkfs`, `dd of=/dev/`, fork bomb, shutdown/reboot/poweroff/halt, writing to block devices, `chmod -R 777 /`, `chown -R ... /`. The `cheat.prefill` session key lets the Cheat sheet or Files page put a command into the input. If `features.exec` is false the input is disabled with an explanation (`PANEL_ENABLE_EXEC=false`).
**Why not a real terminal:** no TTY means no vim/top/ssh, but also no WebSocket server and every command is auditable (the page says each command is written to the audit log). **Limits:** `TERM_DANGER` is a speed bump, not a sandbox.

##### Flow: terminal page

```mermaid
flowchart TD
  A["pageTerminal"] --> B["load termSessions for server, history, prefill"]
  B --> C["user presses Enter or pill or Again"]
  C --> D{"command is clear?"}
  D -->|yes| E["wipe blocks locally"]
  D -->|no| F{"matches TERM_DANGER?"}
  F -->|yes| G["confirmDialog"]
  G -->|cancel| X["stop"]
  G -->|run| H
  F -->|no| H["add to history, push pending block"]
  H --> I["POST /api/exec command cwd timeoutMs"]
  I --> J{"ok?"}
  J -->|yes| K["fill block, update cwd, prompt"]
  J -->|no| L["block marked could not run with message"]
  K --> M["redraw, focus input"]
  L --> M
```

1. `runIt` 2410. 2. Danger check 2414. 3. Pending block 2417-2418. 4. API call 2420; cwd update 2422. 5. Errors 2423.

#### Servers page, add and edit server (app.js:2441-2830)

| Name | What it does | Why | Why not / limits |
|---|---|---|---|
| `statusBadge(sv)` (2442) | Badge for `connected / idle / error / local`, tooltip = `lastError`. | | |
| `readFileText(file)` (2448) | FileReader text, refuses files > 64 KB. | Keys are small; guard against reading huge files into a textarea. | |
| `keyField(hint)` (2459) | File picker or paste box plus optional passphrase; `get()` returns `{privateKey, passphrase}`. Accepts AWS `.pem`, OpenSSH, PuTTY `.ppk` v2/v3 (parsed on the server). | | Key text stays in browser memory until submit; "private keys are never shown again after upload" (page note). |
| `hostKeyConfirm(fp, onChange)` (2479) | Shows the SSH host key fingerprint, how to verify it on the server (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`) and a checkbox. | Trust-on-first-use is made explicit: the user must compare the fingerprint, otherwise a MITM could be pinned. | Verification is manual. |
| `lockedServerCount()`, `vaultPending()`, `lockedSummary()` (2490-2492) | `BrowserVault.count()` minus the private servers the panel currently holds; "pending" = vault exists with locked content and not stateless. | Drives the banner/card "N servers kept in this browser and locked". | |
| `secretOption(what)` (2499-2521) | Returns `{el, checked(), wrap(value), discard()}`. `el` is a checkbox "Keep <what> only in this browser", on by default, only when `BrowserVault.storageOk()` and not stateless. `wrap(value)`: if checked and value non-empty -> `ensureVault()` (throws a message if cancelled), make id `bv:<uuid>`, `POST /api/secrets {id, value}` (panel keeps it in memory), then `BrowserVault.putSecret(id, value)` (rolls back with `DELETE /api/secrets?id=` if the vault write fails), return the id; the form then submits the id instead of the secret. `discard()` removes the secret from panel and vault if the later save failed. | README ("Tokens and passwords too"): the panel stores only the `bv:<id>` reference in its state; the value lives in the encrypted browser vault and is re-registered into panel memory on unlock. Two-phase with rollback keeps panel memory and vault consistent. | In stateless mode the option is hidden because everything is already in the browser. Login passwords are not covered (the panel must check them). |
| `passphraseDialog({create, title})` (2524-2553) | Modal asking passphrase (twice when creating). Create: `BrowserVault.create` (min 8 chars); else `unlock`. Resolves true/false; closing the modal resolves false. Explanatory text differs for stateless vs. servers-only vault. | Passphrase never leaves the browser (text says so). | |
| `restorePrivateServers()` (2556-2574) | After unlock: push all vault secrets (`POST /api/secrets {items}`), ask `/api/secrets/referenced` which ids the panel still uses and delete the unused ones from the vault (garbage collection), then `POST /api/servers/private` for each vault server the panel lacks, then `loadServers()`. Returns an error list. | The panel holds browser-only items in memory only, so after restart/sign-in they must be re-supplied. | Failures are reported as one toast (`Could not reconnect: ...`). |
| `ensureVault()` (2577-2585) | If unlocked: true. Else check storage, `passphraseDialog` (create or unlock), `restorePrivateServers`, true. | Single entry point used by `secretOption.wrap`, `addServerDialog`, remove/edit of private servers. | |
| `unlockBrowserServers()`, `lockBrowserServers()`, `forgetBrowserServers()`, `changeVaultPassphrase()`, `vaultBanner()` (2587-2623) | Unlock (+toast with counts, re-render); lock (`POST /api/servers/private/lock` then `BrowserVault.lock()`); forget (confirm, tell panel to drop, `BrowserVault.forget()` removes the localStorage blob); change passphrase (re-derives the key with a new salt and re-encrypts everything: `BrowserVault.changePassphrase`); banner "N servers kept in this browser and locked" with Unlock, shown to admins when pending. | "Locked" means the panel no longer has the secrets in memory; the encrypted blob stays. | `changeVaultPassphrase` verifies the old passphrase by decrypting the existing blob first. |
| `addServerDialog()` (2625-2702) | Two-step modal. Step 1: where to keep it (browser or panel; default browser; panel forced when stateless or storage unavailable), name, SSH port, address, username (default `ec2-user`), key, file manager root. Step 2: `POST /api/servers/probe {host, port}` returns the host key `fingerprint`; user must tick "I have verified". Add: browser-only -> `ensureVault()`, `id = 'b-' + uuid`, `POST /api/servers/private`, then `BrowserVault.put({...body, useSudo: true})` (rolls back the panel entry with DELETE if the vault write fails); panel -> `POST /api/servers`. Then reload list, select the server, toast with OS/user, warn if no passwordless sudo, run `POST /api/apps/sync` in the background to restore apps already deployed on that server, go to the dashboard. | Host key pinning from the first probe (the server stores `hostKey`). Browser-only default matches README ("Only in this browser (default)"). Order panel-then-vault with rollback: a server the panel accepted but the browser could not save would vanish on the next lock. | `useSudo: true` is hard-coded in the vault record; the panel's real value comes from the connect test. |
| `editServerDialog(sv)` (2704-2748) | Edit name/address/port/user/root/sudo; re-verify the host key (shows "still presents the pinned key" or a new confirm box); optionally replace the key. Private servers: requires unlocked vault, merges into the vault record (keeps old key and passphrase if none supplied) then `POST /api/servers/private` and `BrowserVault.put`; shared: `PUT /api/servers`. | Editing a browser-only server must update both the panel's memory copy and the encrypted browser record. | A changed host key requires explicit confirm. |
| `pageServers()` (2751-2830) | Cards for the local machine and every SSH server (status, user@host:port, key fingerprint, pinned host key, sudo flag, last error, last test). Buttons: Open (select + dashboard), Test (`POST /api/servers/test {id}` shows latency, OS, sudo), Edit, menu (terminal, files, copy SSH command, copy host key, remove). "Test all" runs sequentially. `serverTestResults` is module-level so the last test result survives re-render. Vault buttons: Lock browser servers, Change vault passphrase, Forget all. Remove: panel -> `DELETE /api/servers?id=`, private -> `DELETE /api/servers/private?id=` plus `BrowserVault.remove`. | | A footer note explains where keys are stored depending on `features.vault` (`env` -> `PANEL_SECRET`) and stateless. |

##### Flow: adding a server (panel vs browser-only)

```mermaid
flowchart TD
  A["Add server dialog, step 1"] --> B["choose where: browser or panel"]
  B --> C["fill name, address, user, key, root"]
  C --> D["Next: POST /api/servers/probe"]
  D --> E["show fingerprint, user ticks verified"]
  E --> F{"where?"}
  F -->|panel| G["POST /api/servers with key and hostKey"]
  F -->|browser| H["ensureVault: unlock or create"]
  H --> I["POST /api/servers/private id b-uuid"]
  I --> J["BrowserVault.put encrypted record"]
  J -->|fails| K["DELETE /api/servers/private, show error"]
  J -->|ok| L
  G --> L["loadServers, select new server"]
  L --> M["toast OS and user, sudo warning"]
  M --> N["POST /api/apps/sync restore deployed apps"]
  N --> O["go to dashboard"]
```

1. Dialog 2625; default `where` browser, forced to panel for stateless (2640) or no storage (2641). 2. Probe 2669. 3. Final submit 2678-2701; browser branch 2687-2691; panel branch 2692. 4. Sync 2698.

#### Users, audit (app.js:2832-2945)

| Name | What it does | Why | Why not / limits |
|---|---|---|---|
| `pageUsers()` (2833-2882) | `GET /api/users`; strip counts admins and 2-step users; warning for admins without 2-step; table with role, 2-step, last sign-in/open sessions, created. Actions: Reset password (`POST /api/users/password`), menu: Activity (opens audit filtered via `sessionStorage['audit.user']`), Change role (`/api/users/role`), Sign out everywhere (`/api/users/signout`), Reset 2-step (`/api/users/2fa/reset`), Delete (`DELETE /api/users?id=`). Own row excludes role change/delete/sign-out. Add user: username (2-32 of letters, digits . _ -), password >= 10, role viewer/admin. | Admins can run commands on servers, hence the 2-step nudge. | Hidden in loginless mode (no accounts). Rules are enforced server-side, text only. |
| `auditGroup(a)`, `auditLabel(a)`, `auditAgo(ms)` (2886-2900) | Map action names to groups (sign-in: `login|logout|setup|two_step|password|user_`; files; containers `docker|compose|registry`; databases `db_|mysql_`; else "Server & apps"), prettify `snake_case`, relative time ("3 min ago" then date). `auditAgo` is also used by the servers and users pages. | | Group by prefix means a new action name must follow the prefix convention to be grouped. |
| `pageAudit()` (2901-2945) | `GET /api/audit?limit=500` every 10 s, filters by group, user, server and text, strip for failed sign-ins in the last 24 h ("Show them"), table capped to 100 rows with "Show all", "Download CSV" (client-side Blob, quotes escaped by doubling `"`). | The CSV is built in the browser from the filtered rows, so what you see is what you export. | Only the latest 500 entries are fetched. |

### public/browservault.js

**Role.** Client-side encrypted storage in `localStorage` for (1) servers marked "only in this browser", (2) secrets typed into panel forms (`bv:<id>`), and (3) in stateless mode the panel's whole configuration (`state`). Crypto functions are pure so they run under node (`test/browservault.test.js`, exported via `module.exports`).
**Collaborators.** `app.js`: `passphraseDialog`, `ensureVault`, `restorePrivateServers`, `secretOption`, `reclaimState`, `pullState`, `noteState`, `runGate`, `lockPanel`, `addServerDialog`, `editServerDialog`, `pageServers`.
**Data it owns.** localStorage key `panel.servers.v1` (BV_KEY, line 11) holds the blob; in memory the unlocked object keeps `_servers`, `_secrets`, `_state`, `_key`, `_salt`, `_iter`.

Blob (stored JSON, produced by `bvSeal`, line 30):

| Field | Meaning |
|---|---|
| `v` | 1 (format version) |
| `kdf` | `"PBKDF2-SHA256"` (informational) |
| `iter` | PBKDF2 iterations, `310000` (BV_ITER, line 12), read back on unlock so a future change of the constant keeps old vaults readable |
| `salt` | base64 of 16 random bytes |
| `iv` | base64 of a fresh 12-byte AES-GCM IV for each save |
| `ct` | base64 AES-256-GCM ciphertext (includes the auth tag) |
| `count`, `scount`, `st` | **Unencrypted** counters: number of servers, number of secrets, 1 if a state is present. Used for the "N servers locked" banner without the passphrase. |

Plaintext shape (inside `ct`): `{ servers: [ {id, name, host, port, username, fileRoot, hostKey, privateKey, passphrase, useSudo...} ], secrets: { "bv:<uuid>": "<value>" }, state: null | { data, key, rev } }`. The first-ever version stored just an array of servers; `bvOpen` and `bvSeal` accept both (lines 27, 42).

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `bvB64.enc/dec` (15-18) | base64 of bytes; `enc` chunks 0x8000 bytes per `String.fromCharCode.apply`. | Chunking avoids "Maximum call stack size exceeded" with large states. | |
| `bvDeriveKey(passphrase, salt, iter)` (20-23) | `importKey('raw', passphrase, 'PBKDF2')` then `deriveKey` to AES-GCM 256, `extractable: false`, usages encrypt/decrypt. | Header comment: after unlocking only the derived non-extractable key is kept, never the passphrase. Non-extractable means JS (or an XSS) cannot export the key bytes, only use it while the page lives. | 310000 PBKDF2-SHA256 iterations follows the order of magnitude of current OWASP guidance (inferred); no Argon2 because Web Crypto does not offer it. Weak passphrases remain weak (min length 8 only). |
| `bvSeal(data, key, salt, iter)` (26-31) | Normalises data (array -> `{servers, secrets:{}, state:null}`), random 12-byte IV, AES-GCM encrypt of JSON, returns the blob. | Fresh IV every time (test "every seal uses a fresh IV") because AES-GCM breaks if an IV repeats with the same key. | `count/scount/st` are plaintext metadata (leaks how many servers exist). |
| `bvOpen(blob, passphrase)` (34-44) | Validates the blob (`v === 1`, salt, iv, ct present else "Unsupported or damaged vault"), derives the key from the stored salt/iter, decrypts; failure throws `Wrong passphrase`; returns `{servers, secrets, state, key, salt}`. | GCM authentication fails for both a wrong passphrase and tampering, which are indistinguishable (and the message says "Wrong passphrase"). | Cannot tell tampering from wrong passphrase. |
| `bvRead/bvWrite/bvStorageOk` (47-49) | Guarded localStorage access (try/catch). `bvStorageOk` also requires `crypto.subtle` and `crypto.randomUUID` (secure context) and writes/removes a probe item `panel.probe`. | localStorage can be blocked/full; Web Crypto exists only on HTTPS or localhost. | Plain HTTP over a LAN address disables the vault features (the UI explains). |
| `BrowserVault` (52-125) | Singleton. Queries: `storageOk`, `exists`, `count`, `secretCount`, `hasData`, `hasState`, `unlocked` (key present), `list()` (copies), `get(id)`, `secrets()` (copy), `getState()` (`structuredClone`). Mutations (all throw `Vault is locked` without a key and re-save): `create(pass)` (min 8 chars, storage check, new random 16-byte salt, empty vault), `unlock(pass)`, `lock()` (nulls everything), `setState`, `putSecret`, `removeSecrets(ids)` (saves only if something changed), `put(rec)` (upsert by id), `remove(id)`, `changePassphrase(old, new)` (verifies old via `bvOpen`, new salt, re-saves), `forget()` (lock + remove key from localStorage), `_save()` (seal then write, throws `Could not save to this browser (storage full or blocked)`). | A single encrypted blob keeps writes atomic (one `setItem`); every mutation re-encrypts the whole blob. | Whole-blob rewrite means a state of a few MB is re-encrypted on every change (hence the 400 ms debounce in `pullState`). Two tabs writing concurrently can overwrite each other (last write wins; no cross-tab lock). `changePassphrase` on an unlocked-but-missing blob only re-derives (no old-pass check). |

##### Flow: vault create / unlock / use

```mermaid
flowchart TD
  A["feature needs the vault"] --> B{"unlocked in memory?"}
  B -->|yes| Z["use BrowserVault API"]
  B -->|no| C{"storageOk?"}
  C -->|no| D["toast: needs HTTPS or localhost"]
  C -->|yes| E{"blob exists in localStorage?"}
  E -->|no| F["passphraseDialog create, min 8 chars, confirm"]
  F --> G["random salt, PBKDF2 310000, key in memory, save empty blob"]
  E -->|yes| H["passphraseDialog unlock"]
  H --> I["bvOpen: derive key, AES-GCM decrypt"]
  I -->|fail| J["Wrong passphrase shown in dialog"]
  I -->|ok| K["servers, secrets, state loaded in memory"]
  G --> L["restorePrivateServers: send secrets and servers to panel memory"]
  K --> L
  L --> Z
```

1. `ensureVault` app.js:2577. 2. `BrowserVault.create` browservault.js:65, `unlock` 73. 3. `restorePrivateServers` app.js:2556.

### public/cronlib.js

**Role.** Pure functions (no DOM, node-testable via `test/cronlib.test.js`) that convert crontab text to a list of entries and back, describe schedules in English, build and check schedules, and compute the next run time. The crontab is managed as a whole text through `/api/cron`; the panel never keeps a separate job database.
**Collaborators.** `pageCron()` in app.js; the server validates again.
**Data it owns.** Entries: `{kind:'job', schedule, command, enabled, note, _raw, _orig, _noteRaw}` or `{kind: 'env'|'comment'|'blank'|'other', raw}`.

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `CRON_SPECIAL`, `FIELD_LOOSE`, `FIELD_STRICT`, `DAYS`, `DAY_ABBR`, `pad` (5-10) | Constants. LOOSE accepts what crontab accepts (digits, `* , / - ? L W #` and letters); STRICT looks like a numeric/3-letter schedule field. | Two strictness levels (below). | |
| `parseJob(text, strict)` (13-22) | `@macro command` or five fields + command; returns `{schedule, command}` or null. Strict mode requires fields to look like schedule fields and minute/hour to start with digit or `*`. | Strict is used for commented-out lines: `# 0 3 * * * cmd` is a switched-off job, but prose like "# note this is a long comment ..." must stay a comment. | A commented line that happens to look like a schedule becomes a (disabled) job. |
| `mkJob(job, enabled, raw)` (25-29) | Keeps the original line `_raw` and a snapshot `_orig`. | "A job keeps its original line: written back untouched when nothing about it changed" so spacing and odd formatting survive. | |
| `parseCrontab(text)` (32-60) | Splits lines (CRLF normalised, trailing empty dropped); classifies blank, commented job, comment, env assignment `NAME=value` (kept as `env`), job, other. A comment directly above a job becomes that job's `note` (unless it looks like the standard header `# m h ...`). | Notes are stored as a comment line above the job, which is plain crontab, so no sidecar data. | A comment that precedes a job is always taken as its name. |
| `formatCrontab(entries)` (62-74) | Unchanged jobs are emitted from `_raw` (and `_noteRaw`); changed or new jobs are formatted as `# note` + `[# ]schedule command`; other entries emit `raw`. Non-empty output ends with newline. | Minimal diff: untouched lines stay byte-identical. | |
| `weekday(v)` (76) | Day name from number or 3-letter name. | | |
| `describeCron(schedule)` (79-100) | English text for macros and common shapes (every N minutes/hours, hourly, daily, weekday, weekend, monthly), else `Custom: <expr>`. | Readability in the table. | Only common shapes. |
| `buildSchedule(o)` (103-121) | Form choices -> expression with clamped values (`monthly` day 1-28, hours 0-23...). | Day-of-month clamp 1-28 avoids "never runs in February". | |
| `checkSchedule(s)` (124-131) | `''` if a macro or 5 fields of allowed characters, else an error message. | Early feedback before the server rejects. | Does not verify numeric ranges (server's crontab does). |
| `escapeCommand` / `unescapeCommand` (134-135) | `%` -> `\%` (applied twice to handle adjacent `%%`), and back. | In a crontab a bare `%` means newline, so `date +%F` must be `date +\%F`; the form shows plain text. | |
| `inferPreset(schedule)` (138-151) | Reverse of `buildSchedule` for the edit form; unknown shapes -> `custom`. | Editing a job re-opens the right preset. | |
| `fieldSet(text, min, max, names)` (157-174) | One field -> Set of allowed values (lists, ranges, steps, names); null for unsupported syntax. Sunday 7 -> 0. | Next-run preview. | `L W # ?` unsupported. |
| `nextRun(schedule, now)` (176-206) | Next firing after `now`, both in "wall-clock" form (a `Date` whose UTC fields hold the server's local time, so no time zone maths). Day match follows cron: both day fields restricted means OR. Searches up to 5 years of days. `@reboot` -> null. | "wall-clock arithmetic ... so no time zone is involved" (comment 154): the panel asks the server for its local time (`now.wall`) so the preview is in the server's zone. | Leftover unused variables `domAny/dowAny` (`void`ed). DST transitions are ignored. |
| `describeNext(next, now)` (208-218) | "in 5 min", "in 2 h 10 min", "today 14:00", "tomorrow 03:00", "Mon 03:00", "12 Jan 03:00". | | |

### public/ports.js

**Role.** Pure helpers (node-tested in `test/ports.test.js`) for the Docker `Ports` text, listening sockets and firewall exposure.
**Collaborators.** `portCell`, `urlsForPortLines`, `pageNetwork` (app.js); `exposure/firewallAllows` are used by `security.js` (not in this part).
**Data it owns.** Socket rows `{proto, port, scope: 'public'|'private'|'local', addresses[], process, pid, service, sensitive}`.

| Name | What it does | Why | Why not / limits |
|---|---|---|---|
| `PORT_ENTRY`, `parsePublishedPorts(text)` (7-28) | Parses `bind:hostPort[-end]->containerPort/proto` comma lists; keeps TCP only; merges IPv4/IPv6 duplicates by `hostPort:containerPort` (a duplicate that is non-local makes the entry non-local); entries that don't match (e.g. `9000/tcp`) go to `other`. | `docker ps` prints each published port twice (`0.0.0.0` and `[::]`). | UDP ports are skipped (no URL to open). Port ranges only keep the container start. |
| `portUrl(p, host)` (31-37) | `http(s)://host:port/` or null if the host does not look like a hostname/IP. https for 443/8443. | Host comes from user setting; validated so nothing weird ends up in an `href`. | Guess of scheme. |
| `WELL_KNOWN`, `SENSITIVE_PORTS` (42-45) | Port to service name; ports that should rarely be public (SQL Server, Docker API 2375, RDP, Postgres, VNC, Redis, Elasticsearch, Memcached, MongoDB, MySQL). | Drives the "exposed" badge. | |
| `socketScope(local)` (47-57) | Splits `host:port` (IPv6 brackets, `%iface` stripped) and classifies: `127.*`, `::1`, `localhost` = local; RFC1918, 169.254, ULA `fc/fd`, `fe80` = private; else public. | | CGNAT 100.64/10 is treated as public. |
| `mergeSockets(list)` (59-72) | One row per (proto, port, process, scope), addresses merged. | IPv4 and IPv6 listeners of the same program become one row. | |
| `FW_SERVICES`, `firewallAllows(fw, port, proto)` (75-85) | firewalld service names -> ports and range matching; unknown service names are ignored. No firewall running -> allowed. | | Unknown services may open ports unseen. |
| `exposure(sockets, fw)` (88-92) | Public sockets marked `open`/`blocked`/`unfiltered`, riskiest first. | Used by the Security page. | |

### public/pins.js

**Role.** Pure group/item operations for pinned files and folders (Files page) and the validator used server-side. Shared between browser and node (tested in `test/pins.test.js`, `test/filepins.test.js`).
**Data it owns.** `groups = [{name, items:[{path, type:'dir'|'file', label}]}]` keyed by **real** server paths. `PIN_LIMITS = {groups: 20, itemsPerGroup: 100, name: 40, label: 60, path: 512}`; default group `Pinned`.

| Name | What it does | Why | Why not / limits |
|---|---|---|---|
| `cloneGroups`, `baseName` (9-10) | Deep copy; last path segment. | All functions return new arrays (no mutation) so UI state is replaced atomically. | |
| `pinsHas/pinsFind/pinsCount` (12-14) | Lookup by path. | | |
| `pinsAdd(groups, groupName, item)` (17-24) | Removes any existing pin of that path, then appends to the named group (created if missing, default `Pinned`). | A path can only be pinned once, re-pinning moves it. | |
| `pinsRemove` (26-28) | Removes by path from all groups. | | |
| `pinsMove(groups, path, toGroup, beforePath)` (31-38) | Moves an item to a group before `beforePath` (or at the end); no-op if the item or group is missing. | Backs drag-and-drop. | |
| `pinsAddGroup` / `pinsRenameGroup` / `pinsDeleteGroup` / `pinsRenameItem` (40-58) | Group management. Names must be non-empty and unique case-insensitively (throw with a message). Item rename sets `label`. | | |
| `pinTitle(item)` (61) | `label` or base name. | | |
| `pinsValidate(input)` (64-88) | Checks list shape, limits, names (no NUL/CR/LF), duplicate group (case-insensitive) and duplicate path, path must start with `/`, no `..` segment, no control characters; normalises (strip trailing `/`, `type` forced to `dir`/`file`). Throws errors fit to show. | The browser sends the whole list in `PUT /api/files/pins`; the server runs the same function, so the rules cannot drift. | Validation is purely lexical (does not check the path exists). |

### public/cheatsheet.js and the "what does this button run" design

**Role.** (1) `CHEATS`: static data, 22 sections (system, processes, services, logs, files, perms, network, firewall, ssh, packages, nginx, tls, php, node, docker, git, db, backup, cron, security, trouble, panel) of `[command, description, flags]` for Amazon Linux 2023 (190+ commands per README). Flags: `d` = changes or deletes things ("careful" badge), `p:<page>` = the panel has a button for it (links to `#/<page>`). (2) `pageCheatSheet()` (line 287): search box (matches command, description, section title), "only things the panel can do with a button", category pills (one category at a time; while searching all matches from all categories), per-row Copy and, for admins with `features.exec`, an open-in-Terminal button (hidden for commands with placeholders `<`/`...`, dangerous ones, and interactive or endless ones such as `tail -f`, `less`, `nano`, `top`, `docker exec -it`, `crontab -e`, `ssh`, `scp`, `reboot`). Open-in-Terminal stores the command in `sessionStorage['cheat.prefill']` and navigates to `#/terminal`; `pageTerminal` consumes it (it never auto-runs).
**Why this design.** Two complementary mechanisms (README "Cheat sheet and what does this button run?", commit 9803e7f): the `cmd:` property on buttons shows the exact command(s) on hover/focus (see `commandTips`), and the cheat sheet is the searchable reference. `test/cheatsheet.test.js` guards them: every `p:` flag must name an existing `NAV` id, risky commands (`rm -rf`, `docker system prune`, `dnf -y remove`, `migrate --force`, `kill -KILL`, `certbot delete`, `sudo reboot`) must carry the `d` flag, and each page script must contain at least N `cmd:` tooltips (app.js 25, deploy.js 15, ...) plus a `k === 'cmd'` branch in `h()` and a `.cmdtip` rule in style.css.

**Tooltip conventions (the text of `cmd`).**

| Text starts with | Tooltip header | Meaning |
|---|---|---|
| `panel:` | Panel action (no command runs on the server) | Only changes the panel's own data (pins, thresholds, saved logins). |
| `sql:` | SQL sent to the database | Used by the database pages. |
| `SFTP ...` line | Runs on the server (no `$` prefix on that line) | File operations use SFTP, with the equivalent shell command in a `# same as:` comment. |
| `browser:` | (not special-cased) | Vault operations in this browser; shows as an ordinary command (cosmetic). |
| anything else | Runs on the server | Each line prefixed with `$ `, `#` lines left as comments. Multi-line `\n` gives several commands (e.g. the dnf check-update pair). |

```mermaid
flowchart TD
  A["button built with h and cmd prop"] --> B["data-cmd and aria-description set"]
  B --> C["user hovers or focuses button"]
  C --> D["document listener finds closest data-cmd"]
  D --> E{"prefix?"}
  E -->|panel| F["header: panel action, text without prefix"]
  E -->|sql| G["header: SQL sent, text without prefix"]
  E -->|other| H["header: runs on the server, lines prefixed with dollar"]
  F --> I["position below or above, clamp to viewport"]
  G --> I
  H --> I
  I --> J["hide on mouseout, mousedown, scroll, Escape, focusout"]
```

1. Property handled at app.js:12. 2. Tooltip code app.js:35-58. 3. CSS style.css:192-194.

### Gotchas and invariants

- **No innerHTML, ever.** All content goes through `h()` (text nodes) so server data cannot inject HTML. Keep new pages on `h()`; use `textContent` for raw text.
- **`api()` is the only way to talk to the panel**, except `rawState()` (state endpoints, must bypass the retry/`noteState` logic) and the raw `fetch('/api/session')` in `reopenSession` (avoids recursion through `api`'s 401 branch). Always send `X-Panel-Request: 1` (CSRF guard). Download links must be built with `withServer()`.
- **New global (non server-scoped) API route** must be added to `GLOBAL_API` (app.js:79).
- **Single retry**: both the 409 and the 401-loginless paths retry exactly once (`_retried`); keep that to avoid loops.
- **Lock order:** `lockPanel` calls `BrowserVault.lock()` before `POST /api/state/clear` so `noteState` does not treat the cleared state as a wipe and reclaim it again (app.js:344). Sign-out also locks the vault first (app.js:354, 521).
- **`reclaimState` and `reopenSession` are single-flight** (`stl.reclaiming`, `reopening`); parallel poll requests all fail at once after a panel restart.
- **Pollers must register through `poll()`/`onLeave()`** or they will leak across navigation; `render()` runs all `cleanups` first. Modals with their own loops (stats modal) must stop themselves when the modal disappears.
- **What is not persisted by the panel:** in stateless mode nothing; browser-only servers and `bv:` secrets live only in the encrypted blob and in panel memory while unlocked; the passphrase and the derived key are never stored (key only in memory, non-extractable); the pin groups, cron entries, etc. are stored by the panel (server side), not the browser. Terminal output blocks and Docker shell output live only in JS memory (`termSessions`) and disappear on reload; history is in `sessionStorage` and disappears with the tab.
- **Vault blob counters (`count`, `scount`, `st`) are plaintext** by design (banner without passphrase); never put anything sensitive in them. Always create a new IV per save; never reuse the key with a repeated IV. Keep the blob format (`v: 1`, `iter` stored) backward-readable: `unlock` trusts the stored `iter`.
- **Secrets two-phase pattern**: `secretOption.wrap` writes to the panel first, then the vault, and rolls the panel entry back if the vault write fails; the form must call `discard()` if the final save fails (`loginForm` does at app.js:1264).
- **Test coupling**: `test/cheatsheet.test.js` greps app.js for the literal `{ id: 'x', label: '...', icon` pattern in `NAV` and for `k === 'cmd'`; `test/browservault.test.js`, `cronlib`, `ports`, `pins` load these files in node (they must keep `if (typeof module !== 'undefined') module.exports = ...` and stay DOM-free).
- **Role checks in the UI are cosmetic**: `admin: true` in `NAV`, `isAdmin` checks and hidden buttons do not protect anything; the server enforces roles per route. In loginless mode the `users` page and account links are hidden (`render`, app.js:504, 517).
- **Known quirks (not bugs to rely on):** `confirmDialog`/`promptDialog` detect a closed modal by "no `.modal-bg` in the document"; the file editor prepends Save with `document.querySelector('.modal .actions')`; `RISK_TEXT[base] ? '' : ''` (app.js:888) is dead code; chart colours are hard-coded; `browser:` tooltip prefix is not special-cased.


## Part 7 - Frontend feature pages

This part documents the feature pages of the vanilla-JS frontend: Deploy, Domains, DNS & Email, MySQL, Databases, Backups, Laravel, Security and SSH. They are plain `<script>` files (no modules, no bundler) that share one global scope with `public/app.js`. Every page is a function `pageXxx()` that returns a DOM element; the router in `app.js` (`render()`, `routeArgs()`) calls it and tears down whatever the previous page registered with `poll()`/`onLeave()`. `app.js` itself is documented in another part; only the helpers these pages depend on are summarised here.

### 7.0 Shared conventions (read this first)

#### Script load order and the shared global scope

`public/index.html:13-29` loads: `ports.js, cronlib.js, pins.js, browservault.js, app.js, deploy.js, domains.js, dns.js, laravellog.js, laravel.js, databases.js, backupcover.js, backups.js, security.js, cheatsheet.js, sshconfig.js, mysql.js`. Because they are classic scripts, every top-level `function`/`const` becomes a shared global, and **a later script silently overrides an earlier function declaration of the same name**.

| Provided by | Used by the pages in this part |
|---|---|
| `app.js` | `h` (element builder, `app.js:7`), `api` (`:85`), `withServer` (`:80`), `toast`/`fail` (`:109`/`:114`), `modal` (`:116`), `confirmDialog` (`:130`), `promptDialog` (`:146`), `act` (`:164`), `sortable` (`:171`), `dataTable` (`:183`), `actionMenu` (`:211`), `itemCard` (`:232`), `poll`/`onLeave`/`cleanups` (`:372-389`), `pageHeader` (`:547`), `secretOption` (`:2499`), `fmt`, `state`, `currentServer`, `routeArgs`, `render` |
| `deploy.js` (this part) | `tabs`, `copyRow`, `kv`, `shortSha`, `ago`, `duration`, `isAdminUser`, `deployBadge`, `logModal`, `locationField`, `phpSwitchBox` - **used by every other page file** |
| `ports.js` / `cronlib.js` | `SENSITIVE_PORTS`, `WELL_KNOWN`, `exposure` (security.js); `describeNext` (backups.js) |
| `laravellog.js`, `backupcover.js` | pure parsers used by `laravel.js` and `databases.js`/`backups.js` |

Helper semantics every page relies on:

- `h(tag, props, ...children)` builds DOM with `textContent`/`createTextNode` only (no `innerHTML`), so values from the server or from users are never parsed as HTML (`app.js:2`). A prop named `cmd` does not become an attribute that does anything: it sets `data-cmd`, and a global tooltip (`app.js:35-58`) shows it on hover/focus as "Runs on the server" (or "Panel action" for `panel:` text, or "SQL sent to the database" for `sql:` text). This is why nearly every button in these files carries a `cmd:` string: it is the "what will this actually do" disclosure of the whole UI. The strings are documentation for the user, **they are not executed by the frontend**.
- `act(btn, fn)` wraps a click handler: disables the button while `fn` runs, shows errors with `fail()` (toast), re-enables it in `finally`. It does not catch for the caller, so handlers that must keep a dialog open on error (forms) catch inside themselves and show the message in an inline `.alert.crit`.
- `api(path, {method, body, raw})` always sends `X-Panel-Request: 1` (CSRF header the server demands on every non-GET, `server/index.js:1395`) and appends `?server=<id>` via `withServer()` **unless** the path matches `GLOBAL_API` (`app.js:79`: session, setup, login, account, users, audit, servers, alerts/thresholds, **mysql**, **dns/accounts|zones|records**, **mail**). That is why the MySQL, DNS-record and mail endpoints carry no `server` (they are tied to a saved connection or a Cloudflare account, not to the selected SSH server) whereas `/api/dns/subdomain(s)` and `/api/dns/health` (which touch the managed server's nginx and IP) *do* get `?server=`.
- `poll(fn, ms)` runs `fn` immediately and then every `ms` while the browser tab is visible, and registers its stop function with `onLeave` so the router cancels it when the route changes. Errors go to the connection banner (`setBanner`), not to a toast.
- `modal(title, content, {wide, actions, beforeClose})` returns its own `close` function; most dialogs in these files are written as `const close = modal(...)` *after* the button handlers that reference `close` (the handlers run later, so the temporal-dead-zone is never hit).
- `GLOBAL_API` also explains why `window.location.href = '/api/mysql/export?...'` works for a download: it is a plain GET navigation, so no CSRF header is needed.

#### Known global-name collision (important)

> **Fixed (commit f96f738).** The Databases page versions are now named `dbUserDialog`, `dbExportDialog` and `dbImportDialog`, and `test/globals.test.js` fails on any duplicate top-level name across `public/*.js`. The text below describes the bug as it was found; in the function tables read `userDialog` / `exportDialog` / `importDialog` under `databases.js` as the `db...` names.

`databases.js` and `mysql.js` both declare top-level `userDialog`, `exportDialog` and `importDialog` with **different signatures**:

| Name | `databases.js` (MariaDB/PostgreSQL page) | `mysql.js` (MySQL workspace) |
|---|---|---|
| `exportDialog` | `(engine, name)` at `databases.js:200` | `(id, db, tables)` at `mysql.js:281` |
| `importDialog` | `(engine, name, done)` at `databases.js:209` | `(id, db, done)` at `mysql.js:292` |
| `userDialog` | `(engine, ov, done)` at `databases.js:146` | `(id, databases, done)` at `mysql.js:348` |

`mysql.js` loads last (`index.html:29`), so its declarations win for the whole page. Consequence (verified by reading, not by running a browser): on the **Databases page** the *Export*, *Import…* and *New user* buttons call the MySQL-workspace versions with the wrong arguments (for example `exportDialog('mysql', 'mydb')` makes `tables.map` throw a `TypeError`; `importDialog('mysql', name, reload)` posts to `/api/mysql/import` with id `mysql`). The Databases-page flows documented below describe what the `databases.js` code is *written* to do. A maintainer fixing this should rename one set (for example `dbExportDialog`) or wrap each file in an IIFE. No test covers it (`test/databases.test.js` tests the server library only).

---

### 7.1 `public/deploy.js` - Deploy pages (751 lines)

**Role.** The Deploy section: the app list (tab "Apps"), the list of adopted Laravel apps (tab "Laravel apps", rendered by `laravelCard` from `laravel.js`), server readiness (tab "Server setup": tools + memory/swap), and the per-app detail page with tabs Overview / History / Releases / Environment / Settings / Service logs. It also hosts the **shared helper set** used by all other page files (see 7.0). **Collaborators.** Calls `deploy.js`/`domains`/`swap` routes in `server/index.js:552-565, 688-810`; uses `laravelCard`/`pageLaravelDetail` (laravel.js), `secretOption`, `dataTable`, `poll`, `modal`.

**Data it owns / handles.**

- App record as returned by `GET /api/apps` (`deploy.publicApp`): `id, name, repoUrl, branch, framework, mode ('service'|'static'|'php'), port, unit, baseDir, installCmd/buildCmd/startCmd/releaseCmd/afterCmd (overrides, empty = framework default), effective{install,build,start,releaseCmd,...}, healthPath, healthHost, healthTimeout, healthStrict, keepReleases, runAs, extraPath, spa, outputDir, sharedPaths, authType ('none'|'token'|'key'), tokenUser, hasGitSecret, envNames[], webhookEnabled, lastDeploy{status,commit,startedAt}, deploying`. Secrets (git token/key, env values, webhook token) are **never** in the list payload; env values come only from `GET /api/apps/env` (admin, audited) and the webhook URL only inside `GET /api/apps/detail` for admins.
- Deploy record: `id, kind, trigger ('manual'|'webhook'), ref, commit, message, status ('running'|'success'|'failed'|'rolled_back'|'interrupted'), user, startedAt, finishedAt`.
- Job log record from `GET /api/jobs/log`: `{text, offset, done, deploy?}` (offset-based incremental tail).
- Browser-side: `localStorage['app.baseDir']` (last chosen apps folder from the fixed list), module variable `PRESET_LIST` (framework presets cached once per page load).

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `shortSha`, `ago`, `duration`, `isAdminUser` (`:5-14`) | 7-char commit, "5m ago" text from ISO or ms, "12s" between two ISO times, `state.user.role==='admin'`. | Tiny shared formatters; declared here and reused by domains/laravel/backups (their header comments say "Uses helpers from deploy.js"). | Load order dependency: a page file loaded before `deploy.js` would break. `ago` clamps negatives to 0 (clock skew). |
| `deployBadge(status)` (`:16`) | Coloured badge; `running` gets a spinner; unknown/undefined shows "never deployed". | One place maps deploy statuses to colours. | `status` values not in the map are shown raw. |
| `tabs(defs, initial, onSelect)` (`:23`) | Builds a tab strip + body. On select: runs the previous tab's cleanups, renders the new tab inside `try/catch` (a render error becomes a `.notice` instead of killing the page), and **captures only the pollers registered while this tab rendered**: `mark = cleanups.length` before `render()`, then `cleanups.splice(mark)` into `tabCleanups`. Returns an element with `.select(id)` and `.setLabel(id, text)`. | A tab that starts a `poll()` (logs tabs) must stop it when the user switches tab, but the page-level pollers (registered earlier, below `mark`) must keep running. `setLabel` lets list pages show counts ("Apps (4)") after async loads. | Only pollers registered *synchronously* during `render()` are captured; a poll started later from an async callback would leak into the page-level list until route change. Tabs are not URL-addressable (state kept in a closure var `tabId`). |
| `copyRow(value, label)` (`:46`) | Read-only input + Copy button using `navigator.clipboard`; falls back to selecting the text and a toast "Press Ctrl+C". | Clipboard API needs a secure context; the panel is often served over plain http on localhost/LAN, so the fallback is real. | - |
| `kv(rows)` (`:51`) | Definition-list grid from `[key, value]` pairs; `null` rows are filtered so callers can write `cond ? [..] : null`. | - | - |
| `phpSwitchBox(needs, installed, onStarted)` (`:56`) | Card offering "Install PHP x.y": picks `needs` if it matches `/^8\.[2-4]$/` else 8.4; maps version to dnf tool id `php82|php|php84`; on click a `window.confirm` explains the global effect, then `POST /api/provision/install {tools:[tool], replacePhp:true}` and opens `logModal`. Also prints the Composer alternative (`config.platform.php`). | The comment says "never silently": Amazon Linux keeps one PHP at a time, so switching changes **every** PHP site. The server checks availability first and changes nothing if it is missing. | Uses native `window.confirm`, not `confirmDialog`. Only 8.2-8.4 are offered. |
| `deployCmd(a)` (`:73`) | Builds the multi-line "what a deploy runs" tooltip from `a.effective` (clone with credentials stripped by `replace(/\/\/[^@/]*@/, '//')`, composer platform check for PHP, install/build, release command, `ln -sfn` switch, restart/reload/health, retention). | The UI promise is "no hidden commands"; this mirrors the pipeline text so the tooltip cannot drift far from reality. | A **description** assembled from settings, not the real command list; the server pipeline is authoritative. |
| `locationField(baseDir, nameInput)` (`:88`) | Select of usual parent folders (`/var/www`, `/srv/apps`, `/srv`, `/mnt`, `/opt`, `/var`) + "Another folder…" text input; writes the chosen value into the hidden-state `baseDir` input and a live preview "The app will be created in <base>/<name>". Remembers the last known choice in `localStorage['app.baseDir']` (try/catch). Default `/var/www` when nothing remembered. | Commit `916029a` added the picker so web apps land where nginx/Apache admins expect; the hint explains "use the mount folder, not the disk device" (the server also rejects `/dev/...`, `deploy.js:~140`). | Custom values are not persisted (only the known list), by design. The stray JSDoc above it ("Live log viewer...") belongs to `logModal` and was left behind. |
| `logModal(title, {url, onDone})` (`:109`) | Modal with a `<pre>` and a status badge; loops `GET {url}&offset=N` every 1 s, appends `r.text`, auto-follows only while the user is within 40 px of the bottom, shows `deployBadge(r.deploy.status)`; when `r.done` and the deploy is not `running` it calls `onDone(r.deploy||null)` and stops. If `r.deploy.hint` starts with `php:` and the deploy failed, renders a `phpSwitchBox` once (guarded by `badge.dataset.hint`). Close button sets `stopped`. | Offset polling lets the viewer reattach to a long job and never re-download the log. One viewer serves three producers: app deploys (`/api/deploys/log`), generic jobs (`/api/jobs/log`: install, swap, backup, re-deploy). | Not a stream (1 s poll, so up to 1 s lag). On a fetch error it prints the message and stops permanently (no retry). The loop also ends if the `<pre>` leaves the DOM (modal closed by backdrop/Escape). |
| `needsQuotes`, `serializeEnv`, `parseEnvLines` (`:135-152`) | `vars` object <-> editable `NAME=value` text. Values containing whitespace, quotes, `#`, backslash, leading/trailing space or newline are written as `"..."` with `\"`, `\\`, `\n` escapes. Parsing accepts `"double"` (unescapes `\"` `\\` `\n`), `'single'` (literal), skips blank lines and `#` comments, and throws `Each line must look like NAME=value: "..."` for a line without `=` or with an empty name. | Round-trips awkward values without data loss; the server stores a vars object, the user edits dotenv text. | Not a full dotenv parser: no `export` prefix, no inline comments, no multi-line quoted blocks other than `\n` escapes. |
| `fmtMb(mb)` (`:156`) | "896 MB" / "1.9 GB". | - | - |
| `addSwapDialog(st, onDone)` (`:159`) | Offers only sizes in `[1024,2048,4096,8192]` that leave **1 GB of disk free** (`diskFreeMb >= mb+1024`); preselects `st.recommendedMb` if offered; `POST /api/swap/create {sizeMb}` then `logModal('Adding swap')`. Toast error if no size fits. | Commit `49ee72f` ("freeze protection on small servers"): a swap file that fills the disk would trade one outage for another. | One file `/swapfile` only. |
| `swapCard(onChanged)` (`:173`) | Memory/swap card: `GET /api/swap`; usage bars (`bad` >90 %, `warn` >75 %); admin buttons "Add swap…" (only if no panel swap file and total swap <512 MB) and "Remove swap file" (confirm, `POST /api/swap/remove`, log modal); warning when `st.atRisk`; labels foreign swap as "Set up outside the panel; the panel leaves it alone". | The panel only manages the file it created (`swapFile.exists/active`). | Never touches swap partitions or other files. |
| `readinessCard(onChanged)` (`:202`) | "Server setup": `GET /api/provision/status` -> chips for core tools (`git, nginx, certbot`) and runtimes (`node, php, composer, java, maven, dotnet, go, python`) with versions and passwordless-sudo state; an admin clicking a missing chip opens `installDialog([tool])`; header button is "Install missing…" or "Re-check". | One screen answers "can this server deploy anything?"; sudo state is shown because without it deploys cannot create services. | Non-admins see state but cannot install. |
| `installDialog(missing, onFinished)` (`:230`) | Checkbox list of missing tools with a description each; `POST /api/provision/install {tools}` then `logModal('Installing ...')`. Notes "Installs with dnf on Amazon Linux 2023" and to open ports 80/443 in the security group. | Lets the user deselect heavy runtimes; the log is live because dnf can take minutes. | Amazon Linux/dnf only. |
| `loadPresets()`, `TOOL_LABEL`, `MODE_TEXT` (`:243-250`) | `GET /api/presets` once, cached in `PRESET_LIST`; labels and the one-sentence meaning of the three run modes. | Presets live on the server (`server/lib/presets`) so the form and the deploy pipeline cannot disagree. | Cache is per page load; no invalidation. |
| `requirementsBar(preset, tools, onInstalled)` (`:253`) | For the selected framework shows chips for `git` + `preset.tools`; if some are missing and the user is admin, a button installs exactly those (`POST /api/provision/install`, log modal, then refreshes the `tools` object in place via `Object.assign` and redraws). | The new-app form says up front what the server lacks and fixes it in one click ("the new-app form also offers this automatically"). | `tools` comes from `/api/provision/status` loaded once when the dialog opens. |
| `appForm(app, apps, presets, tools)` (`:270`) | Builds the shared create/edit form and returns `{el, read, seal, discard}`. Fields: repository, branch, access type (`none|token|key`), token user, secret textarea, framework picker (grid of preset buttons grouped by `p.group`), mode-specific fields (service: port; static: SPA checkbox + output folder; php: shared folders and, for Laravel, a "run migrations" checkbox), name + location (new only), command overrides (collapsible), health/releases/user/PATH (collapsible), env textarea (new only). `refresh()` redraws picker, mode fields, placeholders ("default: ..." from the preset) and the requirements bar. `read()` produces the POST/PUT body (rules below). `seal(body)` replaces `gitSecret` with a browser-vault reference when the "keep only in this browser" option is ticked. `discard()` undoes that reference. | One form for both create and Settings so options cannot diverge; `isNew` toggles locked fields (name, baseDir, framework picker disabled: "Framework (fixed after creation)"). Empty commands are **deleted** from the body ("an empty command means use the framework default") so presets keep working when the user clears an override. | Clearing an override on an existing app omits the key, so whether the server drops the stored override on PUT is not visible from the frontend (not verified). Framework cannot change after creation (the picker is disabled when editing). `a.port || suggestPort(apps)` - in Settings `apps` is `[]` so the suggested port is 3000 only if the app has none. |
| `appForm.read` rules (`:372-392`) | `releaseCmd`: sent if typed; else for Laravel `undefined` when "run migrations" is ticked (server default) or `''` (explicitly none) when unticked. Port only for `service`, `spa/outputDir` only for `static`, `sharedPaths` only for `php`. `name`/`baseDir`/`env` only when new; `env` is parsed with `parseEnvLines` (throws on a bad line before any request). `gitSecret` only if non-empty (so editing never wipes a stored secret). | The empty-string vs undefined distinction is how "no release command" differs from "use the default". | `migrate` initial state: checked unless the stored `releaseCmd === ''` (`:286`). |
| `suggestPort(apps)` (`:397`) | First free port from 3000 not used by another app's `port`. | Server rejects duplicates with HTTP 409 (`Port N is already used by another app on this server`); suggesting avoids the error. | Only knows panel apps, not other listeners. |
| `newAppDialog(apps, onCreated)` (`:399`) | Loads presets and tool status (tool status failure is tolerated: `tools=null` hides the requirements bar), shows the form in a wide modal; "Create app" does `POST /api/apps` with `await form.seal(form.read())`; on success closes, toasts "Created X. Click Deploy to publish it." and calls `onCreated(app)`; on error calls `form.discard()` and shows the message inline. | Creating only stores settings; **nothing runs on the server until Deploy** (the button `cmd` says so). Discarding the vault reference on failure avoids orphaned secrets in the browser vault and panel memory. | - |
| `pageDeploy()` (`:415`) | Router for `#/deploy`, `#/deploy/<id>` (-> `pageAppDetail`) and `#/deploy/laravel/<id>` (-> `pageLaravelDetail`). List mode builds the page header (admin: "New app"), a warning `strip`, and `tabs` Apps / Laravel apps / Server setup. | The Laravel list is a tab, not a separate nav item, because it is the same "apps on this server" mental model. | - |
| list `load()` / `draw()` (`:425-470`) | `GET /api/apps` + `GET /api/sites` (the sites call is `.catch`-ed to `{sites:[]}`); builds `where[appId] = [{id,label,https}]` from sites whose root upstream or any route upstream is that app; filter pills (All / Failed / Deploying / No domain, only those with count >0), text filter (shown only when >5 apps), sortable table, per-row "Visit" (only when it has a domain and the last deploy succeeded), "Deploy" (admin, disabled while `x.deploying`) or "Open" (viewer). Preserves search focus across redraws (`hadFocus`). | Shows "where is this app reachable" without a second request per app. Polled every 8 s via `poll(load, 8000)` inside the Apps tab render so the poll stops when switching tab. | Viewers get no Deploy button (server also enforces admin on `POST /api/apps/deploy`). Sorting by `deployedAt` uses the parsed `lastDeploy.startedAt`. |
| `loadFound()` (`:473`) | See flow 7.1.3. | - | - |
| `refreshStrip()` (`:515`) | Parallel `GET /api/provision/status` and `GET /api/swap` (each `.catch -> null`); shows a yellow strip only if a core tool is missing, sudo is absent, or swap is at risk; buttons "Install…", "Add swap…", "Details" (switches to the Setup tab). | The tab layout keeps the list first; warnings only appear when something is wrong (commit `38d5dd8`). | Computed once at page build and after install/swap actions, not polled. |
| `deployNow(app, after)` (`:540`) | `POST /api/apps/deploy {id}` -> `logModal('Deploying X', {url:'/api/deploys/log?id='+deploy.id})`; `after()` on completion. | The POST only *starts* the deploy and returns the record; progress comes from the log viewer. | - |
| `pageAppDetail(id)` (`:546`) | Header (name, repo@branch, state badge, Visit, admin: Deploy now / Restart / Stop|Start) + tabs. `load(rerender)` = `GET /api/apps/detail?id=` (returns `app, status, releases, deploys(30), webhookUrl, sites`) and redraws head and (optionally) tabs. `poll(() => load(false), 10000)` refreshes the header/status without wiping the tab the user is in. | `rerender=false` keeps typed-in forms and scroll position intact during background refresh. | Tab contents built from `data` at render time do not update on the 10 s poll (only the header does) unless a handler calls `load()` explicitly. |
| `drawHead()` (`:562`) | The status badge uses `status.active` (`active|serving` green, `inactive|failed|broken` red); Restart posts `/api/apps/service {id, action:'restart'}`; Stop/Start toggles by the current state. Service buttons only for `mode==='service'`. | Static/PHP apps have no process to restart (nginx/PHP-FPM serve them). | - |
| `overview()` (`:586`) | Failed-deploy alert with "View log"; a first-steps checklist when there are no deploys (Deploy it / Add settings / Give it a domain); service or site facts (`kv`); current release; the webhook card for admins. | "What needs attention first" ordering. | - |
| `webhookCard()` (`:616`) | See flow 7.1.4. | - | - |
| `history()` (`:631`) | Table of the last 30 deploys; admin gets a "Log" button per row (`/api/deploys/log?id=`). | Viewers may see history but not logs (README: viewers cannot reach deploy logs). | Server returns at most 30 records. |
| `releases()` (`:649`) | Table of releases on disk with a "live" badge; admin "Roll back to this" -> `confirmDialog` -> `POST /api/apps/rollback {id, release}` -> `logModal`. Tooltip shows the `ln -sfn` switch. | A rollback is a normal deploy record, so it uses the same log viewer and ends with a health check. | The current release has no button. Only the newest `keepReleases` exist. |
| `environment()` (`:668`) | Non-admin: only variable **names**. Admin: names as chips, textarea disabled until "Reveal & edit" (`GET /api/apps/env?id=` - audited). Buttons: Save (`POST /api/apps/env/save {id, vars}`), "Save & apply now" (save, then `POST /api/apps/env/apply {id}`; for `static` apps the label is "Save & redeploy" and it starts a normal deploy instead because env is baked at build time), Cancel (`lock()` clears the textarea). | Values stay hidden by default so shoulder-surfing and screenshots do not leak secrets; every reveal is audit-logged. Apply writes `shared/.env` + the unit's env and restarts, with a health check, **without** a rebuild. | Variables used at build time (for example `NEXT_PUBLIC_*`) need a redeploy. `PORT` and `NODE_ENV` are panel-managed. |
| `settings()` (`:711`) | Admin: `appForm(app, [], PRESET_LIST, null)` + "Save settings" (`PUT /api/apps` with `env` deleted from the body; toast says whether nginx was regenerated, and `siteWarnings` are surfaced as an error toast) + "Delete app…" (modal with checkbox "Also delete <dir>", `DELETE /api/apps?id=&deleteFiles=1`). Non-admin: read-only `kv`. | When the framework shape changes the server regenerates nginx for domains pointing at the app (`server/index.js:732-748`), hence `sitesUpdated`. Env is edited on its own tab so Settings never round-trips secrets. | Deleting does not remove domains: "Domains that point at this app keep working against its port". |
| `serviceLogs()` (`:733`) | `GET /api/apps/logs?id=&lines=` (journalctl) with 100-1000 lines selector, Follow checkbox polling every 3 s via `poll` (stopped by `tabs` on tab change), keeps the scroll position if the user was at the bottom. | - | Admin only, service mode only (the tab is not even created otherwise). |

#### 7.1.1 New / edit app form

```mermaid
flowchart TD
  A["User clicks New app"] --> B["newAppDialog loads presets and tool status"]
  B --> C["appForm renders picker and fields"]
  C --> D{"Detect framework clicked"}
  D -->|yes| E["POST /api/apps/detect with repo url branch auth"]
  E --> F["server clones to temp folder and inspects"]
  F --> G["framework set and form refreshed"]
  G --> H{"PHP problems reported"}
  H -->|yes| I["show errors and phpSwitchBox"]
  H -->|no| J["user edits name location commands"]
  D -->|no| J
  I --> J
  J --> K["Create app clicked"]
  K --> L["read builds body and parseEnvLines checks env"]
  L --> M["seal swaps secret for vault reference if ticked"]
  M --> N["POST /api/apps"]
  N -->|ok| O["close toast and open app detail"]
  N -->|error| P["discard vault reference and show error inline"]
```

1. `newAppDialog` (`deploy.js:399`) loads presets (`GET /api/presets`) and, tolerating failure, `GET /api/provision/status` for the requirements bar.
2. `appForm` (`:270`) builds fields; `refresh()` (`:330`) draws the framework grid, mode fields and "default: ..." placeholders for the selected preset. Changing the access type re-renders the secret box (`syncAuth`, `:300`).
3. "Detect framework" (`:341`) posts the repo/branch/auth to `/api/apps/detect`; the server does a shallow clone to a temp folder, looks for `artisan`, `package.json`, `pom.xml`..., and deletes the copy (button tooltip `:338`). The response sets `framework = r.preset`; PHP version problems add `phpSwitchBox`.
4. `read()` (`:372`) and `seal()` (`:394`) produce the body; the POST is `/api/apps` (`:409`). The server validates (port range, uniqueness 409, base dir rules) and the message is shown inline.
5. Editing (`settings()` tab, `:711`) uses the same form, `PUT /api/apps`, and never sends `env`.

#### 7.1.2 Deploy log viewer

```mermaid
flowchart TD
  A["Deploy now or Install or Re-deploy"] --> B["POST starts job and returns id"]
  B --> C["logModal opens with url"]
  C --> D["GET url with offset 0"]
  D --> E["append text and update offset"]
  E --> F{"response has deploy"}
  F -->|yes| G["show deployBadge status"]
  F -->|no| H["badge stays empty"]
  G --> I{"status failed and hint php"}
  I -->|yes| J["render phpSwitchBox once"]
  I -->|no| K{"done and not running"}
  H --> K
  J --> K
  K -->|no| L["wait 1 second and loop"]
  L --> D
  K -->|yes| M["onDone callback and stop"]
  D -->|error| N["print message and stop"]
```

1. Producers: `deployNow` (`:540`, url `/api/deploys/log?id=`), `installDialog`/`requirementsBar`/`phpSwitchBox`/`addSwapDialog`/swap removal (url `/api/jobs/log?id=`), Laravel re-deploy and backups (other files).
2. `logModal` (`:109`) loop condition `!stopped && document.body.contains(pre)`; each iteration `GET <url>&offset=<n>` (`:118`).
3. `/api/deploys/log` returns `{...deploy.log(id, offset), deploy: rec}` and 404s if the deploy belongs to another server (`server/index.js:809-814`); `/api/jobs/log` validates the id with `/^[A-Za-z0-9-]{8,64}$/` and, for a Laravel re-deploy, adds `r.deploy = {status, hint}` (`:695-702`).
4. The `php:<version>` hint (`:122`) is how the server tells the viewer "this failed because the lockfile needs PHP x.y".
5. Completion: `r.done` and no running deploy -> badge "finished" for plain jobs, `onDone(deploy|null)`, exit (`:123-127`).

#### 7.1.3 "Apps found on this server" restore card

```mermaid
flowchart TD
  A["Apps tab renders for an admin"] --> B["loadFound POST /api/apps/sync"]
  B --> C{"restored list not empty"}
  C -->|yes| D["toast restored names and warnings"]
  D --> E["reload app list"]
  C -->|no| F["use pending list"]
  E --> F
  F --> G{"pending empty"}
  G -->|yes| H["clear card"]
  G -->|no| I["render one row per pending app"]
  I --> J{"hasManifest"}
  J -->|yes| K["badge settings found checkbox ticked"]
  J -->|no| L["badge needs repository URL input"]
  K --> M["Restore selected"]
  L --> M
  M --> N["POST /api/apps/restore with items"]
  N --> O["toast restored skipped needsSecret frameworkFixed"]
  O --> P["reload list and card"]
```

1. Why it exists: the panel keeps no state of its own in some modes (stateless / browser-held state; README line 154), so a re-added server or a new browser starts with no apps. Deployed apps leave `.panel-app.json` and `shared/.env` on the server (test `test/app-restore.test.js`).
2. `loadFound` (`:473`) is called from the Apps tab render (`:510`, admin only). `POST /api/apps/sync` restores every app with a settings file **by itself** and returns `{restored, pending}`; the comment at `:474` says only apps from an older panel (no file) wait for a repository URL.
3. Restored apps trigger toasts: `frameworkFixed` (the file named an unknown framework; commit `9aa017f`), `needsSecret` (private repo: the token/key is deliberately not on the server). Then `load()` refreshes the list.
4. Pending rows (`:485-490`): checkbox default is `!need` where `need = !x.hasManifest`; without a manifest a repository URL input is shown and typing into it ticks the checkbox (`oninput`).
5. "Restore selected" (`:492`) posts `items:[{name, baseDir, repoUrl?}]` to `/api/apps/restore` (server caps 50 items); the result's `skipped[].reason` is toasted (for example "Already in the panel"). Nothing on the server changes (tooltip `:491`).

#### 7.1.4 Webhook setup UI

```mermaid
flowchart TD
  A["Overview tab for admin"] --> B["webhookCard reads webhookUrl from detail"]
  B --> C{"webhookUrl present"}
  C -->|no| D["show Off text and Enable button"]
  D --> E["POST /api/apps/webhook enabled true"]
  C -->|yes| F["show Payload URL and Secret with Copy"]
  F --> G["Rotate secret POST enabled true"]
  F --> H["Disable POST enabled false"]
  E --> I["reload detail"]
  G --> I
  H --> I
  I --> B
  F --> J["GitHub or CI POSTs to /api/hooks/appId/token"]
  J --> K["server checks token or HMAC and deploys the branch"]
```

1. `webhookCard` (`:616`) is shown to admins only (`:590`). The URL is built **server-side** in `GET /api/apps/detail` (`server/index.js:729`): `PANEL_PUBLIC_URL` if set, else `x-forwarded-proto` + `Host`, then `/api/hooks/<appId>/<token>`.
2. "Enable"/"Rotate secret" are the same call `POST /api/apps/webhook {id, enabled:true}` (`:620`); the server generates 24 random bytes (base64url) and stores it encrypted (`deploy.rotateWebhook`, `deploy.js:274`). Rotating invalidates the old URL.
3. The "Secret" row is simply the last path segment of the URL (`:623`): the same value is the URL token and the HMAC secret for GitHub's `X-Hub-Signature-256` (`deploy.webhook`, `deploy.js:551`). It authenticates by URL token **or** signature.
4. Help text (`:627`) tells the user the content type, the "push event only" setting, that other branches are ignored, and that only `/api/hooks/` should be exposed behind a reverse proxy.
5. The hook route is outside the cookie/CSRF path on purpose (`server/index.js:1377-1386`), rate-limited (30 hits, 429) and audit-logged as user `webhook`.

#### 7.1.5 Environment editor (reveal, save, apply)

```mermaid
flowchart TD
  A["Environment tab"] --> B{"admin"}
  B -->|no| C["names only"]
  B -->|yes| D["textarea locked"]
  D --> E["Reveal and edit GET /api/apps/env"]
  E --> F["serializeEnv fills textarea"]
  F --> G["Save POST /api/apps/env/save"]
  F --> H["Save and apply"]
  H --> G
  G --> I{"static app"}
  I -->|yes| J["POST /api/apps/deploy and log modal"]
  I -->|no| K["POST /api/apps/env/apply restart and health check"]
  F --> L["Cancel clears textarea"]
```

Steps: `reveal.onclick` (`:686`), `persist` (`:692`, `parseEnvLines` first so a bad line shows inline and nothing is sent), `apply.onclick` (`:694`). The button label and tooltip switch on `isStatic` (`:681-682`).

#### Gotchas & invariants (deploy.js)

- Never put secrets into list payloads or the DOM before an explicit reveal; the Environment textarea is cleared (`lock()`) on Cancel.
- `appForm.read()` must keep deleting empty command overrides and must not send `gitSecret` when empty (otherwise editing a private app would wipe its stored token).
- `tabs()` cleanup accounting depends on `poll()` pushing to the shared `cleanups` array synchronously; do not start pollers in `setTimeout` inside a tab render.
- `logModal` stops when its `<pre>` is detached; do not move the `<pre>` out of the modal.
- The hint string protocol `php:<version>` between `deploy`/`laravel` records and `logModal` is implicit.
- Page-level `poll(load, 8000)` is registered inside the Apps tab render (`:510`) so it stops on tab switch; `pageAppDetail`'s `poll(...,10000)` (`:749`) is page-level.

---

### 7.2 `public/domains.js` - Domains pages (615 lines)

**Role.** Domain management on the selected server: nginx status strip, the list of sites (a *site* = a domain with aliases, one root "upstream" and optional extra **paths/routes**), adoption of hand-written nginx files found on the server, and the domain detail page (checks, certificate, paths, configuration, logs). **Collaborators.** Uses `deploy.js` helpers (`tabs`, `kv`, `ago`, `isAdminUser`), `dns.js` (`dnsField` is not used here but `upstreamFields` is exported *to* `dns.js`), `app.js` (`dataTable`, `modal`, `act`, `poll`), `laravel` list API for the folder picker, `network/ports` for the port picker. Server: `server/index.js:817-960`.

**Data.** Site record (`GET /api/sites`, `GET /api/sites/detail`): `id, domain, aliases[], upstream{type: app|url|php|static|redirect|none|external, appId|url|root|spa|permanent|framework}, routes[{path, upstream, strip}], forceHttps, hsts, maxBodyMb, customConfig, rawConfig (manual mode, admin), manual, tls{email,staging}|null, upstreamLabel, kind (for external)`. Detail adds `status{certificate{present,issuer,validTo,daysLeft,names,error,staging}, configPresent, inSync}`. DNS/HTTP check results `{reports[], serverIps}` and `{viaDns, direct}`. Browser: `localStorage['panel-le-email']` (last Let's Encrypt contact).

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `certBadge(c)` (`:4`) | Badge from certificate status: none -> "no HTTPS"; `present===false` -> red "certificate missing" (title = error); `daysLeft` <0 "expired", <14 warn, else ok "HTTPS · Nd left". | The 14-day threshold matches the renewal window (certbot renews 30 days before expiry, so <14 days means renewal is failing). | - |
| `verdictInfo` (`:11`) | Maps DNS verdict (`ok, mismatch, none, error, unknown`) to a badge colour and sentence. | - | - |
| `nginxCard(onChange)` (`:17`) | `GET /api/nginx/status`; strip with chips: running + version, config valid, certificate auto-renewal timer; admin buttons "Edit config files…" and "Test & reload" (`POST /api/nginx/reload`, then reloads the card and calls `onChange`). Not installed -> yellow strip linking to Deploy -> Server setup. Invalid config prints `configOutput`. | One-line status instead of a big card (commit `38d5dd8`); renewal-timer chip tells the user certbot's timer exists. | Errors turn the strip red but give no retry button (the page re-fetches on next navigation). |
| `nginxFilesDialog(onSaved)` (`:47`) | Two-pane editor for `nginx.conf` and `conf.d/*`: list (`GET /api/nginx/files`), open (`GET /api/nginx/file?name=`), save (`PUT /api/nginx/file {name, content}`), delete (`DELETE /api/nginx/file?name=`), "+ New file" (prompt; created only on save). Panel-generated files (`managed`) are read-only ("edit the domain instead"); `nginx.conf` cannot be deleted. Errors are shown inline in a scrollable pre-wrap box. | Server writes, runs `nginx -t`, **restores the previous content on failure** and keeps a `.panel-bak` copy (dialog text, README line 179). Making generated files read-only avoids the panel overwriting hand edits on the next apply. | `original` is tracked but not used to warn about unsaved edits. |
| `discoveryCard(onAdopted)` (`:104`) | `GET /api/nginx/discover`; lists non-adopted nginx files (domains, type incl. "PHP / Laravel" + path, HTTPS, file) with "Add to panel" -> `POST /api/sites/adopt {file}` -> navigate to the new site. Hidden if nothing to adopt or the request fails. | Adoption keeps the file **exactly as it is** (toast "the file was not changed") but gives DNS/HTTPS checks, cert status and a validated editor. | Admin only (rendered only for admins, `:335`). |
| `showWarnings(list)` (`:127`) | Modal "Heads up" with the server's non-fatal `warnings[]` after a save. | A save can succeed with warnings (for example PHP access problems); a toast would be missed. | - |
| `folderChecker(f, field)` (`:133`) | "Check folder" -> `POST /api/sites/inspect-folder {path}`; prints `r.note`; if `r.root`, sets `f._framework` (laravel, symfony, codeigniter, wordpress, php) and fills `phpRoot` (mode `php`) or `root` + `spa` (static), switching the type select and dispatching `change`. | The server finds the right web root (Laravel `public/`, built `dist/` ...) and framework-aware nginx settings; the user does not need to know. | Only looks; changes nothing (tooltip). |
| `portPicker(urlInput)` (`:149`) | `GET /api/network/ports`; lists TCP LISTEN ports except `22,25,80,443,3306,5432,6379,53`, de-duplicated, labelled with the process (`docker-proxy` -> "Docker container"); picking fills `http://127.0.0.1:<port>`. | Makes "point a domain at the thing already running" a click. | Excludes common infrastructure ports on purpose; binds only to loopback URL. |
| `laravelPicker(rootInput)` (`:166`) | `GET /api/laravel`; options fill `<app path>/public`. | Links adopted Laravel apps to domains. | - |
| `upstreamFields(u, apps, {noneOption, basePath})` (`:177`) | Builds "Where traffic goes": type select (`app`, `url`, `php`, `static`, `redirect`, optional `none`, and `external` only when the current upstream already is external) and the per-type fields; returns `{f, target, read, field}`. `read()` returns the upstream object (`undefined` for `external`, meaning "do not change"). `basePath` adds the "build the site for that path" hint. Shared by `siteForm`, `routeDialog` and `dns.js`' subdomain tab. | One component for the domain root, each extra path and the DNS "Subdomain -> app" wizard, so they cannot drift. `external` is offered only for adopted hand-written sites. | `read()` returns `undefined` for external so PUT does not overwrite the manual file. |
| `siteForm(site, apps)` (`:211`) | Domain, aliases (comma separated), "Send traffic to" (`upstreamFields`), max upload MB (1-2048), force-HTTPS-after-cert, HSTS, custom nginx directives (collapsible, `nginx -t` validated). Existing site: domain field disabled ("cannot be changed. Add a new domain instead"); `noneOption` only when the site already has routes. `read()` returns the body; `domain` only when creating. | Same form for create and edit. | HSTS default off; changing the primary domain is not supported. |
| `routeDialog(site, route, apps, done)` (`:244`) | Add/edit one extra path: path input (hint: letters, digits and `- _ . ~ ;`, up to 4 levels), `upstreamFields`, "strip" checkbox (visible only for `app` and `url`). Saves the **whole list** of routes via `PUT /api/sites {id, routes:[...]}` (replacing the edited entry by old path or appending); shows `res.warnings`. | The API is "replace routes", so concurrent edits are a last-write-wins risk the UI accepts. `strip` default true so `/next/about` reaches the app as `/about`. | Validation is server-side only; the frontend shows the server message inline. |
| `pageDomains()` (`:271`) | Router (`#/domains/<id>` -> detail). List: `GET /api/sites` + `GET /api/apps`; summary strip (counts, HTTPS vs not, certificates expired/expiring computed from `certs[siteId]`); pills All / No HTTPS / Certificate attention; table with domain (+N aliases), serves (app name via `servesLabel`, "+N paths" badge), HTTPS badge (lazy per-site `GET /api/sites/detail?id=` to get the cert, cached in `certs`; when all are known `certsSettled` triggers one redraw), row actions Visit / Manage|"Get HTTPS". "Add domain" opens `siteForm` -> `POST /api/sites`. | Certificate status is slow (reads files on the server), so the list renders immediately and fills badges as results arrive. | Per-row detail calls are N requests; fine for tens of sites. Viewers see the list but no admin cards (`discoveryCard` is admin-only). |
| `pageDomainDetail(id)` (`:339`) | Header with certificate badge and Visit; tabs Overview & checks / Paths / Configuration / Logs (admin). `load(rerender)` = `GET /api/sites/detail` + `GET /api/apps` (apps `.catch` -> `[]`). Check results are kept in `checks` across tab switches. | `rerender=false` after "Run checks" so the result is not wiped. | No polling on this page. |
| `checklist()` (`:373`) | 4-step list: DNS verdict, "Server answers on port 80", certificate (staging flagged "browsers will not trust it"), "Reachable over HTTPS from the internet". | Gives the order of fixing things: DNS first, then port 80, then cert. | - |
| `dnsPanel()`, `httpPanel()` (`:390`, `:407`) | Resolver-by-resolver A/AAAA/CNAME table plus NS/MX/TXT/CAA, and two cards "HTTP(S) via public DNS" vs "Directly to the server (IP)". | Comparing public-DNS vs direct-to-IP isolates DNS problems from server problems. | - |
| `overview()` (`:422`) | Assembles diagnose card, checklist, certificate card, results. "Run checks" runs `GET /api/sites/dns?id=` and `GET /api/sites/http?id=` in parallel, then `load(false)` to refresh the certificate. | Both are "user" permission routes (viewers can see checks). Nothing runs on the managed server for these: DNS lookups and HTTP requests originate from the panel host. | Results reflect the panel host's resolver view. |
| `diagnoseCard()` (`:445`) | Admin: `GET /api/sites/diagnose?id=` -> list of checks (nginx, folder, PHP-FPM socket, a real request to itself) with status OK/problem/check. If `c.fix==='fpm-socket'` a "Fix it" button posts `/api/sites/fix-fpm-socket` (changes `listen.owner/group/mode` in `www.conf`, restarts php-fpm) and re-runs. | "Site not working (502, 403, blank page)?" is the most common support question; commit `777c804`. | The fix edits `/etc/php-fpm.d/www.conf` (tooltip lists it); a backup `www.conf.before-panel` is made. |
| `certCard()` (`:458`) | Existing cert: issuer, expiry, names, Production vs STAGING, contact, "Renew now" (`POST /api/sites/cert/renew` then shows certbot output in a modal), "Replace with a real certificate" (only for staging), "Remove certificate" (confirm, `POST /api/sites/cert/remove`). No cert: instructions and "Issue certificate…". Viewers see "An administrator can issue the certificate". | Renewal is automatic via the certbot timer; the manual button forces it. Removing rewrites the site as HTTP-only. | - |
| `issueDialog()` (`:478`) | Email (prefilled from `localStorage['panel-le-email']`), checkbox "Use the Let's Encrypt staging server", `POST /api/sites/cert/issue {id, email, staging}`; on success stores the email, toasts, reloads. | Staging avoids Let's Encrypt rate limits while testing DNS/port 80; the saved email avoids retyping. | A staging cert is not trusted by browsers (the UI says so in three places). |
| `paths()` (`:502`) | Table: root `/` (what answers at the bare domain) + each route with "path removed"/"path kept"; admin Add/Edit/Remove (remove = `PUT /api/sites` with the filtered list). If `site.manual` the add button is hidden and an alert says to switch to a generated configuration first. Notes explain base-path caveats (Vite `base`, CRA `homepage`, Laravel public folder, shared cookies). | "Several apps on one domain, each under its own path" (commit `b5efc45`); one certificate covers all paths. | Cookies are shared across paths (documented in the note). |
| `configuration()` (`:537`) | Left: `siteForm` + "Save & apply" (`PUT /api/sites {id, ...body}`) and "Delete domain…" (optional "Also delete its certificate", `DELETE /api/sites?id=&removeCert=1`). Right: generated nginx text (`GET /api/sites/config?id=`), a sync badge ("in sync with server"/"differs"/"not on server"), "Re-apply to server" (`POST /api/sites/apply`), and manual mode: "Edit full config manually…" -> textarea -> `PUT /api/sites {id, rawConfig}`; "Switch back to generated" (`rawConfig:null`). If a manual site gets a new upstream, a confirm explains that the original file is saved as `….original-before-panel` and `rawConfig=null` is sent. | The panel owns generated files and flags/overwrites hand edits on the next apply; manual mode is the explicit escape hatch (commit `cc28f18`). In manual mode the structured settings no longer affect the file. | Viewers only see badges. Keep `/.well-known/acme-challenge/` in a manual file or certificate issuance breaks (stated in the UI). |
| `logs()` (`:597`) | Access/error log selector, 100-1000 lines, optional Follow (3 s `poll`), `GET /api/sites/logs?id=&kind=&lines=`. | Tailing is bounded server-side (`tail -c 2097152`, tooltip). | Admin only. |

#### 7.2.1 Add-domain wizard (list page and `siteForm`)

```mermaid
flowchart TD
  A["Add domain button"] --> B["siteForm builds fields"]
  B --> C["upstreamFields type select"]
  C --> D{"type"}
  D -->|app| E["pick a panel app"]
  D -->|url| F["type address or pick a listening port"]
  D -->|php| G["folder plus Check folder and Laravel picker"]
  D -->|static| H["folder plus Check folder and SPA box"]
  D -->|redirect| I["target url and 301 or 302"]
  E --> J["Add domain clicked"]
  F --> J
  G --> J
  H --> J
  I --> J
  J --> K["POST /api/sites"]
  K -->|ok| L["showWarnings then toast and open detail"]
  K -->|error| M["message inline in dialog"]
  L --> N["server wrote conf.d file nginx -t reload"]
```

1. `pageDomains` `add()` (`:323`) builds the form and posts `form.read()` to `POST /api/sites` (`:330`). The button tooltip lists what the server does: write `/etc/nginx/conf.d/panel-<domain>.conf`, `nginx -t`, reload, **rolled back if the test fails**.
2. `upstreamFields.sync` (`:192`) swaps the visible fields per type; `folderChecker` (`:133`) calls `POST /api/sites/inspect-folder` and fills `root/phpRoot/spa/_framework`.
3. After creation the user lands on the detail page, where the checklist and "Issue certificate…" take over (certificate comes *after* DNS and port 80 work).
4. The same `upstreamFields` is used by `routeDialog` and by the DNS "Subdomain -> app" tab (`dns.js:129`).

#### 7.2.2 Paths tab

```mermaid
flowchart TD
  A["Paths tab"] --> B["table root plus routes"]
  B --> C{"site is manual"}
  C -->|yes| D["alert switch to generated first"]
  C -->|no| E["Add a path or Edit"]
  E --> F["routeDialog with upstreamFields"]
  F --> G["build list from site.routes plus entry"]
  G --> H["PUT /api/sites with id and routes"]
  H -->|ok| I["showWarnings toast reload detail"]
  H -->|error| J["inline error"]
  B --> K["Remove"]
  K --> L["confirmDialog then PUT routes without that path"]
  L --> I
  B --> M["Change on root row"]
  M --> N["switch to Configuration tab"]
```

Steps: table construction `:510` (the root row is synthetic: `site.upstream` shown as `/`); `routeDialog` (`:244`) copies each existing route as `{path, upstream, strip: x.strip !== false}` and replaces by matching old path; `remove` (`:511`) confirms and re-PUTs the filtered list; "Change…" for `/` just flips `tabId='config'` because the root target is edited with the domain settings.

#### 7.2.3 HTTPS actions (issue, renew, remove)

```mermaid
flowchart TD
  A["Overview tab certificate card"] --> B{"site has certificate"}
  B -->|no| C["Issue certificate button"]
  C --> D["issueDialog email and staging box"]
  D --> E["POST /api/sites/cert/issue"]
  E --> F["certbot webroot run then site rewritten for HTTPS and nginx reload"]
  F --> G["toast and reload detail"]
  B -->|yes| H["Renew now"]
  H --> I["POST /api/sites/cert/renew then show certbot output"]
  B -->|yes| J["Remove certificate"]
  J --> K["confirmDialog then POST /api/sites/cert/remove"]
  K --> L["certbot delete and site HTTP only"]
  B -->|staging cert| M["Replace with real certificate opens issueDialog"]
```

The tooltips (`:467-469, :484`) spell out the certbot commands; the UI never runs them itself, it only calls the three routes (`server/index.js:883-896`).

#### 7.2.4 Domain checks and server check

```mermaid
flowchart TD
  A["Run checks"] --> B["GET /api/sites/dns and GET /api/sites/http in parallel"]
  B --> C["store in checks"]
  C --> D["load false to refresh certificate"]
  D --> E["draw checklist dnsPanel httpPanel"]
  F["Run server check admin"] --> G["GET /api/sites/diagnose"]
  G --> H["render checks with OK problem check"]
  H --> I{"fix is fpm-socket"}
  I -->|yes| J["Fix it POST /api/sites/fix-fpm-socket and rerun"]
```

#### Gotchas & invariants (domains.js)

- `PUT /api/sites` replaces `routes` wholesale: always rebuild the list from the latest `site.routes` (`routeDialog` and `remove` do).
- `upstreamFields.read()` returning `undefined` for `external` must stay: sending an upstream would convert a hand-written site to generated and overwrite the file.
- `drawRight` in `configuration()` references `sync` and `reapply` that are declared with `const` later in the function; it is only called after both exist (`:590`). Reordering those lines causes a temporal-dead-zone error.
- The primary domain is immutable after creation; only aliases change.
- Certificate badges depend on per-site `GET /api/sites/detail`; if detail becomes expensive, the list page will slow down (N requests).
- The apps list is fetched with `.catch(() => ({apps: []}))` on the detail page, so a viewer who cannot list apps still sees the site.

---

### 7.3 `public/dns.js` - DNS & Email (311 lines)

**Role.** Manage DNS records, "subdomain -> app" provisioning and Cloudflare Email Routing for the domains of connected DNS-provider accounts (Cloudflare only today), plus a domain health check. **Collaborators.** `upstreamFields` (domains.js), `secretOption` (app.js), `tabs` (deploy.js), `dataTable`, `modal`. Server: `server/index.js:902-955` (`dnsm`).

**Data.** Accounts `{account:{id,name,label}, zones:[{id,name,status,nameServers}], error?}` from `GET /api/dns/zones`; a *selection* `sel = {account, zone}` (ids) passed to every tab; records `{id,type,name,content,ttl,proxied,priority}`; subdomain info `{taken[], items[], serverIps[]}`; mail state `{status.enabled, rules[], catchAll, addresses[], addressesError}`; health checks `{label, status ok|warn|bad|info, detail, fix?}`. Browser: `sessionStorage['dns.zone']` (selected zone). Cloudflare tokens live encrypted in the panel (or browser vault via `secretOption`), never in this page.

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `DNS_TTLS`, `DNS_HINTS`, `dnsField`, `dnsRel` (`:4-7`) | TTL options (1 = Automatic), placeholder examples per type, field wrapper, `dnsRel(name, zone)` -> `@` for the apex or the name relative to the zone. | Cloudflare reports FQDNs; users think in relative names. | `dnsRel` only strips an exact `.zone` suffix. |
| `dnsConnectDialog(done)` (`:9`) | Instructions for creating an API token (Edit zone DNS template + Email Routing permissions), token input, optional name, `secretOption('this token')`. `POST /api/dns/accounts {provider:'cloudflare', token, name}`; toast "Connected: N domains found". On failure `tokOpt.discard()`. | The token is checked with Cloudflare before saving; "keep only in this browser" uses the vault reference returned by `wrap()`. | Provider is hard-coded to Cloudflare. |
| `dnsAccountsDialog(accounts, done)` (`:29`) | List accounts, "Disconnect" (confirm, `DELETE /api/dns/accounts?id=`; nothing changes at Cloudflare), "Connect another". | Disconnect only forgets the token. | - |
| `dnsRecordDialog(sel, zoneName, rec, done)` (`:35`) | Add/edit record: type A/AAAA/CNAME/TXT/MX/NS/SRV/CAA, relative name (`@` for apex), value, TTL, MX priority, "Proxy through Cloudflare" for A/AAAA/CNAME. `POST` (add) or `PUT` (edit) `/api/dns/records {account, zone, id, record}`. | The proxy checkbox text warns: leave it off for mail servers and when the server issues its own certificate (HTTP-01 through Cloudflare's proxy can fail). | Validation by the server; `record.priority` is sent as a string from the input. |
| `dnsQs(sel)` (`:67`) | `account=..&zone=..` query. | - | - |
| `dnsRecordsTab(sel)` (`:69`) | Loads `GET /api/dns/records` and `GET /api/dns/subdomains` (only to learn `serverIps`; `.catch -> []`); strip with count and "N pointing at this server"; type pills (only if >4 records); filter (>6); sortable table with the "this server" badge for A records whose content equals a server IP; limit 40 rows with "Show all"; Edit and Delete (`DELETE /api/dns/records?...&id=&label=`). | Highlighting records that point at this server answers "is my DNS right?" without leaving the page; `label` goes to the audit log. | Sorting by type uses a fixed order array, other keys use `localeCompare`. |
| `dnsSubdomainTab(sel, zoneName)` (`:109`) | See flow 7.3.2. | - | - |
| `dnsEmailTab(sel, zoneName)` (`:173`) | See flow 7.3.3. | - | - |
| `dnsHealthTab(sel, zoneName, zone)` (`:247`) | Domain input with a datalist (zone, `www.`, plus A/AAAA/CNAME names), `GET /api/dns/health?domain=&account=&zone=`; summary strip (ok / to check / optional / problems), checks sorted bad -> warn -> info -> ok; a check with `fix` gets "Add <type> record" (`POST /api/dns/records` with the fix record, then re-run). Shows the zone's nameservers. | One-click fixes for missing SPF/DKIM/etc. | Admin-only route; runs on page open. |
| `pageDns()` (`:272`) | `GET /api/dns/zones`; no accounts -> empty state with "Connect Cloudflare"; else a zone selector (label includes the account name when >1 account), persisted in `sessionStorage['dns.zone']`; warning if the zone status is not `active`; per-account errors with "Manage accounts"; tabs Records / Subdomain -> app / Email forwarding / Health. Changing the selection re-runs `draw()` which rebuilds the tab set for the new zone. | Tabs are rebuilt per zone so each tab's closure has the right `sel`. | Tab id is remembered but data is reloaded per zone change. |

#### 7.3.1 Accounts and records editor

```mermaid
flowchart TD
  A["Open DNS and Email"] --> B["GET /api/dns/zones"]
  B --> C{"any account"}
  C -->|no| D["Connect Cloudflare button"]
  D --> E["dnsConnectDialog POST /api/dns/accounts"]
  E --> B
  C -->|yes| F["zone select and tabs"]
  F --> G["Records tab GET /api/dns/records"]
  G --> H["Add record"]
  H --> I["dnsRecordDialog POST /api/dns/records"]
  G --> J["Edit"]
  J --> K["dnsRecordDialog PUT /api/dns/records"]
  G --> L["Delete confirm"]
  L --> M["DELETE /api/dns/records"]
  I --> G
  K --> G
  M --> G
  F --> N["Accounts button"]
  N --> O["dnsAccountsDialog Disconnect DELETE /api/dns/accounts"]
  O --> B
```

1. `pageDns.load` (`:278`) is called again after connect/disconnect (`done` callbacks).
2. Each record action closes its dialog and calls `load()` of `dnsRecordsTab` (`:103`), which refetches records and server IPs.
3. All these routes are in `GLOBAL_API`, so no `server` param: DNS accounts are panel-wide, not per managed server.

#### 7.3.2 Subdomain -> app

```mermaid
flowchart TD
  A["Open tab"] --> B["GET /api/dns/subdomains list of names on this server"]
  A --> C["GET /api/apps then upstreamFields"]
  D["typing subdomain"] --> E["showPreview checks taken records and existing sites"]
  F["Create subdomain"] --> G["POST /api/dns/subdomain"]
  G -->|record_exists| H["confirmDialog Replace and continue"]
  H --> I["POST again with replace true"]
  G -->|ok| J["card Open domain and get HTTPS"]
  I --> J
  G -->|other error| K["inline error"]
  J --> L["clear input and reload list"]
```

`run(replace)` (`:146`) posts `{account, zone, sub, upstream, ip?, proxied, replace}`; the server creates the A record (unless the existing one already points here: `recordKept`), the nginx site, and reloads nginx (tooltip `:131`); HTTPS is issued later from the domain page. The conflict protocol is `e.reason === 'record_exists'` (`app.js` `api` copies `data.reason` into the Error, line 105). The preview text (`:119-126`) is a live client-side conflict check using the `taken` and `items` arrays from the same list call.

#### 7.3.3 Email forwarding

```mermaid
flowchart TD
  A["Open tab GET /api/mail"] --> B{"Email Routing enabled"}
  B -->|no| C["Turn on POST /api/mail/enable"]
  B -->|yes| D["rules table catch-all and destinations"]
  D --> E["Add rule POST /api/mail/rules"]
  E --> F{"needsVerification"}
  F -->|yes| G["warn confirm email from Cloudflare then press again"]
  F -->|no| H["toast Saved and reload"]
  D --> I["Pause Resume Edit same endpoint with id"]
  D --> J["Delete DELETE /api/mail/rules"]
  D --> K["Catch-all Save forward or reject"]
  K --> L["forward uses addRule star else PUT /api/mail/catchall"]
  D --> M["Resend POST /api/mail/resend"]
  D --> N["Repair DNS POST /api/mail/enable"]
```

Details: `draft` object (`:176`) keeps typed values across redraws so "confirm, then add again" does not lose input; empty local part means `*` (catch-all); a new destination address must be confirmed once via a Cloudflare email (`needsVerification`, `sent` flags). "Reject" catch-all uses `PUT /api/mail/catchall {enabled:true}` (the server function is named `dropCatchAll`).

#### Gotchas (dns.js)

- Path classes matter: `/api/dns/{accounts,zones,records}` and `/api/mail*` have no `?server=`; `/api/dns/subdomain(s)` and `/api/dns/health` do.
- Always `tokOpt.discard()` on connect failure or an orphaned vault secret remains.
- Never auto-replace a record: the `record_exists` confirmation is the safety valve.
- The health tab's `datalist` id `dns-health-names` is global; only one health tab exists at a time.

---

### 7.4 `public/mysql.js` - MySQL / MariaDB panel (386 lines)

**Role.** A built-in phpMyAdmin-style client: saved connections, a workspace with Databases/tables (browse, structure, operations), SQL console, Users/privileges, Server info/processes. Works against WAMP/XAMPP on the panel's own computer ("direct"), or through the SSH connection of a managed server ("via"). **Collaborators.** `server/index.js:1237-1320` (`mysqlp`), shared helpers (`itemCard`, `dataTable`, `modal`, `secretOption`, `actionMenu`, `kv`). `typedConfirm` comes from `databases.js:178`.

**Data.** Saved connection (from `GET /api/mysql/connections`): `id, name, host, port, user, database, tls, via (server id or ''), hasPassword` (password never returned). Module state `MY = {id, db, table, tab, tableTab, conn, lastSql}` (`:4`), `BROWSE = {page, pageSize, sort, filters[]}` (`:195`), `mysqlTests[connId]` = last test result (kept until reload, `:29`), `sessionStorage['mysql.hist']` (last 20 SQL texts).

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `MY`, `myApi`, `post`, `fmtB`, `qs`, `ident` (`:4-9`) | Page state; `myApi` is an alias of `api`; `post(path, body)`; byte formatter; query-string builder that drops `undefined/null/''`; `ident` quotes an identifier with backticks and doubles embedded backticks. | `ident` is used only to build **tooltips** (`cmd: 'sql: ...'`); the real SQL is built server-side with its own escaping. | `post` and `qs` are globals that pollute the shared scope. |
| `sqlGrid(columns, rows, {sortable,onSort,sort,rowActions})` (`:12`) | Result table. `NULL` renders as a styled `NULL` cell, numeric columns right-aligned, values longer than 300 chars truncated with `…` and a hover title (first 2000 chars). | Keeps huge blobs/text from freezing the browser. | Display only; editing uses `rowDialog`. |
| `pageMysql()` (`:20`) | `#/mysql` -> connections; `#/mysql/<id>` -> workspace. Switching to another id resets `MY.db/table/tab`. | Per-connection selections must not leak between servers. | `MY` is global module state, not per tab. |
| `pageMysqlConnections()` (`:30`) | See flow 7.4.1. | - | - |
| `ownComputerDb(servers, load)` (`:74`) | Reverse-tunnel card: see flow 7.4.2. | - | - |
| `connectionDialog(existing, done, servers, {isNew})` (`:99`) | Form for name, host (default 127.0.0.1), port, user, password, default DB, "How to reach it" (direct vs "Through SSH on <server> (its own 127.0.0.1)"), TLS. Buttons: Test (`POST /api/mysql/test` with `password:'__keep__'` when editing and the box is empty) and Save (`POST` new / `PUT` existing `/api/mysql/connections`). `edit = existing && existing.id && !isNew`; prefilled-but-new entries (from detect-local or the tunnel card) use `isNew`. The password may be replaced by a browser-vault reference by `pwOpt.wrap`. | `__keep__` lets the user retest a saved connection without retyping; the password field only sends a value when changed (`body()` at `:113`). "Through SSH" means the DB never needs to be open to the internet. | On save failure `pwOpt.discard()` so no orphan secret stays. |
| `pageMysqlWorkspace(id)` (`:135`) | Loads the connection list to resolve `MY.conn` (defaults `MY.db` to the connection's default database), draws head + tabs Databases / SQL / Users / Server and dispatches to `tabDatabases / tabSql / tabUsers / tabServer`. Errors show an alert and "Try again". | One dispatcher keeps tab state in `MY.tab`. | Tabs here are hand-rolled (it shadows the global `tabs` with a local array). |
| `tabDatabases(content, id)` (`:158`) | `GET /api/mysql/databases` (system schemas sorted last); left tree with filter (shown if >10), "New" (`newDatabaseDialog`); right pane: overview table, or the table list `GET /api/mysql/tables`, with Export / Import / Drop (disabled for system DBs; `typedConfirm` then `DELETE /api/mysql/databases?id&name&confirm`). Selecting a table sets `MY.table` and re-renders. | Mirrors phpMyAdmin's tree + main pane. Drop requires typing the name and also sends it as `confirm` (server re-checks). | Table `rows` is the engine estimate (`~N`, `–` for views). |
| `tableView(main, id, db, table, back)` (`:185`) | Breadcrumb + Browse/Structure/Operations buttons. | - | - |
| `browseTab(body, id, db, table)` (`:196`) | `POST /api/mysql/browse {id, db, table, page, pageSize, sort, dir, filters}`; filter bar (column, operator `= != like notlike > < null notnull`, value), chips to remove filters, sortable headers (asc/desc toggle), pager with 25-500 per page; `r.editable` (has primary key and is not a view) gates row Edit/Delete; "(total)+" shows when `totalIsExact` is false. | Filters are structured (column/operator/value) so the server builds a parameterised WHERE; users never concatenate SQL. Read-only when there is no primary key because rows could not be addressed safely. | `BROWSE` state is global, so a filter set on one table stays when you open another table until removed. Insert is disabled only when `!r.editable && !r.columns.length`. |
| `keyOf(r, row)` (`:220`) | Builds the primary-key object `{col: value}` for a row. | Update/delete send the key, server uses `WHERE pk=? LIMIT 1`. | - |
| `rowDialog(id, db, table, r, row, done)` (`:222`) | Insert/edit row: one field per column (textarea for long text/JSON/blob types), a NULL checkbox, and "auto" for auto-increment on insert. Edit sends only **changed** columns (`wasNull` / `original` comparison) -> `PUT /api/mysql/row {key, values}`; insert -> `POST /api/mysql/row {values}`. Null is `{null:true}`. Empty strings for numeric/date types are omitted on insert. | Sending only changes avoids overwriting concurrent edits to other columns; the `{null:true}` wrapper distinguishes NULL from empty string. | Values are strings; the server casts. "Nothing changed" closes without a request. |
| `structureTab`, `operationsTab` (`:252`, `:260`) | Structure: `GET /api/mysql/structure` -> columns, indexes, foreign keys, `SHOW CREATE`. Operations: Optimize / Analyze / Check (`POST /api/mysql/table-action {action}`; results in a modal), Rename (`action:'rename', newName`), Empty (`truncate`) and Drop with `typedConfirm` and `confirm: table`. | Destructive actions require typed confirmation on both client and server. | Check output is formatted from `Msg_type: Msg_text` rows. |
| `newDatabaseDialog(id, done)` (`:273`) | Name + collation list (server default or five common ones); charset derived from the collation prefix (`utf8mb4_unicode_ci` -> `utf8mb4`); `POST /api/mysql/databases`. | - | The collation list is a fixed list (a `GET /api/mysql/charsets` route exists but is not used here). |
| `exportDialog(id, db, tables)` (`:281`) | Choose tables, structure/data/gzip; navigates the browser to `GET /api/mysql/export?id&db&tables&structure&data&gzip` (streamed download). | A navigation (not `fetch`) lets the browser stream a large file to disk; the server builds the first chunk before sending headers so connection errors are normal error responses (comment at `server/index.js:1291`). | A mid-stream failure appears as `-- EXPORT FAILED: ...` at the end of the file. **Shadows `databases.js`' function of the same name** (see 7.0). |
| `importDialog(id, db, done)` (`:292`) | File picker (.sql/.gz), typed confirmation of the DB name, "safety export first" checkbox; `POST /api/mysql/import?id&db&confirm&filename&safety` with the file as the raw body (`api(..., {raw: file})`). Server gunzips (limit 1 GiB), runs statements, stops at the first error and reports the failing statement; shows statements, ms and the safety file name. | Raw body avoids multipart parsing; the safety export enables recovery. | Whole file is read into memory server-side (`config.maxUploadBytes`). **Shadowed name** (7.0). |
| `tabSql(content, id)` (`:307`) | SQL console: DB selector, history (last 20 in `sessionStorage`), textarea (prefilled with the last SQL or `SELECT * FROM <table> LIMIT 50;`), Run / Ctrl+Enter. A regex `danger(sql)` (DROP DATABASE/TABLE/SCHEMA/USER, TRUNCATE, DELETE without WHERE, UPDATE without WHERE) triggers a confirmation. `POST /api/mysql/console {id, sql, db, maxRows:1000}`; renders each statement's result: error (code + message), grid with row count/ms/"showing the first 1000", or "OK: N row(s) affected, last insert id". `stoppedAt` shows "Stopped at the statement with the error". | Several statements per run, executed in order, stop at the first error (server-side). The danger check is a seatbelt, not a security boundary. | The regex is heuristic (for example it can miss `DELETE ... WHERE` in a comment/string or flag a harmless text). The server audits statement *types* only. |
| `tabUsers(content, id)` (`:337`) | `GET /api/mysql/users` + databases; table with Privileges (`grantsDialog`), New password (`promptDialog` password -> `POST /api/mysql/users/password`), Delete (`typedConfirm`, `POST /api/mysql/users/delete {confirm: user}`; hidden for system users). | Same typed-confirm discipline. | - |
| `userDialog(id, databases, done)` (`:348`) | Name, host (default `localhost`; `%` means anywhere), password -> `POST /api/mysql/users`. `void databases;` marks an unused parameter. **Shadows `databases.js`' `userDialog`.** | - | See 7.0. |
| `grantsDialog(id, u, databases, done)` (`:357`) | Shows `GET /api/mysql/grants` lines, then a Grant/Revoke form: database or `*`, "All privileges" or a checklist of 18 privileges -> `POST /api/mysql/grant {revoke}`. | - | Table/column-level grants are not offered. |
| `tabServer(content, id)` (`:374`) | `GET /api/mysql/info` + `/processes`; server facts, status counters, a variables filter (`GET /api/mysql/variables?like=`; plain text is wrapped as `%text%`, default `%max_connections%`), process list with Kill (`POST /api/mysql/kill {pid}` after confirm). | - | - |

#### 7.4.1 Connections page

```mermaid
flowchart TD
  A["Open MySQL page"] --> B["GET /api/mysql/connections and GET /api/servers"]
  B --> C["only ssh kind servers kept"]
  C --> D["cards per connection with badge SSH or direct"]
  D --> E["Open goes to #/mysql/id"]
  D --> F["Test POST /api/mysql/test then store in mysqlTests"]
  D --> G["Edit connectionDialog PUT"]
  D --> H["Remove confirm DELETE /api/mysql/connections"]
  A --> I["Add connection connectionDialog POST"]
  A --> J["Look for a local database"]
  J --> K["GET /api/mysql/detect-local ports 3306 to 3309"]
  K --> L{"found"}
  L -->|no| M["warning start WAMP or XAMPP"]
  L -->|yes| N["row with Save and open"]
  N --> O["connectionDialog prefilled isNew then open workspace"]
  B --> P["ownComputerDb card"]
```

1. `load()` (`mysql.js:37`) fetches connections and servers; only `kind==='ssh'` servers are valid tunnel/`via` targets.
2. Test (`:47`) sends the saved fields plus `id` (so the server can use the stored password) and records `✓ version · ms` or the error in `mysqlTests`, then redraws.
3. "Look for a local database" (`:58`) calls `GET /api/mysql/detect-local`: tries `127.0.0.1` ports 3306-3309 with `root` and an empty password (the WAMP/XAMPP defaults; nothing is changed). A hit with `ok:false` means "needs a password".
4. The `box.dataset.servers` JSON (`:54`) is a deliberate shortcut so the detect button's later handler can reuse the server list without refetching.

#### 7.4.2 Database on my own computer (reverse SSH tunnel card)

```mermaid
flowchart TD
  A["servers list from load"] --> B{"any ssh server"}
  B -->|no| C["warn add a server first"]
  B -->|yes| D["pick server and ports local and remote"]
  D --> E["optional key file path"]
  E --> F["sync builds ssh command text"]
  F --> G["user runs command on own PC and keeps it open"]
  G --> H["PC listens on server 127.0.0.1 remote port"]
  H --> I["Add this connection"]
  I --> J["connectionDialog host 127.0.0.1 port remote via server isNew"]
  J --> K["POST /api/mysql/connections"]
  K --> L["panel reaches DB through its SSH session to that server"]
```

1. Why: a panel running on a production server cannot see a database on the user's PC (text at `:75`). The PC opens `ssh -N -o ExitOnForwardFailure=yes [-i "<key>"] -R 127.0.0.1:<remote>:127.0.0.1:<local> [-p port] user@host`; the database then appears on that server's own loopback, and the existing "via SSH" connection type reaches it (README line 232).
2. `sync()` (`:83-87`) rebuilds the command text on every input; quotes are stripped from the key path (`kp.replace(/"/g, '')`) so it cannot break out of the quoted `-i "..."` argument; `ExitOnForwardFailure` makes the tunnel fail loudly when the remote port is taken; the `127.0.0.1:` bind keeps the tunnel off the internet.
3. The default key hint says the PC's own key is rarely authorised on the server (commit `f491d05`: "optional key file in the reverse tunnel command").
4. The command is **only displayed**; the panel never opens the tunnel (it cannot reach the PC). Closing the tunnel ends access. Limit: there is no check that the tunnel is up until you press Test.

#### 7.4.3 Workspace: databases, tables, browse, SQL

```mermaid
flowchart TD
  A["#/mysql/id"] --> B["resolve MY.conn from list"]
  B --> C{"MY.tab"}
  C -->|databases| D["GET /api/mysql/databases"]
  D --> E{"MY.db chosen"}
  E -->|no| F["overview table"]
  E -->|yes| G{"MY.table chosen"}
  G -->|no| H["GET /api/mysql/tables list with Export Import Drop"]
  G -->|yes| I["tableView Browse Structure Operations"]
  I --> J["browse POST /api/mysql/browse"]
  J --> K["Insert Edit Delete row POST PUT /api/mysql/row"]
  C -->|sql| L["tabSql POST /api/mysql/console"]
  C -->|users| M["tabUsers and grants"]
  C -->|server| N["tabServer info variables processes"]
  L --> O{"danger regex matches"}
  O -->|yes| P["confirmDialog Run it"]
  O -->|no| Q["execute statements stop at first error"]
  P --> Q
```

Walk-through: `pageMysqlWorkspace.draw` (`:147`) dispatches on `MY.tab`; `tabDatabases` re-calls itself as `draw2` after every change (`:167`) so the tree and tables stay consistent; selection lives in `MY.db/MY.table` so the SQL tab prefills `SELECT * FROM <table> LIMIT 50;` (`:311`). Row actions refetch via `redraw` (`:199`).

#### Gotchas (mysql.js)

- `typedConfirm` is defined in `databases.js` (load order: `databases.js` before `mysql.js`); do not remove it from there.
- Passwords are never read back (`hasPassword` only); `__keep__` is the sentinel for "use stored".
- The three colliding function names (7.0) must be resolved together.
- `MY`/`BROWSE` are global: a future multi-tab or multi-connection UI would need per-instance state.
- Destructive operations require a typed name in **both** the dialog (`typedConfirm`) and the request (`confirm` field).

---

### 7.5 `public/databases.js` - Databases (MariaDB / PostgreSQL) (251 lines)

**Role.** Button-driven management of the database engines installed on the *managed server*: install, create database (+ user with generated password), users, per-database access, export/import with safety copies, drop, and "Use in app" (write connection settings into an app's environment). Distinct from `mysql.js`, which is a generic SQL client. **Collaborators.** `backupCoverage` (backupcover.js), `logModal`, `tabs`, `dataTable`, `actionMenu`, `copyRow`. Server: `server/index.js:1029-1100` (`databases` lib; SQL is fed on stdin so passwords do not appear in process lists).

**Data.** `GET /api/db/status` -> `{sudo, engines:[{engine:'mysql'|'postgres', label, installed, running, version}]}`; `GET /api/db/overview?engine=` -> `{databases:[{name,sizeMb,tables|owner,system}], users:[{name,host,databases[],system}]}`. Browser: `sessionStorage['db.engine']`, `['db.sub']`, and a hand-off `['backups.prefill']`.

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `sqlCmd(engine, sql)`, `dumpTip(engine, db)` (`:5-6`) | Build the tooltip text: `mysql <<< "sql"` / `sudo -u postgres psql -v ON_ERROR_STOP=1 <<< "sql"` and the dump pipeline. | The comment states SQL goes in on stdin so passwords never appear in a process list; the tooltips show that. | Display only. |
| `pageDatabases()` (`:8`) | Header, engine switch (persisted in `sessionStorage`), then `paint()`: `GET /api/db/status` once; warns when the SSH user has no passwordless sudo; not installed -> `installCard`; installed but stopped -> link to Services; else `loadOverview`. | Status is cached in `status` and reset (`status = null`) after any change so the engine dots refresh. | Engine labels say MariaDB/PostgreSQL even though the engine id is `mysql`. |
| `installCard(e)` (`:33`) | One-click install: `POST /api/provision/install {tools:['mariadb'|'postgresql']}` -> `logModal`, then repaint. Tooltip lists the dnf commands (MariaDB 10.11, PostgreSQL 16) and says it listens only on 127.0.0.1. | Not exposed to the internet by default. | Amazon Linux package names. |
| `loadOverview(box, e)` (`:44`) | Loads overview + backups (`GET /api/backups`, `.catch -> null` because backups may be unavailable); computes `cover = backupCoverage(jobs, userDbs, [])` and shows a per-database badge ("backed up", "not backed up", "backup failing", "backup not run yet") linking to `#/backups`; strip with counts and total size; sortable (default size desc) filterable table; system databases/users hidden behind a "Show system databases and users" toggle; per-row Export, "Use in app", menu (Back up…, Import…, Drop database…); users table with Access and menu (New password…, Delete user…); sub-tabs persisted in `sessionStorage['db.sub']`. | Commit `875a0a0`: "what is not backed up" is the most valuable fact on this page, so it is next to each name. "no user"/"no database" badges flag orphaned databases/users. | System rows have no actions. |
| `secretDialog(title, intro, rows)` (`:118`) | Shows generated secrets (copyRow) once with a warning "not stored anywhere and cannot be shown again". | The panel only returns the generated password in the create/reset response. | No persistence by design. |
| `createDialog(engine, done)` (`:123`) | Name, optional "also create a user" (default on; user name defaults to the DB name) -> `POST /api/db/databases {engine,name,user?}`; if `r.password` shows `secretDialog` with database/user/password/host:port. | Least privilege: one user that can use only this database; for PostgreSQL the tooltip shows `REVOKE ALL ... FROM PUBLIC`. | - |
| `userDialog(engine, ov, done)` (`:146`) | `POST /api/db/users {engine,name,database?}` -> secret dialog. **Shadowed by `mysql.js`** (see 7.0). | - | - |
| `accessDialog(engine, user, databases, done)` (`:163`) | One row per non-system database: Give/Remove access -> `POST /api/db/grant {engine,user,database,action}`. | MariaDB `GRANT ALL PRIVILEGES ON db.*`; Postgres `GRANT ALL ON DATABASE`. | Whole-database all-or-nothing, no fine-grained privileges (the MySQL workspace offers those). |
| `resetPw(engine, name)` (`:173`) | Confirm ("current password stops working immediately"), `POST /api/db/users/password`, show new secret. | - | - |
| `typedConfirm(title, message, expected, label)` (`:178`) | Promise-based modal whose danger button stays disabled until the input equals `expected`; resolves false on cancel or if the modal disappears (MutationObserver). Exported globally and reused by `mysql.js`. | Same pattern as GitHub's "type the repo name"; prevents accidental drops. | The observer is never disconnected on the success path if the modal stays (minor). |
| `dropDb`, `dropUser` (`:191`, `:195`) | `typedConfirm`, then `DELETE /api/db/databases|users?engine&name&confirm=<name>`. | Server requires `confirm === name` too. | - |
| `exportDialog(engine, name)` (`:200`) | `POST /api/db/export` (dump to a gzip file on the server, verified with `gzip -t`), then a modal "Export ready" with path and Download (`GET /api/db/download?file=` through `withServer`). | Exports stay on the server (five newest kept per database, note at `:111`) and are downloaded on demand. | **Shadowed by `mysql.js`.** |
| `importDialog(engine, name, done)` (`:209`) | File + typed confirmation; `POST /api/db/import?engine&name&confirm&filename` raw body. Server makes a safety dump first, drops/recreates the DB, loads the file, and restores the safety dump automatically on failure. | "This REPLACES everything"; recovery is automatic (README line 196). | **Shadowed by `mysql.js`.** |
| `useInAppDialog(engine, database, users)` (`:230`) | Lists Laravel apps and deployed apps as targets, a user (preselects one that has access) and its password -> `POST /api/db/use-in-app {engine, database, user, password, target:{type,id}, apply: type==='laravel'}`; toast says "Redeploy it" for panel apps (environment applied on next deploy) or "Saved to .env" for Laravel. | Avoids copying passwords by hand; writes `DB_CONNECTION, DB_HOST, DB_PORT, DB_DATABASE, DB_USERNAME, DB_PASSWORD, DATABASE_URL`. | The user's password cannot be read back from the DB, so it must be typed (hint: "Forgot it? Use New password first"). |

#### 7.5.1 Database page flow

```mermaid
flowchart TD
  A["Open Databases"] --> B["GET /api/db/status"]
  B --> C{"engine installed"}
  C -->|no| D["Install card POST /api/provision/install and log"]
  C -->|yes| E{"running"}
  E -->|no| F["link to Services"]
  E -->|yes| G["GET /api/db/overview and GET /api/backups"]
  G --> H["backupCoverage badges per database"]
  H --> I["Databases and Users sub tabs"]
  I --> J["New database POST /api/db/databases then secretDialog"]
  I --> K["Access POST /api/db/grant"]
  I --> L["New password POST /api/db/users/password"]
  I --> M["Export POST /api/db/export then Download"]
  I --> N["Import POST /api/db/import with raw file"]
  I --> O["Drop typedConfirm DELETE /api/db/databases"]
  I --> P["Use in app POST /api/db/use-in-app"]
  I --> Q["Back up stores backups.prefill and goes to #/backups"]
  J --> R["status null and repaint"]
  K --> R
  L --> R
  O --> R
```

`reload()` (`:55`) clears `status` and repaints after changes. The "Back up…" menu item hands a single database to the Backups page through `sessionStorage['backups.prefill']` (`:84`), consumed once by `pageBackups` (`backups.js:79`).

#### Gotchas (databases.js)

- ~~Fix or rename the three shadowed dialogs~~ Done in f96f738 (see 7.0); `test/globals.test.js` now guards against it.
- Generated passwords exist only in the create/reset response; never log or persist them.
- `backupCoverage` (pure, `backupcover.js`) is what decides the badges; keep its contract (`ok: true|false|null`).
- System databases/users must stay actionless.

---

### 7.6 `public/backups.js` and `public/backupcover.js` - Backups (235 + 20 lines)

**Role.** Backup jobs for databases, deployed-app data and arbitrary folders. A job is turned **on the server** into a script `/opt/panel-backups/<id>.sh` plus a systemd service and timer `panel-backup-<id>`, so schedules run even when the panel is closed (README line 200). The page lists jobs with status, coverage gaps and warnings, and offers run-now, history, verify, download, restore and delete. `backupcover.js` is a DOM-free pure function so it can be unit-tested (`test/backupcover.test.js`) and is also loaded by the Databases page. **Collaborators.** `describeNext` (cronlib.js), `logModal`, `itemCard`, `actionMenu`, `secretOption`, `render()` (app.js), `ago`. Server: `server/index.js:1105-1170`.

**Data.** Job: `id, name, sources[{type:'db',engine,name}|{type:'app',appId}|{type:'path',path}], excludes[], keep, schedule{kind: manual|hourly|daily|weekly, hour, minute, weekday}, s3{enabled,bucket,prefix,region,endpoint,accessKey,hasSecret}, last{run,status,bytes}|null, running, timer{scheduled,active,nextWall,nowWall}`. Run manifest: `{run:'YYYYMMDDHHMMSS', status ok|ok-not-uploaded|failed, bytes, uploaded, items[{type,source,file,status,bytes,error}]}`. Response also carries `defaults.root`, `disk{totalMb,freeMb,usedMb,mount}`, `s3{installed,version}`.

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `backupCoverage(jobs, databases, apps)` (`backupcover.js:8`) | For each database/app returns `{jobs:[names], ok}` where `ok` is `null` if no covering job or none has run, `false` if any covering job's last run is not `ok`, else `true`. Also exported through `module.exports` for node tests. | Pure and shared: Backups uses it for the "not in any job" alert, Databases for per-row badges. | App coverage matches `{type:'app', appId}` only; folder sources are not mapped to databases/apps. |
| `WEEKDAYS`, `pad2`, `scheduleText(s)`, `sourceText(s, apps)`, `runBadge(m)` (`backups.js:4-22`) | Human texts: "Every day at 02:30", "Data of app X (or '(deleted app)')", badges OK / "saved, upload failed" / failed / "never run". | `ok-not-uploaded` means the local backup succeeded but the S3 copy did not; it is a distinct warning, not a failure. | - |
| `pageBackups()` (`:24`) | See flow 7.6.1. | - | - |
| `runDate(run)` (`:85`) | Parses the `YYYYMMDDHHMMSS` run id into epoch ms (local time of the browser). | The run id is the folder name on the server. | Interprets the stamp in browser local time (the server's timezone may differ; the "next:" line uses the server-time fields instead). |
| `runNow(j)` (`:87`) | `POST /api/backups/run {id}` -> `logModal('Backing up ...', {url:'/api/jobs/log?id='})`; on completion re-renders the page via `render()` if still on `#/backups`. | Reuses the generic job log viewer. | `render()` is the full router re-render (resets filters). |
| `deleteJob(j, done)` (`:94`) | Three-way modal: Cancel / "Delete job, keep backup files" / "Delete job and its backup files"; `DELETE /api/backups?id=&deleteFiles=1`. | Separate choice because backup files may be the only copy. | - |
| `backupDatabases()` (`:106`) | `GET /api/db/status` then, for each **running** engine, `GET /api/db/overview` and collects non-system databases. Errors swallowed -> `[]`. | A stopped/absent engine simply contributes nothing; viewers without permission get no DB checkboxes instead of an error. | Sequential per engine. |
| `jobDialog(job, apps, data, done, prefill)` (`:116`) | Create/edit form: name (locked when editing), DB checkboxes, app-data checkboxes, folders textarea (one per line), excludes (default `node_modules, *.log`), schedule (manual/hourly/daily/weekly with hour/minute/weekday), keep count (default 7), optional S3 block (bucket, prefix, region default `us-east-1`, endpoint, access key, secret with `secretOption`). If the AWS CLI is missing, an "Install AWS CLI" button runs `POST /api/provision/install {tools:['awscli']}`. Save: `POST /api/backups` or `POST /api/backups/update` (with `id`, without `name`). `prefill` ticks boxes. | The secret key field only sends a value when typed (`secretKey: ... || undefined`) so editing does not wipe it; S3 box hidden unless enabled. Saving **rewrites the script and timer on the server** (tooltip). | Name is immutable. Upload uses the AWS CLI on the server, not the panel. |
| `historyDialog(job, done)` (`:181`) | `GET /api/backups/runs?id=`; per run: date, badge, size, "copied to S3", per item Verify / Download / Restore…; Delete run (`DELETE /api/backups/runs?id&run`). Closing calls `done()` to refresh the list. | Manifest-based: every run writes `manifest.json` that the panel reads back. | - |
| `verifyButton(job, m, it)` (`:201`) | `POST /api/backups/verify {id, run, file}` -> replaces the button by "✓ intact" / "✗ damaged" (title = message). Tooltip: `gzip -t` (and `tar -tzf` for archives). | "reads the whole file back so you know it will restore before you need it" (comment `:200`). | Integrity of the archive, not of its content semantics. |
| `restoreDialog(job, m, it)` (`:213`) | Database: warning + typed confirmation of the database name; Files: select "Unpack into a separate folder (safe)" or "Overwrite the files on the server" (typed confirmation only for overwrite). `POST /api/backups/restore {id, run, file, inPlace, confirm}`; result modal differs: DB (safety dump name), in place (`savedAs`), staged (`path`). | Default is the non-destructive choice; DB restore saves a safety dump first and rolls back if loading fails. | The confirm field is only shown when needed (`sync()`), and the server re-validates it. |

#### 7.6.1 Backup jobs page

```mermaid
flowchart TD
  A["Open Backups"] --> B["GET /api/backups and GET /api/apps and backupDatabases"]
  B --> C["backupCoverage finds databases and apps without a job"]
  C --> D["issues list failing overdue timer inactive disk low"]
  D --> E["cards per job"]
  E --> F["Back up now POST /api/backups/run then log modal"]
  E --> G["Backups history dialog"]
  G --> H["Verify Download Restore Delete run"]
  E --> I["Edit jobDialog POST /api/backups/update"]
  E --> J["Delete job DELETE /api/backups"]
  C --> K["Back these up opens jobDialog prefilled"]
  A --> L["New backup jobDialog POST /api/backups"]
  A --> M{"sessionStorage backups.prefill"}
  M -->|set| N["open jobDialog with that database ticked"]
```

1. Warnings computed in `load()` (`:39-49`): last run not `ok`; "no backup for X" when `Date.now() - runDate(last) >` a grace window (`hourly` 3 h, `daily` 36 h, `weekly` 9 d); `timer.scheduled && !timer.active` ("will not run by itself. Edit the job and save it again"); backup volume with <10 % or <1 GB free.
2. Strip: job count, last backup age, "N of M copied off the server", disk usage.
3. Coverage alert (`:53-56`) lists uncovered databases/apps and offers "Back these up" -> `jobDialog` with `prefill`.
4. Card "Off-server copy": S3 bucket or a warning "none: only on this server" explaining that losing the disk loses the backups.
5. After the first load, `sessionStorage['backups.prefill']` (set by Databases -> Back up…) is consumed and removed (`:79-82`).

#### 7.6.2 Restore

```mermaid
flowchart TD
  A["History dialog item Restore"] --> B{"item type"}
  B -->|db| C["warning plus type database name"]
  B -->|files| D{"mode"}
  D -->|stage| E["no confirmation needed"]
  D -->|inplace| F["type folder name"]
  C --> G["POST /api/backups/restore"]
  E --> G
  F --> G
  G --> H["server safety copy then restore"]
  H --> I["modal Restored with safetyDump savedAs or path"]
```

#### Gotchas (backups.js)

- Backups live on the same server by default; the UI deliberately nags about "only on this server".
- `runDate` returns browser-local time from a server-generated stamp.
- `jobDialog` is async (it calls `backupDatabases()` before opening); callers do not await it.
- `backupCoverage` must stay pure/DOM-free (also required by node tests).

---

### 7.7 `public/laravel.js` and `public/laravellog.js` - Laravel apps (339 + 35 lines)

**Role.** Adopt an existing Laravel install (nothing is moved or restarted), then manage it: status overview with warnings, in-place **re-deploy** (git fast-forward, composer, npm, migrate, caches, queue restart, PHP-FPM reload) with roll back, a fixed whitelist of artisan commands, `.env` editor, log viewer, domains. `laravellog.js` is the pure Monolog parser behind the Logs tab (tested by `test/laravellog.test.js`). **Collaborators.** `shortSha`, `kv`, `tabs`, `ago`, `deployBadge`, `logModal`, `poll`, `confirmDialog` (deploy.js/app.js); server `server/index.js:972-1027`. `laravelCard` is rendered inside the Deploy page's "Laravel apps" tab.

**Data.** Adopted app: `id, name, path, runUser, fpmUnit, created, createdBy, redeploys[{id, at, user, ref, from, to, status ok|running|failed, health, migrate, rollback}], sites[{id,domain,path,https}]`. `info` from inspect: `isLaravel, laravel, php, owner, group, env{appEnv,debug,db,queue,cache}, hasEnv, hasVendor, git{branch,commit,subject,dirty,owner}, fpmUnit, fpmUser, workers[], scheduler[], maintenance, configCached, storageMode, logsKb`. Browser: `sessionStorage['laravel.redeploy']` (open the re-deploy dialog on arrival).

#### Function reference - laravel.js

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `artisanCmd(app, command)` (`:6`) | Tooltip text `cd <path> && php artisan <args> --no-interaction`, wrapped in `sudo -u <runUser> sh -c '...'` when `runUser` is set; `migrate` becomes `migrate --force`. | Shows exactly what the server runs and as whom. | Display only. |
| `adoptLaravelDialog(onAdopted, suggestions)` (`:12`) | Name + folder (first nginx-discovered path prefilled; other suggestions are clickable links), "Check folder" (`POST /api/laravel/inspect {path}`) shows `factsTable` and enables "Add this app" only if `info.isLaravel` (else message "no artisan file"), then `POST /api/laravel {name, path}`. | Two steps so the user sees what the panel found before it remembers anything; tooltip: read-only checks. | Name defaults to `q-app` (a leftover example default). |
| `factsTable(i)` (`:42`) | `kv` of Laravel/PHP versions, owners, environment (+ "DEBUG ON"), db/queue/cache drivers, git state, PHP-FPM unit and user, workers, scheduler. | Same facts used on adoption and Overview. | - |
| `laravelWarnings(i, app)` (`:53`) | Rule list: APP_DEBUG on in production, no `.env`, missing `vendor/`, PHP not found, `storage` mode 777, owner vs FPM user mismatch, queue driver without a worker, no `schedule:run` cron, maintenance mode, logs >200 MB. | Turns inspection facts into actionable sentences ("Things to look at"). | `app` parameter is unused. The 777 check is written as `/7$/.test && === '777'` (redundant). |
| `laravelCard(onChange)` (`:69`) | Table of adopted apps with domains (links), "Add existing app" (admin; fetches `GET /api/nginx/discover` for path suggestions), "Re-deploy…" (stores `sessionStorage['laravel.redeploy']=id`, navigates) and "Manage". Calls `onChange(apps)` so the tab label shows the count. | The session flag is a hand-off so the detail page opens the dialog on arrival. | - |
| `pageLaravelDetail(id)` (`:92`) | `load(rerender, fresh)` = `GET /api/laravel/detail?id=[&fresh=1]`; `run(command,{confirm})` = optional confirm then `POST /api/laravel/artisan {id, command}` then reload with `fresh=1`. Header: badges (Laravel/PHP version, maintenance/live), admin "Re-deploy" and "Maintenance mode"/"Go live" (`up`/`down`). Tabs: Overview, Deployments, Commands, .env, Logs (admin), Settings. `poll(load(false), 15000)`. On first load, if `sessionStorage['laravel.redeploy']===id` the flag is removed and the re-deploy dialog opens. | `fresh=1` bypasses a server-side cache of the inspection so that results reflect the command just run (inferred from the name). | - |
| `overview()` (`:132`) | Glance pills (environment, debug, site, queue workers, scheduler, config cache, code), warnings card or "No problems detected", facts, domains (links or "No nginx site points at this folder's public/"), note that artisan runs as the storage owner. | Running artisan as the owner of `storage/` keeps cache/log files from becoming root-owned. | - |
| `redeployDialog(presetRef, rollbackTo)` (`:155`) | See flow 7.7.2. | - | - |
| `deployments()` (`:203`) | Table of recorded re-deploys (when, by, version with `from -> to`, result badge "success" / "done, site error" when `health >= 500 || 0` / failed, migrations ran) with "Log" (`/api/jobs/log?id=`) and "Roll back to <sha>" for successful runs that changed the commit. | A re-deploy can complete while the site returns 5xx; that is shown as "done, site error". | - |
| `rollbackDialog(r)` (`:221`) | Confirm (danger if that run ran migrations: they are NOT undone) then `redeployDialog(r.from, r)`. | Rollback reuses the re-deploy path with `rollback:true`, defaults migrate off. | App stays on a detached commit until a branch is deployed again. |
| `commands()` (`:226`) | Grouped buttons for a **fixed list** (caches, `queue:restart`, `queue:failed`, `schedule:list`, `migrate:status`, `migrate` with confirm, `storage:link`, `about`) + PHP-FPM reload/restart (`POST /api/laravel/fpm {id, action}`; restart asks to confirm). Output printed in a `<pre>` with timing and ok/FAILED. | The footer says "Only a fixed list of safe commands can be run. Destructive ones (migrate:fresh, rollback, db:wipe, db:seed) are deliberately not available." The list is also enforced server-side. | No free-form artisan. |
| `envEditor()` (`:246`) | Reveal (`GET /api/laravel/env?id=`, audited) -> editable text. Save or Save & apply: first computes a **names-only diff** (`keysOf`/`changes`: changed/added/removed keys, never values) and asks for confirmation; `PUT /api/laravel/env {id, content, apply, force}`; if the error mentions `APP_KEY` the user can "Save anyway" (`force:true`). Success toasts: apply -> config cache refreshed and workers restarted. | The diff confirms intent without echoing secrets; the server protects `APP_KEY` and keeps a `.env.panel-bak` copy and the file's owner/permissions. | The diff parses `NAME=value` lines only (no multi-line values). |
| `logs()` (`:287`) | `GET /api/laravel/logfiles?id=` fills a file select; `GET /api/laravel/logs?id&file&lines=` (500-5000 lines) is parsed client-side by `parseLaravelLog`; segmented filter All / Errors / Warnings and errors, text search, newest first, capped at 300 shown, expandable entries with Copy, Follow via 3 s poll. Open entries are remembered across redraws by a key `time|message.slice(0,60)`. | Parsing in the browser keeps the server API a plain tail; stack traces stay attached to their entry. | Only the newest 300 entries render; the 5000-line cap bounds work. |
| `settings()` (`:327`) | Facts + admin "Remove from panel…" (`DELETE /api/laravel?id=`; files and nginx site untouched). | Adoption is non-destructive, so removal is too. | - |

#### Function reference - laravellog.js

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `LOG_HEAD` regex, `LOG_LEVELS` (`:6-7`) | Entry header: `[2026-12-01 05:00:12] production.ERROR: message {...}` (space or `T`, optional fraction and timezone); levels emergency..debug. | Matches Monolog's default line format. | Custom formatters will not parse; they fall back to level-less entries. |
| `parseLaravelLog(text)` (`:10`) | Splits into entries `{time, env, level, message, trace[]}`; lines after a header (stack trace) attach to it; text before the first header (a tail cut mid-entry) becomes an entry with level `''`; trailing blank trace lines are trimmed; leading blank lines ignored. | A tail of N lines can start in the middle of an entry. | Unknown lines are never dropped. |
| `levelRank`, `isErrorLevel`, `isWarningLevel` (`:25-27`) | Rank by severity (0 = most severe); unknown levels count as "info" (rank 6); errors = rank <=3 (emergency..error); warning = 4. | `critical`/`alert`/`emergency` are errors for filtering. | - |
| `entryTitle(e)` (`:30`) | Strips the long `{"exception":"[object] ...` context and `{"userId"...` tail, truncates to 220 chars. | Readable one-line summaries. | Heuristic stripping. |

#### 7.7.1 Laravel page (adopt, manage)

```mermaid
flowchart TD
  A["Deploy page Laravel apps tab"] --> B["GET /api/laravel and GET /api/nginx/discover"]
  B --> C["Add existing app"]
  C --> D["POST /api/laravel/inspect read only"]
  D --> E{"isLaravel"}
  E -->|no| F["message no artisan file"]
  E -->|yes| G["POST /api/laravel adopt"]
  G --> H["open #/deploy/laravel/id"]
  H --> I["GET /api/laravel/detail"]
  I --> J["tabs Overview Deployments Commands env Logs Settings"]
  J --> K["Commands POST /api/laravel/artisan whitelist"]
  J --> L["env GET and PUT /api/laravel/env"]
  J --> M["Logs GET logfiles and logs parsed in browser"]
  J --> N["Re-deploy flow"]
  J --> O["Maintenance up or down via artisan"]
```

#### 7.7.2 Re-deploy and roll back

```mermaid
flowchart TD
  A["Re-deploy or Roll back to sha"] --> B["redeployDialog ref"]
  B --> C["POST /api/laravel/redeploy/preview"]
  C --> D["show current commit behind ahead files commits"]
  D --> E{"ahead on a branch"}
  E -->|yes| F["warn fast-forward impossible and disable button"]
  E -->|no| G["options maintenance composer npm migrate discard"]
  G --> H{"migrate ticked on production"}
  H -->|yes| I["extra confirmDialog about backup"]
  H -->|no| J["POST /api/laravel/redeploy"]
  I --> J
  J --> K["logModal on /api/jobs/log"]
  K --> L["onDone reloads detail fresh"]
  D --> M["ref changed Enter or change event"]
  M --> C
```

1. `inspectIt` (`laravel.js:164`) calls the preview endpoint, which fetches from the repository and reports `current, sha, subject, kind (branch|tag|commit), behind, ahead, files, commits[], composerChanged, packageChanged, frontendChanged, newMigrations, dirty, fetchError, target, targetSha`.
2. Smart defaults: composer on; npm only when package/front-end files changed (and not on rollback); migrate only when new migration files exist (and not on rollback); maintenance mode on; "discard server changes" appears only when tracked files are dirty (`pv.dirty`).
3. `go.disabled = pv.kind === 'branch' && pv.ahead > 0` (`:185`): the server has commits not on origin so a fast-forward is impossible; the UI refuses instead of merging (the tooltip says `git merge --ff-only`).
4. On production with migrate ticked a second confirmation warns that a roll back does not undo migrations (`:192`).
5. The POST returns a job id; progress and the final hint come via `logModal`; a `php:` hint (from the lockfile pre-check) offers the PHP switch box.
6. Roll back = the same dialog with `rollbackTo` (title "Roll back", `rollback:true`, defaults off for npm/migrate).

#### Gotchas (laravel.js / laravellog.js)

- The artisan list is a UI **and** server whitelist; do not add free-form execution.
- The re-deploy dialog sends the `ref` text as typed; empty means "follow current branch".
- `.env` diff shows names, never values; keep it that way.
- `parseLaravelLog` must never drop input lines (partial entries are shown).
- `sessionStorage['laravel.redeploy']` is consumed exactly once.

---

### 7.8 `public/security.js` - Security (140 lines)

**Role.** One-page security checkup of the managed server with one-click fixes, plus SSH hardening toggles, firewall (firewalld) management, an "what is reachable from outside" exposure table, fail2ban login blocking and automatic security updates. **Collaborators.** `SENSITIVE_PORTS`, `WELL_KNOWN`, `exposure` (`ports.js`), `tabs`, `kv`, `dataTable`, `confirmDialog`. Server: `server/index.js:1208-1230` (`security` lib); `GET /api/network/ports`.

**Data.** `GET /api/security` -> `{checks:[{title,status ok|warn|bad,detail,fix}], ssh{port,permitRootLogin,passwordAuth,keys,managed}, me, firewall{installed,running,services[],ports[]}, fail2ban{installed,active,jail,banned[],totalBanned}, autoUpdates{enabled}, attacks{count, top[{ip,count}]}}`.

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `pageSecurity()` (`:4`) | Builds header ("Check again", timestamp) and a body that `load()` fills; keeps the selected tab in `tabId`. | Dimming (`opacity .55`) the old content during a recheck avoids a flash of an empty page. | - |
| local `post(path, payload, okMsg, pending)` (`:11`) | Toast pending text, `api POST`, toast OK, then `load()` (a full re-check). Errors -> `fail`. | Every action re-verifies state from the server instead of trusting its own success. | Re-check is a full `GET /api/security`, which is slow. |
| `statusBadge(s)` (`:14`) | "OK" / "fix now" (bad) / "recommended" (warn). | Shadows the global `statusBadge` of app.js inside this function only. | - |
| `load()` (`:16`) | Fetches status, defines the `fixes` map keyed by the check's `fix` id (`ssh-root`, `ssh-password`, `firewall`, `fail2ban`, `auto-updates`), builds summary, checkup list (failures first, passed ones collapsed), and cards for SSH, firewall, exposure, fail2ban, updates, attacks; assembles tabs with status dots. | A check carries a `fix` id; the UI maps it to an action, so adding a check needs only a server entry plus a `fixes` entry. | - |
| `sshApply(payload, title, text)` (`:29`) | Confirm then `POST /api/security/ssh {permitRootLogin|passwordAuth: 'no'|'default'}` with toast "Applying and testing a new connection…". | The server writes `/etc/ssh/sshd_config.d/00-panel-hardening.conf`, runs `sshd -t` and `sshd -T`, reloads, **opens a brand-new SSH connection to prove it still works, and the server undoes the change by itself if that fails** (dialog text `:23-24`). The password-login warning shows the number of keys found. | Port cannot be changed here. |
| `fixCmds` / `sshTip` (`:31-37`) | Tooltip commands for each fix. | Disclosure of what runs. | Display only. |
| `openPort(known)` (`:64`) | Validates 1-65535; for a port in `SENSITIVE_PORTS` (databases, remote control) confirms "Open <name> to the whole internet?"; `POST /api/security/firewall {action:'open', port, proto}`. `known` (from the exposure table) forces tcp. | Opening a database port to the internet is the classic mistake; the dialog explains and suggests a Security Group restriction. | Does not manage the AWS Security Group. |
| Firewall card (`:71`) | Shows services/ports as chips with a remove button; **SSH service and the SSH port are locked (🔒)**; "Open a port", "Open http/https" quick buttons; "Turn firewall off" (confirm); not running -> "Turn on the firewall" / "Install and turn on" (`fixes.firewall`, which first confirms and says SSH, the panel's connection and ports 80/443 stay open). | "SSH and the panel's own connection can never be closed from here" - prevents locking yourself out. | - |
| Exposure card (`:81`) | `GET /api/network/ports`; `exposure(listeners, fw)` (ports.js) classifies each public listener as `open`, `blocked` or `unfiltered` and flags `sensitive`; red alert when sensitive services are reachable; "Open port" action only for blocked ones when the firewall runs. If `ss` is missing, a notice. | Checks real listeners against the firewall rather than trusting config. | Cannot see a cloud firewall (Security Group); the text points to Network -> Test ports for the internet-side check. |
| fail2ban card (`:102`) | Inputs "Block after N failed attempts, for M minutes" (defaults 5 and 60) -> `POST /api/security/fail2ban {action:'enable', maxRetry, banMinutes}`; when active: counts, banned IP chips with Unblock (`action:'unban', ip`), Turn off. | "The panel's own address is never blocked" (whitelisted in the jail file). | - |
| Auto-updates card (`:114`) | `POST /api/security/auto-updates {action:'enable'|'disable'}`. | dnf-automatic with `upgrade_type = security`. | Some updates need a reboot (Updates page shows it). |
| Attacks card (`:119`) | Count of failed logins in 24 h, top IPs with "blocked now" badge; a warning when >20 attempts and fail2ban is off. | - | - |
| Tab dots (`:124-136`) | Each tab shows a coloured dot (`worst(...)` of the related checks), so problems are visible without opening it. | Commit `837d79d`. | - |

#### 7.8.1 Security page flow

```mermaid
flowchart TD
  A["Open Security"] --> B["GET /api/security"]
  B --> C["summary passed of total"]
  B --> D["tabs with status dots"]
  D --> E["Checkup open items first Fix it"]
  E --> F{"fix id"}
  F -->|ssh-root or ssh-password| G["confirm then POST /api/security/ssh"]
  G --> H["server drop-in sshd -t new connection test auto undo"]
  F -->|firewall| I["confirm then POST /api/security/firewall enable"]
  F -->|fail2ban| J["POST /api/security/fail2ban enable"]
  F -->|auto-updates| K["POST /api/security/auto-updates enable"]
  D --> L["Firewall tab chips open close ports"]
  L --> M{"sensitive port"}
  M -->|yes| N["confirmDialog Open it anyway"]
  M -->|no| O["POST /api/security/firewall open"]
  N --> O
  D --> P["Exposure GET /api/network/ports plus exposure"]
  G --> Q["load re-checks"]
  I --> Q
  J --> Q
  K --> Q
  O --> Q
```

#### Gotchas (security.js)

- Never let the firewall card offer a close button for SSH (`locked`), or a mistake locks the user out.
- SSH changes must stay on the verified-transaction route; do not add a client-side "just write the file" shortcut.
- `fixes` keys must match the server's `fix` identifiers exactly.
- After every action `load()` re-fetches; do not optimistically update the UI.

---

### 7.9 `public/sshconfig.js` - SSH settings (106 lines)

**Role.** The SSH server's settings as a form, the raw config files (`sshd_config` and `sshd_config.d/*`) and the authorised keys of the SSH user. Every mutation goes through one verified transaction on the server: write, `sshd -t`, `sshd -T` checks (port unchanged, key login on, user allowed), reload, then the panel opens a **new** connection; if that fails the server restores the old file by itself (banner at `:10`; commit `6dfd6be`). **Collaborators.** `confirmDialog`, `promptDialog`, `dataTable`, `act`. Server: `server/index.js:1176-1206` (`sshconfig`).

**Data.** `GET /api/ssh/config` -> `{readable, port, user, settings:[{key,label,group,type enum|int|list|text,values,min,max,help,danger}], effective{key:value}, managed{key:value}, files:[{name,path,main,managed}]}`; `GET /api/ssh/keys` -> `{user, path, keys:[{type,comment,fingerprint,panel,valid}]}`. The panel's own settings live in `00-panel-hardening.conf` ("managed"), which OpenSSH reads first (first value wins).

#### Function reference

| Name | What it does | Why it is done this way | Why not / limits |
|---|---|---|---|
| `pageSshConfig()` (`:4`) | Header + safety explanation + tab bar (Settings / Config files / Authorised keys); `draw()` renders the bar and dispatches `settingsTab/filesTab/keysTab` with `.catch(fail)`. | - | Tab bar is hand-rolled (not `tabs()`), redrawing everything per switch. |
| `settingsTab()` (`:14`) | If not `readable` shows "needs passwordless sudo and the OpenSSH server". Otherwise builds one control per setting (select for `enum`, number for `int`, text for others); the initial value is the panel-managed value if any, else the effective one. Settings are grouped in collapsible sections (first open, or any containing a managed setting). Marks "set by the panel" and "unsafe" (`s.danger`). Posture pills for root login, password login, key login ("The panel itself needs this") and empty passwords. | Shows the *effective* `sshd -T` value but writes only changed lines to the drop-in, so the system file is untouched. | Port is read-only. |
| `apply(set, unset, okMsg)` (inside) (`:35`) | `POST /api/ssh/settings {set, unset}`, redraw. | `unset` removes a line from the drop-in so the server default applies again ("Use server default" buttons). | - |
| "Apply changes" handler (`:39`) | Diffs the form against `initial` (empty value + managed -> `unset`; empty + not managed -> ignore), confirms with a list "key -> value", then `apply`. "Nothing changed" if no diff. | Confirmation lists every change; sends only what changed. | - |
| `filesTab()` (`:71`) | File list (`GET /api/ssh/config` files), open (`GET /api/ssh/file?name=`), "Save & apply" (`PUT /api/ssh/file {name, content}`; errors inline), "Delete file" (`DELETE /api/ssh/file?name=`; hidden for the main file), "+ New drop-in file" (name prompt; path computed from the main file's directory; created on save). | Same verified transaction as settings; the help text explains first-value-wins ordering. | Delete is hidden for `main`. |
| `keysTab()` (`:91`) | `GET /api/ssh/keys`; table of type/comment/fingerprint with badges "used by the panel" and "not a valid key line"; Remove (`DELETE /api/ssh/keys?fingerprint=`; button disabled for the panel's own key; the server also refuses the last key); "Add a key" (`POST /api/ssh/keys {key}`; paste a **public** key only). | Prevents removing the key the panel logs in with and the last key (tooltip `:100`); a backup `authorized_keys.panel-bak` is kept. | The `panel` flag is a fingerprint match computed server-side. |

#### 7.9.1 SSH settings page flow

```mermaid
flowchart TD
  A["Open SSH"] --> B["GET /api/ssh/config"]
  B --> C{"readable"}
  C -->|no| D["alert needs sudo and OpenSSH"]
  C -->|yes| E["Settings tab form grouped sections"]
  E --> F["Apply changes diff against initial"]
  F --> G{"anything changed"}
  G -->|no| H["toast Nothing changed"]
  G -->|yes| I["confirmDialog lists key to value"]
  I --> J["POST /api/ssh/settings set and unset"]
  J --> K["server writes drop-in sshd -t sshd -T reload"]
  K --> L["panel opens a NEW connection"]
  L -->|works| M["toast and redraw"]
  L -->|fails| N["server restores old file and error toast"]
  B --> O["Config files tab"]
  O --> P["open file edit Save and apply PUT /api/ssh/file"]
  O --> Q["new drop-in or delete file"]
  B --> R["Authorised keys tab"]
  R --> S["POST /api/ssh/keys add or DELETE /api/ssh/keys remove"]
```

#### Gotchas (sshconfig.js)

- OpenSSH takes the first value it reads, so the panel's file is named `00-...` to win; new drop-ins default to `20-custom.conf`.
- Never allow the form to change `Port` (read-only text); the server also rejects a changed port in `sshd -T`.
- Only public keys are accepted; the UI warns against pasting private keys.
- The `panel` key and the last key cannot be removed (button disabled and server refusal).

---

### 7.10 Cross-page interaction summary

| From | To | Mechanism |
|---|---|---|
| Deploy app list "Domain" column | Domains detail | `#/domains/<siteId>`; mapping built from `GET /api/sites` (`deploy.js:431-435`) |
| Domains detail header | Deploy app | `#/deploy/<appId>` (`domains.js:358`) |
| DNS "Subdomain -> app" | Domains detail | `upstreamFields` reuse and `#/domains/<site.id>` after `POST /api/dns/subdomain` |
| Databases "Back up…" | Backups | `sessionStorage['backups.prefill']` consumed once by `pageBackups` |
| Databases "Use in app" | Deploy / Laravel env | `POST /api/db/use-in-app` writes DB_* into the app's environment or `.env` |
| Laravel list "Re-deploy…" | Laravel detail dialog | `sessionStorage['laravel.redeploy']` consumed once |
| Backups / Databases / Deploy / Laravel | `logModal` | job id from the POST, viewer polls `/api/jobs/log` or `/api/deploys/log` |
| Security SSH card | SSH page | link `#/ssh` |
| MySQL page | Servers | uses only `kind==='ssh'` servers for `via` and the tunnel card |


## Part 8 - Issues noticed while documenting

These were found by reading the code for this document. Nothing here has been fixed. "Confirmed" means the line was re-checked by hand;
"Reported" means a reader of that module saw it and it has not been re-verified.

| # | Where | Observation | Status |
|---|---|---|---|
| 1 | `public/databases.js:146,200,209` vs `public/mysql.js:281,292,348` | Both files declare the globals `userDialog`, `exportDialog` and `importDialog` with different parameters. `mysql.js` loads last (`index.html`), so its versions win and the Databases page buttons Export, Import and New user call them with the wrong arguments. | **Fixed in f96f738** (renamed; `test/globals.test.js` added) |
| 2 | `server/lib/mysqlpanel.js:438` | `if (!revoke \|\| true)` is always true (FLUSH PRIVILEGES always runs). Harmless, but the condition is dead code. | Fixed |
| 3 | `server/lib/mysqlpanel.js` `test()` | Calls `clean()` without `selfId`, so testing an existing connection under its own name from the edit form can return 409 (the list's Test button avoids it by sending the name `(test)`). | Fixed |
| 4 | `server/lib/mysqlpanel.js` `conn()` | Concurrent calls with a cold pool can open duplicate connections; the overwritten one is leaked until process exit. | Fixed |
| 5 | `server/lib/mysqlpanel.js` / `mysqlclient.js` | TLS is encryption only: certificates are not verified. The connect timer covers the TCP connect, not the handshake reads. | Left as is (certificate verification is an opt-in behaviour change) |
| 6 | `server/lib/mysqlpanel.js` `importSql`, `grant()` | No system-database check on import, no system-user check on grant, no automatic rollback after a failed import. | Left as is (policy decision) |
| 7 | `server/lib/mysqlpanel.js` `exportDatabase` | A failed export leaves a partial file behind; manual exports and import safety dumps share the keep-5 retention per database. | Partly fixed: a failed export now removes its partial file; shared retention left |
| 8 | `server/lib/domains.js:164,279` | Certificate paths are built from `site.tls.certName` only. Switching an adopted site whose certificate is external (`tls.external`, no `certName`) to generated mode would produce `.../live/undefined`. | Fixed |
| 9 | `server/lib/domains.js` `renderNginx` | With HTTPS on and `forceHttps` off, the port 80 server block does not receive `client_max_body_size`, gzip or `customConfig`. | Fixed |
| 10 | `server/lib/security.js` `fwScript` | No `set -e` and the script ends in `echo ok`, so firewall / fail2ban command failures mostly go unreported. The firewall is started before the SSH and panel ports are added although a comment says "BEFORE". The "failed logins in 24 hours" figure counts the last 5000 lines of `/var/log/secure` without a time filter. | Fixed (firewall script, earlier); the log count is now labelled as recent attempts |
| 11 | `server/lib/sshconfig.js:222` | In `writeKeys` the final `mv` follows a `;`, so it still runs if writing the temporary file failed. | Confirmed (the `;` before `mv`); effect by reading |
| 12 | `server/lib/dnsmanager.js` `assign` | The rollback after a failed assignment removes only the record it created, not the records it deleted for `replace`. | Fixed |
| 13 | `server/lib/dnsprovider.js` | `zoneName` and `nameServers` are used by callers but missing from the interface comment. | Fixed |
| 14 | `server/lib/backups.js` | A job whose S3 secret is a `bv:` reference needs the vault unlocked to save or run manually; scheduled runs do not, because the key is copied into the server's env file. | By design |
| 15 | `server/lib/host.js` `slot()`, `LocalHost.run` | The concurrency limit of 6 can briefly be exceeded; `timedOut` also fires on a max-buffer overflow; `FileManager.resolve` has a check-then-use window. | Partly fixed: slot limit and maxBuffer flag; the file-resolve race is left |
| 16 | `deploy/auto-update.sh` | Rollback path has never been exercised against a real service; installer mode (`PANEL_REINSTALL=1`) not run on a real server. | Known, from testing |
| 17 | `server/lib/aws.js` | Region derivation from the availability zone fails for Local Zones. | Fixed |

Where a part of this document says "(inferred)", the reason is not written in a comment, the README, a test or a commit message: it is the
writer's reading of the code.
