# AGENTS.md — `gadol21/server` Monorepo

This repository is a **multi-project monorepo** of independent web applications that all run together on the **same Oracle Cloud Always Free ARM64 VM** (`VM.Standard.A1.Flex`), managed declaratively with Docker Compose under `infra/` and deployed via path-aware GitHub Actions workflows.

When asked to work on a specific project (e.g., *"implement feature X in budget tracker"*), scope your work to that app's folder under `apps/<name>/` and read its local docs first.

---

## 1. Projects in This Monorepo

Each app is self-contained with its own dependencies, lockfile, `Dockerfile`, and (where needed) local dev `docker-compose.yml`. Apps do **not** share application code libraries.

| App (aliases) | Path | Stack | Prod Port (`127.0.0.1`) | Production Storage & Env | Read First |
|---|---|---|---|---|---|
| **Budget Tracker** (`budget`, `budget-tracking`) | `apps/budget-tracking` | Rust (axum) + Vite/TS PWA (embedded in binary) | `8082` | Oracle HeatWave MySQL (`BUDGET_ENV` → `~/infra/env/budget-tracking.env`) | `apps/budget-tracking/README.md`, `apps/budget-tracking/deploy/EMAIL.md`, `apps/budget-tracking/deploy/MCP.md` |
| **CRM** (`crm`) | `apps/crm` | Node 22 + TypeScript (Hono) + Vite frontend | `8086` | Oracle HeatWave MySQL (`CRM_ENV` → `~/infra/env/crm.env`) | `apps/crm/AGENTS.md`, `apps/crm/PRODUCT.md`, `apps/crm/DESIGN.md`, `apps/crm/README.md` |
| **Meta Leads** (`leads`, `meta-leads`) | `apps/meta-leads` | Rust (axum) + Vite/TS PWA (embedded in binary) | `8084` | Docker volume `meta-leads-data:/data` (`LEADS_ENV` → `~/infra/env/meta-leads.env`) | `apps/meta-leads/README.md`, `apps/meta-leads/deploy/SETUP-GUIDE.md` |
| **Ruti Menu** (`ruti`, `ruti-menu`, menu site) | `apps/ruti` | Express (Node 22) + React/Vite PWA (Web Push) | `8081` | Docker volume `ruti-menu-data:/data`, VM-local `~/ruti-menu.env` (VAPID) + `RUTI_MYTOWER_COOKIE` → `~/infra/env/ruti.env` | `apps/ruti/package.json`, `apps/ruti/server.js`, `apps/ruti/.env.example` |
| **WordPress** (`wp`, `wordpress`) | `apps/wordpress` | WordPress (Apache + PHP 8.3) + MariaDB 12.3 | `8088` | Docker volumes `wordpress-data:/var/www/html` & `wordpress-db-data:/var/lib/mysql`, VM-local `~/wordpress.env` | `apps/wordpress/README.md` |
| **MiroTalk** (`mirotalk`, `coturn`) | `apps/mirotalk` | MiroTalk P2P (Node 24, `gadol21/mirotalk` `dev`) + `coturn:4.19-alpine` | `8089` (+ host `3478`, UDP `49152-49252`) | Stateless; VM-local `~/mirotalk.env` & `~/coturn.conf` (auto-generated) | `apps/mirotalk/README.md` |
| **Apartment 3D** (`apartment-3d`) | `apps/apartment-3d` | Three.js / Vite static SPA + Nginx | `8090` | Stateless; no env required | `apps/apartment-3d/README.md` |

- **Infra-only Monitoring (Beszel):** Configured in `infra/apps/beszel.yaml` using third-party images (`henrygd/beszel` + `henrygd/beszel-agent`), bound to `127.0.0.1:8087` with VM-local `~/beszel-agent.env` (auto-bootstrapped) and optional `~/beszel.env` (no `apps/` folder or CI Docker build).

> **Important:** `apps/*/deploy/README.md` files were imported with git history from before the monorepo migration. For anything about **production deployment, Compose, CI, or VM operations**, treat `infra/` and `.github/workflows/` as the source of truth.

