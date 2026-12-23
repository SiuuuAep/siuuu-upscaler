#!/usr/bin/env sh
# Deploy Video AI 5 · Lite to Google Cloud Run (macOS / Linux / WSL / Git Bash).
#
# Prerequisites:
#   1. Google Cloud SDK installed and on PATH  (https://cloud.google.com/sdk/docs/install)
#   2. gcloud auth login
#   3. gcloud config set project YOUR_PROJECT_ID   (or pass PROJECT=... below)
#   4. Billing enabled on the project.
#
# Usage:
#   ./deploy-cloud-run.sh
#   PROJECT=my-project REGION=europe-west1 SERVICE=tvai-lite ./deploy-cloud-run.sh
#
# Cloud Run serves the static app + on-device Lite engine only. Topaz Video AI,
# its ffmpeg and model weights are NOT uploaded or available at the public URL.
set -eu

SERVICE="${SERVICE:-tvai-lite}"
REGION="${REGION:-us-central1}"
PROJECT="${PROJECT:-}"

if ! command -v gcloud >/dev/null 2>&1; then
  echo "gcloud CLI was not found on PATH. Install the Google Cloud SDK, run 'gcloud auth login', then re-run." >&2
  echo "  https://cloud.google.com/sdk/docs/install" >&2
  exit 1
fi

echo "Deploying $SERVICE to Cloud Run ($REGION) from $(pwd) ..."
if [ -n "$PROJECT" ]; then
  gcloud run deploy "$SERVICE" --source . --region "$REGION" --project "$PROJECT" \
    --platform managed --allow-unauthenticated --port 8080 --cpu 1 --memory 512Mi \
    --min-instances 0 --max-instances 4 --timeout 300 --set-env-vars NODE_ENV=production
  URL=$(gcloud run services describe "$SERVICE" --region "$REGION" --project "$PROJECT" --format 'value(status.url)')
else
  gcloud run deploy "$SERVICE" --source . --region "$REGION" \
    --platform managed --allow-unauthenticated --port 8080 --cpu 1 --memory 512Mi \
    --min-instances 0 --max-instances 4 --timeout 300 --set-env-vars NODE_ENV=production
  URL=$(gcloud run services describe "$SERVICE" --region "$REGION" --format 'value(status.url)')
fi

echo ""
echo "Deployed. Open: $URL"
echo "Reminder: Cloud Run serves the on-device Lite engine only (no Topaz binaries or weights are uploaded)."
