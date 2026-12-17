#!/bin/bash
# Puts the newest version online: backs up first, then updates the code, the database and the site (about a minute of downtime).
set -euo pipefail
cd "$(dirname "$0")"
./backup.sh
git pull --ff-only
docker compose build --pull
docker compose up -d --wait caddy app worker
docker image prune -f >/dev/null
echo "Updated to $(git log -1 --format='%h %s')"
