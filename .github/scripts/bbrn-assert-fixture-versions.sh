#!/usr/bin/env bash
# Catch "bumped scripts/package.json but forgot to regenerate fixtures". Pure string
# compare, so it costs nothing — not a substitute for an authoritative regenerator loop.

set -euo pipefail

PKG=packages/mobile/bb-rn-tester/scripts/package.json
EXPECTED=$(jq -r '.dependencies["@aztec/bb.js"]' "${PKG}")

if [ -z "${EXPECTED}" ] || [ "${EXPECTED}" = "null" ]; then
  echo "::error::Could not read @aztec/bb.js version from ${PKG}"
  exit 1
fi

bad=0
for f in packages/mobile/bb-rn-tester/fixtures/*.json; do
  ACTUAL=$(jq -r '.version' "$f")
  if [ "${ACTUAL}" != "${EXPECTED}" ]; then
    echo "::error::$f records version=${ACTUAL} but ${PKG} pins @aztec/bb.js=${EXPECTED} — regenerate via 'cd packages/mobile/bb-rn-tester && pnpm generate-fixtures'"
    bad=1
  fi
done

[ "${bad}" -eq 0 ]
