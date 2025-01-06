<<<<<<< HEAD
=======
#Will compile all the contracts, generate the artifacts, and copy them to the contracts folder.

# pnpm run build:contracts
>>>>>>> Ch/updateScript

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
#   4) Run aztec codegen to generate artifacts in .../src/artifacts
#   5) Copy the .json file from target/ into wallet-web/src/backend/contracts/artifacts
#   6) Copy all generated artifacts from src/artifacts to wallet-web/src/backend/contracts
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
  WALLET_WEB_JSON_DIR="$REPO_ROOT/packages/wallet-web/src/backend/contracts/artifacts"
  WALLET_WEB_ARTI_DIR="$REPO_ROOT/packages/wallet-web/src/backend/contracts"
  ARTIFACTS_DIR="$REPO_ROOT/packages/aztec-contracts/src/artifacts"


  # Compile the Noir contract (generates a 'target' folder with .abi)
<<<<<<< HEAD
  VERSION=0.69.0 aztec-nargo compile --silence-warnings
=======
  aztec-nargo compile --silence-warnings
>>>>>>> Ch/updateScript

  # 3) Remove codegenCache.json if it exists
  if [ -f codegenCache.json ]; then
    rm codegenCache.json
  fi

  # 4) Generate artifacts using aztec codegen
<<<<<<< HEAD
  VERSION=0.69.0 aztec codegen ./ -o $ARTIFACTS_DIR
=======
  aztec codegen ./ -o $ARTIFACTS_DIR
>>>>>>> Ch/updateScript

  # 5) Copy the json artifacts files from `target/` to wallet-web.

  mkdir -p $WALLET_WEB_JSON_DIR

  if ls target/*.json 1> /dev/null 2>&1; then
    cp target/*.json $WALLET_WEB_JSON_DIR
    echo "Copied .json files to $WALLET_WEB_JSON_DIR"
  else
    echo "No .json files found in target/ for $CONTRACT_DIR"
  fi

  # Return to the repo root (or wherever you started)
  cd - > /dev/null
done

# Copy all generated artifacts from src/artifacts to wallet-web/src/backend/contracts
echo "============================================================"
echo "Copying all generated artifacts to $WALLET_WEB_ARTI_DIR"
echo "============================================================"
if ls "$ARTIFACTS_DIR"/* 1> /dev/null 2>&1; then
  cp -r "$ARTIFACTS_DIR"/* "$WALLET_WEB_ARTI_DIR/"
  echo "Copied all artifacts from $ARTIFACTS_DIR to $WALLET_WEB_ARTI_DIR"
else
  echo "No artifacts found in $ARTIFACTS_DIR to copy."
fi

<<<<<<< HEAD
echo "All done!"
=======
echo "All done!"
>>>>>>> Ch/updateScript
