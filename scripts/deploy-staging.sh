#!/bin/bash
# Deploy MABAR.io to STAGING (Sensei, 2026-11-05).
# Usage: ./scripts/deploy-staging.sh
# Deploys: Fly app ayo-nge-staging + Firebase preview channel 'staging'.
# NEVER touches production (ayo-nge / fir-pro2-d77c3.web.app).
# Requires: buildah (reinstall after VM recycle, see AGENTS.md),
# flyctl at ~/workspace/.flyctl/bin/flyctl,
# firebase CLI at ~/workspace/.npm-global/bin/firebase.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "=== 1/4 Build image (staging tag) ==="
buildah --root ~/workspace/.podman-root --storage-driver overlay bud --isolation chroot \
  --volume /etc/ssl/certs/hatch-egress-ca.pem:/etc/ssl/certs/hatch-egress-ca.pem:ro \
  --build-arg NODE_EXTRA_CA_CERTS=/etc/ssl/certs/hatch-egress-ca.pem \
  -t registry.fly.io/ayo-nge-staging:latest .

echo "=== 2/4 Push to staging registry repo ==="
DEPLOY_TOKEN=$(~/workspace/.flyctl/bin/flyctl tokens create deploy -a ayo-nge-staging)
echo "$DEPLOY_TOKEN" | buildah --root ~/workspace/.podman-root --storage-driver overlay login \
  --username x --password-stdin registry.fly.io
buildah --root ~/workspace/.podman-root --storage-driver overlay push \
  registry.fly.io/ayo-nge-staging:latest

echo "=== 3/4 Deploy to Fly staging app ==="
~/workspace/.flyctl/bin/flyctl deploy --image registry.fly.io/ayo-nge-staging:latest \
  --config fly.staging.toml -a ayo-nge-staging --ha=false

echo "=== 4/4 Firebase preview channel 'staging' (renews 7-day expiry) ==="
~/workspace/.npm-global/bin/firebase hosting:channel:deploy staging

echo ""
echo "STAGING DEPLOYED. Check the channel URL in the output above."
echo "Expected: https://fir-pro2-d77c3--staging-v09ex0b2.web.app"
