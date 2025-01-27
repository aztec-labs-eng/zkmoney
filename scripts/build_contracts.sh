
#Will compile all the contracts, generate the artifacts, and copy them to the contracts folder.

# pnpm run build:contracts

#!/usr/bin/env bash
set -e

#make it usable
#  chmod +x scripts/build_contracts.sh


# -----------------------------------------------
# Example usage:
#   ./scripts/build_contracts.sh
#
# It will:
#   1) Find each directory containing Nargo.toml under aztec-contracts/contracts.
#   2) Compile the contract with aztec-nargo compile
#   3) Remove codegenCache.json if it exists
#   4) Run aztec codegen to generate artifacts in .../src/artifacts
# -----------------------------------------------

# 1) Find each folder that has Nargo.toml
for NARGO_FILE in $(find packages/aztec-contracts/contracts -type f -name "Nargo.toml" -not -path '*/node_modules/*' -not -path '*/libs/*' -not -path '*/.git/*'); do
  CONTRACT_DIR=$(dirname "$NARGO_FILE")

  echo "============================================================"
  echo "Compiling contract in: $CONTRACT_DIR"
  echo "============================================================"

  # 2) Move into the contract directory
  cd "$CONTRACT_DIR"

   # Calculate the depth from packages/aztec-contracts/contracts to this folder
  DEPTH=$(echo "$CONTRACT_DIR" | awk -F'/' '{print NF-5}')


  # Construct the final paths
  REPO_ROOT=$(git rev-parse --show-toplevel)
  ARTIFACTS_DIR="$REPO_ROOT/packages/aztec-contracts/src/artifacts"


  # Compile the Noir contract (generates a 'target' folder with .abi)
  aztec-nargo compile --silence-warnings

  # 3) Remove codegenCache.json if it exists
  if [ -f codegenCache.json ]; then
    rm codegenCache.json
  fi

  # 4) Generate artifacts using aztec codegen
  aztec codegen ./ -o $ARTIFACTS_DIR

  # Return to the repo root (or wherever you started)
  cd - > /dev/null
done


echo "All done!"
