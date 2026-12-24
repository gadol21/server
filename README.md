# server

Monorepo for web applications deployed to my Oracle Cloud Always Free ARM64 VM, managed declaratively with Docker Compose and path-aware GitHub Actions CI/CD.

## Apps

| App | Path | Stack | Loopback Port |
|---|---|---|---|
| **Ruti Menu** | [`apps/ruti`](apps/ruti) | React / Vite + Express (web-push PWA) | `127.0.0.1:8081` |
| **Budget Tracking** | [`apps/budget-tracking`](apps/budget-tracking) | Rust + Vite PWA + MySQL | `127.0.0.1:8082` |
| **Meta Leads** | [`apps/meta-leads`](apps/meta-leads) | Rust + TypeScript PWA | `127.0.0.1:8084` |
| **CRM** | [`apps/crm`](apps/crm) | Node / Hono / TypeScript + Vite + MySQL | `127.0.0.1:8086` |
| **WordPress** | [`apps/wordpress`](apps/wordpress) | WordPress (Apache + PHP 8.3) + MariaDB | `127.0.0.1:8088` |
| **MiroTalk** | [`apps/mirotalk`](apps/mirotalk) | MiroTalk P2P (Node 24) + Coturn STUN/TURN | `127.0.0.1:8089` (+ host `3478`, UDP `49152-49252`) |
| **Apartment 3D** | [`apps/apartment-3d`](apps/apartment-3d) | Three.js / Vite static SPA + Nginx (Erez-Tirosh Apt 17) | `127.0.0.1:8090` |

## Monitoring

- **Beszel:** [`infra/apps/beszel.yaml`](infra/apps/beszel.yaml) — third-party `henrygd/beszel` + `henrygd/beszel-agent` tracking host CPU, memory, disk, network, and per-container Docker history, exposed on `127.0.0.1:8087`.

## Infrastructure & Deployment

- **Compose & VM scripts:** [`infra/`](infra/README.md)
- **CI (`.github/workflows/ci.yml`):** Uses `dorny/paths-filter` to run only the `_ci-<app>.yml` workflows for changed apps, reporting a single required `ci-gate` status check for Branch Protection.
- **Deploy (`.github/workflows/deploy.yml`):** Builds ARM64 Docker images *only* for changed apps (0 builds when only `infra/**` changes), pushes to `ghcr.io/gadol21/server/<app>`, and reconciles the VM with `docker compose up -d --remove-orphans`.
- **Retiring an app:** Comment out or remove its `include:` line in [`infra/compose.yaml`](infra/compose.yaml) and merge to `main`.
