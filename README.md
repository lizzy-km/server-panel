# Server Panel

A self-hosted control panel that manages **Amazon Linux 2023** (EC2) servers **over SSH**. You give it a server address and
the SSH key (`.pem` or PuTTY `.ppk`); it connects and gives you monitoring, services, updates, Docker, files, logs, cron
and a terminal for that machine. Add as many servers as you like and switch between them.

**Design rule: everything is a button.** You should never have to type a command to run your servers. Commands exist only under “Advanced” overrides for unusual apps. Node ≥ 20, vanilla-JS frontend, no build step. The one runtime dependency (`ssh2` and its 4 small pure-JavaScript dependencies, 2 MB) is **vendored in `node_modules/`**, so there is nothing to install: clone and run.

| Area | What you get (per server) |
|---|---|
| **Dashboard** | Live CPU (total + per-core), memory/swap, network throughput, disks, system info, EC2 instance details (IMDSv2), threshold alerts |
| **Claude** | Write content with Claude Code on the server: one-click install, type a prompt, and the result is saved in `~/claude-content/` on that server in the panel (view, copy, reuse the prompt, delete) and, if you pick one, in a MariaDB/MySQL or PostgreSQL database on that server (table `claude_content`). Claude gets no tools, so it cannot read, change or run anything. You sign in once on the server with your own Claude plan (`claude auth login`); the panel never sees or stores that sign-in. Claude Code asks for 4 GB of memory or more; turned off by `PANEL_ENABLE_EXEC=false` (admin) |
| **Memory & Disk** | Memory and swap (add, **resize**, remove `/swapfile`, swappiness), disk space and inodes, what is using a folder and its large files, fixed cleanups with the size shown first (package cache, journal, rotated logs, old temp files), grow `/` after enlarging the volume, clear the file cache |
| **Processes** | Sortable/filterable list; send SIGTERM/SIGKILL (admin) |
| **Deploy** | Any framework from Git (React, Vue, Angular, Next.js, Nest, Express, Spring Boot, .NET, Laravel/PHP, Go, Python, plain HTML…): pick it from a list (or let the panel detect it), then clone → build → zero-downtime switch → health check → **automatic rollback**; live deploy log, history, one-click rollback, `.env` editor, webhook auto-deploy, one-click install of the runtimes it needs **Small servers:** `npm ci` and bundlers can need more memory than a 1 GB instance has, and without swap the whole server freezes. The panel warns on the Deploy page when a server has under 2 GB of memory and no swap and adds a swap file in one click (**Server setup → Memory and swap**: one file, `/swapfile`, kept after a reboot, removable again); deploys also run installs and builds at low priority with Node's memory capped to 60% of the server's RAM (unless the app sets `NODE_OPTIONS` itself) and say so in the log when swap is missing. |
| **Domains** | nginx virtual hosts for apps / URLs / static sites, **Let's Encrypt** certificates with auto-renewal, DNS checks (3 resolvers, A/AAAA/CNAME/NS/MX/TXT/CAA), HTTP/HTTPS checks including *direct-to-server* before DNS cut-over, **editable nginx config** (per domain and `nginx.conf` / `conf.d`) |
| **Services** | systemd units: state, enable/disable, start/stop/restart, `systemctl status` |
| **Updates** | `dnf` updates with security advisories (ALAS), reboot-required notice; update one package / security-only / all |
| **Docker** | Containers (state, CPU, memory, ports) and images; start/stop/restart/remove, logs. **Create container** form (image, name, ports, env, volumes, command, restart policy, start now or just create), **Create image** (pull from a registry, build from a pasted Dockerfile, or build from an https Git repository, with a live log), Run/Remove on each image, per-container **Stats** (live CPU and memory charts every 2 s, network and disk I/O, process count, `docker top` for admins) and **Shell** (run commands inside a running container as any user with sh or bash; each command is a separate process without a TTY, the folder you `cd` into is remembered, every command goes to the audit log, disabled by `PANEL_ENABLE_EXEC=false`), **Registry logins** (admin: see which registries the server is logged in to, log in to Docker Hub, GHCR, Quay, GitLab, ECR or your own registry, log out; the secret is piped to `docker login --password-stdin`, never put in a command line, log or audit entry, and can be remembered in the panel encrypted with the vault to log in on other servers), Published ports are **clickable links** (in the container table, the Compose services, and in the message after creating a container): `http://<server address>:<port>/`, `https` for 443/8443, and ports bound to 127.0.0.1 are marked local only; the address defaults to the one the panel uses for the server and can be changed per server with the *change* link above the tables (for example to a public DNS name when the panel reaches the server over a private IP); the port still has to be open in the server's firewall / security group. The **Test** button next to each port runs the check on the server (is the container running, is the port really published, does the app answer an HTTP request) and says in plain words what is wrong: container stopped or crash-looping (with its last log lines), port not published, nothing answering, and, when the app does not answer, what it really listens on inside the container (read from the kernel's socket table, no tools needed in the image): listening on 127.0.0.1 only, on a different port than the one mapped (it suggests the right `hostPort:containerPort`), not a web service at all (databases and the like), or nothing listening yet; when everything works on the server it reminds you to open the port in the security group. **Limits** on each container (memory limit, soft memory limit, swap, CPUs, maximum processes and restart policy with retry count, changed live with `docker update` and prefilled from the container; Docker cannot remove an existing memory or CPU limit, so the panel refuses that and says so instead of pretending; compose-managed containers are flagged because compose resets them), memory and CPU fields on **Create container**, **Disk usage and cleanup** (`docker system df`, with prune images (dangling or all unused, optionally only those older than N days), stopped containers, build cache, and a system cleanup; volumes are handled separately and need an explicit choice because current Docker only removes anonymous volumes by default, and removing named ones needs a typed confirmation), **Volumes** (create, inspect, remove, prune unused; flags which are unused and which compose project owns them), **Networks** (create bridge networks with optional subnet and internal mode, inspect, remove, prune unused; shows subnet and attached containers, built-in networks are protected), and an **Install Docker** button when the server has none |
| **Compose** | Docker Compose projects: panel-managed projects live in `/srv/compose/<name>/` (`PANEL_COMPOSE_DIR`) as `compose.yaml` + `.env` (mode 0600). **New project** from a template (Nginx, PostgreSQL + Adminer, WordPress + MariaDB, **PHP-FPM app + nginx** for an image that runs PHP-FPM on port 9000: nginx serves the site and passes `.php` requests to it, with the image's code shared through a volume; set `PHP_IMAGE`, `APP_ROOT`, `WEB_ROOT` (`public` for Laravel, `.` for WordPress or plain PHP) and `HTTP_PORT` in `.env`, which is also passed to the PHP container as environment variables (put `APP_KEY`, `APP_DEBUG=false`, `DB_*`, `SESSION_DRIVER` there); to deploy a new image version, Down, delete the `code` volume, Up) or blank; the editor validates with `docker compose config` and keeps the old files if the new ones are rejected. Up / Recreate / Pull / Build / Restart / Stop / Start / Down / Delete (typed confirmation, removes volumes) with a live log, per-service state, **Shell** (a command window inside that service's container: the PHP container to run `php artisan`, the database container for its client, and so on), Logs and Restart. Compose projects already running on the server are listed too and can be stopped, started, restarted or taken down. **Install Docker Compose** button (distribution package, else the official release with checksum verification) |
| **Network** | Interfaces and listening sockets with owning process |
| **Several apps on one domain** | The domain's **Paths** tab serves a different app under each path: `example.com/laravel` (a PHP / Laravel folder), `example.com/react` (a built single-page app) and `example.com/next` (anything on a port), with the root `/` going to one more app or to a 404. Port apps get the path removed before they see it (or kept, for apps built for a base path) plus an `X-Forwarded-Prefix` header; PHP apps run through PHP-FPM with the right base URL; single-page apps fall back to `index.html`. One certificate covers all paths, and the checks request every path. Verified against real nginx and PHP-FPM. |
| **Laravel re-deploy** | On an added Laravel app, **Re-deploy** updates it in place: shows the new commits first (and whether composer, front-end or migration files changed), then fetches from origin and fast-forwards (never merges or resets; stops if the server has local edits unless you choose to discard them), runs `composer install`, optionally `npm ci && npm run build` and `migrate --force`, rebuilds caches, restarts queue workers, reloads PHP-FPM and checks the site. Maintenance mode is on while it runs. git/composer/npm run as the owner of `.git`, artisan as the owner of `storage/`. The **Deployments** tab keeps the last 20 runs with their logs and a **Roll back** that checks out the previous commit (migrations are not undone, and the dialog says so). |
| **Files** | Browse, edit (Ctrl+S), upload (drag & drop), download, rename, chmod, delete over SFTP, confined to a root folder **Places** bar for the usual server folders (`/var/www`, `/srv`, `/mnt`, `/var`, `/opt`, `/etc`, `/tmp`, and Home). New servers get the file manager root `/` (the whole server); servers limited to a home folder show *Allow the whole server* (one click, nothing on the server changes). Changes are made as the SSH user, so root-owned folders are read-only and the panel explains how to take ownership (`sudo chown`) when a write is refused. **Pinned** files and folders: star any row (or *Pin folder*) to keep it at the top of the page, in groups you name; drag pins between groups, rename or move them; stored on the panel per server (admins only), nothing changes on the server. The Deploy form's *Location on the server* offers `/var/www`, `/srv/apps`, `/srv`, `/mnt`, `/opt`, `/var`. |
| **Logs** | journald (by unit/priority) and `/var/log` files, text filter, follow mode Lines are colour-coded (errors red, warnings amber), time and host are dimmed, search matches are highlighted, with source / level / line-count controls, Follow, Copy. |
| **Cron** | View/edit the SSH user's crontab with validation Jobs are listed in plain English ("Every day at 02:30") with an on/off switch; the add/edit form offers presets (every 5 minutes, hourly, daily, weekdays, weekly, monthly, at reboot) or a custom expression, escapes `%` in commands for you and validates before saving. Comments, `MAILTO=` and other lines are kept exactly as they were; the raw text view is one click away. |
| **Terminal** | One-shot command runner with history, timeouts, output caps |
| **Servers** | Add/test/edit/remove servers, host-key pinning, key replacement |
| **Users / Audit** | `admin` (full control) and `viewer` (read-only monitoring) roles; every login and action is logged with the server it touched |