---

## 2. How to Work on a Feature in One App

1. **Read the app's local instructions first** (especially `apps/crm/AGENTS.md`, `PRODUCT.md`, `DESIGN.md`, or `README.md` in the target app directory).
2. **Keep edits strictly scoped to `apps/<app>/`** unless the task genuinely requires an infra or cross-app change.
   - CI and Docker builds are **path-filtered**: editing files outside `apps/<app>/` (for example in `infra/` or another app) triggers extra CI runs, ARM64 Docker rebuilds, or production VM redeploys.
3. **Keep production changes backwards-compatible:**
   - **Databases (`budget-tracking`, `crm`):** Production uses persistent MySQL databases with live data. Schema changes must be additive and idempotent on startup.
   - **Env vars:** If you introduce a new required env var, provide a safe default/fallback when possible, document it in `apps/<app>/.env.example`, and explicitly tell the user to add it to the corresponding GitHub Secret (`BUDGET_ENV`, `CRM_ENV`, `LEADS_ENV`) or `~/ruti-menu.env` / `~/wordpress.env` / `~/mirotalk.env` on the VM before merging. If it's strictly required to boot, also add it to the validation check in `.github/workflows/deploy.yml`.
   - **Dockerfiles:** Every app's `Dockerfile` builds with `context: apps/<app>`. Keep `Dockerfile` self-contained inside `apps/<app>/` and listening on container port `3000` (or `80` for Apache-based `wordpress`).
4. **Run the app's local checks** (matching `.github/workflows/_ci-<app>.yml`) before opening a PR:
   - **`apps/crm`:** `npm ci`, `npm run typecheck`, `npm run build`, `npm test` (needs MySQL via `MYSQL_URL`)
   - **`apps/budget-tracking`:** in `frontend/`: `npm ci && npm run build && npm run lint && npm test`; in `apps/budget-tracking`: `cargo fmt --all --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` (needs MySQL / `mariadbd`)
   - **`apps/meta-leads`:** in `frontend/`: `npm ci && npm run build && npm test`; in `apps/meta-leads`: `cargo fmt --all -- --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`
   - **`apps/ruti`:** `npm ci && npm run build`
   - **`apps/wordpress`:** `docker compose -f apps/wordpress/docker-compose.yml config --quiet` and `docker build apps/wordpress`
   - **`apps/mirotalk`:** `docker compose -f apps/mirotalk/docker-compose.yml config --quiet` and `docker build apps/mirotalk`
   - **`apps/apartment-3d`:** `npm ci && npm run build` and `docker build apps/apartment-3d`
   - **`infra/`:** `bash -n infra/deploy.sh infra/teardown-app.sh infra/setup-vm.sh` and `docker compose -f infra/compose.yaml config --quiet` (with dummy env files)

---

## 3. Shared Server & Deployment Architecture

All active apps run on **one Oracle Cloud ARM64 VM** using Docker Compose (`infra/compose.yaml`, project name `prod`):

- **Networking & Ingress:**
  - Every public-facing web container binds to a **unique loopback port** (`127.0.0.1:808x:<port>`, container port `3000`, `80` for `wordpress`, or `8090` for `beszel`) on the VM—never directly to `0.0.0.0`. (`wordpress-db` runs only on the internal `wordpress-net` Docker network; `coturn` uses `network_mode: host` on ports `3478/udp+tcp` and `49152-49252/udp` because WebRTC STUN/TURN media cannot traverse `cloudflared`.)
  - A host-level `cloudflared` systemd service forwards public hostnames to those `127.0.0.1:808x` ports (with Cloudflare Access protecting private apps).
