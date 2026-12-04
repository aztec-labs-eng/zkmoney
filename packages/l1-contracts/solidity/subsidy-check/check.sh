#!/usr/bin/env bash
# The subsidy check (README.md). CI runs it in `solidity/bootstrap.sh check`.
# Needs forge and python3. PYTHON and FORGE override the commands; FORGE defaults to forge. Arguments after the options go
# to forge test.
#   --results FILE        keep the forge results in FILE
#   --forge-results FILE  do not run the tests: read the results of a `forge test --json-file FILE` run
# Each stage runs even when an earlier one fails, so one run shows every failure. The check fails at the end.
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
L1=$(cd "$HERE/.." && pwd)
REGISTRY=$HERE/subsidies.py
PYTHON=${PYTHON:-python3}
FORGE=${FORGE:-forge}
EVIDENCE=$("$PYTHON" -I -c "import runpy, sys; print(runpy.run_path(sys.argv[1])['FORGE_MATCH'])" "$REGISTRY")

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
RESULTS=""
IMPORTED=""

while [ $# -gt 0 ]; do
  case "$1" in
    --results)
      RESULTS=$2
      shift 2
      ;;
    --forge-results)
      IMPORTED=$2
      shift 2
      ;;
    *) break ;;
  esac
done

if [ -n "$IMPORTED" ] && { [ -n "$RESULTS" ] || [ $# -gt 0 ]; }; then
  echo "check.sh: --forge-results reads the results of another forge run, so it takes no --results and no forge arguments" >&2
  exit 2
fi
RESULTS=${RESULTS:-$WORK/results.json}
INVENTORY=$WORK/inventory.json

FAILED=()
stage() {
  local name=$1
  shift
  echo "== $name"
  "$@" || FAILED+=("$name")
}

# forge prints only JSON with --json, so subsidies.py prints each failure with its reason and logs.
forge_stage() {
  (cd "$L1" && "$FORGE" test --json --match-path "$EVIDENCE" "$@") > "$RESULTS"
}

# Every test in the subsidy tests, so that the registry finds a test that no entry names.
inventory_stage() {
  (cd "$L1" && "$FORGE" test --list --json --match-path "$EVIDENCE") > "$INVENTORY"
}

stage "The generated tests are current, and every routed flow and gas row has its check" "$PYTHON" -I "$HERE/gen.py" --check
stage "The registry finds every shape of subsidy and refuses missing evidence" "$PYTHON" -I "$HERE/test_registry.py"
stage "The farm-safety and gas-row rules refuse what they must" "$PYTHON" -I "$HERE/test_subsidies.py"
if [ -n "$IMPORTED" ]; then
  RESULTS=$IMPORTED
else
  stage "forge: every subsidy test ($EVIDENCE) passes" forge_stage "$@"
fi
stage "forge: list every subsidy test" inventory_stage
stage "Every subsidy has passing forge evidence or an exemption, and every subsidy test is in the registry" \
  "$PYTHON" -I "$REGISTRY" "$RESULTS" --inventory "$INVENTORY"

if [ ${#FAILED[@]} -gt 0 ]; then
  echo "check.sh: ${#FAILED[@]} stage(s) failed:" >&2
  printf '  - %s\n' "${FAILED[@]}" >&2
  exit 1
fi
