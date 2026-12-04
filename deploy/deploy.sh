#!/usr/bin/env bash
# Deploy the working tree to Forge and restart the service. Run from the repo root on the PC:
#   bash deploy/deploy.sh
# A restart fails any debate that is mid-flight (it is marked failed, not resumed), so check
# for one first:  curl -s "https://forge.tail3b3988.ts.net:8449/council?status=in_progress"
set -euo pipefail
cd "$(dirname "$0")/.."

tar -cf - src web deploy package.json package-lock.json tsconfig.json | ssh forge '
  set -euo pipefail
  sudo -u aicouncil -H bash -c "
    set -euo pipefail
    export PATH=/home/aicouncil/tools/node/bin:\$PATH
    cd /home/aicouncil/app
    rm -rf src web deploy dist
    tar -xf -
    npm ci --no-fund --no-audit --loglevel=error
    npm run build
  "
  sudo install -m 644 /dev/stdin /etc/systemd/system/aicouncil.service < <(sudo cat /home/aicouncil/app/deploy/aicouncil.service | tr -d "\r")
  sudo systemctl daemon-reload
  sudo systemctl enable --quiet aicouncil.service
  sudo systemctl restart aicouncil.service
  sleep 3
  systemctl is-active aicouncil.service
  curl -fsS http://127.0.0.1:3060/health
  echo
'
