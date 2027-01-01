#!/bin/bash
# Deploy MABAR.io to PRODUCTION (Sensei, 2026-11-05).
# Usage: ./scripts/deploy-production.sh
# Deploys: Fly app ayo-nge + Firebase hosting fir-pro2-d77c3.web.app.
# DANGER: this restarts the live server (running rooms are lost) and
# serves the new client to all players. Run ONLY on Sensei's explicit
# order, AFTER the same code passed on staging.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "PRODUCTION deploy — this restarts the live server and updates the live client."
read -r -p "Type YES to continue: " confirm
[ "$confirm" = "YES" ] || { echo "Aborted."; exit 1; }

echo "=== 1/4 Build image (production tag) ==="
buildah --root ~/workspace/.podman-root --storage-driver overlay bud --isolation chroot \
  --volume /etc/ssl/certs/hatch-egress-ca.pem:/etc/ssl/certs/hatch-egress-ca.pem:ro \
  --build-arg NODE_EXTRA_CA_CERTS=/etc/ssl/certs/hatch-egress-ca.pem \
  -t registry.fly.io/ayo-nge:latest .

echo "=== 2/4 Push to production registry repo ==="
DEPLOY_TOKEN=$(~/workspace/.flyctl/bin/flyctl tokens create deploy -a ayo-nge)
echo "$DEPLOY_TOKEN" | buildah --root ~/workspace/.podman-root --storage-driver overlay login \
  --username x --password-stdin registry.fly.io
buildah --root ~/workspace/.podman-root --storage-driver overlay push \
  registry.fly.io/ayo-nge:latest

echo "=== 3/4 Deploy to Fly production app ==="
~/workspace/.flyctl/bin/flyctl deploy --image registry.fly.io/ayo-nge:latest \
  -a ayo-nge --ha=false

echo "=== 4/4 Firebase production hosting ==="
~/workspace/.npm-global/bin/firebase deploy --only hosting

echo ""
echo "PRODUCTION DEPLOYED: https://fir-pro2-d77c3.web.app"
echo "Verify live: 1 action per game (chess move, uno play, ludo roll)."
