#!/usr/bin/env bash
# Emit the Terraform roots under a directory as a JSON array, plus a has_roots flag and a
# step-summary listing. Roots are discovered rather than listed, so a new sibling directory
# needs no workflow change; DISPATCH_ROOTS overrides with a comma-separated list.
#
# Usage: [DISPATCH_ROOTS=a,b] discover-tf-roots.sh <base-dir>

set -euo pipefail

BASE="${1:?base directory argument required}"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"

to_json() { jq -R -s -c 'split("\n")|map(select(length>0))'; }

if [ -n "${DISPATCH_ROOTS:-}" ]; then
  json="$(tr ',' '\n' <<< "${DISPATCH_ROOTS}" | sed 's/^ *//;s/ *$//' | to_json)"
else
  json="$(find "${BASE}" -mindepth 1 -maxdepth 2 -name '*.tf' -printf '%h\n' | sort -u | to_json)"
fi

echo "roots=${json}" >> "${GITHUB_OUTPUT}"

if [ "$(jq 'length' <<< "${json}")" -eq 0 ]; then
  echo "has_roots=false" >> "${GITHUB_OUTPUT}"
  echo "_No ${BASE} roots found._" >> "${GITHUB_STEP_SUMMARY}"
else
  echo "has_roots=true" >> "${GITHUB_OUTPUT}"
  # The `$` is sed's end-of-line anchor, not a shell variable.
  # shellcheck disable=SC2016
  { echo "### Terraform roots"; jq -r '.[]' <<< "${json}" | sed 's/^/- `/;s/$/`/'; } >> "${GITHUB_STEP_SUMMARY}"
fi
