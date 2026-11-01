#!/usr/bin/env bash
# Runs on the VM: replaces the running menu site with the given image.
#   ruti-menu  the Express server, published on 127.0.0.1:8081 of the VM only
# The cloudflared service on the VM (shared with shufersal-mcp) forwards a public
# hostname to that port. It is not part of the deploy and keeps running.
# Usage: deploy.sh <image>
set -euo pipefail

image="$1"
name=ruti-menu
host_port=8081

# Pull before stopping anything, so the site is down only for the swap.
docker pull "$image"

docker rm -f "$name" >/dev/null 2>&1 || true
# Push notification settings live in this file on the VM, outside git. It is created on the first
# deploy and then left alone, because new VAPID keys would invalidate every existing subscription.
# Edit it by hand to change VAPID_SUBJECT (a mailto: or https: contact; safe to change anytime).
env_file="$HOME/ruti-menu.env"
if [ ! -f "$env_file" ]; then
  echo "creating $env_file with new push keys"
  # web-push is already in the image, so the VM needs no Node of its own.
  keys=$(docker run --rm "$image" node -e \
    "const k=require('web-push').generateVAPIDKeys();console.log('VAPID_PUBLIC_KEY='+k.publicKey+'\nVAPID_PRIVATE_KEY='+k.privateKey)")
  token=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  ( umask 077
    printf '%s\nVAPID_SUBJECT=mailto:admin@example.com\nPUSH_ADMIN_TOKEN=%s\n' "$keys" "$token" > "$env_file.tmp"
    mv "$env_file.tmp" "$env_file" )
fi

docker run -d --name "$name" \
  --init \
  --env-file "$env_file" \
  -v ruti-menu-data:/data \
  --restart unless-stopped \
  --log-opt max-size=10m --log-opt max-file=3 \
  -p "127.0.0.1:$host_port:3000" \
  "$image"

# A server that can't start exits at once and restarts in a loop; catch that here.
sleep 10
if [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$name")" != "true 0" ]; then
  echo "$name did not stay up:" >&2
  docker logs --tail 50 "$name" >&2
  exit 1
fi
docker logs --tail 10 "$name"

# Not a failure: the site is up, but nothing can reach it from outside.
systemctl is-active --quiet cloudflared 2>/dev/null \
  || echo "warning: the cloudflared service is not running on this VM" >&2

# Only removes dangling images; shufersal-mcp's images are in use or tagged.
docker image prune -f >/dev/null
