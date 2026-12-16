#!/bin/bash
# Run once on a new Ubuntu 24.04 server: sudo ./prepare-server.sh
# Installs Docker and automatic security updates, adds swap, turns off password sign-in over SSH, and plans the nightly backup.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Please run: sudo ./prepare-server.sh"; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd); OWNER=${SUDO_USER:-root}
export DEBIAN_FRONTEND=noninteractive
apt-get update -q && apt-get install -yq docker.io docker-compose-v2 docker-buildx unattended-upgrades cron openssl python3 rclone
systemctl enable --now docker cron
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
[ "$OWNER" = root ] || usermod -aG docker "$OWNER"
if [ "$(swapon --noheadings | wc -l)" = 0 ]; then fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile; swapon /swapfile; echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi
KEYS=$(getent passwd "$OWNER" | cut -d: -f6)/.ssh/authorized_keys
if [ -s "$KEYS" ]; then # only when a key is there, or you would lock yourself out
  echo 'PasswordAuthentication no' > /etc/ssh/sshd_config.d/00-ssdf.conf; sshd -t && systemctl reload ssh
else echo "NOTE: no SSH key found, so password sign-in was left on. Add a key, then run this again."; fi
echo "30 20 * * * $OWNER $HERE/backup.sh >> $HERE/backup.log 2>&1" > /etc/cron.d/ssdf-backup # 20:30 UTC is 2 AM in India
echo "Done. Sign out and in again, then run: ./setup.sh"
