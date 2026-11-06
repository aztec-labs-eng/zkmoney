#!/usr/bin/env bash
# Writes one "ci3 instance" notice per build instance this job launched, for the CI metrics exporter
# (docs/ci-metrics.md): GitHub cannot see the instances.
#
#   ci3_instances.sh snapshot   Saves EC2's current view of them. ci.sh runs this every minute, as EC2
#                               lists a terminated instance for only about an hour.
#   ci3_instances.sh            Saves a last view, then writes each instance's latest one.
set -euo pipefail
[ -n "${CI3_INSTANCE_NAME:-}" ] || exit 0
aws ec2 describe-instances --region us-east-2 --filters "Name=tag:Name,Values=$CI3_INSTANCE_NAME" --output json |
  jq -c --arg since "$CI3_REQUESTED_AT" '.Reservations[].Instances[]
    | select(.LaunchTime[0:19] >= $since)
    | {id: .InstanceId, type: .InstanceType, lifecycle: (.InstanceLifecycle // "on-demand"), launched_at: .LaunchTime,
       state: .State.Name, state_reason: .StateReason.Code, transition: .StateTransitionReason}' >>"$CI3_INSTANCES_FILE" ||
  echo "::warning::Could not read the build instances from EC2; reporting the saved views only."
[ "${1:-}" = snapshot ] || [ ! -s "$CI3_INSTANCES_FILE" ] && exit 0
jq -c -s 'reverse | unique_by(.id)[]' "$CI3_INSTANCES_FILE" |
  while read -r instance; do echo "::notice title=ci3 instance::$instance"; done
