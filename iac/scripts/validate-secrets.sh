#!/usr/bin/env bash
# Pre-deploy gate: fail if any required /obsidion/<TIER>/* SSM secret is missing, empty, or
# still holds the `REPLACE` sentinel legacy shells carry. Two checks: a REPLACE/empty scan of
# everything present, and the tier's required keys from iac/secrets/manifest.json (the same
# surface seed-secrets.sh and sync-oxide-pins.sh drive). Deferred keys (later bring-up phases)
# report as info, never fail. No fail-open: a failed AWS call aborts (set -e).
#
# Usage: TIER=prod [AWS_REGION=…] validate-secrets.sh

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
TIER="${TIER:?TIER is required (e.g. TIER=prod) — refusing to guess which tier to validate}"
REGION="${AWS_REGION:-eu-west-2}"
PROFILE_FLAG=""
if [ -n "${AWS_PROFILE:-}" ]; then
  PROFILE_FLAG="--profile $AWS_PROFILE"
fi

PATH_PREFIX="/obsidion/${TIER}/"
MANIFEST="$SCRIPT_DIR/../secrets/manifest.json"
# DATABASE_URL → rds-bootstrap.sh patches it in post-bootstrap.
DEFERRED_REGEX='/(DATABASE_URL)$'

echo "Validating ${PATH_PREFIX}* secrets in region $REGION..."

# $PROFILE_FLAG intentionally unquoted.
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

for name in $unseeded_present; do
  if [[ "$name" =~ $DEFERRED_REGEX ]]; then
    deferred+="  - $name (unseeded, deferred)"$'\n'
  else
    unseeded+="  - $name"$'\n'
  fi
done

while IFS= read -r key; do
  name="/obsidion/${TIER}/${key}"
  if ! grep -qxF "$name" <<< "$present"; then
    if [[ "$name" =~ $DEFERRED_REGEX ]]; then
      deferred+="  - $name (absent, deferred)"$'\n'
    else
      missing+="  - $name"$'\n'
    fi
  fi
done < <(jq -r --arg env "$TIER" \
  '.entries[] | select((.tiers | index($env)) and .required) | .path' "$MANIFEST")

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
echo "Seed with iac/scripts/seed-secrets.sh ${TIER} (derived OXIDE_ACCOUNT_* pins: sync-oxide-pins.sh;"
echo "prod's OXIDE_ACCOUNT_FACTORY is operator-seeded from address-registry l1Addresses.mainnet.factory)."
echo "An unseeded tier crashes at task boot with confusing Fr.fromString errors — fail fast here."
exit 1
