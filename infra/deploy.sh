#!/usr/bin/env bash
# Runs on the Oracle Cloud VM: reconciles all active apps declared in ~/infra/compose.yaml.
# - Pulls updated images from ghcr.io (unchanged services are untouched)
# - Starts/recreates changed services and removes containers for services removed from compose.yaml
# - Verifies every active container stays up without crash-looping
set -euo pipefail

infra_dir="${INFRA_DIR:-$HOME/infra}"
compose_file="$infra_dir/compose.yaml"

if [ ! -f "$compose_file" ]; then
  echo "$compose_file is missing" >&2
  exit 1
fi

# If wordpress is enabled and ~/wordpress.env doesn't exist yet (first deploy),
# generate random DB credentials BEFORE calling `docker compose config`, since
# wordpress.yaml requires ~/wordpress.env to exist.
if grep -qE '^[[:space:]]*-[[:space:]]*apps/wordpress\.yaml' "$compose_file" \
  && [ ! -f "$HOME/wordpress.env" ]; then
  echo "creating $HOME/wordpress.env with generated database credentials"
  wp_db_password=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  ( umask 077
    cat > "$HOME/wordpress.env.tmp" <<EOF
MARIADB_DATABASE=wordpress
MARIADB_USER=wordpress
MARIADB_PASSWORD=${wp_db_password}
WORDPRESS_DB_HOST=wordpress-db:3306
WORDPRESS_DB_NAME=wordpress
WORDPRESS_DB_USER=wordpress
WORDPRESS_DB_PASSWORD=${wp_db_password}
EOF
    mv "$HOME/wordpress.env.tmp" "$HOME/wordpress.env" )
fi

# Collect currently enabled services from compose.yaml
mapfile -t services < <(docker compose -f "$compose_file" config --services)

# Ensure external volumes exist (preserves existing pre-monorepo volumes on this VM,
# and creates them cleanly on a fresh VM).
for svc in "${services[@]}"; do
  case "$svc" in
    ruti-menu)
      docker volume inspect ruti-menu-data >/dev/null 2>&1 || docker volume create ruti-menu-data >/dev/null
      ;;
    meta-leads)
      docker volume inspect meta-leads-data >/dev/null 2>&1 || docker volume create meta-leads-data >/dev/null
      ;;
    beszel)
      docker volume inspect beszel-data >/dev/null 2>&1 || docker volume create beszel-data >/dev/null
      ;;
    wordpress)
      docker volume inspect wordpress-data >/dev/null 2>&1 || docker volume create wordpress-data >/dev/null
      ;;
    wordpress-db)
      docker volume inspect wordpress-db-data >/dev/null 2>&1 || docker volume create wordpress-db-data >/dev/null
      ;;
  esac
done

# If ruti-menu is enabled and ~/ruti-menu.env doesn't exist yet (fresh VM), bootstrap VAPID keys
# BEFORE calling `docker compose pull`, since ruti.yaml requires ~/ruti-menu.env to exist.
for svc in "${services[@]}"; do
  if [ "$svc" = "ruti-menu" ] && [ ! -f "$HOME/ruti-menu.env" ]; then
    echo "creating $HOME/ruti-menu.env with new push keys"
    ruti_image="ghcr.io/gadol21/server/ruti:latest"
    docker pull "$ruti_image"
    keys=$(docker run --rm "$ruti_image" node -e \
      "const k=require('web-push').generateVAPIDKeys();console.log('VAPID_PUBLIC_KEY='+k.publicKey+'\nVAPID_PRIVATE_KEY='+k.privateKey)")
    token=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
    ( umask 077
      printf '%s\nVAPID_SUBJECT=mailto:admin@example.com\nPUSH_ADMIN_TOKEN=%s\n' "$keys" "$token" > "$HOME/ruti-menu.env.tmp"
      mv "$HOME/ruti-menu.env.tmp" "$HOME/ruti-menu.env" )
  fi
done

