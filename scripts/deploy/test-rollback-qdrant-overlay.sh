#!/usr/bin/env bash
set -euo pipefail

# A rollback recreates every snapshotted service from the plain Compose model. For the two reel-indexing
# services that drops the host Qdrant overlay (it did on 2026-12-11), so the rollback must re-apply it
# before it verifies health, with the restored SHA as the image tag. This drives rollback_from_snapshot
# with stand-ins for Docker and the helper and checks the order of the calls.

if (( BASH_VERSINFO[0] < 4 )); then
  for bash_candidate in /opt/homebrew/bin/bash /usr/local/bin/bash; do
    [[ -x "$bash_candidate" ]] && exec "$bash_candidate" "$0" "$@"
  done
  printf 'Bash 4+ is required.\n' >&2
  exit 1
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
mkdir -p "$tmp_dir/app/.git" "$tmp_dir/app/scripts/deploy" "$tmp_dir/state"
: >"$tmp_dir/overlay.yml"
printf '#!/usr/bin/env bash\necho "helper tag=$VELORA_IMAGE_TAG mode=$1 overlay=${VELORA_QDRANT_INDEX_OVERLAY##*/}" >>"$CALLS"\n' >"$tmp_dir/app/scripts/deploy/ensure-reel-indexing-qdrant"
chmod +x "$tmp_dir/app/scripts/deploy/ensure-reel-indexing-qdrant"

old_sha=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
printf '{"from_sha":"%s","to_sha":"x","services":{"ai-service":"velora-rollback/ai-service:t","reel-indexing-service":"velora-rollback/reel-indexing-service:t","reel-indexing-long-service":"velora-rollback/reel-indexing-long-service:t"}}\n' "$old_sha" >"$tmp_dir/snapshot.json"

run_rollback() {
  local overlay="$1" compose_file="${2:-}" health="${3:-0}"
  : >"$tmp_dir/calls"
  CALLS="$tmp_dir/calls" HEALTH_RC="$health" OVERLAY="$overlay" COMPOSE_FILE_FOR_TEST="$compose_file" \
  VELORA_APP_DIR="$tmp_dir/app" VELORA_STATE_DIR="$tmp_dir/state" \
  "$BASH" -c '
    source "$1/scripts/deploy/velora-deploy-core"
    cd "$VELORA_APP_DIR"
    TARGET_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    DEPLOY_ID=test
    export VELORA_QDRANT_INDEX_OVERLAY="$OVERLAY"
    [[ -z "$COMPOSE_FILE_FOR_TEST" ]] || export COMPOSE_FILE="$COMPOSE_FILE_FOR_TEST"
    log() { :; }
    checkout_release() { echo "checkout $1" >>"$CALLS"; }
    docker() { echo "docker $* tag=${VELORA_IMAGE_TAG:-}" >>"$CALLS"; }
    verify_deployment_health() { echo "verify" >>"$CALLS"; return "$HEALTH_RC"; }
    set +e
    rollback_from_snapshot "$2" "$3"
    echo "rc=$?" >>"$CALLS"
  ' _ "$repo_root" "$tmp_dir/snapshot.json" "$old_sha"
}

order() { grep -n "$1" "$tmp_dir/calls" | head -1 | cut -d: -f1; }

# 1. overlay present: re-applied after the images are restored and before health is verified, with the restored SHA
run_rollback "$tmp_dir/overlay.yml"
cat "$tmp_dir/calls"
grep -q "docker compose -f docker-compose.yml -f .*up -d --force-recreate --no-deps .*reel-indexing-service.* tag=$old_sha" "$tmp_dir/calls"
grep -q "docker compose .*reel-indexing-long-service" "$tmp_dir/calls"
grep -q "helper tag=$old_sha mode=--apply overlay=overlay.yml" "$tmp_dir/calls"
(( $(order 'docker compose') < $(order helper) && $(order helper) < $(order verify) ))
grep -q "rc=0" "$tmp_dir/calls"

# 2. the helper is not used where there is no host overlay, or when the repository overlay is already selected
run_rollback "$tmp_dir/missing.yml"
! grep -q helper "$tmp_dir/calls"
run_rollback "$tmp_dir/overlay.yml" docker-compose.yml:docker-compose.qdrant.yml
! grep -q helper "$tmp_dir/calls"

# 3. a failed health check still fails the rollback
run_rollback "$tmp_dir/overlay.yml" "" 1
grep -q "rc=1" "$tmp_dir/calls"

printf 'rollback keeps the Qdrant overlay: ok\n'
