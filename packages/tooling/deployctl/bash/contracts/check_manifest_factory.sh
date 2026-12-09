#!/usr/bin/env bash
# Early factory gate: the deploy binds oxide's manifest `accountFactory` immutably into ClaimFPC,
# so refuse BEFORE anything mutates (terraform, contracts) when the pinned deployment carries
# none. Uses the same @obsidion/core/oxide parser as the tuple loader. Mainnet publishes a zero
# placeholder until oxide ships their ERC-4337 stack there — this gate is what makes that a clean
# early refusal.
#
# Read-only: one manifest fetch, no credentials. Shared by `deployctl deploy`'s gates and
# run_contract_deployer.sh.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${HERE}/../../../../.." && pwd)"
MANIFEST_CLI="${REPO_ROOT}/packages/core/dist/oxide/manifestEntriesCli.js"
source "${HERE}/../lib/target_common.sh"
url="${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset}"
portal="${OXIDE_PORTAL:?OXIDE_PORTAL unset}"

[ -f "${MANIFEST_CLI}" ] || {
  echo "oxide manifest parser is not built — run pnpm build:core" >&2
  exit 1
}

# The format check runs INSIDE jq on the raw JSON value: command substitution strips trailing
# newlines, so a bash-side match would pass a value the loader rejects. The raw value is
# manifest-controlled, so failures print a truncated escaped form, never the raw bytes.
# Oxide owns the factory on every network; mainnet publishes a zero placeholder until they ship it.
require_factory() { # <json value> <scope for the message>
  local factory got
  factory="$(printf '%s' "$1" | jq -r '
    if type == "string" and test("^0x[0-9a-fA-F]{40}\\z") and (test("^0x0{40}\\z") | not) then . else "" end')"
  if [ -z "${factory}" ]; then
    got="$(printf '%s' "$1" | jq -r 'if . == null then "absent" else tostring end')"
    printf 'oxide manifest %s (%s) carries no usable accountFactory (got %q) — oxide owns the factory on every network, and the deploy stays blocked until their manifest ships the field\n' \
      "${url}" "$2" "${got:0:60}" >&2
    exit 1
  fi
  if [ -n "${PLAYGROUND_APP_MANIFEST_SHA256:-}" ] &&
    [ "${factory,,}" != "${PLAYGROUND_APP_ACCOUNT_FACTORY:?App account factory pin unset}" ]; then
    echo "playground app manifest accountFactory differs from the publication pin" >&2
    exit 1
  fi
  echo "oxide manifest accountFactory: ${factory} ($2)"
}

# One entry per portal: a schema 4 deployment, or a schema 5 bridge carrying its deployment's fields.
parse_error="$(mktemp)"
trap 'rm -f "${parse_error}"' EXIT
if [ -n "${PLAYGROUND_APP_MANIFEST_SHA256:-}" ]; then
  manifest="$(read_pinned_app_manifest "${url}")"
  jq -e --arg portal "${portal}" '
    .schemaVersion == "5" and (.deployments | length) == 1 and
    ([.deployments[0].bridges[] | select(.key == "dai" and (.portal | ascii_downcase) == $portal)] | length) == 1
  ' <<< "${manifest}" >/dev/null ||
    { echo "playground app revision does not identify its DAI Portal" >&2; exit 1; }
else
  manifest="$(curl -fsSL "${url}")"
fi
if ! entries="$(printf '%s' "${manifest}" | node "${MANIFEST_CLI}" 2>"${parse_error}")"; then
  echo "oxide manifest ${url} is invalid: $(cat "${parse_error}")" >&2
  exit 1
fi
entry="$(jq -c --arg p "${portal}" \
  'first(.[] | select((.portal // "" | ascii_downcase) == ($p | ascii_downcase))) // empty' <<< "${entries}")"
[ -n "${entry}" ] || {
  available="$(jq -r '[.[].portal | strings] | join(", ")' <<< "${entries}")"
  echo "oxide manifest ${url} has no deployment for pinned portal ${portal} (available: ${available:-none}) — check OXIDE_PORTAL" >&2
  exit 1
}
require_factory "$(printf '%s' "${entry}" | jq -c '.accountFactory')" "portal ${portal}"
