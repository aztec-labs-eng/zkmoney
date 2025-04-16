#Will compile all the contracts, generate the artifacts, and copy them to the contracts folder.

# pnpm run build:contracts

#!/usr/bin/env bash
set -e

#make it usable
#  chmod +x scripts/build_contracts.sh

# Extract version from update-versions script in package.json
VERSION=$(grep -m 1 '"update-versions":' "$(git rev-parse --show-toplevel)/package.json" | grep -o -- "--newVersion [0-9.]*" | awk '{print $2}')
echo "Using version: $VERSION"

# -----------------------------------------------
# Example usage:
#   ./scripts/build_contracts.sh                         # Build all contracts
#   ./scripts/build_contracts.sh -contract_name identity # Build only contract containing "identity"
#   or from pnpm:
#   pnpm build-contracts                                 # Build all contracts
#   pnpm build-contracts -c identity                     # Short form with single parameter
#   pnpm build-contracts -contract identity              # Short parameter name (without _name)
#
# It will:
#   1) Find each directory containing Nargo.toml under aztec-contracts/contracts.
#   2) Compile the contract with aztec-nargo compile
#   3) Remove codegenCache.json if it exists
#   4) Run aztec codegen to generate artifacts in .../src/artifacts
# -----------------------------------------------

# Parse command line arguments - more flexible parsing
TARGET_CONTRACT=""

# Process all arguments
i=1
while [ $i -le $# ]; do
  arg="${!i}"
  
  # Look for any flag that might indicate a contract name
  if [[ "$arg" == "-contract_name" || "$arg" == "-contract" || "$arg" == "-c" ]]; then
    # Get the next argument as the contract name
    i=$((i+1))
    if [ $i -le $# ]; then
      TARGET_CONTRACT="${!i}"
    fi
  elif [[ "$arg" == -* && "$arg" != "--" ]]; then
    # Handle case where flag and value are combined (e.g. -identityRegistry)
    TARGET_CONTRACT="${arg#-}"
  fi
  
  i=$((i+1))
done

if [[ -n "$TARGET_CONTRACT" ]]; then
  echo "Building only contract containing: $TARGET_CONTRACT"
fi

# Parse command line arguments - more flexible parsing
TARGET_CONTRACT=""

# Process all arguments
i=1
while [ $i -le $# ]; do
  arg="${!i}"
  
  # Look for any flag that might indicate a contract name
  if [[ "$arg" == "-contract_name" || "$arg" == "-contract" || "$arg" == "-c" ]]; then
    # Get the next argument as the contract name
    i=$((i+1))
    if [ $i -le $# ]; then
      TARGET_CONTRACT="${!i}"
    fi
  elif [[ "$arg" == -* && "$arg" != "--" ]]; then
    # Handle case where flag and value are combined (e.g. -identityRegistry)
    TARGET_CONTRACT="${arg#-}"
  fi
  
  i=$((i+1))
done

if [[ -n "$TARGET_CONTRACT" ]]; then
  echo "Building only contract containing: $TARGET_CONTRACT"
fi

# Clean up all codegenCache.json files first
echo "Cleaning up all codegenCache.json files..."
find packages/aztec-contracts -name "codegenCache.json" -type f -delete

# Define directories to skip codegen
SKIP_DIRS=("authenticators/interface")  # Replace with your specific paths

# Function to check if CONTRACT_DIR is in SKIP_DIRS
should_skip() {
  local dir="$1"
  for skip_dir in "${SKIP_DIRS[@]}"; do
    if [[ "$dir" == *"$skip_dir"* ]]; then
      return 0  # Skip
    fi
  done
  return 1  # Do not skip
}

# 1) Find each folder that has Nargo.toml
for NARGO_FILE in $(find packages/aztec-contracts/contracts -type f -name "Nargo.toml" -not -path '*/node_modules/*' -not -path '*/libs/*' -not -path '*/.git/*'); do
  CONTRACT_DIR=$(dirname "$NARGO_FILE")
  
  # Skip if we're targeting a specific contract and this isn't it
  if [[ -n "$TARGET_CONTRACT" && ! "$CONTRACT_DIR" == *"$TARGET_CONTRACT"* ]]; then
    continue
  fi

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


  # Compile the Noir contract with VERSION environment variable
  VERSION=$VERSION aztec-nargo compile --silence-warnings

  # 3) Remove codegenCache.json if it exists, MIGHT BE BUGGIN
  if [ -f codegenCache.json ]; then
    rm codegenCache.json
  fi

  # 4) Generate artifacts using aztec codegen
  if should_skip "$CONTRACT_DIR"; then
    echo "Skipping aztec codegen for: $CONTRACT_DIR"
  else
    # Run codegen with error handling - if it fails, log the error but continue
    echo "Running codegen for: $CONTRACT_DIR"
    if ! aztec codegen ./ -o $ARTIFACTS_DIR; then
      echo "WARNING: Codegen failed for $CONTRACT_DIR but continuing with other contracts"
    fi
  fi

  cd - > /dev/null
done  

if [[ -n "$TARGET_CONTRACT" ]]; then
  echo "Finished building contracts containing: $TARGET_CONTRACT"
else
  echo "All contracts built successfully!"
fi
