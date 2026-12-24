#!/bin/sh
# This wrapper owns only its own temporary directory. It never prunes the runner.
set -eu
scan_root="${CI_PROJECT_DIR:-$PWD}"
scan_tmp="$(mktemp -d "${TMPDIR:-/tmp}/enerlectra-trivy.XXXXXX")"
trap 'rm -rf -- "$scan_tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export TRIVY_CACHE_DIR="$scan_tmp/cache"
export TMPDIR="$scan_tmp/download"
mkdir -p "$TRIVY_CACHE_DIR" "$TMPDIR"

df -Pk "$scan_root" "$scan_tmp"
df -Pi "$scan_root" "$scan_tmp"
cd "$scan_root"

# No cached database reuse: Trivy downloads a current database and returns the
# original scan status. Never turn a capacity or scanner error into a pass.
trivy fs --scanners vuln --severity HIGH,CRITICAL --exit-code 1 --ignore-unfixed \
  --no-progress --skip-dirs node_modules --skip-dirs client/node_modules \
  --skip-dirs enerlectra-core/node_modules --skip-dirs client/dist --skip-dirs dist \
  --skip-dirs .git --skip-dirs .trivy-cache .
