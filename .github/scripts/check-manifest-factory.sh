#!/usr/bin/env bash
# Early factory gate: the deploy binds oxide's manifest `accountFactory` immutably into ClaimFPC,
# so refuse BEFORE anything mutates (terraform, contracts) when the pinned deployment carries
# none. Mirrors the tuple loader's portal selection over the manifest's per-portal entries
# (packages/core/src/oxide; oxide_manifest.jq flattens a schema 5 document the same way). Mainnet
# publishes a zero placeholder until oxide ships their ERC-4337 stack there — this gate is what
# makes that a clean early refusal.
#
# Read-only: one manifest fetch, no credentials. Shared by deploy-gates.sh (CI prepare) and
# contracts-deploy.sh --preflight (deployctl), so both fail at the same point.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
url="${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset}"
portal="${OXIDE_PORTAL:?OXIDE_PORTAL unset}"

mjq() { jq -L "${HERE}" "$@"; }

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

# One entry per portal: a schema 4 deployment, or a schema 5 bridge carrying its deployment's fields.
manifest="$(curl -fsSL "${url}")"
printf '%s' "${manifest}" | mjq -e 'include "oxide_manifest"; manifest_schema_ok' >/dev/null ||
  { echo "oxide manifest ${url} is not schema 4 or 5 — OXIDE_PORTAL pins a deployment manifest" >&2; exit 1; }
# The relayer refuses a document with two entries on one portal or two deployments on one label;
# so does this gate, before it selects anything.
dupes="$(printf '%s' "${manifest}" | mjq -r 'include "oxide_manifest";
  def dupes(f): [f | strings] | group_by(.) | map(select(length > 1) | .[0]) | .[];
  (dupes(manifest_entries[] | .portal | strings | ascii_downcase) | "portal \(.)"),
  (dupes(.deployments[]? | objects | .label) | "label \(.)")')"
[ -z "${dupes}" ] || {
  echo "oxide manifest ${url} has duplicate deployments (${dupes//$'\n'/, }) — the relayer refuses the document; fix it" >&2
  exit 1
}
entry="$(printf '%s' "${manifest}" | mjq -c --arg p "${portal}" 'include "oxide_manifest"; manifest_entry($p) // empty')"
[ -n "${entry}" ] || {
  available="$(printf '%s' "${manifest}" | mjq -r 'include "oxide_manifest"; [manifest_entries[].portal | strings] | join(", ")')"
  echo "oxide manifest ${url} has no deployment for pinned portal ${portal} (available: ${available:-none}) — check OXIDE_PORTAL" >&2
  exit 1
}
require_factory "$(printf '%s' "${entry}" | jq -c '.accountFactory')" "portal ${portal}"
