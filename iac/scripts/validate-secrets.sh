#!/usr/bin/env bash
# Fail the build if any /obsidion/<TIER>/* SSM parameter still holds the
# `REPLACE` sentinel that the service-secret module writes at create-time.
#
# Why this exists: iac/modules/service-secret/main.tf sets
# `lifecycle.ignore_changes = [value]` so terraform apply doesn't clobber
# operator-populated secrets — but it ALSO means a partially-seeded tier
# silently leaves `REPLACE` literals in SSM. Those flow through the backend
# secrets loader into process.env.KEY = "REPLACE" and crash downstream parsers
# (Fr.fromString, viem.privateKeyToAccount, etc.) with confusing errors that
# don't say "your secret isn't seeded".
#
# Wired into the deploy-backend-<tier> workflows as a pre-roll gate. TIER is
# required — the script refuses to guess which tier to validate.
#
# Usage:
#   TIER=prod ./validate-secrets.sh
#   TIER=staging AWS_REGION=eu-west-2 ./validate-secrets.sh

set -euo pipefail

TIER="${TIER:?TIER is required (e.g. TIER=prod) — refusing to guess which tier to validate}"
REGION="${AWS_REGION:-eu-west-2}"
PROFILE_FLAG=""
if [ -n "${AWS_PROFILE:-}" ]; then
  PROFILE_FLAG="--profile $AWS_PROFILE"
fi

PATH_PREFIX="/obsidion/${TIER}/"
echo "Scanning ${PATH_PREFIX}* for REPLACE sentinels in region $REGION..."

# Keys legitimately deferred to later bring-up steps:
#   - */DATABASE_URL → written by iac/scripts/rds-bootstrap.sh
# Without this allowlist, the pre-roll gate rejects a first-run tier before the
# DB is bootstrapped.
DEFERRED_REGEX='/DATABASE_URL$'

# `query` filters server-side; output is whitespace-separated parameter names.
all_unseeded=$(aws $PROFILE_FLAG ssm get-parameters-by-path \
  --region "$REGION" \
  --path "$PATH_PREFIX" \
  --recursive \
  --with-decryption \
  --query 'Parameters[?Value==`REPLACE`].Name' \
  --output text || true)

# Strip deferred keys; report them as info only.
unseeded=""
deferred=""
for name in $all_unseeded; do
  if [[ "$name" =~ $DEFERRED_REGEX ]]; then
    deferred+="  - $name"$'\n'
  else
    unseeded+="$name "
  fi
done

if [ -n "$deferred" ]; then
  echo "ℹ Deferred keys (populated by later bring-up steps; ignored):"
  printf '%s' "$deferred"
fi

if [ -z "$unseeded" ]; then
  echo "✓ All ${PATH_PREFIX}* parameters seeded (modulo deferred keys above)."
  exit 0
fi

echo
echo "::error::Found unseeded ${PATH_PREFIX}* parameters (value == 'REPLACE'):"
for name in $unseeded; do
  echo "  - $name"
done
echo
echo "Seed them via 'aws ssm put-parameter --overwrite'."
echo "Deploys against an unseeded tier fail at task boot with confusing"
echo "Fr.fromString / privateKeyToAccount errors — fail fast here instead."
exit 1
