#!/usr/bin/env bash
# Fail in seconds if the fixture set is incomplete, rather than burning an hour on a doomed
# simulator build. Asserts the exact category set — a rename would slip past a count check.

set -euo pipefail

DIR=packages/mobile/bb-rn-tester/fixtures
missing=0

for cat in aes blake2s bn254 ecdsa-k1 ecdsa-r1 grumpkin pedersen poseidon2 schnorr secp256k1; do
  f="${DIR}/${cat}.json"
  if ! git ls-files --error-unmatch "$f" >/dev/null 2>&1; then
    echo "::error::Required fixture $f is not committed"
    missing=1
  fi
done

if [ "${missing}" -ne 0 ]; then
  echo "::error::fixture set incomplete — see missing entries above"
  git ls-files "${DIR}/*.json" || true
  exit 1
fi
