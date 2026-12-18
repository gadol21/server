#!/usr/bin/env bash
# Optional manual cleanup helper for a retired app on the Oracle Cloud VM.
# Run AFTER removing the app from infra/compose.yaml and deploying (which already removes its container).
#
# Usage:
#   ./teardown-app.sh <app-name> [--delete-volume]
#
# Examples:
#   ./teardown-app.sh crm
#   ./teardown-app.sh meta-leads --delete-volume
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <app-name> [--delete-volume]" >&2
  exit 1
fi

app="$1"
delete_volume=0
if [ "${2:-}" = "--delete-volume" ]; then
  delete_volume=1
fi

env_file="$HOME/infra/env/$app.env"
if [ -f "$env_file" ]; then
  rm -f "$env_file"
  echo "Removed $env_file"
fi

if [ "$app" = "ruti" ] && [ -f "$HOME/ruti-menu.env" ]; then
  echo "Note: $HOME/ruti-menu.env was preserved (delete manually if you really want to wipe VAPID keys)."
fi

if [ "$app" = "wordpress" ] && [ -f "$HOME/wordpress.env" ]; then
  echo "Note: $HOME/wordpress.env was preserved (delete manually if you really want to wipe DB credentials)."
fi

if [ "$app" = "beszel" ]; then
  for f in "$HOME/beszel-agent.env" "$HOME/beszel.env"; do
    if [ -f "$f" ]; then
      echo "Note: $f was preserved (delete manually if you really want to wipe Beszel config)."
    fi
  done
fi

if [ "$app" = "mirotalk" ]; then
  for f in "$HOME/mirotalk.env" "$HOME/coturn.conf"; do
    if [ -f "$f" ]; then
      echo "Note: $f was preserved (delete manually if you really want to wipe MiroTalk/Coturn config)."
    fi
  done
fi

if [ "$delete_volume" -eq 1 ]; then
  case "$app" in
    meta-leads)
      docker volume rm meta-leads-data && echo "Removed volume meta-leads-data"
      ;;
    ruti)
      docker volume rm ruti-menu-data && echo "Removed volume ruti-menu-data"
      ;;
    wordpress)
      docker volume rm wordpress-data && echo "Removed volume wordpress-data"
      docker volume rm wordpress-db-data && echo "Removed volume wordpress-db-data"
      ;;
    beszel)
      for vol in beszel-data prod_beszel-agent-data prod_beszel-socket beszel-agent-data beszel-socket; do
        if docker volume inspect "$vol" >/dev/null 2>&1; then
          docker volume rm "$vol" && echo "Removed volume $vol"
        fi
      done
      ;;
    *)
      echo "No Docker volume configured for $app (database lives in Oracle HeatWave MySQL)."
      ;;
  esac
fi

echo "Done. Don't forget to remove the public hostname in Cloudflare Zero Trust if no longer needed."
