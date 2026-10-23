#!/usr/bin/env bash
set -euo pipefail
[ -n "${TARGET_INSTALLATION:-}" ] || exit 0
jq -e --arg sha "${OXIDE_EXPECTED_GIT_SHA:?}" --arg rollup "${DEPLOY_ROLLUP_VERSION:?}" \
  --arg chain "${DEPLOY_L1_CHAIN_ID:?}" --arg registry "${OXIDE_EXPECTED_NAME_REGISTRY:?}" \
  '.gitSha == $sha and (.rollupVersion | tostring) == $rollup and (.chainId | tostring) == $chain
   and (.nameRegistry | ascii_downcase) == ($registry | ascii_downcase)' >/dev/null || {
  echo "Oxide entry disagrees with the installation source pin, rollup, chain, or NameRegistry" >&2
  exit 1
}
