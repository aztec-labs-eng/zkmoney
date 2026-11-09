# Sourced by every runner of scripts/test-cmds.sh (scripts/test-all.sh, the CI3 bootstrap.sh): the environment every
# test command runs in, each beside a test per core.
# Nothing reaches a shared node or L1: every default URL points at a dead port, and the light node replaces them.
export AZTEC_NODE_URL=http://127.0.0.1:1 SANDBOX_L1_RPC_URL=http://127.0.0.1:1 L1_RPC_URL=http://127.0.0.1:1
# One thread per pool in native and Go code (bb and world state, rayon, esbuild), which otherwise each size a pool to the
# host's cores: with a test per core, that is cores squared threads, past the host's task limit.
export HARDWARE_CONCURRENCY=1 RAYON_NUM_THREADS=1 GOMAXPROCS=1
# Benchmark reports from test runs (packages/sdk/test/utils/bench/benchmarkReporter.ts), not the committed ones.
export BENCHMARK_OUTPUT_DIR="$(git rev-parse --show-toplevel)/.test-all/benchmark"
