#!/bin/bash
# A full backup now. Cron runs it every night; changes in between are sent within 5 minutes by the database itself.
# The app alerts the owners when no backup succeeded in 26 hours, so a failure here is never silent.
set -euo pipefail
cd "$(dirname "$0")"
docker compose exec -T -u postgres db ssdf-backup < /dev/null
echo "$(date -Is) backup done"
