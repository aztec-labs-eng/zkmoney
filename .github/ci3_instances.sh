#!/usr/bin/env bash
# Writes one "ci3 instance" notice per build instance this job launched, for the CI metrics exporter
# (docs/ci-metrics.md): GitHub cannot see the instances. EC2 lists a terminated instance for about an hour.
set -euo pipefail
[ -n "${CI3_INSTANCE_NAME:-}" ] || exit 0
aws ec2 describe-instances --region us-east-2 --filters "Name=tag:Name,Values=$CI3_INSTANCE_NAME" --output json |
  jq -c --arg since "$CI3_REQUESTED_AT" '.Reservations[].Instances[]
    | select(.LaunchTime[0:19] >= $since)
    | {id: .InstanceId, type: .InstanceType, lifecycle: (.InstanceLifecycle // "on-demand"), launched_at: .LaunchTime,
       state: .State.Name, state_reason: .StateReason.Code, transition: .StateTransitionReason}' |
  while read -r instance; do echo "::notice title=ci3 instance::$instance"; done
