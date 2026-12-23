# Deploy Video AI 5 · Lite to Google Cloud Run (Windows PowerShell).
#
# Prerequisites:
#   1. Google Cloud SDK installed and on PATH  (https://cloud.google.com/sdk/docs/install)
#   2. Logged in:            gcloud auth login
#   3. A project selected:   gcloud config set project YOUR_PROJECT_ID
#      (or pass -Project YOUR_PROJECT_ID below)
#   4. Billing enabled on the project. Cloud Run's free tier covers light use.
#
# Usage:
#   .\deploy-cloud-run.ps1
#   .\deploy-cloud-run.ps1 -Project my-project -Region europe-west1 -Service tvai-lite
#
# What gets deployed: the web app and the on-device Lite engine only. The image
# does NOT contain Topaz Video AI, its ffmpeg or model weights, so the "real
# engine" is unavailable at the public URL; visitors process media in-browser.
param(
  [string]$Service = 'tvai-lite',
  [string]$Region = 'us-central1',
  [string]$Project = ''
)

$ErrorActionPreference = 'Stop'

if (-not (Get-Command gcloud -ErrorAction SilentlyContinue)) {
  Write-Host 'gcloud CLI was not found on PATH.' -ForegroundColor Red
  Write-Host 'Install the Google Cloud SDK, run "gcloud auth login", then re-run this script:'
  Write-Host '  https://cloud.google.com/sdk/docs/install'
  exit 1
}

$gargs = @(
  'run', 'deploy', $Service,
  '--source', '.',
  '--region', $Region,
  '--platform', 'managed',
  '--allow-unauthenticated',
  '--port', '8080',
  '--cpu', '1',
  '--memory', '512Mi',
  '--min-instances', '0',
  '--max-instances', '4',
  '--timeout', '300',
  '--set-env-vars', 'NODE_ENV=production'
)
if ($Project) { $gargs += @('--project', $Project) }

Write-Host "Deploying $Service to Cloud Run ($Region) from $((Get-Location).Path) ..." -ForegroundColor Cyan
& gcloud @gargs
if ($LASTEXITCODE -ne 0) {
  Write-Host 'Deployment failed. Check that gcloud is authenticated, a project is set, and billing is enabled.' -ForegroundColor Red
  exit $LASTEXITCODE
}

$describe = @('run', 'services', 'describe', $Service, '--region', $Region, '--format', 'value(status.url)')
if ($Project) { $describe += @('--project', $Project) }
$url = (& gcloud @describe | Select-Object -First 1)
Write-Host ''
Write-Host "Deployed. Open: $url" -ForegroundColor Green
Write-Host 'Reminder: Cloud Run serves the on-device Lite engine only (no Topaz binaries or weights are uploaded).'
