#!/usr/bin/env bash
# Emit the UDID of an available iPhone simulator on the newest installed iOS runtime.
#
# One jq pipeline rather than a `grep -m 1`, which raises SIGPIPE under pipefail.

set -euo pipefail

: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"

UDID=$(xcrun simctl list devices available --json | jq -r '
  [
    .devices
    | to_entries
    | map(select(.key | test("iOS-[0-9]+-[0-9]+")))
    | map(. + { ver:
        (.key | capture("iOS-(?<maj>[0-9]+)-(?<min>[0-9]+)")
              | (.maj|tonumber) * 1000 + (.min|tonumber)) })
    | sort_by(.ver) | reverse
    | .[].value[]
    | select(.name | test("^iPhone "))
    | .udid
  ] | first // empty
')

if [ -z "${UDID}" ]; then
  echo "::error::No available iPhone simulator on this runner"
  xcrun simctl list devices available
  exit 1
fi

echo "Selected UDID: ${UDID}"
echo "udid=${UDID}" >> "${GITHUB_OUTPUT}"
