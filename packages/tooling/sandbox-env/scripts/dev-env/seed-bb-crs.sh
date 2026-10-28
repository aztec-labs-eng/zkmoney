#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CRS_PATH="${CRS_PATH:-$HOME/.bb-crs}"
BB_CRS_HOST="${BB_CRS_HOST:-https://crs.aztec-cdn.foundation}"
BB_CRS_MANIFEST="${BB_CRS_MANIFEST:-$HERE/bb-crs.manifest}"

mkdir -p "$CRS_PATH"

if command -v sha256sum >/dev/null 2>&1; then
  digest() { sha256sum | cut -c1-64; }
else
  digest() { shasum -a 256 | cut -c1-64; }
fi
file_size() { wc -c < "$1" | tr -d ' '; }
matches() { [ -f "$1" ] && [ "$(file_size "$1")" = "$2" ] && [ "$(digest < "$1")" = "$3" ]; }

while read -r name remote bytes sha; do
  [ -n "$name" ] || continue
  target="$CRS_PATH/$name"
  if matches "$target" "$bytes" "$sha"; then
    echo "bb-crs: $name ok"
    continue
  fi
  tmp="$target.tmp.$$"
  trap 'rm -f "$tmp"' EXIT
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 -r "0-$((bytes - 1))" \
    -o "$tmp" "$BB_CRS_HOST/$remote"
  if ! matches "$tmp" "$bytes" "$sha"; then
    echo "bb-crs: $name from $BB_CRS_HOST/$remote does not match its pin ($(file_size "$tmp") bytes, sha256 $(digest < "$tmp"))" >&2
    rm -f "$tmp"
    exit 1
  fi
  mv -f "$tmp" "$target"
  echo "bb-crs: $name seeded"
done < "$BB_CRS_MANIFEST"
