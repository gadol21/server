#!/usr/bin/env bash
# One-time setup of an Ubuntu 24.04 VM for deploys: installs Docker (with Compose v2)
# and allows the current user to run docker without sudo.
set -euo pipefail

if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
fi
sudo usermod -aG docker "$USER"
mkdir -p "$HOME/infra/env"
echo "Done. Log out and back in so docker works without sudo."
