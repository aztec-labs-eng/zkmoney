#!/usr/bin/env bash
# zk.money's subsidy check (README.md): that the generated tests are current, then Oxide's subsidy check
# (vendor/oxide/l1-contracts/subsidy-check/check.sh) on this forge project with zk.money's registry, subsidies.py.
# Options and arguments go to Oxide's check. PYTHON and FORGE override the commands; FORGE defaults to forge.
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
PYTHON=${PYTHON:-python3}
status=0

echo "== The generated tests are current, and every routed flow and gas row has its check"
"$PYTHON" -I "$HERE/gen.py" --check || status=1
SUBSIDY_CHECK_ROOT="$HERE/.." SUBSIDY_CHECK_REGISTRY="$HERE/subsidies.py" SUBSIDY_CHECK_TESTS="$HERE/test_subsidies.py" \
  PYTHON="$PYTHON" FORGE="${FORGE:-forge}" "$HERE/../../../../vendor/oxide/l1-contracts/subsidy-check/check.sh" "$@" ||
  status=1
exit "$status"
