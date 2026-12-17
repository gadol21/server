# Deploying the menu site to Oracle Cloud

This runs on the same VM as [`shufersal-mcp`](https://github.com/gadol21/shufersal-mcp), as a separate Docker container. The VM, Docker and the Cloudflare tunnel are already set up for that project; this one only adds a container, a port and a public hostname.

Every push to `main` runs [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml):

1. A Docker image of the site is built and pushed to the repo's private GitHub container registry, `ghcr.io/gadol21/ruti`, tagged with the commit.
2. GitHub Actions connects to the VM over SSH and runs [`deploy.sh`](deploy.sh). It pulls the new image and replaces the `ruti-menu` container with a new one, started with `--restart unless-stopped` and published on `127.0.0.1:8081` of the VM. Then it waits 10 seconds and fails the run, with the last log lines, if the container didn't stay up.

Pull requests run step 1 without pushing the image. You can also deploy by hand from **Actions > Deploy > Run workflow**.

The site's only state is the list of push-notification subscriptions, kept in the Docker volume `ruti-menu-data` (mounted at `/data`), so it survives redeploys. Don't delete that volume: everyone would have to subscribe again.

The first deploy creates `~/ruti-menu.env` on the VM (owner-only permissions) with a fresh VAPID key pair and a random `PUSH_ADMIN_TOKEN`, and later deploys leave it alone. Don't delete or regenerate it: new keys invalidate every existing subscription, so back it up. `VAPID_SUBJECT` in it defaults to a placeholder `mailto:`; edit it to a real contact, no redeploy of the keys needed. To send a test notification:

```bash
# on the VM
TOKEN=$(grep PUSH_ADMIN_TOKEN ~/ruti-menu.env | cut -d= -f2)
curl -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8081/api/push/test
```

To see how many devices are subscribed (same token):

```bash
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8081/api/push/stats   # {"subscribers":12,"max":2000}
```

The daily "today's menu" notification goes out at 07:00 Israel time. Every 30 minutes the server re-fetches the menu and, if today's dishes were added or removed since the morning push, sends a "the menu changed" notification that replaces the morning one (sold-out status and descriptions don't count). At most 2000 devices can subscribe (`MAX_SUBSCRIPTIONS` in the env file changes that).

The container is published on the loopback address only; it is reachable from outside only through the existing `cloudflared` tunnel.

### Ports on this VM

Every service published on the VM needs its own localhost port. Keep the list in step with [shufersal-mcp's](https://github.com/gadol21/shufersal-mcp/blob/main/deploy/README.md#ports-on-this-vm):

| Port | Service |
|---|---|
| 8080 | `shufersal-mcp` |
| 8081 | `ruti-menu` (set as `host_port` in `deploy.sh`) |

## One-time setup

The VM, Docker and `cloudflared` are covered by shufersal-mcp's setup. What remains:

1. **Add a public hostname to the tunnel.** In the [Cloudflare dashboard](https://one.dash.cloudflare.com), go to **Networks > Tunnels**, open the existing `vm` tunnel, and under **Public hostnames** add the hostname for this site (for example `menu.example.com`) with service type **HTTP** and URL `localhost:8081`.

2. **Add the settings to this repo's GitHub**, under **Settings > Secrets and variables > Actions**. They're per repository, so reuse the values from shufersal-mcp (the same VM and the same deploy key):

   | Kind | Name | Value |
   |---|---|---|
   | Secret | `ORACLE_SSH_KEY` | The deploy key's private key. |
   | Secret | `ORACLE_KNOWN_HOSTS` | Optional, but recommended: the `ssh-keyscan <vm-ip>` output. |
   | Variable | `ORACLE_HOST` | The VM's public IP. Deploys are skipped until it is set. |
   | Variable | `ORACLE_USER` | Optional. The default is `ubuntu`. |
   | Variable | `DEPLOY_PLATFORM` | Optional. The default `linux/arm64` fits an A1 VM; use `linux/amd64` for an AMD one. |

3. **Deploy**: merge to `main`, or run the workflow by hand.

## Running it

On the VM:

```bash
docker logs -f ruti-menu              # follow the site's logs
journalctl -u cloudflared -f          # the tunnel's logs
```

If a deploy fails at the "did not stay up" check, the run's log shows the last lines. The old version is already stopped by then, so fix the problem, or revert the change on `main` to deploy the previous code.
