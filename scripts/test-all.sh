#!/usr/bin/env bash
# Every test in the repo at once on this host. scripts/test-cmds.sh lists each test as a bash command; GNU
# parallel runs them all, as many at a time as there are cores, each in its own process with its own in-process or
# throwaway environment: no shared sandbox, anvil, ports or databases. Stands in for ci3 until that is wired in.
#
#   scripts/test-all.sh            every test
#   scripts/test-all.sh sdk e2e    only the commands containing one of these words
#
# Assumes an installed and built checkout (pnpm install, pnpm build). Each job's output is kept in
# $OUT/results/<job>/; $OUT/joblog has every command with its exit code and wall time.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${TEST_ALL_OUT:-$ROOT/.test-all/$(date +%Y%m%d-%H%M%S)}
JOBS=${TEST_JOBS:-$(nproc)}
mkdir -p "$OUT"
cd "$ROOT"
export CI=true
# Nothing reaches a shared node or L1: every default URL points at a dead port, and the light node replaces them.
export AZTEC_NODE_URL=http://127.0.0.1:1 SANDBOX_L1_RPC_URL=http://127.0.0.1:1 L1_RPC_URL=http://127.0.0.1:1
# One thread per pool in native and Go code (bb and world state, rayon, esbuild), which otherwise each size a pool to the
# host's cores: with a test per core, that is cores squared threads, past the host's task limit.
export HARDWARE_CONCURRENCY=1 RAYON_NUM_THREADS=1 GOMAXPROCS=1
# Throwaway Postgres containers on the host's network: one on Docker's bridge adds a network interface, and every
# browser on the host drops its in-flight requests when one appears or goes.
export TEST_DB_HOST_NETWORK=1
T0=$(date +%s.%N)

# ---- prerequisites, once: what the tests import or run against ----
for pkg in front-core passkey-web; do
  [ -d "packages/$pkg/dist" ] || pnpm --dir "packages/$pkg" run build > "$OUT/build-$pkg.log" 2>&1 ||
    echo "build of $pkg failed: $OUT/build-$pkg.log"
done
# The Terraform CI pins (ci-infra.yml), fetched once into the checkout's cache.
TF_VERSION=1.10.5
TF_BIN="$ROOT/.test-all/bin/terraform-$TF_VERSION"
if [ ! -x "$TF_BIN/terraform" ]; then
  mkdir -p "$TF_BIN"
  curl -fsSL "https://releases.hashicorp.com/terraform/$TF_VERSION/terraform_${TF_VERSION}_linux_amd64.zip" -o "$TF_BIN/tf.zip" &&
    (cd "$TF_BIN" && unzip -oq tf.zip && rm tf.zip)
fi
# The web wallet E2E world snapshot and wallet build.
packages/web-wallet/scripts/e2e-light.sh --prepare > "$OUT/e2e-prepare.log" 2>&1 ||
  echo "E2E prepare failed: $OUT/e2e-prepare.log"
# Vitest's shared module cache clears itself when the lockfile changes, in whichever process sees the change first:
# every process at once would delete it under the others. One process checks it first.
(cd packages/passkey-web && node_modules/.bin/vitest list --filesOnly --experimental.fsModuleCache > /dev/null 2>&1) ||
  echo "vitest's module cache check failed"
T1=$(date +%s.%N)

scripts/test-cmds.sh "$@" > "$OUT/commands" 2> "$OUT/commands.log" || {
  echo "listing the tests failed: $OUT/commands.log"
  exit 1
}
T2=$(date +%s.%N)

# The host's task count (threads included) through the run, against its limit.
TASKS=/sys/fs/cgroup/pids.current
# Each second: the host's busy CPU share and its task count.
( peak=0; read -r _ u n s i w q sq st _ < /proc/stat; prev=$((u+n+s+q+sq+st)); prevall=$((prev+i+w))
  while :; do
    sleep 1
    read -r _ u n s i w q sq st _ < /proc/stat; busy=$((u+n+s+q+sq+st)); all=$((busy+i+w))
    t=$(cat "$TASKS" 2>/dev/null || echo 0); [ "$t" -gt "$peak" ] && peak=$t && echo "$peak" > "$OUT/peak-tasks"
    echo "$(date +%s) $(( 100 * (busy - prev) / (all - prevall) )) $t" >> "$OUT/load"
    prev=$busy; prevall=$all
  done ) &
SAMPLER=$!
parallel --jobs "$JOBS" --joblog "$OUT/joblog.raw" --results "$OUT/results/{#}/" < "$OUT/commands" > /dev/null
T3=$(date +%s.%N)
cp "$OUT/joblog.raw" "$OUT/joblog"
kill "$SAMPLER" 2>/dev/null

# ---- summary: the slowest commands, then every failure with its command and output ----
since() { awk -v a="$1" -v b="$2" 'BEGIN { print b - a }'; }
echo "slowest:"
tail -n +2 "$OUT/joblog" | sort -t$'\t' -k4 -n -r | head -15 |
  awk -F'\t' '{ printf "  %7.1fs  %s\n", $4, substr($9, 1, 140) }'
FAILED=$(tail -n +2 "$OUT/joblog" | awk -F'\t' '$7 != 0' | wc -l)
if [ "$FAILED" -gt 0 ]; then
  echo "failed:"
  tail -n +2 "$OUT/joblog" | awk -F'\t' '$7 != 0 { printf "  %s  %s\n", "'"$OUT"'/results/" $1 "/", $9 }'
  # Why each failed, so a CI log alone says: its failing tests and errors, else its last lines.
  tail -n +2 "$OUT/joblog" | awk -F'\t' '$7 != 0 { print $1 "\t" $9 }' | while IFS=$'\t' read -r seq cmd; do
    printf '\n--- %s\n' "${cmd:0:160}"
    log=$(cat "$OUT/results/$seq/stdout" "$OUT/results/$seq/stderr" 2>/dev/null | sed 's/\x1b\[[0-9;]*m//g')
    why=$(grep -E '✘|×|FAIL|Error:|Timeout|waiting for|failed' <<< "$log" | grep -v 'browser:warning' | head -12)
    echo "${why:-$(grep -v '^\s*$' <<< "$log" | tail -12)}"
  done
fi
printf '\n%s commands, %s failed. prepare %.0fs, listing %.0fs, tests %.0fs, %.0fs wall. Logs: %s\n' \
  "$(wc -l < "$OUT/commands")" "$FAILED" "$(since "$T0" "$T1")" "$(since "$T1" "$T2")" \
  "$(since "$T2" "$T3")" "$(since "$T0" "$T3")" "$OUT"
awk '{ n++; c+=$2; if ($2>=95) sat++ } END { if (n) printf "Host CPU: %d%% busy on average over %ds, at least 95%% busy for %ds.\n", c/n, n, sat }' "$OUT/load"
[ -s "$OUT/peak-tasks" ] && echo "Peak host tasks: $(cat "$OUT/peak-tasks") of $(cat /sys/fs/cgroup/pids.max)."
echo "Not yet without infrastructure (not run): metadata migration and reorg E2E."
[ "$FAILED" -eq 0 ]