# If beszel-agent is enabled and ~/beszel-agent.env doesn't exist yet (fresh VM),
# bootstrap KEY from the Beszel hub's SSH key in beszel-data BEFORE `docker compose up -d`,
# since beszel-agent exits immediately if KEY is empty.
for svc in "${services[@]}"; do
  if [ "$svc" = "beszel-agent" ] && [ ! -s "$HOME/beszel-agent.env" ]; then
    echo "creating $HOME/beszel-agent.env from Beszel hub SSH key"
    (
      set -euo pipefail
      umask 077
      tmp_dir=$(mktemp -d)
      tmp_cid=""
      cleanup() {
        rm -rf "$tmp_dir"
        if [ -n "$tmp_cid" ]; then
          docker stop -t 5 "$tmp_cid" >/dev/null 2>&1 || true
          docker rm -f "$tmp_cid" >/dev/null 2>&1 || true
        fi
      }
      trap cleanup EXIT

      pub_key=""
      if docker inspect beszel >/dev/null 2>&1 \
        && docker cp beszel:/beszel_data/id_ed25519 "$tmp_dir/id_ed25519" >/dev/null 2>&1 \
        && chmod 600 "$tmp_dir/id_ed25519"; then
        pub_key=$(ssh-keygen -y -f "$tmp_dir/id_ed25519" 2>/dev/null || true)
      fi

      if [ -z "$pub_key" ]; then
        beszel_image="henrygd/beszel:latest"
        docker pull "$beszel_image"
        tmp_cid=$(docker run -d -v beszel-data:/beszel_data "$beszel_image")
        for _ in $(seq 1 30); do
          if docker cp "$tmp_cid:/beszel_data/id_ed25519" "$tmp_dir/id_ed25519" >/dev/null 2>&1 \
            && chmod 600 "$tmp_dir/id_ed25519" \
            && pub_key=$(ssh-keygen -y -f "$tmp_dir/id_ed25519" 2>/dev/null) \
            && [ -n "$pub_key" ]; then
            break
          fi
          sleep 0.5
        done
        docker stop -t 5 "$tmp_cid" >/dev/null 2>&1 || true
        docker rm -f "$tmp_cid" >/dev/null 2>&1 || true
        tmp_cid=""
      fi

      case "$pub_key" in
        "ssh-ed25519 "*) ;;
        *)
          echo "ERROR: failed to extract Beszel hub SSH public key from beszel-data" >&2
          exit 1
          ;;
      esac

      printf 'KEY=%s\n' "$pub_key" > "$HOME/beszel-agent.env.tmp"
      mv "$HOME/beszel-agent.env.tmp" "$HOME/beszel-agent.env"
    )
  fi
done

# Pull updated images before stopping/recreating anything so swap downtime is minimal.
docker compose -f "$compose_file" pull

# Reconcile: only recreates services whose image/config changed; removes retired services.
docker compose -f "$compose_file" up -d --remove-orphans

# Catch any app that exits immediately and restarts in a loop (e.g. bad MYSQL_URL or env).
sleep 15
failed=0
for svc in "${services[@]}"; do
  cid=$(docker compose -f "$compose_file" ps -q "$svc")
  if [ -z "$cid" ]; then
    echo "ERROR: $svc has no running container" >&2
    failed=1
    continue
  fi
  state=$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$cid")
  if [ "$state" != "true 0" ]; then
    echo "ERROR: $svc did not stay up ($state):" >&2
    docker logs --tail 50 "$cid" >&2
    failed=1
    continue
  fi
  if [ "$svc" = "crm" ]; then
    if ! curl -fsS "http://127.0.0.1:8086/api/health" >/dev/null 2>&1; then
      echo "ERROR: crm /api/health check failed:" >&2
      docker logs --tail 50 "$cid" >&2
      failed=1
      continue
    fi
  fi
  if [ "$svc" = "beszel" ]; then
    if ! curl -fsS "http://127.0.0.1:8087/api/health" >/dev/null 2>&1; then
      echo "ERROR: beszel /api/health check failed:" >&2
      docker logs --tail 50 "$cid" >&2
      failed=1
      continue
    fi
  fi
  if [ "$svc" = "wordpress" ]; then
    wp_code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 --retry 3 --retry-delay 2 --retry-connrefused "http://127.0.0.1:8088/" || echo "000")
    if [ "$wp_code" = "000" ] || [ "$wp_code" = "500" ]; then
      echo "ERROR: wordpress HTTP check failed (status $wp_code):" >&2
      docker logs --tail 50 "$cid" >&2
      failed=1
      continue
    fi
  fi
  echo "=== $svc OK ==="
  docker logs --tail 5 "$cid"
done

if [ "$failed" -ne 0 ]; then
  exit 1
fi

# Non-fatal reminder: apps are up on loopback, but require cloudflared for public ingress.
systemctl is-active --quiet cloudflared 2>/dev/null \
  || echo "warning: the cloudflared service is not running on this VM" >&2

docker image prune -f >/dev/null
