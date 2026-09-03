#!/usr/bin/env bash
# Early factory gate: the deploy binds oxide's manifest `accountFactory` immutably into ClaimFPC,
# so refuse BEFORE anything mutates (terraform, contracts) when the selected manifest carries
# none. Mirrors the tuple loader's `shared ?? versions[<pin>].current` selection
# (packages/core/src/oxide). Mainnet publishes a zero placeholder until oxide ships their
# ERC-4337 stack there — this gate is what makes that a clean early refusal.
#
# Read-only: one manifest fetch, no credentials. Shared by deploy-gates.sh (CI prepare) and
# contracts-deploy.sh --preflight (deployctl), so both fail at the same point.

set -euo pipefail

url="${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset}"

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
  echo "oxide manifest accountFactory: ${factory} ($2)"
}

# A portal pin reads the v4 document: one self-contained entry per portal, the factory on the entry.
if [ -n "${OXIDE_PORTAL:-}" ]; then
  manifest="$(curl -fsSL "${url}")"
  printf '%s' "${manifest}" | jq -e '.schemaVersion == "4"' >/dev/null ||
    { echo "oxide manifest ${url} is not schema 4 — OXIDE_PORTAL pins a v4 document" >&2; exit 1; }
  entry="$(printf '%s' "${manifest}" | jq -c --arg p "${OXIDE_PORTAL}" \
    '[.deployments[]? | select((.portal | ascii_downcase) == ($p | ascii_downcase))] | first // empty')"
  [ -n "${entry}" ] || {
    available="$(printf '%s' "${manifest}" | jq -r '[.deployments[]?.portal] | join(", ")')"
    echo "oxide manifest ${url} has no deployment for pinned portal ${OXIDE_PORTAL} (available: ${available:-none}) — check OXIDE_PORTAL" >&2
    exit 1
  }
  require_factory "$(printf '%s' "${entry}" | jq -c '.accountFactory')" "portal ${OXIDE_PORTAL}"
  exit 0
fi

if [ -n "${OXIDE_VERSION:-}" ] && [ -n "${OXIDE_STACK:-}" ] && [ "${OXIDE_VERSION}" != "${OXIDE_STACK}" ]; then
  echo "OXIDE_VERSION (${OXIDE_VERSION}) and OXIDE_STACK (${OXIDE_STACK}) disagree — unset one" >&2
  exit 1
fi
version="${OXIDE_VERSION:-${OXIDE_STACK:?OXIDE_VERSION or OXIDE_STACK required}}"

manifest="$(curl -fsSL "${url}")"

# The gate covers the factory's presence/format, the version pin, and schema compatibility — not
# the loader's full field validation; a manifest passing here can still fail the loader on other
# fields, just later. A wrong version pin must fail as a wrong pin, not masquerade as
# oxide-not-shipped (jq indexes a missing version to null silently).
printf '%s' "${manifest}" | jq -e '.schemaVersion == "2" or .schemaVersion == "3"' >/dev/null ||
  { echo "oxide manifest ${url} has an unsupported schemaVersion — this build speaks 2 and 3" >&2; exit 1; }
printf '%s' "${manifest}" | jq -e --arg v "${version}" '.versions[$v].current | type == "object"' >/dev/null ||
  { echo "oxide manifest ${url} has no entry for pinned version '${version}' — check OXIDE_VERSION/OXIDE_STACK" >&2; exit 1; }

require_factory "$(printf '%s' "${manifest}" | jq -c --arg v "${version}" \
  '[.shared.accountFactory // .versions[$v].current.accountFactory] | first')" "version ${version}"
