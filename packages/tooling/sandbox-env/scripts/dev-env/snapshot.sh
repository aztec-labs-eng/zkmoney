#!/usr/bin/env bash
# Save and unpack a deployed sandbox chain: anvil's state, the Aztec node's data directory, and the
# files the Oxide and Obsidion deploys write into the checkout. Sourced by sandbox-up.sh, never
# executed. Needs REPO_ROOT, SANDBOX_STATE_DIR and NODE_DATA_DIR.
#
# A snapshot holds no service state. The services start fresh on a restored chain, as they do
# after a deploy, so the launcher registers a new enclave each time.

# Files the deploys write, relative to the repo root.
SNAPSHOT_FILES=(
  packages/backend/account-service/.env.sandbox
  packages/backend/config-service/generated/oxide
  packages/tooling/l2-contracts-deployer/.deploy-state/sandbox
  packages/tooling/sandbox-env/.env
  packages/tooling/sandbox-env/oxide-relayer/.env.sandbox
  packages/tooling/sandbox-env/resolver-service/.env.sandbox
  packages/tooling/sandbox-env/mock-oxide-tee/.env.sandbox
)

l1_rpc() {
  curl -sf -m 30 -X POST http://127.0.0.1:8545 -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"method\":\"$1\",\"params\":${2:-[]},\"id\":1}"
}

# Stops the node, then anvil, and writes the snapshot to $1. The node stops first so its stores are
# flushed and nothing reaches L1 after the dump.
snapshot_save() {
  local dir="$1" pid
  [ -n "$(ls -A "$NODE_DATA_DIR" 2>/dev/null)" ] || {
    echo "snapshot: the node keeps no data in $NODE_DATA_DIR; restart the sandbox from sandbox:down"
    return 1; }
  rm -rf "$dir" && mkdir -p "$dir"
  curl -sf -m 5 -X POST "$AZTEC_NODE_URL" -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}' > "$dir/node-info.json"
  pid=$(listeners_on 8080)
  [ -n "$pid" ] || { echo "snapshot: no aztec node on 8080"; return 1; }
  kill $pid
  for _ in $(seq 1 60); do kill -0 $pid 2>/dev/null || break; sleep 0.5; done
  kill -0 $pid 2>/dev/null && { echo "snapshot: the aztec node did not stop in 30s"; return 1; }
  l1_rpc anvil_dumpState | node -e '
    let s = ""
    process.stdin.on("data", (d) => (s += d)).on("end", () =>
      require("fs").writeFileSync(process.argv[1], Buffer.from(JSON.parse(s).result.slice(2), "hex")))
  ' "$dir/anvil-state.json.gz"
  kill $(listeners_on 8545) $(listeners_on 8546) 2>/dev/null
  # zstd through a pipe: macOS tar reads -I as a file list.
  tar -C "$NODE_DATA_DIR" -cf - . | zstd -q -o "$dir/node.tar.zst"
  (cd "$REPO_ROOT" && tar -cf - "${SNAPSHOT_FILES[@]}") | zstd -q -o "$dir/files.tar.zst"
  # Written last: a snapshot without it is incomplete.
  date -u +%FT%TZ > "$dir/saved-at"
}

# Unpacks the snapshot in $1 and sets ANVIL_LOAD_STATE and NODE_RESUME_ENV for the starts.
snapshot_unpack() {
  local dir="$1"
  for f in saved-at node-info.json anvil-state.json.gz node.tar.zst files.tar.zst; do
    [ -f "$dir/$f" ] || { echo "snapshot: $dir has no $f"; return 1; }
  done
  rm -rf "$NODE_DATA_DIR" && mkdir -p "$NODE_DATA_DIR"
  zstd -dcq "$dir/node.tar.zst" | tar -C "$NODE_DATA_DIR" -xf -
  (cd "$REPO_ROOT" && rm -rf "${SNAPSHOT_FILES[@]}")
  zstd -dcq "$dir/files.tar.zst" | tar -C "$REPO_ROOT" -xf -
  # Service state from an earlier run on this deployment describes a chain the restore rewound.
  rm -rf "$SANDBOX_ENV_DIR/oxide-relayer/runtime/"oxide-relayer.*.sqlite3* \
    "$SANDBOX_ENV_DIR/resolver-service/data"/sandbox-resolver*
  ANVIL_LOAD_STATE="$SANDBOX_STATE_DIR/anvil-state.json"
  gunzip -c "$dir/anvil-state.json.gz" > "$ANVIL_LOAD_STATE"
  # The node reads the other L1 addresses from the registry.
  NODE_RESUME_ENV="$SANDBOX_STATE_DIR/node-resume.env"
  node -e '
    const { result } = require(process.argv[1])
    console.log(`REGISTRY_CONTRACT_ADDRESS=${result.l1ContractAddresses.registryAddress}`)
    console.log(`ROLLUP_VERSION=${result.rollupVersion}`)
  ' "$dir/node-info.json" > "$NODE_RESUME_ENV"
}
