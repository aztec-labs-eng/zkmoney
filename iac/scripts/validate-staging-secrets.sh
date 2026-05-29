#!/usr/bin/env bash
# Fail the build if any /obsidion/staging/* SSM parameter still holds the
# `REPLACE` sentinel that the service-secret module writes at create-time.
#
# Why this exists: `iac/modules/service-secret/main.tf` sets
# `lifecycle.ignore_changes = [value]` so terraform apply doesn't clobber
# operator-populated secrets — but it ALSO means a partially-seeded tier
# silently leaves `REPLACE` literals in SSM. Those flow through
# loadSecretsIntoEnv into process.env.KEY = "REPLACE" and crash downstream
# parsers (Fr.fromString, viem.privateKeyToAccount, etc.) with confusing
# errors that don't say "your secret isn't seeded".
#
# Wired into deploy-backend-staging.yml as a pre-roll gate so the
# operator gets a clear failure before tasks start crashlooping.
#
# Usage:
#   ./validate-staging-secrets.sh
#   AWS_REGION=eu-west-2 ./validate-staging-secrets.sh   (override region)

set -euo pipefail

REGION="${AWS_REGION:-eu-west-2}"
PROFILE_FLAG=""
if [ -n "${AWS_PROFILE:-}" ]; then
  PROFILE_FLAG="--profile $AWS_PROFILE"
fi

echo "Scanning /obsidion/staging/* for REPLACE sentinels in region $REGION..."

# Keys legitimately deferred to later runbook steps; documented in
# iac/docs/staging-deploy-runbook.md under "Not handled by the script":
#   - */DATABASE_URL       → written by iac/scripts/rds-bootstrap.sh (Step 5)
#   - ens-gateway/RESOLVER_ADDRESS → written by deploy-ens-staging.yml (Step 8b)
# Without this allowlist, the pre-roll gate in deploy-backend-staging.yml
# rejects a first-run tier between Steps 2 and 5 with confusing errors.
DEFERRED_REGEX='/DATABASE_URL$|/ens-gateway/RESOLVER_ADDRESS$'

# `query` filters server-side; output is tab-separated Name<TAB>Value lines.
all_unseeded=$(aws $PROFILE_FLAG ssm get-parameters-by-path \
  --region "$REGION" \
  --path /obsidion/staging/ \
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
  echo "ℹ Deferred keys (populated by later runbook steps; ignored):"
  printf '%s' "$deferred"
fi

if [ -z "$unseeded" ]; then
  echo "✓ All /obsidion/staging/* parameters seeded (modulo deferred keys above)."
  exit 0
fi

echo
echo "::error::Found unseeded /obsidion/staging/* parameters (value == 'REPLACE'):"
for name in $unseeded; do
  echo "  - $name"
done
echo
echo "Seed them via iac/scripts/seed-staging-secrets.sh or aws ssm put-parameter."
echo "Deploys against an unseeded tier will fail at task boot with confusing"
echo "Fr.fromString / privateKeyToAccount errors — fail fast here instead."
exit 1