- **Persistent State Invariants:**
  - `meta-leads` (`meta-leads-data`), `ruti-menu` (`ruti-menu-data`), `beszel` (`beszel-data`), and `wordpress` (`wordpress-data`, `wordpress-db-data`) are declared `external: true` in `infra/apps/*.yaml` so Docker Compose mounts the unprefixed volumes. **Never remove `external: true` or rename those volumes**, or live data / push subscriptions / monitoring history will be lost.
  - `ruti-menu` (`~/ruti-menu.env`), `wordpress` (`~/wordpress.env`), and `mirotalk` / `coturn` (`~/mirotalk.env`, `~/coturn.conf`) store generated keys/credentials directly on the VM (not in GitHub Secrets) so VAPID keys, database passwords, JWT keys, and TURN credentials are never rotated on redeploy; similarly `beszel-agent` uses `~/beszel-agent.env` (auto-bootstrapped by `infra/deploy.sh` from `beszel-data`) and `beszel` reads optional `~/beszel.env`.
- **CI (`.github/workflows/ci.yml`):**
  - Uses `dorny/paths-filter` to run **only** the reusable `.github/workflows/_ci-<app>.yml` (and `infra` validation) for paths that changed in the PR/push.
  - Finishes with a single `ci-gate` job (`if: always()`), which is the required status check for Branch Protection on `main`.
- **Build & Deploy (`.github/workflows/deploy.yml`):**
  - **PRs:** Builds ARM64 Docker images (`ubuntu-24.04-arm`) **only** for changed apps (no push, no deploy) and reports `build-gate`. BuildKit GHA caches are scoped per app (`scope=<app>`).
  - **Push to `main`:** Builds & pushes changed images to `ghcr.io/gadol21/server/<app>:<sha>` and `:latest`, syncs `infra/` to `~/infra/` on the VM, writes `.env` files to `~/infra/env/<app>.env` **only for active services** in `infra/compose.yaml`, and runs `~/infra/deploy.sh`.
  - **`infra/deploy.sh`** runs `docker compose pull` and `docker compose up -d --remove-orphans`, verifies every active container stays `running` with `RestartCount == 0` (plus `/api/health` for `crm` and `beszel`, `/buttons` for `mirotalk`, and HTTP check for `wordpress`), and prunes dangling images.
  - **Infra-only changes** (e.g., editing `infra/compose.yaml`) run **0 Docker builds** and reconcile Compose directly.

---

## 4. Infrastructure Lifecycle Operations

### Retiring / Taking Down an Unused App
1. Comment out or remove its `- apps/<name>.yaml` entry in `infra/compose.yaml`.
2. Merge to `main`. `deploy.yml` runs 0 Docker builds, skips writing its `.env`, and `docker compose up -d --remove-orphans` stops and removes the container on the VM while preserving its volumes/DB data.
3. Remind the user to remove its public hostname in Cloudflare Zero Trust (and optionally run `~/infra/teardown-app.sh <name> [--delete-volume]` on the VM).

### Adding a New App to the Server
1. Place the app under `apps/<name>/` with a self-contained `Dockerfile` listening on port `3000`.
2. Add `.github/workflows/_ci-<name>.yml` and wire it into `.github/workflows/ci.yml` (`changes`, job, and `ci-gate`).
3. Create `infra/apps/<name>.yaml` using an unused `127.0.0.1:808x` loopback port (check `infra/compose.yaml` port map) and include it in `infra/compose.yaml`.
4. Wire `<name>` into `.github/workflows/deploy.yml` (`workflow_dispatch` options, `paths-filter`, Python `apps` list, and `.env` secret mapping if needed), and update `.github/dependabot.yml` only if the app introduces a new ecosystem or non-standard manifest path (standard `Dockerfile`, `Cargo.toml`, `package.json`, and `frontend/package.json` under `apps/*` are auto-discovered).
5. Update the tables in `README.md`, `infra/README.md`, and this `AGENTS.md`.
6. Remind the user to configure any new GitHub Secret and add the Cloudflare Tunnel public hostname (+ Cloudflare Access policy if needed).

---

## 5. Git & PR Workflow

- Always work on a feature branch off `main` and open a PR—do not push directly to `main`.
- Ensure `ci-gate` (and `build-gate` when touching an app or `Dockerfile`) passes before merging.
