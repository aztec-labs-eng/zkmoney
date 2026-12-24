#!/usr/bin/env bash
# Early manifest gate: ClaimFPC's address commits to the manifest's `accountFactory` and
# `relayLedger`, so refuse BEFORE anything mutates (terraform, contracts) when the pinned deployment
# lacks one. Uses the same @obsidion/core/oxide parser as the tuple loader. Mainnet publishes a zero
# factory until oxide ships their ERC-4337 stack there — this gate is what makes that a clean early
# refusal.
#
# Read-only: one manifest fetch, no credentials. Shared by `deployctl deploy`'s gates and
# run_contract_deployer.sh.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${HERE}/../../../../.." && pwd)"
MANIFEST_CLI="${REPO_ROOT}/packages/core/dist/oxide/manifestEntriesCli.js"
url="${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset}"
portal="${OXIDE_PORTAL:?OXIDE_PORTAL unset}"

[ -f "${MANIFEST_CLI}" ] || {
  echo "oxide manifest parser is not built — run pnpm build:core" >&2
  exit 1
}

# The format check runs INSIDE jq on the raw JSON value: command substitution strips trailing
# newlines, so a bash-side match would pass a value the loader rejects. The raw value is
# manifest-controlled, so failures print a truncated escaped form, never the raw bytes.
require_address() { # <field> <hex digits> <who ships it>
  local value got
  value="$(jq -r --arg field "$1" --arg digits "$2" '
    .[$field] | if type == "string" and test("^0x[0-9a-fA-F]{\($digits)}\\z") and (test("^0x0+\\z") | not)
      then . else "" end' <<< "${entry}")"
  if [ -z "${value}" ]; then
    got="$(jq -r --arg field "$1" '.[$field] | if . == null then "absent" else tostring end' <<< "${entry}")"
    printf 'oxide manifest %s (portal %s) carries no usable %s (got %q) — %s, and the deploy stays blocked until the manifest ships the field\n' \
      "${url}" "${portal}" "$1" "${got:0:60}" "$3" >&2
    exit 1
  fi
  echo "oxide manifest $1: ${value} (portal ${portal})"
}

# One entry per portal: a schema 4 deployment, or a schema 5 bridge carrying its deployment's fields.
manifest="$(curl -fsSL "${url}")"
parse_error="$(mktemp)"
if ! entries="$(printf '%s' "${manifest}" | node "${MANIFEST_CLI}" 2>"${parse_error}")"; then
  echo "oxide manifest ${url} is invalid: $(cat "${parse_error}")" >&2
  rm -f "${parse_error}"
  exit 1
fi
rm -f "${parse_error}"
entry="$(jq -c --arg p "${portal}" \
  'first(.[] | select((.portal // "" | ascii_downcase) == ($p | ascii_downcase))) // empty' <<< "${entries}")"
[ -n "${entry}" ] || {
  available="$(jq -r '[.[].portal | strings] | join(", ")' <<< "${entries}")"
  echo "oxide manifest ${url} has no deployment for pinned portal ${portal} (available: ${available:-none}) — check OXIDE_PORTAL" >&2
  exit 1
}
require_address accountFactory 40 "oxide owns the factory on every network"
require_address relayLedger 64 "the periphery deploy takes the ledger from its relay seed"
