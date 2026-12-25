#!/usr/bin/env bash
# Runs the validation commands from AGENTS.md, printing one line per passing step
# and only the relevant output of a failing one. Journeys (Playwright) are not included.
# Usage: scripts/verify.sh [backend|frontend|all]
set -u

root=$(cd "$(dirname "$0")/.." && pwd)
logs=$(mktemp -d)
step=0
failed=0

run() {
  local dir=$1
  shift
  step=$((step + 1))
  local log="$logs/$step.log"
  if (cd "$root/$dir" && "$@") >"$log" 2>&1; then
    echo "PASS $dir: $*"
  else
    echo "FAIL $dir: $* (full log: $log)"
    grep -E 'FAILED|^e: |error TS|✗|×' "$log" | head -n 20
    echo '--- last 30 lines ---'
    tail -n 30 "$log"
    failed=1
  fi
}

backend() {
  run backend ./gradlew ktlintCheck
  run backend ./gradlew detektMain detektTest
  run backend ./gradlew test
}

frontend() {
  run frontend npm run lint
  run frontend npx tsc --noEmit
  run frontend npm run test
  run frontend npm run build
}

case "${1:-all}" in
  backend) backend ;;
  frontend) frontend ;;
  all) backend; frontend ;;
  *) echo "usage: $0 [backend|frontend|all]" >&2; exit 2 ;;
esac

exit "$failed"
