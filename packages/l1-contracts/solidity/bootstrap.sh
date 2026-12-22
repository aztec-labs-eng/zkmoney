#!/usr/bin/env bash
# zk.money's L1 contracts: dependency, build, verifier, format, check and test commands.
set -euo pipefail
cd "$(dirname "$0")"
OXIDE_L1=../../../vendor/oxide/l1-contracts

# Oxide's core, which these contracts build on, reads nitro-validator and solidity-lib from vendor/oxide's .deps, at
# the commits that Oxide's own fetch script pins.
deps() {
  if [ ! -f "$OXIDE_L1/.deps/nitro-validator/src/NitroValidator.sol" ] ||
     [ ! -f "$OXIDE_L1/.deps/solidity-lib/contracts/libs/crypto/ECDSA384.sol" ]; then
    bash "$OXIDE_L1/fetch_solidity_deps.sh"
  fi
}

# Everything but the test suites and scripts, which `test` compiles.
build() {
  deps
  forge build --sizes --skip test --skip script
}

# The build-local resolver verifier, from the resolver circuit's vk. The deployed verifier is the committed
# src/pinned/PinnedResolverVerifier.sol.
generate() {
  local vk="${1:-../../contracts/src/artifacts/target/resolver_circuit/vk}"
  [ -f "$vk" ] || { echo "Missing resolver vk $vk; build the resolver circuit first" >&2; return 1; }
  aztec-bb write_solidity_verifier -k "$vk" -o src/generated/ResolverVerifier.sol -t evm
}

format() {
  if [ "${1:-}" = --check ]; then
    forge fmt --check
  else
    forge fmt
  fi
}

# What CI checks besides the tests: the formatting, the subsidy check, and that ZkMoneyConstants still matches the
# Oxide constants it copies.
check() {
  deps
  forge fmt --check
  subsidy-check/check.sh
  node ../scripts/check-constants.mjs
}

test_cmd() {
  deps
  forge test "$@"
}

clean() {
  rm -rf out cache src/generated/ResolverVerifier.sol
}

cmd="${1:-build}"
shift || true
case "$cmd" in
  deps)     deps ;;
  build)    build ;;
  generate) generate "$@" ;;
  format)   format "$@" ;;
  check)    check ;;
  test)     test_cmd "$@" ;;
  clean)    clean ;;
  *)
    echo "Usage: $0 [deps|build|generate [vk]|format [--check]|check|test|clean]" >&2
    exit 1
    ;;
esac
