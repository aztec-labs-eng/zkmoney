#!/usr/bin/env bash
# Runs the lifecycle benchmark (internal-docs/mobile/native-pxe.md#benchmarks): ROUNDS rounds of the
# Rust PXE, the TypeScript PXE proving with native bb, and the TypeScript PXE with bb in WASM, in
# rotating order, then prints the medians. Needs NODE_API_KEY for the node, NATIVE_PXE_CONFIG for
# native-pxe-dev (a NativePxeConfig in camelCase JSON), and a release build of native-pxe-dev.
set -u
cd "$(dirname "$0")/../.."
export BENCH_DIR=${BENCH_DIR:-${TMPDIR:-/tmp}/native-pxe-bench}
export BENCH_OUT=${BENCH_OUT:-$BENCH_DIR/results.jsonl}
mkdir -p "$BENCH_DIR"
variants=(rs ts-native ts-wasm)
for round in $(seq 1 "${ROUNDS:-5}"); do
  for i in 0 1 2; do
    v=${variants[$(( (i + round - 1) % 3 ))]}
    log=$BENCH_DIR/$v-$round.log
    case $v in
      rs) PXE_KIND=rs RUN=$round pnpm exec vitest run --config test/live/vitest.config.ts >"$log" 2>&1 ;;
      ts-native) PXE_KIND=ts RUN=$round pnpm exec vitest run --config test/live/vitest.config.ts >"$log" 2>&1 ;;
      # With no bb binary, bb.js proves in WASM, as the page does without the app's prover.
      ts-wasm) PXE_KIND=ts BB_BINARY_PATH=/nonexistent/bb RUN=$round pnpm exec vitest run --config test/live/vitest.config.ts >"$log" 2>&1 ;;
    esac
    echo "round $round $v: $(grep -E 'Tests ' "$log" | tr -s ' ')"
  done
done
node test/live/summarize.mjs "$BENCH_OUT"
