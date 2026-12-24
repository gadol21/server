# Production Infrastructure (`infra/`)

Declarative Docker Compose configuration for the Oracle Cloud Always Free ARM64 VM (`VM.Standard.A1.Flex`). All containers bind to `127.0.0.1:<port>` only and are exposed externally via the VM's `cloudflared` systemd service + Cloudflare Access.

## Active Services & Port Map

| Service | App folder | Loopback port | Persistent state | Env source |
|---|---|---|---|---|
| `ruti-menu` | `apps/ruti` | `127.0.0.1:8081` | Volume `ruti-menu-data:/data` | VM-local `~/ruti-menu.env` |
| `budget-tracking` | `apps/budget-tracking` | `127.0.0.1:8082` | Oracle HeatWave MySQL | GitHub Secret `BUDGET_ENV` |
| `meta-leads` | `apps/meta-leads` | `127.0.0.1:8084` | Volume `meta-leads-data:/data` | GitHub Secret `LEADS_ENV` |
| `crm` | `apps/crm` | `127.0.0.1:8086` | Oracle HeatWave MySQL | GitHub Secret `CRM_ENV` |
| `beszel` | `infra/apps/beszel.yaml` (`henrygd/beszel`) | `127.0.0.1:8087` | Volume `beszel-data:/beszel_data` | Optional VM-local `~/beszel.env` |
| `beszel-agent` | `infra/apps/beszel.yaml` (`henrygd/beszel-agent`) | Host network / shared Unix socket | Volumes `beszel-agent-data`, `beszel-socket` | VM-local `~/beszel-agent.env` (auto-bootstrapped) |
| `wordpress` | `apps/wordpress` | `127.0.0.1:8088` | Volume `wordpress-data:/var/www/html` | VM-local `~/wordpress.env` |
| `wordpress-db` | `apps/wordpress` | *(internal only on `wordpress-net`)* | Volume `wordpress-db-data:/var/lib/mysql` | VM-local `~/wordpress.env` |
| `mirotalk` | `apps/mirotalk` | `127.0.0.1:8089` | *(stateless)* | VM-local `~/mirotalk.env` (auto-generated) |
| `coturn` | `apps/mirotalk` (`coturn/coturn:4.19-alpine`) | Host network (`3478/udp+tcp`, `49152-49252/udp`) | *(stateless)* | VM-local `~/coturn.conf` (auto-generated) |
| `apartment-3d` | `apps/apartment-3d` | `127.0.0.1:8090` | *(stateless)* | *(none)* |

## GitHub Actions Configuration

Configure once in **Settings → Secrets and variables → Actions**:

### Variables
| Name | Value |
|---|---|
| `ORACLE_HOST` | VM public IP, or Cloudflare Tunnel SSH hostname (e.g. `ssh.yourdomain.com`). Keep as a **Repository** variable so job-level `if:` checks work. |
| `ORACLE_USER` | Optional, default `ubuntu`. |
| `BUILD_RUNNER` | Optional, default `ubuntu-24.04-arm`. |

### Secrets
| Name | Required keys | Notes |
|---|---|---|
| `ORACLE_SSH_KEY` | Private SSH deploy key | Used for both direct SSH and Cloudflare Tunnel SSH. |
| `ORACLE_KNOWN_HOSTS` | Host public key entry | Optional for direct SSH; **required** for Cloudflare Tunnel SSH (`ssh-keyscan -t ed25519 localhost \| sed 's/^localhost/ssh.yourdomain.com/'` on the VM). |
| `CF_ACCESS_CLIENT_ID` | Cloudflare Access Service Token Client ID | Optional; set together with `CF_ACCESS_CLIENT_SECRET` to tunnel SSH through `cloudflared` (requires a **Service Auth** policy on the Access app). |
| `CF_ACCESS_CLIENT_SECRET` | Cloudflare Access Service Token Client Secret | Optional; enables Cloudflare Tunnel SSH when set alongside `CF_ACCESS_CLIENT_ID`. |
| `CRM_ENV` | `MYSQL_URL` (+ optional `TZ`, `SMTP_*`) | Only required while `apps/crm.yaml` is active in `compose.yaml`. |
| `BUDGET_ENV` | `MYSQL_URL` (+ optional Google/Paamonim/email keys) | Only required while `apps/budget-tracking.yaml` is active. |
| `LEADS_ENV` | `META_APP_SECRET`, `META_VERIFY_TOKEN`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Only required while `apps/meta-leads.yaml` is active. |

*(Note: `ruti-menu` keeps its VAPID keys in `~/ruti-menu.env`, `beszel-agent` stores its hub SSH public key in `~/beszel-agent.env` auto-bootstrapped from `beszel-data`, `wordpress` / `wordpress-db` keep auto-generated database credentials in `~/wordpress.env`, and `mirotalk` / `coturn` keep auto-generated `JWT_KEY` and shared TURN credentials in `~/mirotalk.env` and `~/coturn.conf` on the VM so existing keys and passwords are never rotated on redeploy.)*

## Common Operations

### Retiring / Taking Down an Unused App
1. Remove or comment out its `- apps/<name>.yaml` entry in `infra/compose.yaml`.
2. Merge to `main`. `deploy.yml` runs **0 Docker builds** and `docker compose up -d --remove-orphans` stops and removes the container on the VM while preserving its data/volumes.
3. *(Optional)* SSH to the VM and run `~/infra/teardown-app.sh <name> [--delete-volume]`, then remove its public hostname in Cloudflare Zero Trust.

### Adding a New App
1. Add the app under `apps/<name>/` with a self-contained `Dockerfile`.
2. Add `.github/workflows/_ci-<name>.yml` and wire it into `.github/workflows/ci.yml`.
3. Add `infra/apps/<name>.yaml` (picking an unused `127.0.0.1:808x` port) and include it in `infra/compose.yaml`.
4. Add `<name>` to the filter/matrix in `.github/workflows/deploy.yml` (and its `<NAME>_ENV` secret if needed).

### Beszel Monitoring Setup
1. **Cloudflare Tunnel & Access:** In Cloudflare Zero Trust → **Networks → Tunnels**, add a public hostname (e.g. `monitor.<your-domain>`) pointing to `http://127.0.0.1:8087`, and protect it with a **Cloudflare Access** Self-hosted application policy.
2. **First-time UI pairing:** Open your Beszel URL, create the admin user, and click **Add System**. Enter a name (e.g. `oracle-vm`) and set **Host / IP** to `/beszel_socket/beszel.sock` (leave Port at default; `infra/deploy.sh` already wrote the hub's SSH public key to `~/beszel-agent.env`, so no key/token paste is needed).
3. **Optional `~/beszel.env` overrides on the VM:** Create `~/beszel.env` with `APP_URL=https://monitor.<your-domain>` (for clickable alert links) and/or `TRUSTED_AUTH_HEADER=Cf-Access-Authenticated-User-Email` (to skip the second login behind Cloudflare Access, using the same email as your Beszel admin user), then run `docker compose -f ~/infra/compose.yaml up -d beszel`.

### Useful VM Commands
```bash
docker compose -f ~/infra/compose.yaml ps
docker compose -f ~/infra/compose.yaml logs -f crm
journalctl -u cloudflared -f
```