## Quick start

**Windows / macOS:** double-click **`Start Server Panel.bat`** (macOS/Linux: `start-panel.sh`). It starts the panel, opens your browser and fills in the one-time setup token for you. You only need [Node.js 20+](https://nodejs.org) installed.

```bash
node server/launch.js         # same thing from a terminal; `node server/index.js` prints the setup token instead
```

Open <http://127.0.0.1:8080>, enter the setup token and create the admin account, then **Servers → Add server**.

```bash
npm test    # 129 tests: unit tests + end-to-end SSH/SFTP/deploy/nginx/PHP/Go/Java tests against a real sshd (skipped if sshd isn't installed)
```

## Adding a server

You need: the server's **address** (public DNS / IP), the **username** (`ec2-user` on Amazon Linux), and the **private key** file.

1. **Servers → Add server**, fill in name / address / port / username, choose the key file (or paste it), add the passphrase if it has one.
2. The panel connects *without logging in* and shows the server's **host key fingerprint**. Verify it matches your server
   (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` via SSM / the EC2 console, or the "SSH HOST KEY FINGERPRINTS" block in the
   instance's system log), tick the box, and continue. The fingerprint is **pinned**: if it ever changes (instance rebuilt, or
   someone intercepting the connection) the panel refuses to connect until an admin re-verifies it.
3. The panel logs in, checks the user and whether passwordless sudo works, and only then saves the server.

**Supported key formats** (use whatever you have — `.pem` from AWS or `.ppk` from PuTTYgen)

| Format | Support |
|---|---|
| AWS `.pem` (RSA), OpenSSH private keys (RSA / ECDSA / Ed25519), with or without passphrase | ✅ |
| PuTTY `.ppk` v2 and v3 (RSA / ECDSA / Ed25519), with or without passphrase — including PuTTYgen's default v3 + Argon2id | ✅ |
| Public keys (`.pub`) | ❌ rejected with a clear message |

PuTTY v3 keys with a passphrase are decrypted with a built-in pure-JavaScript Argon2 (Node 22 has none), run in a worker thread; PuTTYgen's
default settings take about 2 seconds, once, when you add the server. The key is then stored (encrypted) in converted form, so later
connections are instant. The Argon2 code is verified against the RFC 9106 test vector and an independent reference implementation.

**What the target server needs** (all true by default on Amazon Linux 2023): `sshd` reachable from the panel on the SSH port
(security group inbound rule for port 22 from the panel's IP or security group); for service control, journal access and
`dnf upgrade` the SSH user needs passwordless `sudo` (`ec2-user` has it). Without sudo the panel still works read-only where possible
(monitoring, process list, service list, files you own). Optional: `cronie` (Cron page), Docker, `dnf-utils` (reboot notice).
Servers reachable only through SSM Session Manager (no SSH port at all) are **not** supported.

### Where a server is kept: panel or this browser

When you add a server you choose **where to keep it**:

- **Only in this browser (default)** – the connection details and SSH key are saved in this browser's `localStorage`, encrypted with a
  passphrase you choose (PBKDF2-SHA256, 310,000 rounds, then AES-256-GCM, done by the browser's Web Crypto). The passphrase is never stored
  or sent. The panel receives the server only after you unlock the vault, keeps it **in memory** while your login session lasts, and never
  writes it to disk (not to `panel.json`, not to the vault key file). Another browser, device or user starts with an empty list.
  Sign-out, **Lock browser servers**, a panel restart, or `PANEL_PRIVATE_SERVER_IDLE_MINUTES` (default 240) without use drops it from the
  panel; you unlock again to bring it back. Clearing the browser's site data deletes the servers, and a forgotten passphrase cannot be
  recovered (add the servers again).
- **On the panel (shared)** – the previous behaviour: stored encrypted on the panel and visible to every admin and browser.

**Tokens and passwords too.** The same vault can hold the secrets you type into the panel: the Cloudflare/DNS API token, a remembered
registry login, a Git access token or deploy key, a MySQL connection password and an S3 secret key. Each of those forms has a
"Keep … only in this browser" option (on by default where the browser allows it). The panel then stores only a reference
(`bv:<id>`) in `panel.json`; the value stays in your encrypted vault and is held by the panel in memory while the vault is unlocked.
While it is locked, the thing that needs it (a DNS account, a deploy, a database connection) reports "locked" instead of working.
Backup jobs copy their S3 key to the server's own root-only environment file when the job is saved, so scheduled backups keep running
while the vault is locked. Panel **login** passwords are not part of this: the panel has to check them itself.

Needs a secure page (HTTPS or `localhost`) because browsers only offer Web Crypto there; on plain HTTP the option is disabled.
Limits: app webhooks and scheduled backups for a browser-only server only work while it is unlocked, and other admins cannot see or use it.

## Stateless: nothing saved on the panel

Started from the command line, the panel runs **stateless** (set `PANEL_STATELESS=false` for the older mode that keeps `panel.json`,
`audit.log` and `master.key` in the data folder). In stateless mode the panel writes **nothing** to the data folder (it is not even created):

- Everything it knows (servers and SSH keys, apps, domains, DNS accounts and tokens, backup jobs, registries, DB connections, file pins,
  alert settings) is kept **encrypted in your browser** (`localStorage`, PBKDF2-SHA256 + AES-256-GCM with a passphrase you choose; the
  passphrase is never stored or sent).
- After you sign in, the browser asks for the passphrase and hands the state to the panel, which holds it **in memory**. Every change is
  pulled back and re-encrypted in the browser within a moment. The panel's own encryption key for stored keys and tokens is made fresh
  in memory and travels inside that encrypted state, so it survives restarts without ever touching disk.
- Many browsers and devices can use the panel at the same time: each one gets its own isolated state in memory (its own servers, apps,
  DNS accounts, tokens, key and audit trail) and never sees another's. **Lock panel**, signing out, the session ending, or
  `PANEL_PRIVATE_SERVER_IDLE_MINUTES` (default 240) of no use wipes just that browser's state from the panel's memory.
- A panel restart (or an idle wipe) loses nothing: the browser hands the state back automatically.
- **No login.** Because nothing sensitive is stored on the panel, there are no accounts: the browser passphrase is the only gate. The Users
  page and sign-in screen are gone, and the panel host itself (`PANEL_ENABLE_LOCAL`) cannot be managed. Anyone who can reach the port can open
  the panel and use it with their *own* vault, with a separate state for each browser. That still lets a stranger use the
  panel as a relay to reach hosts from its network, so the panel refuses to listen on anything but `127.0.0.1` without a login: keep
  `PANEL_HOST=127.0.0.1` behind an authenticating HTTPS reverse proxy, or set `PANEL_ALLOW_OPEN=true` if the network already restricts access.
  If you do want a login (for example on a shared network), set `PANEL_ADMIN_USER` and `PANEL_ADMIN_PASSWORD` (at least 10 characters):
  the sign-in screen returns, with that admin. Sessions, two-step secrets and the audit log (last 1,000 entries) stay in memory and are
  gone after a restart. Scratch files (deploy logs, database safety dumps) go to a temporary folder deleted on exit.
- Needs a secure page (HTTPS or `localhost`); the browser's Web Crypto is unavailable on plain HTTP.
- While nobody has unlocked the panel, it manages nothing: app webhooks, redeploys and anything else that needs its configuration wait until
  you unlock. Clearing the browser's site data deletes the configuration, and a forgotten passphrase cannot be recovered.

## Sending prompts to Claude from your backend

**Claude → Worker for your backend** installs a service that runs prompts from a queue. It needs Claude Code and MariaDB/MySQL on that
server. Choose your app's database, how Claude signs in, and press *Install worker*:

- **Anthropic API key** for production, when the prompts come from your app or its users.
- **Pro or Max sign-in** (the `claude auth login` already made on that server) for testing with your own prompts.
  To go to production, choose the API key on the same card and press *Update worker*. Anthropic's terms do not allow
  serving other people's requests from a plan. Jobs count against the plan's limits.

The panel creates `claude_jobs`, a database user limited to that table, and `panel-claude-worker.service`, which runs one job at a time
with no tools (Claude can only write text). Your backend uses its own database user:

```sql
INSERT INTO claude_jobs (prompt) VALUES (?);                      -- keep the new id
SELECT status, result, error FROM claude_jobs WHERE id = ?;       -- repeat until status is 'done' or 'failed'
```

**A database on your own computer (WAMP), for testing:** choose *On my own computer* on the worker card. The panel prints the SQL to run
once in phpMyAdmin (it creates `claude_jobs` and a user that can only read and update it) and the `ssh -R` command that makes your
database reachable on the server's `127.0.0.1`. Keep that window open: jobs wait while it is closed. The server needs only the `mysql`
client, not a database server.

Anyone who can insert into the table spends your API credit: never insert unchecked, unlimited user input, and set a spend limit.

## Sending prompts from other apps (HTTP API)

**Claude → API for other apps** installs a small Python service in front of the worker's queue (the worker's database must be on that
server). It listens on `127.0.0.1`; to reach it from elsewhere, add a site on **Domains** that forwards to it and issue a certificate.
Create one token per app, with a daily limit. Tokens are shown once, only their hash is stored, and each app sees only its own prompts.

```
POST /prompts        {"prompt": "..."}   -> 202 {"id": 1, "status": "pending"}
GET  /prompts/1                          -> {"id": 1, "status": "done", "result": "...", "error": null}
Authorization: Bearer <token>
```

Use an API key for the worker before anyone but you connects.

**Skills** (same page, worker database on the server). A skill is written instructions Claude reads with a request.
- *Approved skills:* write it yourself, upload a `SKILL.md` or text file (instructions only, no scripts), or describe what you want and let
  Claude draft it. Then choose which apps may use it and click **Approve and save**.
  Apps add `"skill": "name"` to their request. A backend that inserts into `claude_jobs` itself sets the `skill` column.
- *Self-learning (per app):* after each answer Claude decides whether the request showed a lasting preference and rewrites that app's notes,
  with no approval. The notes apply only to that app; you can read, edit or delete them. It costs a second Claude call per request, and
  a bad request can distort that app's later answers until you fix the notes. Claude still has no file or server access.

**Images** (for design and UI reviews): add `"images": [{"type": "image/png", "data": "<base64>"}]` to a request. PNG, JPEG or WebP,
up to 5 images of 5 MB each. They are deleted from the database when the job finishes. A domain site accepts 10 MB per request by
default: raise its maximum upload size to 40 MB to use the full limit. Claude cannot open links, so your app takes the screenshot.

After upgrading, click **Update worker**, then **Update API**.

## Deploying apps (any framework)

**New app → paste the Git repository → Detect framework** (or pick one from the list). The panel fills in the build, start, serving and health settings.
If the server lacks something the framework needs (Node.js, Java, .NET, PHP, Composer, Go, Python…), the form shows it and offers a one-click **Install**.

| Framework | Runs as | What the panel does |
|---|---|---|
| React / Vue / Angular / Vite, plain HTML | **static files** | build, find the output folder (`dist`, `build`, `out`, Angular's `dist/<app>/browser`…), nginx serves it with client-side-routing fallback; no process |
| Next.js, Nuxt, NestJS, Express / Fastify / any Node server | **service** | install, build, run as a systemd service on its own port behind nginx |
| Spring Boot (Maven / Gradle) | **service** | build the jar (wrapper if present), `java -jar` on the assigned port |
| .NET / ASP.NET Core | **service** | `dotnet publish`, run the published app on the assigned port |
| Go, Python (Django / Flask / FastAPI), custom | **service** | build / virtualenv, run your start command on the assigned port |
| Laravel, plain PHP / WordPress | **PHP-FPM** | `composer install`, optional asset build, shared `storage/`, database migrations *before* going live, PHP-FPM reload; files and artisan run as the web user |

Each deploy, on the server: clones the branch into a fresh `releases/<timestamp>` folder (no `.git` kept), writes the `.env`, links shared folders, installs and builds (with the `.env` loaded), runs the release command (for Laravel: migrations; **a failure cancels the deploy before anything changes**), then atomically switches `current` (and `live` for static/PHP apps), restarts or reloads, and health-checks.
**If the check fails it switches back to the previous release and verifies that one is healthy**: the deploy is reported as *rolled back* (or *failed* if the old version is down too, never silently "fine"). Old releases are pruned (default keep 5, never the live or previous one). A failed clone/install/build never touches what is live; one deploy per app at a time; every deploy keeps its log; **Releases** rolls back to any kept release (database changes are *not* reverted, and the log says so).
Layout: `/srv/apps/<name>/{releases/, shared/{.env,storage…}, current, live}` (configurable). Build caches live in `shared/home` so repeat builds are fast.

Health check: services over HTTP on their port (any answer below 500 by default, or strict 2xx/3xx); static sites check that the build produced an index file; PHP apps check through nginx if you give a health host name, otherwise that `index.php` exists.

**Secrets** (git token / deploy key, env values) are encrypted in the panel's store and reach the server only inside the script sent over the SSH channel's stdin (never in a process command line); the deploy key and token helper exist only in a private temp directory for the duration of the clone. SSH deploy keys use `StrictHostKeyChecking=accept-new` (trust on first use) for the git host.

**Environment (.env) editor:** admins can **Reveal & edit** the whole file as `NAME=value` text (quotes, `#` and newlines are handled), then **Save** (next deploy) or **Save & apply now** (writes the file and restarts the service / reloads PHP-FPM and refreshes Laravel's config cache; for static sites **Save & redeploy**, because they read variables at build time). You are told if the app does not come back healthy. Revealing values is audited; viewers only see variable names; values are never written to the audit log. `PORT` and `NODE_ENV` are set by the panel.

**Webhook auto-deploy:** enable it on the app page to get a URL + secret. GitHub (push event, `application/json`, HMAC-SHA256 signature) or any CI triggers a deploy of the app's branch; other branches/events are ignored, calls are rate-limited, rotating the secret invalidates the old one. The panel must be reachable from the internet at that URL (set `PANEL_PUBLIC_URL` behind a reverse proxy and expose only `/api/hooks/`).

### Apps already on the server come back when you re-add it

The panel keeps its settings in your browser, so a new browser, cleared site data or a re-added server starts with an empty list. Every
successful deploy and every saved change therefore leaves a copy of the app's settings (never a secret) next to the app, in
`<apps folder>/<name>/.panel-app.json`. Whenever you open the Deploy page, and right after you add a server, the panel looks for app
folders in its apps folder, `/srv/apps` and `/var/www` and **restores the ones with a settings file automatically**, with their settings and environment variables (read from `shared/.env`).
Private repositories need their access token or deploy key entered again (they are never stored on the server). Apps deployed by an older
panel have no settings file yet and wait in a card: type their repository URL once and the port is read from the service unit; the next deploy writes the file.
Laravel apps and nginx sites you adopted are added again with the same *Add an existing app* / *Adopt* buttons.

### Already running something? Adopt it as it is

- **Existing nginx sites:** *Domains* lists hand-written nginx files it finds and offers **Add to panel**. The file is kept byte for byte (same name, same content): you get DNS and HTTPS checks, certificate status and a validated editor. Nothing is rewritten or duplicated; removing it from the panel leaves the file alone unless you ask to delete it.
- **Existing Laravel apps:** *Deploy → PHP / Laravel apps → Add existing app* reads the app without running it (versions, git state, `.env` highlights without secrets, PHP-FPM user, queue workers, scheduler) and flags problems (debug on in production, missing vendor, storage owned by the wrong user, no queue worker…). Then: maintenance mode, a fixed list of safe artisan commands (clear/cache config, queue restart, migrate status/run…) always run as the owner of `storage/` so cache and log files keep the right owner, log viewer with filter, and a raw `.env` editor (comments and order kept, backup `.env.panel-bak`, owner and mode unchanged, `APP_KEY` removal needs confirmation). Destructive commands (`migrate:fresh`, rollback, `db:wipe`, `db:seed`) are deliberately not offered.
- When you are ready, create a normal app from the same repository to move to panel-managed releases, health checks and rollback.

## Domains, HTTPS and nginx

**Domains → Add domain** creates `/etc/nginx/conf.d/panel-<domain>.conf` (reverse proxy to an app or URL, or static files with optional SPA fallback), validates it with `nginx -t`
(a rejected config is rolled back byte for byte) and reloads nginx. Websockets work, large uploads are configurable, IPv6 listeners are only emitted on hosts that have IPv6.

**Checks** (Overview tab): DNS from the system resolver plus Cloudflare and Google (flags wrong IPs, missing records, propagation differences, AAAA that would break visitors, CAA that blocks Let's Encrypt),
HTTP/HTTPS status, redirects, certificate trust/expiry/name coverage, and the same tests *directly against the server's IP*, so you can verify a new site before pointing DNS at it.

**HTTPS:** *Issue certificate* runs certbot (webroot validation on port 80), then rewrites the site with a TLS server block and an HTTP→HTTPS redirect. Staging mode for test runs, *Renew now*, *Remove certificate*.
Renewal is automatic through the `certbot-renew.timer` the panel installs (twice a day, reloads nginx via a deploy hook). A failed request changes nothing.

**Editing nginx:**
- *Per domain:* use the settings and "custom directives", or **Edit full config manually** to own the whole file (manual mode; switch back any time).
- *Server-wide:* **Edit config files…** opens `nginx.conf` and every file in `conf.d` (create / edit / delete); panel-generated files are shown read-only.
- Every save is written, checked with `nginx -t`, and reloaded; on failure the previous content is restored and nginx's error is shown. A `.panel-bak` copy of the previous version is kept.

Requirements on the managed server: the SSH user needs **passwordless sudo** (default for `ec2-user`) for services, nginx and certbot; ports 80/443 open in the security group; DNS pointing at the instance (Elastic IP recommended).
`PANEL_PHP_SOCKET` (default `unix:/run/php-fpm/www.sock`) sets the PHP-FPM socket nginx talks to. `PANEL_ENABLE_LOCAL` (managing the panel's own host with the limited sudoers rules from `--manage-local`) does not cover deploy/domains, which need broader sudo: manage hosts over SSH instead.

## DNS & Email (domain control)

**DNS & Email** (admin only) manages the DNS of your domains from the panel, like Cloudflare's own dashboard, for the zones of a connected provider account. Cloudflare is supported today; the provider code (`server/lib/dnsprovider.js`) is a small interface so another DNS or mail provider can be added.

1. **Connect an account.** Create a Cloudflare API token (My Profile → API Tokens → *Edit zone DNS* template, plus *Zone · Email Routing Rules · Edit* and *Account · Email Routing Addresses · Edit* for mail) and paste it. It is checked with Cloudflare, then stored encrypted (like server passwords) and never shown again or written to the audit log.
2. **DNS records.** List, add, edit and delete A, AAAA, CNAME, TXT, MX, NS, SRV and CAA records with per-type validation.
3. **Subdomain → app.** Type a name (`shop`), choose what answers there (an app, a port, PHP, static files, a redirect) and the panel creates the DNS record pointing at this server, the nginx site and reloads nginx. If the nginx site cannot be created, the DNS record it just made is removed again. An existing record that points elsewhere is only replaced after you confirm. Get the HTTPS certificate from the domain's page once DNS has spread.
4. **Email forwarding** (Cloudflare Email Routing). Turn it on (Cloudflare adds the MX, SPF and DKIM records), then add rules like `info@example.com → you@gmail.com`, pause or delete them, and choose what happens to every other address. Each destination must be confirmed once from a link Cloudflare emails; the panel asks for it and tells you when a destination is still waiting. This forwards mail only; it does not send it.

**Cloudflare Pages** (sidebar → Cloudflare Pages, same connected token). Needs the extra token permission *Account · Cloudflare Pages · Edit*. Lists the projects of each Cloudflare account, shows deployments (retry, roll production back, delete), adds or removes custom domains, starts a build for Git-connected projects, creates an empty project and deletes a project (you confirm by name). The page is hidden by default; set `PANEL_CF_PAGES=true` in the panel's environment to show it (menu entry and API). **New project → Build it from a Git repository** connects GitHub or GitLab (owner, repository, build command, output folder) so Cloudflare builds and redeploys on every push; Cloudflare's Git app must be authorised for the account once in its dashboard. **Upload a site** (project menu ⋯) sends a built folder (or files) from your browser through the panel to Cloudflare as a new deployment; `_headers`, `_redirects` and `_routes.json` are used as settings, and files Cloudflare already has are not sent again. Limits: 20,000 files, 25 MiB each, and the panel's upload limit (`PANEL_MAX_UPLOAD_MB`); sites with a `_worker.js` (Pages Functions) need `wrangler`.
5. **Health.** Checks nameservers, where the domain points, MX, SPF, DMARC, DKIM and CAA, and offers a one-click *Add record* for what is missing.

## Databases

**Databases** manages MariaDB and PostgreSQL on the server with buttons only: install, create a database (with its own user and a generated password shown once), give or remove a user's access, set a new password, export (compressed, downloadable), import (replaces the database after saving a safety copy, and restores it automatically if the file is bad), and "Use in app", which writes the connection settings into an app's `.env`/environment. Destructive actions require typing the name back.

## Backups

**Backups** protect databases, deployed-app data and any folder. A job lists what to save, when (hourly/daily/weekly or only on demand) and how many backups to keep; optionally each backup is also copied to Amazon S3 (install the AWS CLI with one click). Schedules are systemd timers created on the server, so they run even when the panel is closed; every run writes a manifest that the panel reads back. Restore a database in place (safety copy first, automatic rollback), unpack files into a separate folder, or overwrite in place (current files are saved first). S3 secrets are stored encrypted and live on the server only in a root-only file.

Apps can be placed in `/var/www`, `/srv/apps` or any other folder when you create them; a folder that already contains files the panel did not create is never deployed into.

The Backups page lists databases and apps that are in no backup job (with a one-click *Back these up*), and the Databases page marks each database as backed up, failing or not backed up, with a *Back up…* shortcut.

## Security

**Security** gives a checkup with one-click fixes: SSH settings, firewall, fail2ban, automatic security updates, risky accounts and the last 24 hours of failed logins.

- **SSH hardening** (turn off root login / password login) is written to one separate file, checked with `sshd -t`, verified with `sshd -T`, and then the panel opens a brand-new connection to prove it still works. If that fails, **the server undoes the change by itself** after a short delay, so a mistake cannot lock you out. The panel refuses to disable root login when it connects as root, or password login when the user has no key.
- **Firewall** (firewalld): SSH and the panel's own connection port are opened *before* the firewall starts and can never be closed from the panel. Open or close ports and services with buttons.
- **fail2ban** blocks addresses after repeated failed SSH logins; the panel's own address is whitelisted. (Amazon Linux 2023 may not ship fail2ban; the panel says so clearly if the package is missing.)
- **Automatic security updates** via dnf-automatic (security updates only).
- **Two-step verification** for panel accounts (authenticator app, recovery codes) under your account menu; admins can reset a user's second step on the Users page.

Remember that on AWS the instance's Security Group is the first firewall: keep it in sync with what you open here.

The **Firewall** tab also shows *What is reachable from outside*: every program listening on a public address, checked against the firewall rules (reachable / blocked / no firewall running), with database and remote-control ports called out. Opening such a port asks for confirmation first. A cloud firewall such as an AWS Security Group is not visible from the server; use Network → Test ports for that.

## nginx and frameworks

The nginx configuration follows the app: its framework and the folder it lives in (`/var/www`, `/srv/apps`, anything). Next.js and Nuxt fingerprinted build files are cached for a year; React/Vue/Angular builds never cache `index.html`; Spring Boot and .NET get larger proxy buffers and forwarded-host headers; Laravel hides the PHP version; WordPress blocks PHP in uploads. For existing folders, **Check folder** looks inside and picks the right web root (Laravel's `public/`, a build's `dist/`, WordPress, plain PHP) and tells you if it is a Node app that needs a port instead. After saving, the panel warns if the nginx user cannot enter a parent folder (the usual cause of 403 errors).

## Cheat sheet and "what does this button run?"

Hover (or keyboard-focus) any button that acts on the server and a tooltip shows the exact commands it runs, for example `systemctl restart nginx` or the whole deploy sequence for an app. Buttons that only change the panel say so. The **Cheat sheet** page lists 190+ commands for Amazon Linux 2023 in 20 sections (system, services, logs, files, permissions, network, firewall, SSH, dnf, nginx, HTTPS, PHP/Laravel, Node/Java/.NET/Go/Python, Docker, Git, databases, backups, cron, security, troubleshooting recipes and where the panel keeps its files). It is searchable, marks risky commands, links to the panel page that does the same with a button, and can copy a command or open it in the Terminal page.

## MySQL panel (WAMP, XAMPP or any MySQL / MariaDB)

The **MySQL** page connects directly to a database over TCP, with a built-in client (nothing to install). Use **Look for a local database** to find WAMP / XAMPP (127.0.0.1:3306–3309, user `root`, empty password by default), or add any connection by hand. To reach the database of a managed server **through SSH**, choose that server in the connection form: the database port never has to be open to the internet. Connection passwords are stored encrypted.

**A database on your own computer, with the panel on a production server.** The panel cannot see your PC, so open a reverse SSH tunnel from the PC to one of your servers (the MySQL page prints the command, including `-i <your key file>` if you enter one: `ssh -N -o ExitOnForwardFailure=yes -i key.pem -R 127.0.0.1:13306:127.0.0.1:3306 user@server`) and add a connection to `127.0.0.1:13306` *through SSH on that server*. Nothing is exposed to the internet; closing the tunnel ends access.

Per connection: browse databases and tables, see structure, indexes and foreign keys; browse rows with paging, sorting and filters; insert, edit and delete rows (by primary key; views and tables without a key are read-only); run SQL (several statements, results as grids, a confirmation for destructive statements); export a whole database or chosen tables as `.sql` / `.sql.gz` (structure, data, views, triggers, routines) and import `.sql` / `.sql.gz` files (a safety export is saved first; the run stops at the first error and says which statement it was); manage users and privileges; see server status, variables and running queries, and end a stuck connection. The `root` and system accounts cannot be dropped from the panel.

Login methods supported: `mysql_native_password` and `caching_sha2_password` (MySQL 8). MariaDB is covered by the automated tests; the MySQL 8 login path follows the protocol but has only been verified by unit tests.

## Restart, SSH settings

**Reboot server** (Dashboard, and on the Updates page when a reboot is advised) asks for the server name, starts `systemctl reboot` a few seconds later so the answer reaches you, then waits and reconnects. The **SSH** page edits the SSH server as a form (login rules, limits, idle timeouts, forwarding, logging), as raw config files, and the authorised keys: every change is validated by `sshd -t`, verified with `sshd -T`, tested with a brand-new connection and undone by the server itself if that test fails. The port can never be changed from the panel, and the key the panel uses cannot be removed.

## Install the panel on Amazon Linux 2023

```bash
sudo dnf install -y git
git clone https://github.com/lizzy-km/server-panel && cd server-panel
sudo ./deploy/install-al2023.sh
```

The installer installs Node.js, creates an unprivileged `panel` user, installs the app to `/opt/server-panel`, stores data in
`/var/lib/server-panel`, generates a `PANEL_SECRET` in `/etc/server-panel.env`, installs a systemd unit and prints the setup token.
Re-run it to upgrade; users, servers and the audit log are preserved. Put the panel in the same VPC as the servers it manages and use
their private IPs where you can.

The panel listens on `127.0.0.1:8080` only — reach it with a tunnel (`ssh -L 8080:127.0.0.1:8080 ec2-user@<panel-ip>`, or an SSM
port-forward), or put it behind an ALB / nginx / Caddy with TLS and set `PANEL_SECURE_COOKIES=true`.

`--manage-local` additionally lets the panel manage **the machine it runs on** (sets `PANEL_ENABLE_LOCAL=true` and installs narrow
sudoers rules for `systemctl`, `journalctl` and `dnf`); `--with-cron` / `--with-docker` set those up there. It is off by default because the
panel is meant to manage remote servers.

### Update the panel automatically from Git

`deploy/auto-update.sh` checks Git every few minutes and updates the panel when the branch has new commits. Run it from cron as root on the
panel server, using the clone you installed from (the installer copies the code to `/opt/server-panel`, so re-running it is how an update lands):

```bash
sudo install -m 755 deploy/auto-update.sh /usr/local/bin/server-panel-update
echo '*/5 * * * * root PANEL_APP_DIR=/home/ec2-user/server-panel PANEL_REINSTALL=1 /usr/local/bin/server-panel-update >> /var/log/server-panel-update.log 2>&1' | sudo tee /etc/cron.d/server-panel-update
```

`PANEL_APP_DIR` is your clone (it must be a git checkout with `origin` set). If instead the service runs straight from a clone
(`WorkingDirectory` of the unit points at it), drop `PANEL_REINSTALL=1`: the script then just restarts the `server-panel` service.

| Variable | Default | |
|---|---|---|
| `PANEL_APP_DIR` | `/opt/server-panel` | the git checkout to update |
| `PANEL_UPDATE_BRANCH` | `main` | branch to follow |
| `PANEL_REINSTALL` | `0` | `1` = re-run `deploy/install-al2023.sh` from the checkout instead of restarting the service |
| `PANEL_SERVICE` | `server-panel` | systemd unit to restart |
| `PANEL_HEALTH_URL` | `http://127.0.0.1:8080/api/session` | must answer after the restart (change it if you set `PANEL_PORT`) |
| `PANEL_HEALTH_WAIT` | `30` | seconds to wait for it |
| `PANEL_GIT_USER` | owner of the checkout | user that runs `git` |

Each run does nothing when there are no new commits. It only fast-forwards, and stops with a message in the log when the checkout has local
edits or has diverged from `origin`. After applying the update it waits for the panel to answer; if it does not, it goes back to the previous
commit and applies that again. Updating restarts the panel: browser-held state is handed back automatically, but a running deploy log or terminal
session is interrupted, so pick a branch you only push tested code to. There is no npm step: `node_modules/` is committed (see *Vendored dependencies*).
Check the log with `tail /var/log/server-panel-update.log`.

## Run the panel in Docker

```bash
cp .env.example .env
sed -i "s/^PANEL_SECRET=.*/PANEL_SECRET=$(openssl rand -hex 32)/" .env   # encrypts stored SSH keys - back it up
docker compose up -d --build
docker compose logs panel | grep -i "setup token"                          # first-run token for the admin account
```

Open `http://127.0.0.1:8080`. The image is `node:22-alpine`, runs as an unprivileged user with a read-only root filesystem, all capabilities
dropped and a health check; dependencies are vendored so the build needs no npm. Users, servers, encrypted keys and the audit log live in
the `panel-data` volume.

| Task | Command |
|---|---|
| Logs / status | `docker compose logs -f panel` / `docker compose ps` |
| Upgrade | `git pull && docker compose up -d --build` (data is kept) |
| Back up data | `./deploy/docker/backup-data.sh` (restore: `./deploy/docker/backup-data.sh restore FILE.tar.gz`) |
| Automatic HTTPS | set `PANEL_DOMAIN`, `PANEL_SECURE_COOKIES=true`, `PANEL_PUBLIC_URL=https://<domain>` in `.env`, then `docker compose --profile https up -d --build` (Caddy gets a Let's Encrypt certificate; ports 80/443 must be reachable) |

The port is published on `127.0.0.1` only (`PUBLISH_ADDR` / `PUBLISH_PORT` change it); do not set `PUBLISH_ADDR=0.0.0.0` without TLS in front.
The container manages **remote servers over SSH** - it cannot manage the Docker host itself (`PANEL_ENABLE_LOCAL` is not supported in the container).
From inside a container, reach servers by their normal IP/hostname; use `host.docker.internal` (add `extra_hosts: ["host.docker.internal:host-gateway"]`) for a server on the Docker host.

## Vendored dependencies

`node_modules/` is committed on purpose (so installs work on networks that block npm and the exact audited versions are what runs):
`ssh2` 1.17.0, `asn1` 0.2.6, `bcrypt-pbkdf` 1.0.2, `safer-buffer` 2.1.2, `tweetnacl` 0.14.5 — licenses are in each package folder
(MIT / BSD-3-Clause / Unlicense). To update: `npm install ssh2@<version> --omit=optional --ignore-scripts`, then delete what must not be committed —
`rm -rf node_modules/ssh2/test node_modules/ssh2/examples node_modules/ssh2/util node_modules/ssh2/lib/protocol/crypto/build node_modules/.package-lock.json`
(ssh2's test fixtures contain sample private keys that GitHub's secret scanning blocks; `util/` holds a Pageant test `.exe` this panel never uses; the rest is build leftovers) — run `npm test`
(`test/vendor.test.js` fails if key material, binaries or version drift sneak in) and commit. ssh2 runs on its pure-JavaScript crypto; no native build is used or needed.
`.gitattributes` keeps these files byte-identical on Windows (no line-ending conversion).

## Configuration (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `PANEL_HOST` / `PANEL_PORT` | `127.0.0.1` / `8080` | Bind address / port |
| `PANEL_DATA_DIR` | `./data` | Users, servers, encrypted keys, audit log (mode 0600) |
| `PANEL_SECRET` | *(unset)* | Encrypts stored SSH keys. If unset, a random key is kept in `<data>/master.key` |
| `PANEL_ENABLE_LOCAL` | `false` | Also manage the machine the panel runs on |
| `PANEL_FILES_ROOT` | `$HOME` | File-manager root for the local host (remote servers have their own root) |
| `PANEL_LOG_DIRS` | `/var/log` | Directories the log viewer may read (on the target) |
| `PANEL_ENABLE_EXEC` | `true` | Set `false` to disable the Terminal page entirely |
| `PANEL_USE_SUDO` | `true` | Local host only: use `sudo -n` when not root |
| `PANEL_SECURE_COOKIES` | `false` | Set `true` behind HTTPS |
| `PANEL_PUBLIC_URL` | *(request host)* | Base URL shown for webhook URLs (set behind a reverse proxy) |
| `PANEL_STATELESS` | `true` | `false` brings back the data folder (`panel.json`, `audit.log`, `master.key`) |
| `PANEL_ADMIN_USER` / `PANEL_ADMIN_PASSWORD` | *(unset)* | Turns the sign-in screen back on in stateless mode (10+ character password); unset = no login |
| `PANEL_ALLOW_OPEN` | `false` | Allow the login-less stateless panel to listen on a non-loopback `PANEL_HOST` |
| `PANEL_SESSION_HOURS` | `12` | Session lifetime |
| `PANEL_PRIVATE_SERVER_IDLE_MINUTES` | `240` | Minutes without use before a browser-only server is dropped from the panel's memory |
| `PANEL_MAX_UPLOAD_MB` | `200` | Upload limit |
| `PANEL_SAMPLE_MS` / `PANEL_HISTORY` | `3000` / `200` | Metrics interval / points kept (sampling only runs while someone is viewing a server) |

Paths on the managed servers can be changed with `PANEL_APPS_DIR` (`/srv/apps`), `PANEL_UNIT_DIR`, `PANEL_NGINX_CONF_DIR`, `PANEL_NGINX_LOG_DIR`, `PANEL_NGINX_CONF`, `PANEL_LETSENCRYPT_DIR`, `PANEL_ACME_ROOT` (mainly for tests); `PANEL_COMPOSE_DIR` (`/srv/compose`) is where the Compose page keeps its projects.
`PANEL_ALLOW_LOCAL_REPOS=true` permits `file://` repositories (tests only; leave off).

## Security model — read this before exposing it

This tool holds SSH keys to your servers and can restart services, delete files and run commands on them. Protect it like a bastion host.

- **SSH keys are encrypted at rest** (AES-256-GCM) and are **never returned by the API** or shown again after upload. With `PANEL_SECRET`
  (set by the installer, stored in `/etc/server-panel.env`, outside the data dir) a copy of the data directory alone is useless; with only
  `master.key` it protects against leaking `panel.json` by itself, not against someone who can read the whole data directory. **Back up
  `PANEL_SECRET`** — without it stored keys cannot be decrypted (you would re-add the servers).
- **Host keys are pinned** by SHA-256 fingerprint after you verify them; mismatches are refused (no silent trust-on-first-use after setup).
- **Use dedicated, least-privilege keys.** Anyone who is a panel *admin* can run commands on every managed server as that SSH user; a
  compromise of the panel host equals a compromise of those keys. Prefer a dedicated key pair per panel, restrict port 22 on the targets
  to the panel's IP/security group, and rotate via *Edit → Replace SSH key*.
- Admins can make the panel connect to any host:port it can reach (that is the feature); don't give the admin role to people you wouldn't give SSH to.
- **Binds to localhost by default**; remote access needs a tunnel or a TLS reverse proxy.
- Passwords are scrypt-hashed (min 10 chars); sessions are random 256-bit tokens stored hashed, `HttpOnly` + `SameSite=Strict`; password changes revoke sessions.
- State-changing requests require a custom header and a same-origin `Origin` (CSRF). Strict CSP, and the UI never uses `innerHTML`.
- Login is throttled per IP; first-run setup needs the console token.
- Every value sent to a server is shell-quoted or validated (unit names, container IDs, package names, signals, paths); the file manager and log viewer are confined
  (traversal and symlink escapes blocked, verified by tests against a real SFTP server). Only the Terminal page runs arbitrary shell: admin-only and audited.
- Deploy/domain inputs are validated and quoted: repository URLs (no `ext::`/option injection, `GIT_ALLOW_PROTOCOL` restricted), branch names, commands, ports, domains, upstreams, file names, environment names. Admin-supplied build/start commands and nginx directives are *meant* to run/apply as written, so the admin role is powerful; nginx edits are always validated and rolled back.
- Viewers can monitor every server (including app/domain status, DNS and HTTP checks) but cannot reach Files, Logs, Cron, Terminal, Servers, Users, Audit, deploy logs, env values, webhook secrets or nginx text, and cannot change anything.
- Domain checks make the panel host resolve and connect to registered domains (admin-created); only status, headers and certificate details are returned.

## Layout

For a module-by-module explanation of how everything works (functions, design reasons, flow charts), see [docs/TECHNICAL.md](docs/TECHNICAL.md).


```
server/index.js         HTTP server, routing, auth/CSRF pipeline, server-scoped routes (?server=<id>)
server/lib/host.js      LocalHost + SshHost (ssh2 exec/SFTP, host-key pinning, sudo fallback)
server/lib/keys.js      .pem / OpenSSH / .ppk loading and PPK v2/v3 conversion
server/lib/argon2.js    pure-JS Argon2 (for passphrase-protected PPK v3)
server/lib/vault.js     AES-256-GCM encryption of stored secrets
server/lib/servers.js   server registry: add/verify/update/remove, live connections
server/lib/sys.js       metrics sampler, disks, processes, sockets (via a host)
server/lib/ops.js       services, docker, files, logs, cron (via a host)
server/lib/pkg.js       dnf updates / upgrades      server/lib/aws.js  EC2 instance metadata
server/lib/auth.js      users, scrypt, sessions, throttling
public/                 single-page UI
deploy/                 AL2023 installer + systemd unit
test/                   unit + end-to-end tests (node:test)
```

### Deploying the panel with the panel

Server Panel is a normal Node.js project, so a panel can deploy another panel onto a managed server: **Deploy → New app**, framework *Node.js*, the repository URL of this project, and a port. Nothing else needs configuring:

- The panel listens on the `PORT` the Deploy page assigns (`PANEL_PORT` still wins if you set it).
- Its dependencies are committed in `node_modules`, so the install step is skipped (no registry access needed).
- Its data (users, servers, SSH keys, logs) lives in `<app folder>/shared/data`, shared by every release, so a new deploy never starts from an empty panel. Set `PANEL_DATA_DIR` to put it somewhere else.
- Health check path: `/api/session`.

The new panel's first-run **setup token** is printed in its log (the setup screen shows the exact command for your case). Easier: add `PANEL_SETUP_TOKEN=<10 to 128 letters, digits or . _ ~ ->` to the app's environment before the first start, and that is the token you type.

Put the new panel behind a domain with HTTPS (Domains page) and add `PANEL_SECURE_COOKIES=true` (and `PANEL_SECRET`) in the app's environment. Do not deploy a panel onto the machine that runs the panel doing the deploying: restarting the service ends the deploy part-way through. Use `deploy/install-al2023.sh` for that machine instead.

## License

Server Panel is free software under the **GNU General Public License v3.0** (see [LICENSE](LICENSE)): you may use, study, change and share it, and anything you distribute based on it must stay under the same license. The vendored packages above keep their own (GPL-compatible) licenses.
