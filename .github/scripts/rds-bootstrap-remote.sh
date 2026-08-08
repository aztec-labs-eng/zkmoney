#!/usr/bin/env bash
#
# Run iac/scripts/rds-bootstrap.sh on the tier's bastion via SSM.
#
# The script itself must run inside the VPC: RDS sits in private subnets, so a GitHub runner
# cannot reach it. Everything it needs is discovered from the AWS API rather than terraform
# outputs, so this needs no state access — `rds describe-db-instances` returns the endpoint, the
# port and the master secret ARN in one call.
#
# Usage: rds-bootstrap-remote.sh <dev|staging|prod>
set -euo pipefail

TIER="${1:?usage: rds-bootstrap-remote.sh <dev|staging|prod>}"
REGION="${AWS_REGION:-eu-west-2}"
PREFIX="obsidion-$TIER"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$REPO_ROOT/iac/scripts/rds-bootstrap.sh"
[ -f "$SCRIPT" ] || { echo "::error::missing $SCRIPT"; exit 1; }

echo "── discovering $TIER resources in $REGION"
BASTION=$(aws ec2 describe-instances --region "$REGION" \
  --filters "Name=tag:Name,Values=$PREFIX-bastion" "Name=instance-state-name,Values=running" \
  --query 'Reservations[].Instances[].InstanceId | [0]' --output text)
[ "$BASTION" != "None" ] && [ -n "$BASTION" ] ||
  { echo "::error::no running instance tagged $PREFIX-bastion"; exit 1; }

read -r RDS_ENDPOINT RDS_PORT RDS_SECRET < <(aws rds describe-db-instances --region "$REGION" \
  --query "DBInstances[?starts_with(DBInstanceIdentifier, '$PREFIX')].[Endpoint.Address, Endpoint.Port, MasterUserSecret.SecretArn] | [0]" \
  --output text)
[ -n "${RDS_SECRET:-}" ] && [ "$RDS_SECRET" != "None" ] ||
  { echo "::error::no RDS instance named $PREFIX* with managed master credentials"; exit 1; }
echo "bastion=$BASTION rds=$RDS_ENDPOINT:$RDS_PORT"

# Shipped base64 so no quoting survives two layers of JSON, and so the bastion needs no network
# egress to fetch it — the runner's checkout is the source of truth for what runs.
PAYLOAD=$(base64 < "$SCRIPT" | tr -d '\n')

PARAMS=$(mktemp)
trap 'rm -f "$PARAMS"' EXIT
jq -n --arg payload "$PAYLOAD" --arg tier "$TIER" --arg region "$REGION" \
  --arg endpoint "$RDS_ENDPOINT" --arg port "$RDS_PORT" --arg secret "$RDS_SECRET" '
  {
    commands: [
      "set -euo pipefail",
      "echo \($payload) | base64 -d > /tmp/rds-bootstrap.sh",
      "TIER=\($tier) AWS_REGION=\($region) RDS_ENDPOINT=\($endpoint) RDS_PORT=\($port) RDS_MASTER_SECRET_ARN=\($secret) bash /tmp/rds-bootstrap.sh",
      "rm -f /tmp/rds-bootstrap.sh"
    ]
  }' >"$PARAMS"

COMMAND_ID=$(aws ssm send-command --region "$REGION" \
  --instance-ids "$BASTION" \
  --document-name AWS-RunShellScript \
  --comment "rds-bootstrap $TIER" \
  --parameters "file://$PARAMS" \
  --query Command.CommandId --output text)
echo "── command $COMMAND_ID dispatched, waiting"

deadline=$((SECONDS + 600))
while :; do
  STATUS=$(aws ssm get-command-invocation --region "$REGION" \
    --command-id "$COMMAND_ID" --instance-id "$BASTION" --query Status --output text 2>/dev/null || echo Pending)
  case "$STATUS" in
    Success | Failed | Cancelled | TimedOut) break ;;
  esac
  [ "$SECONDS" -lt "$deadline" ] || { echo "::error::still $STATUS after 600s"; exit 1; }
  sleep 5
done

# The script logs to stderr, so both streams matter regardless of outcome.
aws ssm get-command-invocation --region "$REGION" --command-id "$COMMAND_ID" \
  --instance-id "$BASTION" --query StandardOutputContent --output text
aws ssm get-command-invocation --region "$REGION" --command-id "$COMMAND_ID" \
  --instance-id "$BASTION" --query StandardErrorContent --output text >&2

[ "$STATUS" = Success ] || { echo "::error::rds-bootstrap.sh $STATUS on $BASTION"; exit 1; }

# rds-bootstrap.sh only writes DATABASE_URL on the run that generates the password, so a
# parameter deleted after first bootstrap is never restored by a re-run. Assert rather than
# discover that months later: a missing one needs a deliberate password rotation.
echo "── verifying each service has a DATABASE_URL parameter"
missing=0
while read -r service; do
  [ -n "$service" ] || continue
  if aws ssm get-parameter --region "$REGION" --name "/obsidion/$TIER/$service/DATABASE_URL" \
    --query 'Parameter.Name' --output text >/dev/null 2>&1; then
    echo "  ok       /obsidion/$TIER/$service/DATABASE_URL"
  else
    echo "::error::/obsidion/$TIER/$service/DATABASE_URL is absent — the role exists so no password was generated. Rotate it deliberately."
    missing=1
  fi
done < <(sed -n 's/^[[:space:]]*"\([a-z0-9-]*\):[a-z0-9_]*"[[:space:]]*$/\1/p' "$SCRIPT")
[ "$missing" -eq 0 ] || exit 1

echo "rds-bootstrap: $TIER provisioned, every service has a DATABASE_URL"
