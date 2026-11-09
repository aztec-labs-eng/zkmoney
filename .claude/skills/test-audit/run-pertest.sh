#!/usr/bin/env bash
# Run a package's Vitest suites with per-test V8 coverage.
# Usage: run-pertest.sh <package dir> <out dir> <vitest config>...
# Writes <out dir>/*.jsonl (one line per test) and <out dir>/run.log. Removes its temp files on exit.
# Exits 1 when a suite fails or times out, and 2 when a suite records nothing.
set -uo pipefail
STATUS=0
PKG=$(cd "$1" && pwd); OUT=$(mkdir -p "$2" && cd "$2" && pwd); shift 2
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$PKG"
TMP=(pertest.setup.ts)
trap 'rm -f "${TMP[@]}"' EXIT
cp "$HERE/pertest.setup.ts" pertest.setup.ts
rm -f "$OUT"/*.jsonl
for cfg in "$@"; do
  tmp="vitest.pertest.$(basename "$cfg" .ts).ts"; TMP+=("$tmp")
  cat > "$tmp" <<EOF
import { mergeConfig } from "vitest/config"
import base from "./$cfg"
export default mergeConfig(base, { test: { setupFiles: ["./pertest.setup.ts"] } })
EOF
  had=$(cat "$OUT"/*.jsonl 2>/dev/null | wc -l)
  PERTEST_ROOT="$PKG" PERTEST_OUT="$OUT" timeout 1800 pnpm exec vitest run --config "$tmp" >> "$OUT/run.log" 2>&1
  rc=$?
  records=$(( $(cat "$OUT"/*.jsonl 2>/dev/null | wc -l) - had ))
  echo "$cfg rc=$rc records=$records"
  if [ "$records" -eq 0 ]; then STATUS=2; elif [ "$rc" -ne 0 ] && [ "$STATUS" -eq 0 ]; then STATUS=1; fi
done
grep -E "FAIL|Test Files|Tests  " "$OUT/run.log"
echo "records: $(cat "$OUT"/*.jsonl 2>/dev/null | wc -l)"
exit "$STATUS"
