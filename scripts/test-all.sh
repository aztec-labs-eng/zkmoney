#!/usr/bin/env bash
# Every test in the repo at once on this host. scripts/test-cmds.sh lists each test as a bash command; GNU
# parallel runs them all, as many at a time as there are cores, each in its own process with its own in-process or
# throwaway environment: no shared sandbox, anvil, ports or databases. CI runs the same commands through CI3
# (./bootstrap.sh ci-fast).
#
#   scripts/test-all.sh            every test
#   scripts/test-all.sh sdk e2e    only the commands containing one of these words
#
# Builds first through the repository's Makefile (./bootstrap.sh, make build), which alone builds what the tests run
# against. Each job's output is kept in $OUT/results/<job>/; $OUT/joblog has every command with its exit code and
# wall time.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${TEST_ALL_OUT:-$ROOT/.test-all/$(date +%Y%m%d-%H%M%S)}
JOBS=${TEST_JOBS:-$(nproc)}
mkdir -p "$OUT"
cd "$ROOT"
T0=$(date +%s.%N)

# What the tests import or run against, once. Before CI=true: CI3's scripts read CI as 0 or 1.
./bootstrap.sh > "$OUT/build.log" 2>&1 || {
  echo "build failed: $OUT/build.log"
  tail -n 40 "$OUT/build.log"
  exit 1
}
export CI=true
source scripts/test-env.sh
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
# A leading `:KEY=VAL:...` is CI3's settings for the command (its container and resources); here it runs as written.
sed -E 's/^:[^ ]* //' "$OUT/commands" |
  parallel --jobs "$JOBS" --joblog "$OUT/joblog.raw" --results "$OUT/results/{#}/" > /dev/null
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
echo "Not run here (ci-full, each in a container of its own): the v5 migration, the provisioner suites."
[ "$FAILED" -eq 0 ]
