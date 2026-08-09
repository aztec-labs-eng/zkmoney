#!/usr/bin/env bash
# Load SSM parameters into GITHUB_ENV, masked. Required ones fail the job when empty;
# optional ones warn, for deploy scopes that don't need them.
#
# Each PARAMS line is `<path-prefix> <KEY> [ALIAS]` — the alias exists because a
# step-level `env: X: ${{ env.Y }}` drops masked values. OPTIONAL_PARAMS lines take
# `<path-prefix> <KEY> | <why it matters>`.
#
# SSM_REGION is separate from the workflow's OIDC region: the parameters and their KMS
# keys live in eu-west-2 while these jobs authenticate in us-east-1, and without it the
# lookup silently misses.
#
# Usage: PARAMS=… [OPTIONAL_PARAMS=…] [SSM_REGION=…] fetch-deploy-params.sh

set -euo pipefail

: "${GITHUB_ENV:?GITHUB_ENV not set — run inside GitHub Actions}"
REGION="${SSM_REGION:-eu-west-2}"

read_param() {
  aws ssm get-parameter \
    --region "${REGION}" \
    --name "$1" \
    --with-decryption \
    --query Parameter.Value --output text
}

publish() {
  # add-mask ECHOES the value — inside Actions that registers the mask, anywhere else it
  # would print a secret to the terminal.
  [ -z "${GITHUB_ACTIONS:-}" ] || echo "::add-mask::$2"
  echo "$1=$2" >> "${GITHUB_ENV}"
}

while IFS= read -r line; do
  line="$(echo "${line%%#*}" | xargs)"
  [ -z "${line}" ] && continue
  read -r path key alias <<< "${line}"
  v=$(read_param "${path}${key}")
  if [ -z "${v}" ]; then
    echo "::error::Parameter ${path}${key} is empty"
    exit 1
  fi
  publish "${key}" "${v}"
  if [ -n "${alias:-}" ]; then publish "${alias}" "${v}"; fi
done <<< "${PARAMS:?PARAMS must be set}"

while IFS= read -r line; do
  line="$(echo "${line%%#*}" | xargs)"
  [ -z "${line}" ] && continue
  why="${line#*|}"; spec="${line%%|*}"
  read -r path key <<< "$(echo "${spec}" | xargs)"
  if v=$(read_param "${path}${key}" 2>/dev/null) && [ -n "${v}" ]; then
    publish "${key}" "${v}"
  else
    echo "::warning::${key} not in SSM — $(echo "${why}" | xargs)"
  fi
done <<< "${OPTIONAL_PARAMS:-}"
