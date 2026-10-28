#!/usr/bin/env bash
# Pre-deploy gate: fail if any required /obsidion/<TIER>/* SSM secret is missing, empty, or
# still holds the `REPLACE` sentinel legacy shells carry. Two checks: a REPLACE/empty scan of
# everything present, and the tier's required keys from iac/secrets/manifest.json (the same
# surface seed-secrets.sh drives). Deferred keys (later bring-up phases)
# report as info, never fail. No fail-open: a failed AWS call aborts (set -e).
#
# Usage: TIER=prod [AWS_REGION=…] validate-secrets.sh

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
TIER="${TIER:?TIER is required (e.g. TIER=prod) — refusing to guess which tier to validate}"
REGION="${AWS_REGION:-eu-west-2}"
SECRET_POLICY="${TIER}"
[ "${TIER}" != playground ] || SECRET_POLICY=dev
PROFILE_ARGS=()
if [ -n "${AWS_PROFILE:-}" ]; then
  PROFILE_ARGS=(--profile "$AWS_PROFILE")
fi

PATH_PREFIX="${TARGET_SSM_PREFIX:-/obsidion/${TIER}}/"
MANIFEST="$SCRIPT_DIR/../secrets/manifest.json"
if [ "${TIER}" = playground ]; then
  source_manifest="$MANIFEST"
  MANIFEST="$(mktemp)"
  trap 'rm -f "$MANIFEST"' EXIT
  jq '.entries |= map(select(.path | test("^(oidc-jwk-cron|zkmoney-api)/|^web-wallet/ZKMONEY_METRICS_KEY$") | not) | .source = (.playgroundSource // .source))' "$source_manifest" > "$MANIFEST"
fi

# DATABASE_URL → rds-bootstrap.sh patches it in post-bootstrap.
DEFERRED_REGEX='/(DATABASE_URL)$'

echo "Validating ${PATH_PREFIX}* secrets in region $REGION..."

params_json=$(aws "${PROFILE_ARGS[@]}" ssm get-parameters-by-path \
  --region "$REGION" \
  --path "$PATH_PREFIX" \
  --recursive \
  --with-decryption \
  --query 'Parameters[].{Name:Name,Value:Value}' \
  --output json)

# Retired cron credentials can remain in SSM without blocking active services.
params_json="$(jq --arg retired "${PATH_PREFIX}oidc-jwk-cron/" \
  'map(select(.Name | startswith($retired) | not))' <<< "$params_json")"

if [ "$TIER" = playground ]; then
  params_json="$(jq 'map(select(.Name | test("/(oidc-jwk-cron|zkmoney-api)/|/web-wallet/ZKMONEY_METRICS_KEY$") | not))' <<< "$params_json")"
fi

present=$(echo "$params_json" | jq -r '.[].Name')
unseeded_present=$(echo "$params_json" | jq -r '.[] | select(.Value=="REPLACE" or .Value=="") | .Name')

missing=""
unseeded=""
deferred=""
mirror_errors=""

is_live_value() {
  [ -n "$1" ] && [ "$1" != REPLACE ]
}

parameter_value() {
  printf '%s' "$params_json" | jq -r --arg name "$1" \
    '[.[] | select(.Name == $name) | .Value][0] // ""'
}

for name in $unseeded_present; do
  if [[ "$name" =~ $DEFERRED_REGEX ]]; then
    deferred+="  - $name (unseeded, deferred)"$'\n'
  else
    unseeded+="  - $name"$'\n'
  fi
done

while IFS= read -r key; do
  name="${PATH_PREFIX}${key}"
  if ! grep -qxF "$name" <<< "$present"; then
    if [[ "$name" =~ $DEFERRED_REGEX ]]; then
      deferred+="  - $name (absent, deferred)"$'\n'
    else
      missing+="  - $name"$'\n'
    fi
  fi
done < <(jq -r --arg env "$SECRET_POLICY" \
  '.entries[] | select((.tiers | index($env)) and .required) | .path' "$MANIFEST")

# A mirror is conditionally required whenever its source exists, even when the source itself is
# optional. Compare values without printing them; stale, missing, and divergent copies all fail.
while IFS=$'\x1f' read -r destination_path source_path; do
  destination_name="${PATH_PREFIX}${destination_path}"
  source_name="${PATH_PREFIX}${source_path}"
  destination_value="$(parameter_value "$destination_name")"
  source_value="$(parameter_value "$source_name")"

  if is_live_value "$source_value"; then
    if ! is_live_value "$destination_value"; then
      mirror_errors+="  - $destination_name (missing while source $source_name is live)"$'\n'
    elif [ "$destination_value" != "$source_value" ]; then
      mirror_errors+="  - $destination_name (does not match source $source_name)"$'\n'
    fi
  elif is_live_value "$destination_value"; then
    mirror_errors+="  - $destination_name (stale: source $source_name is absent)"$'\n'
  fi
done < <(jq -r --arg env "$SECRET_POLICY" '
  .entries[] | select((.tiers | index($env)) and (.source | startswith("mirror:"))) |
  [.path, (.source | sub("^mirror:"; ""))] | join("\u001f")' "$MANIFEST")

if [ -n "$deferred" ]; then
  echo "ℹ Deferred keys (populated by later bring-up steps; ignored):"
  printf '%s' "$deferred"
fi

if [ -z "$missing" ] && [ -z "$unseeded" ] && [ -z "$mirror_errors" ]; then
  [ "$TIER" = playground ] || printf '%s' "$params_json" | node "$SCRIPT_DIR/../../packages/metrics-policy/check.mjs" --ssm-stdin "$TIER"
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
if [ -n "$mirror_errors" ]; then
  echo "::error::Invalid ${PATH_PREFIX}* secret mirrors:"
  printf '%s' "$mirror_errors"
fi
echo
echo "Seed with iac/scripts/seed-secrets.sh ${TIER}."
echo "An unseeded tier crashes at task boot with confusing Fr.fromString errors — fail fast here."
exit 1
