#!/usr/bin/env bash
# The deploy smoke check must not wait for node-exporter targets marked host_optional="true",
# and must still fail when a required target is down.
set -euo pipefail
cd "$(dirname "$0")/../.."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"

# Fake Prometheus: answers the query like the real one would for these targets.
# primary (required, up=1), homelab-2 (optional, up=0). FAKE_REQUIRED_DOWN=1 turns the primary off.
cat >"$work/bin/curl" <<'STUB'
#!/usr/bin/env bash
query=""
while [ "$#" -gt 0 ]; do
  case "$1" in --data-urlencode) query="${2#query=}"; shift ;; esac
  shift
done
primary=1; [ "${FAKE_REQUIRED_DOWN:-0}" = "1" ] && primary=0
rows="[{\"metric\":{\"host\":\"primary\"},\"value\":[0,\"$primary\"]}"
case "$query" in
  *'host_optional!="true"'*) ;;
  *) rows="$rows,{\"metric\":{\"host\":\"homelab-2\",\"host_optional\":\"true\"},\"value\":[0,\"0\"]}" ;;
esac
echo "{\"data\":{\"result\":$rows]}}"
STUB
chmod +x "$work/bin/curl"

# Load only the function under test.
awk '/^wait_for_prometheus_target\(\) \{/,/^}/' scripts/ops/check-monitoring-stack.sh >"$work/fn.sh"
[ -s "$work/fn.sh" ] || { echo "wait_for_prometheus_target not found" >&2; exit 1; }

run() (
  export PATH="$work/bin:$PATH" PROMETHEUS_URL=http://fake TARGET_RETRY_ATTEMPTS=2 TARGET_RETRY_DELAY_SECONDS=0
  # shellcheck disable=SC1091
  source "$work/fn.sh"
  wait_for_prometheus_target node-exporter node-exporter
)

# The promtool test in infra/monitoring/prometheus/tests/smoke-node-exporter.test.yml evaluates this
# exact expression against a stale pre-label series, so the script must still send it.
expected='query=up{job=\"${job}\", host_optional!=\"true\"} and on(instance) (count_over_time(up{job=\"${job}\", host_optional!=\"true\"}[20s]) > 0)'
grep -Fq -- "$expected" scripts/ops/check-monitoring-stack.sh \
  || { echo "FAIL: the smoke query no longer matches the promtool-tested expression" >&2; exit 1; }
grep -Fq 'up{job="node-exporter", host_optional!="true"} and on(instance) (count_over_time(up{job="node-exporter", host_optional!="true"}[20s]) > 0)' \
  infra/monitoring/prometheus/tests/smoke-node-exporter.test.yml \
  || { echo "FAIL: promtool test does not use the smoke expression" >&2; exit 1; }

run >/dev/null 2>&1 || { echo "FAIL: an offline optional node blocked the smoke check" >&2; exit 1; }
if FAKE_REQUIRED_DOWN=1 run >/dev/null 2>&1; then
  echo "FAIL: a required node that is down did not block the smoke check" >&2; exit 1
fi
echo "smoke check ignores optional nodes only: ok"
