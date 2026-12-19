# MiroTalk + Coturn (STUN/TURN)

Self-hosted [MiroTalk P2P](https://github.com/gadol21/mirotalk/tree/dev) (forked on `dev` with always-on low-latency music-lesson audio settings) paired with a hardened [`coturn`](https://github.com/coturn/coturn) STUN/TURN relay on the Oracle Cloud VM.

## Architecture

- **Signaling & web UI (`mirotalk`):** Built from a pinned commit on `gadol21/mirotalk` (`dev` branch) in [`Dockerfile`](Dockerfile). Listens on container port `3000`, published strictly on `127.0.0.1:8089` and exposed over HTTPS/WebSockets via the VM's `cloudflared` tunnel.
- **STUN/TURN relay (`coturn`):** Runs `coturn/coturn:4.19-alpine` with `network_mode: host` directly on the VM's public IP (`3478/udp`, `3478/tcp`, and UDP relay range `49152-49252`).
  - STUN/TURN **cannot** go through Cloudflare Tunnel because `cloudflared` does not proxy public WebRTC UDP/ICE media.
  - Direct peer-to-peer calls still connect directly whenever NAT allows (lowest latency); `coturn` handles NAT discovery (STUN) and acts as a fallback relay (TURN) for symmetric NATs or restrictive firewalls.
- **Credentials & config (`~/mirotalk.env` and `~/coturn.conf`):** Auto-generated on the VM on first deploy by [`infra/deploy.sh`](../../infra/deploy.sh) with random `JWT_KEY`, `API_KEY_SECRET`, shared TURN credentials, and auto-detected VM public/private IPs. **No GitHub Secrets are required.**

## Music-Lesson Defaults

The image starts with an empty `.env` (skipping upstream `.env.template` demo defaults) and sets the following in [`infra/apps/mirotalk.yaml`](../../infra/apps/mirotalk.yaml):

- `CUSTOM_NOISE_SUPPRESSION_ENABLED=false` / `CUSTOM_NOISE_SUPPRESSION_DEFAULT=false` — disables RNNoise (`AudioWorklet`) and defaults to raw unprocessed audio (`noiseSuppression: false`, `echoCancellation: false`), while letting users opt in to browser-native **Noise Suppression** and **Echo Cancellation** independently from the audio menu or settings.
- `DESKTOP_OPUS_DTX=false` / `MOBILE_OPUS_DTX=false` — disables discontinuous transmission so quiet sustained notes/instruments are never cut off.
- `SURVEY_ENABLED=false` — disables the upstream post-call feedback redirect.
- `TRUST_PROXY=true` — honors `X-Forwarded-*` headers from `cloudflared`.

## One-Time Production Setup

1. **Merge to `main`:** Builds `ghcr.io/gadol21/server/mirotalk:latest`, auto-generates `~/mirotalk.env` and `~/coturn.conf` on the VM, and starts both `mirotalk` and `coturn`.
2. **Add Cloudflare Tunnel Public Hostname:** In **Cloudflare Zero Trust → Networks → Tunnels**, add a Public Hostname (e.g. `meet.<your-domain>`):
   - **Service Type:** `HTTP`
   - **URL:** `localhost:8089`
3. **Open STUN/TURN ports in Oracle Cloud VCN Security List:**
   In OCI Console → **Networking → Virtual Cloud Networks → your VCN → Security Lists → Ingress Rules**, allow from `0.0.0.0/0`:
   - `UDP 3478` (STUN / TURN over UDP)
   - `TCP 3478` (TURN over TCP fallback)
   - `UDP 49152-49252` (TURN media relay ports)
4. **Open the same ports in the VM OS firewall:**
   Oracle Ubuntu images ship with strict `iptables` rules (or `ufw` if enabled). On the VM:
   ```bash
   # If using iptables (default Oracle Ubuntu image — insert at line 1 so rules sit above REJECT):
   sudo iptables -I INPUT 1 -p udp --dport 3478 -j ACCEPT
   sudo iptables -I INPUT 1 -p tcp --dport 3478 -j ACCEPT
   sudo iptables -I INPUT 1 -p udp --dport 49152:49252 -j ACCEPT
   sudo netfilter-persistent save

   # Or if using ufw:
   # sudo ufw allow 3478/udp && sudo ufw allow 3478/tcp && sudo ufw allow 49152:49252/udp
   ```
5. **Verify STUN & TURN:** Open `https://meet.<your-domain>/icetest` in a browser and confirm both `srflx` (STUN) and `relay` (TURN) candidates appear.

### Optional Customizations on the VM

- **Public URL (`HOST`):** Add `HOST=https://meet.<your-domain>` to `~/mirotalk.env` if you want generated invite links/logs to use your exact domain.
- **Custom TURN hostname:** Create a **DNS-only (grey cloud)** `A` record (e.g. `turn.<your-domain>` → `<VM_PUBLIC_IP>`), update `STUN_SERVER_URL` / `TURN_SERVER_URL` in `~/mirotalk.env` and `realm=` in `~/coturn.conf`, then restart:
  ```bash
  docker compose -f ~/infra/compose.yaml up -d --force-recreate mirotalk coturn
  ```

## Updating the MiroTalk Fork Commit

1. Push changes to `gadol21/mirotalk` (`dev` branch).
2. Update `ARG MIROTALK_REF=<new-commit-sha>` in [`Dockerfile`](Dockerfile) and open a PR on `gadol21/server`.

## Local Development

```bash
docker compose up --build
# Open http://localhost:8089
```
