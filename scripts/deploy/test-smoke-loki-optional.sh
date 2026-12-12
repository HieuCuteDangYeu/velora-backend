#!/usr/bin/env bash
# Loki runs on velora-node-2, which is optional for a release. The smoke check must warn and skip
# the Loki steps when Loki cannot be reached at all (curl exit 7 or 28), and must still fail when
# Loki answers but is not ready (curl exit 22, HTTP error).
set -euo pipefail
cd "$(dirname "$0")/../.."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"

# Fake curl: exits with FAKE_CURL_RC (0 = ready).
cat >"$work/bin/curl" <<'STUB'
#!/usr/bin/env bash
exit "${FAKE_CURL_RC:-0}"
STUB
chmod +x "$work/bin/curl"
# Fake docker: the monitoring-service step must not run when the Loki steps are skipped.
cat >"$work/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker must not be called" >&2
exit 99
STUB
chmod +x "$work/bin/docker"

awk '/^LOKI_SKIPPED=0/,/^check_alloy_running\(\) \{/' scripts/ops/check-monitoring-stack.sh | sed '$d' >"$work/fn.sh"
grep -Fq 'wait_for_loki_ready() {' "$work/fn.sh" || { echo "Loki functions not found" >&2; exit 1; }

run() (
  export PATH="$work/bin:$PATH" LOKI_URL=http://fake TARGET_RETRY_ATTEMPTS=2 TARGET_RETRY_DELAY_SECONDS=0
  # shellcheck disable=SC1091
  source "$work/fn.sh"
  wait_for_loki_ready
  [ "${ONLY_READY:-0}" = "1" ] || check_loki_from_monitoring_service
)

ONLY_READY=1 FAKE_CURL_RC=0 run >/dev/null 2>&1 || { echo "FAIL: a ready Loki failed" >&2; exit 1; }
for rc in 7 28; do
  out="$(FAKE_CURL_RC=$rc run 2>&1)" || { echo "FAIL: an unreachable Loki (curl $rc) blocked the check" >&2; exit 1; }
  grep -q "WARNING: Loki is unreachable" <<<"$out" || { echo "FAIL: no warning for curl $rc" >&2; exit 1; }
  grep -q "docker must not be called" <<<"$out" && { echo "FAIL: the monitoring-service step ran after a skip" >&2; exit 1; }
done
if FAKE_CURL_RC=22 run >/dev/null 2>&1; then
  echo "FAIL: a Loki that answers with an HTTP error did not block the check" >&2; exit 1
fi
echo "smoke check skips an unreachable Loki only: ok"
