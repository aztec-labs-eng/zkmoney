#Will compile all the contracts, generate the artifacts, and copy them to the contracts folder.

# pnpm run build:contracts

#!/usr/bin/env bash
set -e

#make it usable
#  chmod +x scripts/build_contracts.sh

# Extract version from update-versions script in package.json
VERSION=$(grep -m 1 '"update-versions":' "$(git rev-parse --show-toplevel)/package.json" | grep -o -- "--newVersion [0-9.]*" | awk '{print $2}')
echo "Using version: $VERSION"

# Define common paths
REPO_ROOT=$(git rev-parse --show-toplevel)
ARTIFACTS_DIR="$REPO_ROOT/packages/aztec-contracts/src/artifacts"
TARGET_OUTPUT_DIR_BASE="$REPO_ROOT/packages/aztec-contracts/src/target"

# Ensure artifact and target output directories exist
mkdir -p "$ARTIFACTS_DIR"
mkdir -p "$TARGET_OUTPUT_DIR_BASE"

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

# Parse command line arguments
TARGET_CONTRACT_FILTER=""
i=1
while [ $i -le $# ]; do
  arg="${!i}"
  if [[ "$arg" == "-contract_name" || "$arg" == "-contract" || "$arg" == "-c" ]]; then
    i=$((i+1)); if [ $i -le $# ]; then TARGET_CONTRACT_FILTER="${!i}"; fi
  elif [[ "$arg" == -* && "$arg" != "--" ]]; then
    TARGET_CONTRACT_FILTER="${arg#-}"
  fi
  i=$((i+1))
done

if [[ -n "$TARGET_CONTRACT_FILTER" ]]; then
  echo "Building only contract containing: $TARGET_CONTRACT_FILTER"
fi

# Clean up all codegenCache.json files first from the broader contracts area
echo "Cleaning up any existing codegenCache.json files..."
find packages/aztec-contracts/contracts -name "codegenCache.json" -type f -delete # More targeted cleanup

SKIP_DIRS=("authenticators/interface")
should_skip() {
  local dir_to_check="$1"
  for skip_dir_pattern in "${SKIP_DIRS[@]}"; do
    if [[ "$dir_to_check" == *"$skip_dir_pattern"* ]]; then return 0; fi
  done
  return 1
}

echo "=== Compiling Contracts, Generating TypeScript Artifacts, and Centralizing JSON Artifacts ==="
for NARGO_FILE_PATH in $(find packages/aztec-contracts/contracts -type f -name "Nargo.toml" -not -path '*/node_modules/*' -not -path '*/libs/*' -not -path '*/.git/*'); do
  CONTRACT_SOURCE_DIR=$(dirname "$NARGO_FILE_PATH")
  CONTRACT_NAME=$(basename "$CONTRACT_SOURCE_DIR")

  # Apply contract filter
  if [[ -n "$TARGET_CONTRACT_FILTER" ]]; then
    DIR_LOWER=$(echo "$CONTRACT_SOURCE_DIR" | tr '[:upper:]' '[:lower:]')
    TARGET_LOWER=$(echo "$TARGET_CONTRACT_FILTER" | tr '[:upper:]' '[:lower:]')
    if [[ ! "$DIR_LOWER" == *"$TARGET_LOWER"* ]]; then
      continue
    fi
  fi

  echo "============================================================"
  echo "Processing contract: $CONTRACT_SOURCE_DIR (as $CONTRACT_NAME)"
  echo "============================================================"

  cd "$CONTRACT_SOURCE_DIR"

  echo "Compiling contract $CONTRACT_NAME..."
  if ! VERSION="$VERSION" aztec-nargo compile --silence-warnings; then
    echo "WARNING: Compilation failed for $CONTRACT_NAME. Skipping further processing for this contract."
    cd "$REPO_ROOT" > /dev/null # Go back to repo root before next iteration
    continue
  fi

  if [ ! -d "target" ]; then
    echo "WARNING: No target directory found after compile for $CONTRACT_SOURCE_DIR. Skipping further processing for this contract."
    cd "$REPO_ROOT" > /dev/null # Go back to repo root
    continue
  fi

  echo "Running codegen for $CONTRACT_NAME..."
  if should_skip "$CONTRACT_SOURCE_DIR"; then
    echo "Skipping aztec codegen for $CONTRACT_NAME (due to SKIP_DIRS configuration)"
  else
    if ! aztec codegen . -o "$ARTIFACTS_DIR"; then # Use '.' for current dir, output to shared artifacts
        echo "WARNING: Codegen failed for $CONTRACT_NAME. Continuing."
    else
        echo "Successfully ran codegen for $CONTRACT_NAME to $ARTIFACTS_DIR"
    fi
  fi

  # Centralize compiled JSON artifacts (contents of local target/)
  # This step is to populate packages/aztec-contracts/src/target/$CONTRACT_NAME/
  # with the JSON build artifacts like contract_name-ContractName.json
  CENTRALIZED_CONTRACT_JSON_DIR="$TARGET_OUTPUT_DIR_BASE/$CONTRACT_NAME"
  echo "Centralizing compiled JSON artifacts to $CENTRALIZED_CONTRACT_JSON_DIR/..."
  mkdir -p "$CENTRALIZED_CONTRACT_JSON_DIR"
  # Copy only the contents of target/ (JSON artifacts), not Nargo.toml,
  # and without creating a nested 'target' folder in the destination.
  cp -R target/* "$CENTRALIZED_CONTRACT_JSON_DIR/"
  echo "Copied compiled JSON artifacts to $CENTRALIZED_CONTRACT_JSON_DIR/"

  echo "Cleaning up local target directory from $CONTRACT_SOURCE_DIR..."
  rm -rf target

  # Clean up local codegenCache.json if it was created (aztec codegen might create this)
  if [ -f "codegenCache.json" ]; then
    echo "Removing local codegenCache.json from $CONTRACT_SOURCE_DIR"
    rm codegenCache.json
  fi

  cd "$REPO_ROOT" > /dev/null # Go back to repo root
done
echo "=== Contract Processing Complete ==="

if [[ -n "$TARGET_CONTRACT_FILTER" ]]; then
  echo "Finished building contracts containing: $TARGET_CONTRACT_FILTER"
else
  echo "All contracts processed."
fi

echo "=== Correcting import paths in generated TypeScript artifacts ==="
# Clean up any previous sed backup files (ending with a quote)
find "$ARTIFACTS_DIR" -type f -name "*.ts\"" -delete

for ts_file in $(find "$ARTIFACTS_DIR" -type f -name "*.ts"); do
  # Replace '../../contracts/CONTRACT_NAME/target/FILENAME.json'
  # with    '../target/CONTRACT_NAME/FILENAME.json'
  # This captures CONTRACT_NAME and uses it in the replacement.
  if [[ "$(uname)" == "Darwin" ]]; then # macOS uses BSD sed
    sed -i '' -e "s|'../../contracts/\([^/]*\)/target/|'../target/\1/|g" "$ts_file"
  else # Assuming GNU sed otherwise
    sed -i "s|'../../contracts/\([^/]*\)/target/|'../target/\1/|g" "$ts_file"
  fi
done
echo "=== TypeScript artifact path correction complete ==="
