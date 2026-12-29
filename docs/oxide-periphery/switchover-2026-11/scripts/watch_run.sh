#!/usr/bin/env bash
# watch_run.sh RUN_ID [QUEUE_LIMIT_SECONDS]: read only. Follows a deploy-oxide-periphery run with gh until it completes,
# saying once when the operator job queues and once when a runner picks it up, and keeps the final job table.
# Gate: exit 0 when the run succeeds, 1 when it fails, 3 when the operator job waits past the limit (600 s) for a runner.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
run=${1:?usage: watch_run.sh RUN_ID [QUEUE_LIMIT_SECONDS]}
limit=${2:-600}
repo=aztec-labs-eng/obsidion-wallet
job="Deploy the resolver operator"
queued_since=
picked=false
while true; do
  if ! view=$(gh run view "$run" --repo "$repo" --json status,conclusion,jobs 2> /dev/null); then
    sleep 30
    continue
  fi
  if [[ $(jq -r .status <<< "$view") == completed ]]; then
    jq -r '.jobs[] | [.name, (.conclusion // .status)] | @tsv' <<< "$view" | tee "$OUT/run-$run.tsv"
    conclusion=$(jq -r '.conclusion // ""' <<< "$view")
    echo "watch_run: run $run $conclusion"
    if [[ $conclusion == success ]]; then exit 0; fi
    exit 1
  fi
  state=$(jq -r --arg n "$job" '.jobs[] | select(.name == $n) | .status' <<< "$view")
  case $state in
    queued | waiting | pending)
      if [[ -z $queued_since ]]; then
        queued_since=$(date +%s)
        echo "$(date -u +%H:%M:%S) operator job queued"
      fi
      if (($(date +%s) - queued_since > limit)); then
        echo "watch_run: the operator job is still queued after $limit s; no runner picked it up"
        exit 3
      fi
      ;;
    in_progress)
      if ! $picked; then
        picked=true
        echo "$(date -u +%H:%M:%S) operator job picked up by a runner${queued_since:+ after $(($(date +%s) - queued_since)) s}"
      fi
      ;;
  esac
  sleep 30
done
