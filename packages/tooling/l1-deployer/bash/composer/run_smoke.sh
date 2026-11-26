#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[[ $# == 7 ]] || { echo "usage: run_smoke.sh BUCKET ENVIRONMENT ACCOUNTS_REF NAME_CORE_REF FORWARDING_TABLE_REF OPERATOR_REF OUT_DIR" >&2; exit 1; }

# The smoke reads the compiled contracts of @obsidion/l1-contracts (packages/l1-contracts/solidity/out).
[[ -d ../../l1-contracts/solidity/out ]] || { echo 'Build @obsidion/l1-contracts first' >&2; exit 1; }
source bash/shared/load_deploy_env.sh ETH_RPC_URL=L1_RPC_URL AZTEC_NODE_API_KEY \
  OWNER_KEYSTORE_JSON=NAME_OWNER_KEYSTORE_JSON OWNER_KEYSTORE_PASSWORD=NAME_OWNER_KEYSTORE_PASSWORD \
  DOMAIN_OWNER_KEYSTORE_JSON DOMAIN_OWNER_KEYSTORE_PASSWORD
OWNER_PRIVATE_KEY=$(bash bash/shared/decrypt_keystore.sh)
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  echo "::add-mask::$OWNER_PRIVATE_KEY"
fi
export OWNER_PRIVATE_KEY
DOMAIN_OWNER_PRIVATE_KEY=$(OWNER_KEYSTORE_JSON=$DOMAIN_OWNER_KEYSTORE_JSON \
  OWNER_KEYSTORE_PASSWORD=$DOMAIN_OWNER_KEYSTORE_PASSWORD bash bash/shared/decrypt_keystore.sh)
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  echo "::add-mask::$DOMAIN_OWNER_PRIVATE_KEY"
fi
export DOMAIN_OWNER_PRIVATE_KEY
node dist/cli.js names_smoke "$@"
