# Deploying to the Oracle Cloud VM

Same pipeline as `budget-tracking`, `meta-leads`, and `ai-app`. Every push to `main` or `master` runs [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml):

1. The [`Dockerfile`](../Dockerfile) builds the TypeScript backend and Vite frontend natively on `ubuntu-24.04-arm` and pushes `ghcr.io/gadol21/crm`, tagged with the commit SHA and `latest`.
2. GitHub Actions connects to the Oracle VM over SSH, writes `~/crm/.env` from the `CRM_ENV` secret, and runs [`deploy.sh`](deploy.sh), which pulls the image and replaces the `crm` container (`--restart unless-stopped`, published on `127.0.0.1:8086` of the VM only). The run fails with logs if the container restarts or `/api/health` fails.

Pull requests build the image without pushing or deploying. Deploy by hand from **Actions > Deploy > Run workflow**. The deploy step is skipped until the `ORACLE_HOST` variable is set.

The data (leads, message history, notifications, business settings, products, links, and message templates) lives in your existing Oracle **MySQL HeatWave** instance (Always Free) in its own `crm` database, created automatically on first start.

### Ports on this VM

| Port | Service |
|---|---|
| 8080 | (taken by another service) |
| 8082 | `budget-tracking` |
| 8083 | `budget-staging` |
| 8084 | `meta-leads` |
| 8085 | `ai-app` |
| 8086 | `crm` (`host_port` in `deploy.sh`) |

## One-time setup

Reuse the Oracle VM, MySQL HeatWave instance, Docker, SSH deploy key, and `cloudflared` tunnel from `budget-tracking`.

1. **Tunnel hostname.** In the Cloudflare dashboard > Networks > Tunnels, add a public hostname (e.g. `crm.example.com`), service `HTTP`, URL `localhost:8086`.
2. **Protect it with Cloudflare Access.** Cloudflare Zero Trust > Access > Applications > add a self-hosted application for `crm.example.com` with an **Allow** policy for only the authorized emails (e.g. Nurit & Omer). The app has **no login of its own** and holds customer contact details (PII).
   - **Installing as a PWA on Android/iOS:** The manifest uses `crossorigin="use-credentials"` so the Access cookie is sent. If Chrome still blocks installation, add a second Access application (or bypass policy ordered above Allow) for the same hostname with action **Bypass** (Everyone) for `/manifest.webmanifest`, `/icon.svg`, `/icon-192.png`, `/icon-512.png`, and `/apple-touch-icon.png`. They hold nothing private.
   - **Connecting MCP clients (`/mcp`):** The Streamable HTTP MCP endpoint is served at `https://crm.example.com/mcp` behind the same Cloudflare Access policy. For non-browser MCP clients, create a Cloudflare Access **Service Token** (`Service Auth` policy on the Access application) and send `CF-Access-Client-Id` / `CF-Access-Client-Secret` headers from the client. See [`docs/mcp.md`](../docs/mcp.md).
3. **GitHub settings** (**Settings > Secrets and variables > Actions**), same names as `budget-tracking`:

| Kind | Name | Value |
|---|---|---|
| Secret | `ORACLE_SSH_KEY` | The private deploy key. |
| Secret | `ORACLE_KNOWN_HOSTS` | Optional: the `ssh-keyscan` output. |
| Secret | `CRM_ENV` | The app's `.env` (see below). |
| Variable | `ORACLE_HOST` | The VM's public IP. Deploys are skipped until set. |
| Variable | `ORACLE_USER` | Optional, default `ubuntu`. |
| Variable | `BUILD_RUNNER` | Optional, default `ubuntu-24.04-arm`. Use `ubuntu-24.04` for an AMD VM. |

`CRM_ENV` holds one `NAME=value` per line, no quotes:

```
MYSQL_URL=mysql://<admin user>:<password>@<heatwave-private-ip>:3306/crm
TZ=Asia/Jerusalem
```

Percent-encode special characters in the MySQL password (`#` -> `%23`, `@` -> `%40`). On first start, the app creates the `crm` database and tables and seeds default products and Hebrew message templates — you can edit all business info, YouTube/PDF links, products, and templates directly inside the app's **⚙️ הגדרות** screen without redeploying.

### Enabling real email sending (SMTP)

By default (with `SMTP_HOST` omitted), emails run in **simulated mode** (logged in history without sending). To enable real sending — for example with Gmail — add these lines to `CRM_ENV` and re-run the **Deploy** workflow:

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURITY=starttls
SMTP_USER=your-address@gmail.com
SMTP_PASSWORD=<16-char Google App Password>
SMTP_FROM_EMAIL=your-address@gmail.com
SMTP_REPLY_TO=your-address@gmail.com
```

Then open **⚙️ הגדרות** in the app and click **שלח מייל בדיקה** to verify delivery.

## Operations

```bash
docker logs -f crm                  # app logs
curl http://127.0.0.1:8086/api/health
journalctl -u cloudflared -f        # tunnel logs
```

To change an environment setting (such as `SMTP_*`), update the `CRM_ENV` secret and run the **Deploy** workflow again; restarting the container alone does not rewrite `~/crm/.env`.
