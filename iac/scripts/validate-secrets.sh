#!/usr/bin/env bash
# Pre-deploy gate: fail the build if any required /obsidion/<TIER>/* SSM secret
# is missing or still holds the `REPLACE` sentinel / an empty value.
#
# Two complementary checks (either fails the gate):
#   1. REPLACE scan — any PRESENT parameter whose value is `REPLACE` (the shell
#      placeholder written by the service-secret module when create_parameters
#      is true) or empty is unseeded. Catches half-seeded shell-based tiers.
#   2. Expected-key manifest — iac/scripts/secrets-expected/<TIER>.txt lists the
#      keys that MUST exist and be seeded. Required for tiers whose secrets are
#      created out-of-band (prod runs service-secret with create_parameters=false,
#      so there are NO shells to scan): a missing key is caught here even though
#      there is no REPLACE sentinel to find. Tiers without a manifest fall back
#      to the REPLACE scan alone.
#
# No fail-open: a failed AWS call aborts the gate (set -e). A silent pass on a
# throttle/permission error is exactly how an unseeded tier reaches a roll.
#
# Deferred keys (populated by later bring-up steps) are reported as info, never
# fail the gate:
#   */DATABASE_URL                              → iac/scripts/rds-bootstrap.sh
#   OXIDE_ACCOUNT_{REGISTRY,FACTORY,PAYMASTER}  → seeded after the Phase-5 deploy
#
# Usage:
#   TIER=prod ./validate-secrets.sh
#   TIER=staging AWS_REGION=eu-west-2 ./validate-secrets.sh

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
TIER="${TIER:?TIER is required (e.g. TIER=prod) — refusing to guess which tier to validate}"
REGION="${AWS_REGION:-eu-west-2}"
PROFILE_FLAG=""
if [ -n "${AWS_PROFILE:-}" ]; then
  PROFILE_FLAG="--profile $AWS_PROFILE"
fi

PATH_PREFIX="/obsidion/${TIER}/"
MANIFEST="$SCRIPT_DIR/secrets-expected/${TIER}.txt"
DEFERRED_REGEX='/(DATABASE_URL|OXIDE_ACCOUNT_REGISTRY|OXIDE_ACCOUNT_FACTORY|OXIDE_ACCOUNT_PAYMASTER)$'

echo "Validating ${PATH_PREFIX}* secrets in region $REGION..."

# One fetch, NO fail-open — any CLI error aborts here (set -e) instead of
# silently reporting "all seeded". $PROFILE_FLAG is intentionally unquoted.
params_json=$(aws $PROFILE_FLAG ssm get-parameters-by-path \
  --region "$REGION" \
  --path "$PATH_PREFIX" \
  --recursive \
  --with-decryption \
  --query 'Parameters[].{Name:Name,Value:Value}' \
  --output json)

present=$(echo "$params_json" | jq -r '.[].Name')
unseeded_present=$(echo "$params_json" | jq -r '.[] | select(.Value=="REPLACE" or .Value=="") | .Name')

missing=""
unseeded=""
deferred=""

# Check 1: present-but-unseeded (REPLACE / empty).
for name in $unseeded_present; do
  if [[ "$name" =~ $DEFERRED_REGEX ]]; then
    deferred+="  - $name (unseeded, deferred)"$'\n'
  else
    unseeded+="  - $name"$'\n'
  fi
done

# Check 2: manifest — required keys that must be present.
if [ -f "$MANIFEST" ]; then
  while IFS= read -r line; do
    key="${line%%#*}"                    # strip trailing comment
    key="$(echo "$key" | xargs || true)" # trim whitespace
    [ -z "$key" ] && continue
    name="/obsidion/${TIER}/${key}"
    if ! grep -qxF "$name" <<< "$present"; then
      if [[ "$name" =~ $DEFERRED_REGEX ]]; then
        deferred+="  - $name (absent, deferred)"$'\n'
      else
        missing+="  - $name"$'\n'
      fi
    fi
  done < "$MANIFEST"
else
  echo "ℹ No manifest at $MANIFEST — REPLACE scan only for this tier."
fi

if [ -n "$deferred" ]; then
  echo "ℹ Deferred keys (populated by later bring-up steps; ignored):"
  printf '%s' "$deferred"
fi

if [ -z "$missing" ] && [ -z "$unseeded" ]; then
  echo "✓ All required ${PATH_PREFIX}* secrets present and seeded (modulo deferred above)."
  exit 0
fi

echo
if [ -n "$missing" ]; then
  echo "::error::Missing required ${PATH_PREFIX}* secrets (not present in SSM):"
  printf '%s' "$missing"
fi
if [ -n "$unseeded" ]; then
  echo "::error::Unseeded ${PATH_PREFIX}* secrets (value is REPLACE or empty):"
  printf '%s' "$unseeded"
fi
echo
echo "Seed them with iac/scripts/seed-prod-secrets.sh (or 'aws ssm put-parameter --overwrite')."
echo "Deploying against an unseeded tier crashes at task boot with confusing"
echo "Fr.fromString / privateKeyToAccount errors — fail fast here instead."
exit 1
