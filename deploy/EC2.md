# Run Server Panel on an AWS EC2 instance

A step-by-step for the machine that **runs** the panel. The servers it manages are added later, from the panel itself.

## What you need

- An AWS account, and a key pair (`.pem`) for the new instance.
- Optional: a domain name, if you want `https://panel.example.com` instead of an SSH tunnel.

## 1. Launch the instance

EC2 → **Launch instance**:

| Setting | Choose |
|---|---|
| Image | **Amazon Linux 2023** (x86_64 or arm64, both work) |
| Type | `t3.micro` (1 GB) is enough for the panel; `t3.small` (2 GB) is more comfortable |
| Key pair | an existing one, or create a new `.pem` and keep it safe |
| Network | the **same region and VPC** as the servers you will manage |
| Storage | 10 GB gp3 |
| Security group | inbound **SSH (22) from your own IP only**. Do **not** open port 8080: the panel listens on `127.0.0.1` only. (Open 80 and 443 only if you use the nginx option in step 5.) |

## 2. Give it a fixed address

EC2 → **Elastic IPs** → *Allocate*, then *Associate* with the instance. A fixed address lets the servers you manage allow SSH from the panel's IP, and it survives a stop and start.

## 3. Install the panel

```bash
ssh -i your-key.pem ec2-user@<elastic-ip>

sudo dnf install -y git
git clone https://github.com/lizzy-km/server-panel
cd server-panel
sudo ./deploy/install-al2023.sh
```

The installer installs Node.js, creates an unprivileged `panel` user, installs the app in `/opt/server-panel`, keeps data in `/var/lib/server-panel`, generates `PANEL_SECRET` in `/etc/server-panel.env`, starts a systemd service called `server-panel` and prints the **setup token**.

If the repository is private, clone with a token: `git clone https://<token>@github.com/lizzy-km/server-panel`.

### Choose your own setup token (optional, easier)

```bash
echo 'PANEL_SETUP_TOKEN=pick-something-long-1234' | sudo tee -a /etc/server-panel.env
sudo systemctl restart server-panel
```

Otherwise read the printed one again with:

```bash
sudo journalctl -u server-panel --no-pager -n 100 -o cat | grep "Setup token"
```

## 4. Open the panel the private way (simplest, nothing exposed)

On your own computer:

```bash
ssh -i your-key.pem -L 8080:127.0.0.1:8080 ec2-user@<elastic-ip>
```

Leave that running and open <http://127.0.0.1:8080>. Enter the setup token and create the admin account.

## 5. Or give it an HTTPS address (optional)

Pick one.

**A. nginx and Let's Encrypt on the same instance.** Point a DNS `A` record for `panel.example.com` at the Elastic IP, open ports **80** and **443** in the security group, then:

```bash
sudo dnf install -y nginx certbot python3-certbot-nginx
sudo tee /etc/nginx/conf.d/panel.conf >/dev/null <<'EOF'
server {
    listen 80;
    server_name panel.example.com;
    client_max_body_size 200m;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
EOF
sudo systemctl enable --now nginx
sudo certbot --nginx -d panel.example.com
echo 'PANEL_SECURE_COOKIES=true' | sudo tee -a /etc/server-panel.env
sudo systemctl restart server-panel
```

**B. Cloudflare Tunnel (no inbound ports at all).** Install `cloudflared`, create a tunnel that points `panel.example.com` at `http://127.0.0.1:8080`, then add a Cloudflare Access rule so only your own login can reach it. Keep the security group closed except SSH, and set `PANEL_SECURE_COOKIES=true` as above.

## 6. Add the servers you want to manage

In the panel: **Servers → Add server**. Use the server's **private IP** if it is in the same VPC, the user (`ec2-user` on Amazon Linux), and its `.pem` key. Check the host-key fingerprint it shows.

On each managed server's security group, allow **SSH (22) from the panel's security group** (or from `<elastic-ip>/32`). That is what makes "connection timed out" go away.

## 7. Lock it down

- Turn on **two-step verification**: click your name at the bottom of the menu.
- Keep port 8080 closed. Only SSH (from your IP) and, if you chose nginx, 80/443 should be open.
- Optional: on the Users page, give teammates the **viewer** role unless they need to change things.

## 8. Back it up

Two things matter. Keep both somewhere other than this instance:

| File | Why |
|---|---|
| `/var/lib/server-panel/` (`panel.json`, `master.key`) | your users, servers and encrypted SSH keys |
| `/etc/server-panel.env` | `PANEL_SECRET` decrypts those keys: without it the stored keys are unreadable |

Take regular EBS snapshots of the instance as well.

## Upgrade later

```bash
cd ~/server-panel && git pull && sudo ./deploy/install-al2023.sh
```

Users, servers and the audit log are kept.

## If something is wrong

| Problem | Check |
|---|---|
| Page does not open | `sudo systemctl status server-panel` and `sudo journalctl -u server-panel -n 50 --no-pager` |
| Tunnel connects, page is blank | the panel is on `127.0.0.1:8080`: `curl -s http://127.0.0.1:8080/api/session` on the instance |
| Cannot find the setup token | the commands in step 3; the setup screen also shows the right command |
| "Connection timed out" adding a server | the managed server's security group does not allow SSH from the panel (step 6) |
| Sign-in does not stick | `PANEL_SECURE_COOKIES=true` only works over HTTPS (or `http://127.0.0.1` in most browsers). Reaching the panel over plain `http://<ip>` with it on loops back to the login: use HTTPS, the tunnel, or remove the setting |
