#!/usr/bin/env bash
# Checks out aztec-rs at the commit Cargo.toml pins into aztec-rs/, and applies patches/*.patch to it.
# Cargo.toml's [patch] table builds aztec-rs from there, so run this before any cargo command. The
# patches hold fixes aztec-rs does not have yet (internal-docs/mobile/native-pxe.md#patches).
set -euo pipefail

cd "$(dirname "$0")"
revs=$(grep -o 'rev = "[0-9a-f]*"' Cargo.toml | cut -d'"' -f2 | sort -u)
if [ "$(echo "$revs" | wc -l)" -ne 1 ]; then
  echo "Cargo.toml pins aztec-rs at more than one commit: $revs" >&2
  exit 1
fi
if [ ! -d aztec-rs/.git ]; then
  git init --quiet aztec-rs
  git -C aztec-rs remote add origin https://github.com/aztec-labs-eng/aztec-rs
fi
if ! git -C aztec-rs cat-file -e "$revs^{commit}" 2>/dev/null; then
  git -C aztec-rs fetch --quiet --depth 1 origin "$revs"
fi
git -C aztec-rs checkout --quiet --force --detach "$revs"
git -C aztec-rs clean --quiet -fd
for patch in patches/*.patch; do
  git -C aztec-rs apply "../$patch"
done
