#!/usr/bin/env bash
# Run a package's Vitest suites with per-test V8 coverage.
# Usage: run-pertest.sh <package dir> <out dir> <vitest config>...
# Writes <out dir>/*.jsonl (one line per test) and <out dir>/run.log. Removes its temp files on exit.
set -uo pipefail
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
  PERTEST_ROOT="$PKG" PERTEST_OUT="$OUT" timeout 1800 pnpm exec vitest run --config "$tmp" >> "$OUT/run.log" 2>&1
  echo "$cfg rc=$?"
done
grep -E "FAIL|Test Files|Tests  " "$OUT/run.log"
echo "tests recorded: $(cat "$OUT"/*.jsonl | wc -l)"
