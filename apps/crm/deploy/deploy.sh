#!/usr/bin/env bash
# Runs on the VM: replaces the running CRM container with the given image.
# Published on 127.0.0.1:8086 of the VM only; the cloudflared service forwards
# the public hostname to that port and keeps running across deploys.
# Usage: deploy.sh <image>
set -euo pipefail

image="$1"
dir="$HOME/crm"
env_file="$dir/.env"
name=crm
host_port=8086

if [ ! -f "$env_file" ]; then
  echo "$env_file is missing; the workflow writes it from the CRM_ENV secret" >&2
  exit 1
fi

# Pull before stopping anything, so the app is down only for the swap.
docker pull "$image"

# Bound to loopback only, reachable from the VM (cloudflared) and never directly from the internet.
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" \
  --init \
  --restart unless-stopped \
  --log-opt max-size=10m --log-opt max-file=3 \
  -p "127.0.0.1:$host_port:3000" \
  --env-file "$env_file" \
  "$image"

# Catch an app that exits at once and restarts in a loop (e.g. bad MYSQL_URL).
sleep 15
if [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$name")" != "true 0" ]; then
  echo "$name did not stay up:" >&2
  docker logs --tail 50 "$name" >&2
  exit 1
fi
if ! curl -fsS "http://127.0.0.1:$host_port/api/health" >/dev/null 2>&1; then
  echo "$name health check failed:" >&2
  docker logs --tail 50 "$name" >&2
  exit 1
fi
docker logs --tail 10 "$name"

# Not a failure: the app is up, but nothing can reach it from outside.
systemctl is-active --quiet cloudflared 2>/dev/null \
  || echo "warning: the cloudflared service is not running on this VM" >&2

docker image prune -f >/dev/null
