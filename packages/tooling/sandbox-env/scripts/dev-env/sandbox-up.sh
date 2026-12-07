#!/usr/bin/env bash
# Bring up the full local sandbox stack (headless) for the web wallet or a
# non-interactive CI run. Idempotent: every step checks before acting, so
# re-runs are cheap and a partially-up stack is completed rather than restarted. A run started while
# another is going waits for it.
#
#   1. Anvil on 8545 with the P256 precompile (Odyssey flag on foundry ≤1.3,
#      `--hardfork osaka` on newer anvils — EIP-7951 puts P256VERIFY at 0x100).
#      SANDBOX_L1_FORK_URL makes it a fork of Ethereum mainnet, at SANDBOX_L1_FORK_BLOCK when set
#      (.claude/skills/run/holdings.md, "Mainnet fork").
#   2. Aztec local network on 8080, pointed at that anvil (never the embedded
#      one).
#   3. Vendored @oxide/* build + the generated @oxide/noir-contracts.js package
#      (extract oxide's pinned test contracts, codegen via the repo's @aztec-labs/builder,
#      tsc) — deploySandboxOxide.ts imports its dest/ output by path.
#   4. Obsidion sandbox contracts (sandbox-env deploy:contracts with locally compiled artifacts;
#      ADMIN_SECRET_KEY auto-generated Fr-valid into packages/tooling/sandbox-env/.env) and
#      sponsorFPC fee-juice funding (a fresh sponsorFPC starts at zero balance).
#   5. The backend service launcher (start-servers-sandbox.sh) — deploys the
#      oxide sandbox stack on first run, then config-service (profile +
#      manifest on 8083)/account/resolver/relayer. Pass --with-enclave for
#      withdrawals.
#   5b. (default) The L2 block ticker, so out-of-band L1→L2 messages ripen.
#       Skip it with --no-ticker: tests that don't sweep/finalize (onboarding,
#       paylink — funding self-drives its own blocks) don't need it, and its
#       ~72s/block warps race the chain clock ~9× wall speed, which drifts past
#       UTC midnight mid-run and trips the FPC's day-freshness check.
#   5c. A fresh sandbox config profile (the document expires 24h after
#       generation; the server re-reads per request).
#   5d. (SANDBOX_CARD=1) The card services of vendor/zkmoney-card on this network and its oxide token:
#       a build with a stamp, then the start file of that repository (ports 5110-5115).
#       SANDBOX_CARD_DIR names another checkout of that repository.
#   6. (--wallet) The web wallet dev server on 5173, unless something already answers there. Behind
#      a tunnel or proxy, SANDBOX_PUBLIC_ORIGIN in its .env.local names the public URL
#      (.claude/skills/run/public-url.md).
#
# Every long-lived service starts in a session of its own (DETACH in lib.sh), so the stack outlives
# the terminal or session that ran this script.
#
# SANDBOX_UP_SERIAL=1 restores the pre-overlap ordering: the aztec node, the relayer and the
# enclave are each waited on where they start. Bring-up varies by more than a minute run to run, which is wider than any single
# overlap, so this is how to A/B them on one machine instead of across runs.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../../../.." && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"

VENDOR_YP="$REPO_ROOT/vendor/oxide/yarn-project"
# The node, aztec-nargo and @aztec-labs/builder all have to be the repo's pinned SDK version: bindings
# codegen'd by one @aztec-labs/builder against another's artifacts don't typecheck. Read the pin rather
# than hardcoding it so a `pnpm bump` can't leave this behind. CI exports AZTEC_VERSION already.
AZTEC_VERSION="${AZTEC_VERSION:-$(node -p "require('$SANDBOX_ENV_DIR/package.json').dependencies['@aztec-labs/aztec.js'].replace(/^v/, '')")}"
AZTEC_BIN_DIR="$HOME/.aztec/versions/$AZTEC_VERSION/bin"
# anvil and cast where foundryup installs them, as bootstrap-worktree.sh does, so a shell that never
# sourced its profile finds them too.
if [ -d "$HOME/.foundry/bin" ]; then PATH="$HOME/.foundry/bin:$PATH"; fi
LOG_DIR="${SANDBOX_LOG_DIR:-/tmp/webwallet-sandbox-logs}"
mkdir -p "$LOG_DIR"
hold_sandbox_up_lock "$LOG_DIR"

# The config leaf, built before anything starts. Both the profile generator and the config server
# import its compiled output, and its build wipes @obsidion/core's dist — harmless here, but not
# once services are running off that dist. Unconditional by default: a stale dist would have the
# generator and the app exercising code the checkout no longer contains.
# SANDBOX_UP_SKIP_CONFIG_CLIENT_BUILD=1 opts out, for a caller that just built the leaf itself and
# knows the dist is current — CI's web-wallet-e2e job, which builds the chain two steps earlier.
if [ "${SANDBOX_UP_SKIP_CONFIG_CLIENT_BUILD:-0}" = "1" ]; then
  say "skipping @obsidion/config-client build (SANDBOX_UP_SKIP_CONFIG_CLIENT_BUILD=1)"
else
  say "building @obsidion/config-client"
  (cd "$REPO_ROOT" && pnpm build:config-client) > "$LOG_DIR/config-build.log" 2>&1 || {
    echo "@obsidion/config-client build failed (see $LOG_DIR/config-build.log)"; exit 1; }
fi

say "seeding the bb.js CRS cache"
"$HERE/seed-bb-crs.sh" > "$LOG_DIR/bb-crs-seed.log" 2>&1 || {
  echo "bb.js CRS seed failed (see $LOG_DIR/bb-crs-seed.log)"; exit 1; }

# --no-ticker is consumed here; everything else is forwarded to the launcher.
# Seed --with-enclave (web paylinks need the TEE co-signer) so the array is never
# empty — "${arr[@]}" on an empty array trips `set -u` on macOS bash 3.2.
TICKER=1
FORCE_DEPLOY=0
WALLET=0
SERVER_ARGS=(--with-enclave)
for arg in "$@"; do
  case "$arg" in
    --no-ticker) TICKER=0 ;;
    --wallet) WALLET=1 ;;
    # sandbox-up owns the deployment phase; consume this flag here so the
    # backend launcher does not deploy the same deterministic accounts again.
    --force-deploy) FORCE_DEPLOY=1 ;;
    *) SERVER_ARGS+=("$arg") ;;
  esac
done

# ── 0. CI only: free runner disk ────────────────────────────────────────────
# The e2e stack (vendored-oxide build, sandbox chain data, per-spec PXE LMDB stores, Playwright
# browsers, the prod app build) exhausts the stock GitHub image mid-run — LMDB commits fail with
# `mdb_txn_commit: 5`/ENOSPC. Drop the preinstalled toolchains this stack never touches (~25GB).
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  say "CI: freeing runner disk (in the background)"
  # Deleting 25GB is disk work, not CPU, so it is the one phase here that genuinely overlaps the
  # builds rather than queueing behind them. The space is not wanted until the e2e run fills it
  # minutes later, and nothing below reads these paths.
  sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc \
    /usr/local/.ghcup /opt/hostedtoolcache/CodeQL /usr/local/share/powershell 2>/dev/null &
  DISK_FREE_PID=$!
  # The prune stays in front: it drops every unused image, and docker compose pulls postgres and
  # redis below. Racing those two would reclaim the images the stack is about to start.
  sudo docker image prune --all --force >/dev/null 2>&1 || true
  if [ "${SANDBOX_UP_SERIAL:-0}" = "1" ]; then
    wait "$DISK_FREE_PID" 2>/dev/null || true
    df -h / || true
    DISK_FREE_PID=""
  fi
fi

# ── 1. Anvil (P256 precompile at 0x100) ─────────────────────────────────────
P256_PROBE_INPUT=0x0b92600a3fc4f95111f4db01f5fff1d12fe27e40eb0d5ed003eca1746f890f9b881b0bf21e93b9d34dad9aa4258ebec86511cd417a77436689005006fef395db57e868579b1a3910ed9c8749f92948479afb2ff15c4904be4528ac00f3262a02946ae9bb523d43b8fbbe919389395edcacc95308085c450db20e3c0149a6b415a13929f9cf60c8b9f706c77cbca623dd430029547228f6315345f706c1b35709

anvil_up() { curl -sf -m 2 -X POST http://127.0.0.1:8545 -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' >/dev/null 2>&1; }

fork_anvil_args || exit 1
# The block the anvil on 8545 forked at; empty when it is not a fork.
anvil_fork_block() {
  cast rpc anvil_nodeInfo --rpc-url http://127.0.0.1:8545 2>/dev/null |
    grep -o '"forkBlockNumber":[0-9]*' | cut -d: -f2 || true
}

if anvil_up; then
  say "anvil already on 8545"
  running_fork_block=$(anvil_fork_block)
  if [ -n "${SANDBOX_L1_FORK_URL:-}" ] && [ -z "$running_fork_block" ]; then
    echo "SANDBOX_L1_FORK_URL is set, but the anvil on 8545 is not a fork. Start from:"
    echo ""
    echo "  pnpm sandbox:down --wipe"
    exit 1
  fi
  if [ -n "${SANDBOX_L1_FORK_BLOCK:-}" ] && [ "$running_fork_block" != "$((10#$SANDBOX_L1_FORK_BLOCK))" ]; then
    echo "SANDBOX_L1_FORK_BLOCK is $SANDBOX_L1_FORK_BLOCK, but the anvil on 8545 forked block $running_fork_block. Start from:"
    echo ""
    echo "  pnpm sandbox:down --wipe"
    exit 1
  fi
else
  ANVIL_BOOT_SECS=15
  if [ -n "${SANDBOX_L1_FORK_URL:-}" ]; then
    # The chain id stays 31337, so anvil cannot say later which chain it forked.
    fork_chain=$(cast chain-id --rpc-url "$SANDBOX_L1_FORK_URL" 2>/dev/null || true)
    if [ "$fork_chain" != "1" ]; then
      echo "SANDBOX_L1_FORK_URL must be an Ethereum mainnet RPC (chain id 1, got '${fork_chain:-no answer}')."
      exit 1
    fi
    say "forking $(rpc_origin "$SANDBOX_L1_FORK_URL") at block ${SANDBOX_L1_FORK_BLOCK:-latest}"
    # A fork fetches its block before it answers.
    ANVIL_BOOT_SECS=60
  fi
  say "starting anvil"
  # Foundry ≤1.3 ships --odyssey; later anvils reach the same P256 precompile via osaka.
  if anvil --help 2>/dev/null | grep -q -- --odyssey; then
    ANVIL_FLAGS="--odyssey"
  else
    ANVIL_FLAGS="--hardfork osaka"
  fi
  if [ "${SANDBOX_ANVIL_DETERMINISTIC_FEES:-0}" = "1" ]; then
    # Shared E2E runs several transaction-heavy suites concurrently. A large block limit keeps
    # those blocks below the EIP-1559 target; the one-wei floor prevents live swap quotes from
    # becoming hundreds of sandbox tokens as the base fee compounds across the run.
    say "using deterministic Anvil fees for shared E2E"
    "${DETACH[@]}" anvil $ANVIL_FLAGS ${FORK_ANVIL_ARGS[@]+"${FORK_ANVIL_ARGS[@]}"} --base-fee 1 --gas-price 1 --gas-limit 1000000000 \
      --host 0.0.0.0 --port 8545 --chain-id 31337 > "$LOG_DIR/anvil.log" 2>&1 &
  else
    "${DETACH[@]}" anvil $ANVIL_FLAGS ${FORK_ANVIL_ARGS[@]+"${FORK_ANVIL_ARGS[@]}"} --host 0.0.0.0 --port 8545 --chain-id 31337 > "$LOG_DIR/anvil.log" 2>&1 &
  fi
  # An anvil that exits, as a fork does on a block its endpoint cannot serve, ends the wait.
  wait_until_pid "$!" "$ANVIL_BOOT_SECS" anvil_up || { echo "anvil did not come up (see $LOG_DIR/anvil.log)"; exit 1; }
fi

# Every run prepares a fork: an anvil that outlived a failed bring-up has not been.
if [ -n "$(anvil_fork_block)" ]; then
  # On mainnet each dev account delegates (EIP-7702) to a sweeper that forwards what it receives.
  for i in $(seq 0 9); do
    dev=$(cast wallet address --mnemonic 'test test test test test test test test test test test junk' --mnemonic-index "$i")
    cast rpc anvil_setCode "$dev" 0x --rpc-url http://127.0.0.1:8545 > /dev/null
  done
  # With Uniswap's StateView on the L1 the Aztec sequencer moves the L2 fee toward mainnet's pool
  # price by 1% a block, and a transaction priced a block earlier is refused.
  cast rpc anvil_setCode 0x7ffe42c4a5deea5b0fec41c94c136cf115597227 0x --rpc-url http://127.0.0.1:8545 > /dev/null
  say "cleared the dev accounts' mainnet delegations and Uniswap's StateView"
  # The Aztec node refuses an L1 whose newest block is old, so the fork resumes at wall-clock time.
  if [ "$(cast block latest -f timestamp --rpc-url http://127.0.0.1:8545)" -lt "$(date +%s)" ]; then
    cast rpc evm_setNextBlockTimestamp "$(date +%s)" --rpc-url http://127.0.0.1:8545 > /dev/null
    cast rpc evm_mine --rpc-url http://127.0.0.1:8545 > /dev/null
  fi
fi

probe=$(cast call 0x0000000000000000000000000000000000000100 "$P256_PROBE_INPUT" --rpc-url http://127.0.0.1:8545 2>/dev/null || true)
if [ "$probe" != "0x0000000000000000000000000000000000000000000000000000000000000001" ]; then
  echo "P256 precompile absent at 0x100 (got '$probe')."
  echo "The running anvil lacks Odyssey/Osaka P256 — onboarding will revert AA23."
  echo "Stop it and re-run this script (or start anvil with --odyssey / --hardfork osaka)."
  exit 1
fi
say "P256 precompile OK"

# ── 1b. Datastores + sanctions fixture ──────────────────────────────────────
# The containers need no chain, so they start under the deploys; the launcher's own
# `docker compose up` then finds them running.
( (cd "$BACKEND_DIR/account-service" && docker compose up -d) &&
  (cd "$SANDBOX_ENV_DIR/resolver-service" && docker compose up -d) ) > "$LOG_DIR/datastores.log" 2>&1 &
DATASTORES_PID=$!

# The relayer and resolver exit when their OFAC SDN.XML download (29MB) is slow.
SDN_FIXTURE_PORT=5097
if ! port_in_use "$SDN_FIXTURE_PORT"; then
  SDN_FIXTURE_PORT="$SDN_FIXTURE_PORT" "${DETACH[@]}" node "$HERE/sdn-fixture-server.mjs" > "$LOG_DIR/sdn-fixture.log" 2>&1 &
fi
export OXIDE_RELAYER_SDN_URL="${OXIDE_RELAYER_SDN_URL:-http://127.0.0.1:$SDN_FIXTURE_PORT/SDN.XML}"
export OXIDE_RESOLVER_SDN_URL="${OXIDE_RESOLVER_SDN_URL:-http://127.0.0.1:$SDN_FIXTURE_PORT/SDN.XML}"

# ── 1c. Analytics ingest (zkmoney-api on 5090 + its dockerized postgres) ─────
# 5090, not SERVICE_PORTS.zkmoneyApi (5070): resolver-service owns 5070 in this
# stack. Wallet side: VITE_ZKMONEY_API_URL=http://localhost:5090/v1/usage — direct posts must carry
# x-metrics-key (the all-zeros dev key below); the vite /svc/usage proxy stamps it for you.
# Query events: psql postgresql://postgres:postgres@localhost:5434/zkmoney_api -c 'table events'
ZKM_DIR="$BACKEND_DIR/zkmoney-api"
ZKM_DB_URL="postgresql://postgres:postgres@localhost:5434/zkmoney_api"
# Its postgres needs nothing, so it starts under the deploys. Migrate and serve import
# @obsidion/service-runtime's dist, which the obsidion deploy (4) builds, so they start after it,
# beside the service launcher, and are collected at 5a.
start_zkmoney() {
  # Retry: a fresh postgres container reports healthy during initdb's temp server, then
  # restarts — the first connection can land in that gap (ECONNRESET).
  for i in 1 2 3 4 5; do
    (cd "$ZKM_DIR" && DATABASE_URL="$ZKM_DB_URL" pnpm db:migrate) >> "$LOG_DIR/zkmoney-db.log" 2>&1 && break
    [ "$i" = 5 ] && { echo "zkmoney-api migrate failed:"; tail -40 "$LOG_DIR/zkmoney-db.log"; exit 1; }
    sleep 2
  done
  # ANALYTICS_PEPPER is required at boot (paylink funnel join key) and must be 32+ chars; a fixed
  # sandbox value keeps pids stable across restarts. Never use this off a local machine.
  # METRICS_KEY is likewise required at boot; the all-zeros dev value matches zkmoney-api's
  # .env.example and the vite /svc/usage proxy default.
  (cd "$ZKM_DIR" && PORT=5090 DATABASE_URL="$ZKM_DB_URL" \
    ANALYTICS_PEPPER="sandbox-pepper-0000000000000000000000000000000000" \
    METRICS_KEY="0000000000000000000000000000000000000000000000000000000000000000" \
    "${DETACH[@]}" pnpm start > "$LOG_DIR/zkmoney-api.log" 2>&1 &)
  wait_http http://localhost:5090/health 15 1 || { echo "zkmoney-api did not come up:"; tail -40 "$LOG_DIR/zkmoney-api.log"; exit 1; }
}
ZKM_PID=""
ZKM_DB_PID=""
if ! port_in_use 5090; then
  (cd "$ZKM_DIR" && docker compose up -d --wait) > "$LOG_DIR/zkmoney-db.log" 2>&1 &
  ZKM_DB_PID=$!
fi

# ── 2. Aztec local network ──────────────────────────────────────────────────
# The rollup the stack deploys on. Another URL names a node that already runs, such as destinationRollup.sh's :8081.
export AZTEC_NODE_URL="${AZTEC_NODE_URL:-http://localhost:8080}"
aztec_up() { curl -sf -m 3 -X POST "$AZTEC_NODE_URL" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}' 2>/dev/null | grep -q l1ContractAddresses; }

if aztec_up; then
  say "aztec node already on $AZTEC_NODE_URL"
elif [ "$AZTEC_NODE_URL" != "http://localhost:8080" ]; then
  echo "No aztec node on $AZTEC_NODE_URL. Start it first, e.g. packages/tooling/sandbox-env/scripts/destinationRollup.sh."
  exit 1
else
  say "starting aztec local network (30-60s)"
  source "$REPO_ROOT/packages/tooling/sandbox-env/scripts/dev-env/sandbox-publisher.sh"
  # `aztec start --local-network` always spawns its own bare anvil (aztec.sh), and --l1-rpc-urls
  # only redirects the node, not that spawn. Left on 8545 it races ours: on linux it just fails to
  # bind, but on macOS a 127.0.0.1 bind wins over our 0.0.0.0 one and every L1 call silently lands
  # on a chain with no P256 precompile. ANVIL_PORT parks it out of the way. A tx waits
  # P2P_MIN_TX_POOL_AGE_MS (2s) before automine builds it, which a node with no peers does not need.
  P2P_MIN_TX_POOL_AGE_MS=0 ANVIL_PORT=8546 PATH="$AZTEC_BIN_DIR:$PATH" "${DETACH[@]}" aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545 > "$LOG_DIR/aztec.log" 2>&1 &
  # Readiness is waited on below, after the oxide build. Nothing between here and there touches
  # the node: the manifest guard probes L1, and building @oxide/* and generating
  # noir-contracts.js are compile steps. So its startup runs underneath that work.
  #
  # SANDBOX_UP_SERIAL=1 waits here instead. The overlaps in this script are unproven: bring-up
  # varies by more than a minute run to run, which is wider than any of them, so the flag exists
  # to A/B them on one machine rather than across runs.
  if [ "${SANDBOX_UP_SERIAL:-0}" = "1" ]; then
    for _ in $(seq 1 45); do aztec_up && break; sleep 2; done
    aztec_up || { echo "aztec node did not come up (see $LOG_DIR/aztec.log)"; exit 1; }
  else
    AZTEC_STARTING=1
  fi
fi

# ── 2b. Stale oxide manifest guard ──────────────────────────────────────────
# After an anvil/aztec restart the chain is empty but sandbox.json (gitignored,
# per-sandbox output) survives, and the service launcher skips the oxide deploy
# whenever the file exists — every service would then point at dead contracts.
# Probe the manifest's Registry for code; no code → wipe so the launcher redeploys.
MANIFEST="$BACKEND_DIR/config-service/generated/oxide/sandbox.json"
if [ -f "$MANIFEST" ]; then
  registry_addr=$(node -e "const d = require('$MANIFEST').deployments?.flatMap((d) => (d.bridges ?? [d]).map((b) => ({ ...d, ...b }))).at(-1); console.log(d?.nameRegistry ?? '')")
  code=$(cast code "$registry_addr" --rpc-url http://127.0.0.1:8545 2>/dev/null || echo "")
  if [ -z "$code" ] || [ "$code" = "0x" ]; then
    say "sandbox.json points at a dead chain (no code at Registry $registry_addr) — removing for redeploy"
    rm "$MANIFEST"
    # The holdings CLI's accounts are of the chain that made them.
    rm -rf "$SANDBOX_ENV_DIR/.holdings"
  fi
fi

# A deployment without a plain withdrawal executor predates oxide's withdraw-and-execute protocol,
# which this tree speaks; nothing here can drive it, so it has to be wiped rather than reused.
if [ -f "$MANIFEST" ]; then
  executor=$(node -e "const d = require('$MANIFEST').deployments?.flatMap((d) => (d.bridges ?? [d]).map((b) => ({ ...d, ...b }))).at(-1); console.log(d?.plainWithdrawalExecutor ?? '')")
  if [ -z "$executor" ]; then
    echo "sandbox.json names a deployment without a plainWithdrawalExecutor (pre withdraw-and-execute)."
    echo "Wipe and redeploy:"
    echo ""
    echo "  pnpm sandbox:down --wipe"
    echo "  pnpm sandbox:up"
    exit 1
  fi
  # The wallet's direct withdrawals pay the fee token's stablecoin withdrawal executor.
  subsidy=$(node -e "const d = require('$MANIFEST').deployments?.flatMap((d) => (d.bridges ?? [d]).map((b) => ({ ...d, ...b }))).at(-1); console.log(d?.stablecoinWithdrawalSubsidy ?? '')")
  if [ -z "$subsidy" ]; then
    echo "sandbox.json names a deployment without a stablecoin withdrawal executor and subsidy."
    echo "Wipe and redeploy:"
    echo ""
    echo "  pnpm sandbox:down --wipe"
    echo "  pnpm sandbox:up"
    exit 1
  fi
fi

# A surviving manifest points at a live deployment. The oxide deploy is not safe to replay over it:
# deterministic L2 accounts collide with their existing initialization nullifiers after the new L1
# contracts have already been deployed, leaving the sandbox in a partially updated state.
if [ "$FORCE_DEPLOY" = "1" ] && [ -f "$MANIFEST" ]; then
  echo "Cannot --force-deploy over a live sandbox: deterministic L2 accounts would collide (Existing nullifier)."
  echo "For a cold redeploy, run:"
  echo ""
  echo "  pnpm sandbox:down --wipe"
  echo "  pnpm sandbox:up"
  exit 1
fi

# ── 3. Vendored oxide packages + generated noir-contracts.js ────────────────
say "building vendored @oxide/* (idempotent)"
# The deploy scripts read their version pins from @obsidion/core's BUILT output; a stale dist
# silently deploys under the previous keys.
mkdir -p "$LOG_DIR"
(cd "$REPO_ROOT/packages/core" && pnpm build) > "$LOG_DIR/core-build.log" 2>&1 || {
  echo "@obsidion/core build failed (see $LOG_DIR/core-build.log)"; exit 1; }
(cd "$REPO_ROOT" && node packages/oxide-build/scripts/build-oxide-tee.mjs) > "$LOG_DIR/oxide-vendor.log" 2>&1

# The token and Broadcaster reuse `pnpm build-contracts`' artifacts, which @obsidion/contracts and the relayer and
# resolver runtime builds read too, so every deploy and binding uses one class.
BUILT_ARTIFACTS=(
  "$REPO_ROOT/packages/contracts/src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json"
  "$REPO_ROOT/packages/contracts/src/artifacts/target/broadcaster_contract/broadcaster_contract-Broadcaster.json"
)
for artifact in "${BUILT_ARTIFACTS[@]}"; do
  [ -f "$artifact" ] || { echo "missing $artifact; run \`pnpm build-contracts\`"; exit 1; }
done
# Stamped by vendor SHA and those artifacts: deploySandboxOxide deploys the Broadcaster THROUGH this package, so a
# dest left over from an older pin or build silently deploys the old contract class even after a full sandbox wipe.
NC_STAMP="$VENDOR_YP/noir-contracts.js/dest/.vendor-sha"
NC_KEY="$(git -C "$REPO_ROOT/vendor/oxide" rev-parse HEAD) $(cat "${BUILT_ARTIFACTS[@]}" | cksum)"
if [ ! -f "$VENDOR_YP/noir-contracts.js/dest/Broadcaster.js" ] || [ "$(cat "$NC_STAMP" 2>/dev/null)" != "$NC_KEY" ]; then
  say "materializing @oxide/noir-contracts.js (pinned artifacts + codegen + tsc)"
  NOIR_PROJECTS="$REPO_ROOT/vendor/oxide/noir-projects"
  for artifact in "${BUILT_ARTIFACTS[@]}"; do
    pkg=$(basename "$(dirname "$artifact")")
    mkdir -p "$NOIR_PROJECTS/$pkg/target" && cp "$artifact" "$NOIR_PROJECTS/$pkg/target/"
  done
  node "$REPO_ROOT/packages/oxide-build/scripts/oxide-pins.mjs" passkey_test_account_contract
  # generate-types.sh expects @aztec-labs/builder under yarn-project/node_modules; link the repo's pin.
  # It's nobody's direct dependency (pnpm pulls it in under @aztec-labs/pxe), so there's no hoisted copy
  # to resolve — reach into the store.
  mkdir -p "$VENDOR_YP/node_modules/@aztec-labs"
  # Match the version exactly, testing candidates rather than globbing: a bare `*` also matches
  # prerelease siblings of the same release (`5.2.0-nightly.<date>` sorts BEFORE
  # `5.2.0_<peerhash>`, since `-` < `_`), so a store holding both a nightly and its release would
  # silently link the nightly builder. Both pnpm layouts are candidates — bare, and peer-suffixed.
  builder_dir=""
  for candidate in \
    "$REPO_ROOT"/node_modules/.pnpm/@aztec-labs+builder@"$AZTEC_VERSION"/node_modules/@aztec-labs/builder \
    "$REPO_ROOT"/node_modules/.pnpm/@aztec-labs+builder@"$AZTEC_VERSION"_*/node_modules/@aztec-labs/builder; do
    [ -d "$candidate" ] && { builder_dir="$candidate"; break; }
  done
  [ -n "$builder_dir" ] || { echo "@aztec-labs/builder@$AZTEC_VERSION not in the pnpm store — run \`pnpm install\`"; exit 1; }
  # `ln -sfn TARGET DIR` when DIR already exists as a directory (oxide's own yarn-installed
  # @aztec-labs/builder) creates DIR/builder instead of replacing DIR. generate-types.sh then keeps
  # running the vendor dest against current nargo artifacts and dies in getStorageLayout.
  rm -rf "$VENDOR_YP/node_modules/@aztec-labs/builder"
  ln -sfn "$(realpath "$builder_dir")" "$VENDOR_YP/node_modules/@aztec-labs/builder"
  (cd "$VENDOR_YP/noir-contracts.js" && ./scripts/generate-types.sh && ./node_modules/.bin/tsc -p tsconfig.json) \
    > "$LOG_DIR/noir-contracts-codegen.log" 2>&1 || {
    echo "noir-contracts.js codegen failed (see $LOG_DIR/noir-contracts-codegen.log)"; exit 1; }
  echo "$NC_KEY" > "$NC_STAMP"
fi
say "@oxide/noir-contracts.js OK"

# PORT_OFFSET moves the launcher's per-generation services; see start-servers-sandbox.sh.
ACCOUNT_PORT=$((5060 + ${PORT_OFFSET:-0}))
RESOLVER_PORT=$((5070 + ${PORT_OFFSET:-0}))
BACKEND_UP=0
wait_http http://localhost:8083/health 1 && wait_http http://localhost:$ACCOUNT_PORT/health 2 && BACKEND_UP=1
# The relayer and the resolver run from their workspace packages' builds (packages/backend), which the launcher's
# run.sh calls read. They build here, before the deploys load the workspace packages they share.
if [ "$BACKEND_UP" = 0 ]; then
  say "building the relayer and the resolver"
  (cd "$REPO_ROOT" && pnpm --filter '@obsidion/oxide-relayer...' --filter '@obsidion/resolver-service...' \
    --filter '!@oxide/*' -r --if-present run build) > "$LOG_DIR/services-build.log" 2>&1 || {
    echo "relayer and resolver build failed (see $LOG_DIR/services-build.log)"; exit 1; }
fi

# The node has been booting under the build above; everything past here needs it.
if [ "${AZTEC_STARTING:-0}" = "1" ]; then
  say "waiting for the aztec local network"
  for _ in $(seq 1 45); do aztec_up && break; sleep 2; done
  aztec_up || { echo "aztec node did not come up (see $LOG_DIR/aztec.log)"; exit 1; }
fi

# Drop the L1 block timestamp interval the node's L1 deploy set (.claude/skills/run/stack.md).
curl -sf -m 5 -X POST http://127.0.0.1:8545 -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"anvil_removeBlockTimestampInterval","params":[],"id":1}' | grep -q '"result"' \
  || { echo "could not remove anvil's block timestamp interval on 8545"; exit 1; }

# Anvil mines on submit; aztec's L1 tx monitor waits this long (default 1s) after each missed receipt check.
export L1_TX_MONITOR_CHECK_INTERVAL_MS="${L1_TX_MONITOR_CHECK_INTERVAL_MS:-100}"

# ── 3b. Oxide sandbox stack (Registry, portal, factories, manifest) ─────────
# The service launcher would also do this, but the obsidion deploy below runs
# first and the proven order is oxide-stack-first.
# Set when this run deploys a new oxide stack: a card process from before has the registry of a dead chain (5d).
CHAIN_DEPLOYED=0
if [ ! -f "$MANIFEST" ] || [ "$FORCE_DEPLOY" = "1" ]; then
  CHAIN_DEPLOYED=1
  # The roots' runners: Oxide's deployer (run_local_bridges) and zk.money's l1-deployer (run_local_root).
  say "building the roots' deployers"
  (cd "$REPO_ROOT" && pnpm --filter @obsidion/oxide-build run build:deployer &&
    pnpm --filter @obsidion/l1-deployer run build) > "$LOG_DIR/deployers-build.log" 2>&1 || {
    echo "the roots' deployers failed to build (see $LOG_DIR/deployers-build.log)"; exit 1; }
  say "deploying oxide sandbox stack"
  drop_oxide_service_state
  # A DAI-only stack leaves out Sky savings' sUSDS bridge.
  if [ "${SANDBOX_DAI_ONLY:-0}" = "1" ]; then export OXIDE_SANDBOX_SKY=0; fi
  (cd "$SANDBOX_ENV_DIR" && pnpm run oxide:sandbox:deploy) > "$LOG_DIR/oxide-deploy.log" 2>&1 || {
    echo "oxide sandbox deploy failed (see $LOG_DIR/oxide-deploy.log)"; exit 1; }
fi
say "oxide sandbox stack OK"

# ── 4. Obsidion sandbox contracts + sponsorFPC funding ──────────────────────
if ! grep -q '^ADMIN_SECRET_KEY=' "$SANDBOX_ENV_DIR/.env" 2>/dev/null; then
  say "generating ADMIN_SECRET_KEY into packages/tooling/sandbox-env/.env"
  (cd "$SANDBOX_ENV_DIR" && umask 077 && node -e "import('@aztec-labs/foundation/curves/bn254').then(m => require('fs').appendFileSync(process.argv[1], 'ADMIN_SECRET_KEY=' + m.Fr.random().toString() + '\n'))" "$SANDBOX_ENV_DIR/.env")
fi

ENVELOPE_JSON="$SANDBOX_DEPLOY_STATE/manifest-slice.json"
DEPLOY_VERSION="${DEPLOY_VERSION:-$(cd "$SANDBOX_ENV_DIR" && node -e "import('@obsidion/core/constants').then(m => console.log(m.CONTRACT_SERVICE_VERSION))")}"
# One run covers the whole graph — FPCs, funding, OIDC seeding, ClaimFPC (config bound to the
# oxide stack deployed above). Idempotent against the chain, so re-runs self-heal.
say "deploying obsidion sandbox contracts (version $DEPLOY_VERSION)"
# The run emits its manifest slice at $ENVELOPE_JSON — the profile generator's input.
(cd "$SANDBOX_ENV_DIR" && MANIFEST_SLICE_PATH="$ENVELOPE_JSON" \
  pnpm deploy:contracts --version "$DEPLOY_VERSION") > "$LOG_DIR/obsidion-deploy.log" 2>&1 || {
  echo "obsidion deploy failed (see $LOG_DIR/obsidion-deploy.log)"; exit 1; }
# The obsidion contracts come from the envelope the deploy just wrote; the oxide token is
# oxide's, reached through its manifest (the envelope cannot express it by design).
node -e '
const [envelopePath, deployVersion, manifestPath] = process.argv.slice(1)
const env = require(envelopePath)
const missing = ["sponsorFPC", "oidcKeyRegistry", "claimFpc"].filter(key => !env?.contracts?.[key]?.address)
if (env?.slot !== deployVersion) missing.push("envelope slot " + env?.slot + " != " + deployVersion)
const manifest = require(manifestPath)
if (!manifest?.deployments?.flatMap((d) => (d.bridges ?? [d]).map((b) => ({ ...d, ...b }))).at(-1)?.l2Token) missing.push("oxideToken (manifest l2Token)")
if (missing.length) {
  console.error("missing sandbox addresses: " + missing.join(", "))
  process.exit(1)
}
' "$ENVELOPE_JSON" "$DEPLOY_VERSION" "$MANIFEST"
say "obsidion contracts OK"

# ── 4b. Resolver broadcaster fee juice ──────────────────────────────────────
# resolver-service pays every SIPA broadcast from the resolver's own L2 account, so an empty
# balance stalls the deposit rail silently — the SIPA is discovered, never broadcast, never swept.
# Idempotent: a no-op once the account is above the floor. Nothing below needs the balance before
# a deposit, so it runs beside the service launcher, bridging from its own anvil key (index 6) so
# its L1 nonces never race another signer.
fund_resolver() {
  (cd "$SANDBOX_ENV_DIR" && \
    pnpm oxide:sandbox:fund-resolver \
      --l1PrivateKey "$(cast wallet private-key 'test test test test test test test test test test test junk' 6)") \
    > "$LOG_DIR/fund-resolver.log" 2>&1
}
wait_fund_resolver() {
  [ -n "${FUND_RESOLVER_PID:-}" ] || return 0
  wait "$FUND_RESOLVER_PID" || {
    echo "resolver fee-juice funding failed (see $LOG_DIR/fund-resolver.log)"; exit 1; }
  FUND_RESOLVER_PID=""
  say "resolver fee juice OK"
}
say "funding the resolver L2 account's fee juice"
fund_resolver &
FUND_RESOLVER_PID=$!
[ "${SANDBOX_UP_SERIAL:-0}" = "1" ] && wait_fund_resolver

if port_in_use 5090; then
  say "zkmoney-api already on 5090"
else
  wait "$ZKM_DB_PID" || { echo "zkmoney-api postgres did not come up:"; tail -40 "$LOG_DIR/zkmoney-db.log"; exit 1; }
  say "starting zkmoney-api (migrate + serve)"
  start_zkmoney > "$LOG_DIR/zkmoney-start.log" 2>&1 &
  ZKM_PID=$!
  [ "${SANDBOX_UP_SERIAL:-0}" = "1" ] && { wait "$ZKM_PID" || { cat "$LOG_DIR/zkmoney-start.log"; exit 1; }; ZKM_PID=""; }
fi

# ── 5. Backend services ─────────────────────────────────────────────────────
LAUNCHER_READY_FILE="$LOG_DIR/launcher-ready"
# This side owns the bring-up budget: the launcher's own resolver deadline is derived from it, so
# the inner wait always expires first and reports which service is late. A service that dies is caught by its pid in
# seconds, so this number only has to be too large to hit by accident.
LAUNCHER_READY_SECS="${LAUNCHER_READY_SECS:-480}"
LAUNCHER_PID=""
if [ "$BACKEND_UP" = 1 ]; then
  say "backend services already up"
else
  wait "$DATASTORES_PID" 2>/dev/null || true
  say "starting backend services launcher (${SERVER_ARGS[*]})"
  rm -f "$LAUNCHER_READY_FILE"
  LAUNCHER_READY_FILE="$LAUNCHER_READY_FILE" RESOLVER_READY_SECS="$((LAUNCHER_READY_SECS - 60))" \
    "${DETACH[@]}" "$HERE/start-servers-sandbox.sh" "${SERVER_ARGS[@]}" > "$LOG_DIR/servers.log" 2>&1 &
  LAUNCHER_PID=$!
  # The launcher exits on a failed precondition — account-service's postgres never accepting a
  # connection, say — minutes before either port would bind. Give up the moment it dies rather
  # than spending the whole budget and then blaming whichever service was waited on first.
  wait_launcher_http() {
    local url="$1" secs="$2" rc=0
    wait_until_pid "$LAUNCHER_PID" "$secs" curl -sf -m 3 "$url" || rc=$?
    if [ "$rc" = "2" ]; then
      echo "services launcher exited early — its last output:"
      tail -20 "$LOG_DIR/servers.log"
    fi
    return "$rc"
  }
  wait_launcher_http http://localhost:8083/health 240 || { echo "config-service did not come up (see $LOG_DIR/servers.log)"; exit 1; }
  wait_launcher_http http://localhost:$ACCOUNT_PORT/health 120 || { echo "account-service did not come up (see $LOG_DIR/servers.log)"; exit 1; }
  # The relayer needs no user before a deposit is funded, and the specs spend their first minute
  # building the app and booting PXE — so its startup overlaps that instead of preceding it. The
  # sweeper is still a hard requirement: e2e/support/global-setup.ts blocks on it before any spec
  # runs. This short probe only catches a runner that died on the spot.
  RELAYER_BIN="$REPO_ROOT/packages/backend/oxide-relayer/dist/bin/oxide-relayer.js"
  if [ "${SANDBOX_UP_SERIAL:-0}" = "1" ]; then
    say "waiting for the oxide relayer"
    tries=$(( ${RELAYER_BOOT_SECS:-1200} / 5 ))
  else
    say "oxide relayer starting in the background (global-setup waits for the sweeper)"
    tries=6
  fi
  for _ in $(seq 1 "$tries"); do
    pgrep -f "$RELAYER_BIN" > /dev/null 2>&1 && break
    sleep 5
  done
fi

# ── 5a. Collect the side jobs ───────────────────────────────────────────────
if [ -n "$ZKM_PID" ]; then
  wait "$ZKM_PID" || { cat "$LOG_DIR/zkmoney-start.log"; exit 1; }
fi
say "zkmoney-api OK"
wait_fund_resolver

# ── 5b. L2 block ticker (default; --no-ticker skips it) ──────────────────────
# `aztec start --local-network` mines only when a tx lands (no continuous
# sequencer), so out-of-band L1→L2 messages (SIPA sweeps, withdrawal
# finalizations) never ripen on their own — a UI deposit sits "swept but not
# credited" forever. This ticker submits one empty tx every ~10s so the chain
# keeps moving. Idempotent. Skipped under --no-ticker (see header §5b): flows
# that self-drive their blocks don't need it, and its warps drift the chain
# clock past UTC midnight, tripping the FPC day-freshness check.
if [ "$TICKER" = "1" ]; then
  if pgrep -f "scripts/driveSandboxBlocks.ts" >/dev/null 2>&1; then
    say "block ticker already running"
  else
    say "starting L2 block ticker (empty tx every ~10s; sweeps/messages ripen without it)"
    (cd "$SANDBOX_ENV_DIR" && "${DETACH[@]}" pnpm sandbox:drive-blocks > "$LOG_DIR/drive-blocks.log" 2>&1 &)
  fi
else
  say "block ticker disabled (--no-ticker): self-driving flows only; avoids chain-clock midnight drift"
fi

# ── 5c. Sandbox config profile refresh ────────────────────────────────────────
CONFIG_DIR="$BACKEND_DIR/config-service"
PROFILE_DIR="$CONFIG_DIR/generated"
say "generating sandbox config profile"
(cd "$CONFIG_DIR" && pnpm generate:sandbox --envelope "$ENVELOPE_JSON") \
  > "$LOG_DIR/config-profile.log" 2>&1 || {
  echo "sandbox profile generation failed (see $LOG_DIR/config-profile.log)"; exit 1; }

if port_in_use 8083; then
  say "config-service already on 8083"
else
  say "starting config-service (serving $PROFILE_DIR)"
  (cd "$CONFIG_DIR" && PORT=8083 CONFIG_SERVICE_PROFILES_DIR="$PROFILE_DIR" \
    OXIDE_SANDBOX_MANIFEST_PATH="$BACKEND_DIR/config-service/generated/oxide/sandbox.json" \
    "${DETACH[@]}" pnpm start > "$LOG_DIR/config-service.log" 2>&1 &)
  wait_http http://localhost:8083/health 30 1 || {
    echo "config-service did not come up (see $LOG_DIR/config-service.log)"; exit 1; }
fi
wait_http http://localhost:8083/profiles/sandbox.json 10 1 || {
  echo "8083 is serving something other than this sandbox profile — stop the other config-service"
  echo "(scripts/start-servers-testnet.sh also binds it) and rerun."; exit 1; }
wait_http http://localhost:8083/oxide/sandbox.json 10 1 || {
  echo "8083 is not serving the sandbox oxide manifest (see $LOG_DIR/config-service.log)"; exit 1; }
say "config profile OK (http://localhost:8083/profiles/sandbox.json)"

echo ""
# The launcher keeps working long after the two health checks above — it still starts the resolver
# and the relayer, and tears every service back down if enclave registration fails. Summarizing
# before it reaches steady state reports ports that are killed seconds later.
if [ -n "$LAUNCHER_PID" ]; then
  say "waiting for the services launcher to reach steady state"
  LAUNCHER_RC=0
  wait_until_pid "$LAUNCHER_PID" "$LAUNCHER_READY_SECS" test -f "$LAUNCHER_READY_FILE" || LAUNCHER_RC=$?
  case "$LAUNCHER_RC" in
    0) ;;
    2) echo "services launcher exited before steady state (see $LOG_DIR/servers.log)"; exit 1 ;;
    *) echo "services launcher did not reach steady state within ${LAUNCHER_READY_SECS}s (see $LOG_DIR/servers.log)"; exit 1 ;;
  esac
fi

# The delete has had the whole bring-up to run; collect it before the e2e fills the disk it
# frees, so a failure is reported here and `df` shows what the run actually starts from.
if [ -n "${DISK_FREE_PID:-}" ]; then
  wait "$DISK_FREE_PID" 2>/dev/null || true
  df -h / || true
fi

# ── 5d. Card services (SANDBOX_CARD=1) ──────────────────────────────────────
# The card services of vendor/zkmoney-card run on this network, with its oxide token and its mock enclave
# (vendor/zkmoney-card/design-notes/wallet-integration.md, "Sandbox"). They use the toolchain of that repository
# (corepack pnpm 12, Node type stripping) and never join this workspace. One process runs all of them, so the ports
# CARD_PORTS (lib.sh) stop them. card-build.sh (also `pnpm build:card`) builds the checkout. SANDBOX_CARD_DIR names
# another checkout, for work on a branch of that repository.
if [ "${SANDBOX_CARD:-0}" = "1" ]; then
  CARD_DIR=$(card_dir) || { echo "SANDBOX_CARD_DIR ${SANDBOX_CARD_DIR:-} is not a directory"; exit 1; }
  # card-build.sh gets the same checkout, whatever directory it runs in.
  [ -z "${SANDBOX_CARD_DIR:-}" ] || export SANDBOX_CARD_DIR="$CARD_DIR"
fi
CARD_HEALTH="http://127.0.0.1:5110/health"
CARD_JSON="$LOG_DIR/card-sandbox.json"
# The card source (card_source_key of lib.sh) that the running card process started from.
CARD_SOURCE="$LOG_DIR/card-sandbox.source"
# True when the card process of this sandbox answers, it runs the card source of now (a new pin, a new commit or new
# uncommitted changes make it old), and its registry is on this chain. After a redeploy of the chain, the registry of
# an older process is gone.
card_current() {
  local registry found
  [ "$CHAIN_DEPLOYED" = 0 ] || return 1
  [ -n "$(card_own_pid)" ] || return 1
  [ "$(cat "$CARD_SOURCE" 2>/dev/null)" = "$(card_source_key "$CARD_DIR" 2>/dev/null)" ] || return 1
  curl -sf -m 3 "$CARD_HEALTH" > /dev/null 2>&1 || return 1
  registry=$(node -p "require('$CARD_JSON').addresses.registry" 2>/dev/null) || return 1
  found=$(curl -sf -m 5 -X POST "$AZTEC_NODE_URL" -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"method\":\"node_getContract\",\"params\":[\"$registry\"],\"id\":1}") || return 1
  [ -n "$found" ] && ! echo "$found" | grep -q '"result":null'
}
# The card process that a run of this script started: the PID of card-sandbox.pid, when that process is alive and
# runs the card start file with the output file of this log directory. It can still be starting. No output: no such
# process.
CARD_CONTROL_PORT=5110
card_recorded_pid() {
  local pid
  pid=$(cat "$LOG_DIR/card-sandbox.pid" 2>/dev/null) || return 0
  [[ "$pid" =~ ^[0-9]+$ ]] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  case "$(ps -o args= -p "$pid" 2>/dev/null)" in
    *"node e2e/sandbox/start.ts"*"--out $CARD_JSON"*) echo "$pid" ;;
  esac
}
# The card process of card_recorded_pid, when it also listens on the control port: it is up.
card_own_pid() {
  local pid
  pid=$(card_recorded_pid)
  [ -n "$pid" ] && listeners_on "$CARD_CONTROL_PORT" | grep -qx "$pid" && echo "$pid"
  return 0
}
# Stops the card process of card_recorded_pid, up or still starting. SIGTERM lets it stop its wallets, which have directories to delete. Then each
# card port must be free: the step stops no other process, and it fails when another process holds a card port.
card_stop() {
  local pid port holders
  pid=$(card_recorded_pid)
  if [ -n "$pid" ]; then
    say "stopping the card services of an older chain or source (pid $pid)"
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 60); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.5
    done
    kill -9 "$pid" 2>/dev/null || true
    wait_ports_clear 10 "${CARD_PORTS[@]}" > /dev/null || true
  fi
  for port in "${CARD_PORTS[@]}"; do
    holders=$(listeners_on "$port" | xargs)
    if [ -n "$holders" ]; then
      echo "card port $port is in use by pid $holders, which this sandbox did not start."
      echo "Stop that process or free the port, then run again."
      exit 1
    fi
  done
}
if [ "${SANDBOX_CARD:-0}" = "1" ]; then
  if card_current; then
    say "card services already on 5110"
  else
    card_stop
    say "building the card services of $CARD_DIR (idempotent)"
    "$HERE/card-build.sh" > "$LOG_DIR/card-build.log" 2>&1 || { echo "card build failed (see $LOG_DIR/card-build.log)"; exit 1; }
    say "starting the card services (registry, signer, services; 1-3 min)"
    card_source_key "$CARD_DIR" > "$CARD_SOURCE"
    (cd "$CARD_DIR" && {
      "${DETACH[@]}" node e2e/sandbox/start.ts --manifest "$MANIFEST" --out "$CARD_JSON" \
        > "$LOG_DIR/card-sandbox.log" 2>&1 &
      echo $! > "$LOG_DIR/card-sandbox.pid"
    })
    wait_until_pid "$(cat "$LOG_DIR/card-sandbox.pid")" "${CARD_START_SECS:-600}" curl -sf -m 3 "$CARD_HEALTH" || {
      # A start that is still running when the wait ends would stay as an orphan.
      card_stop > /dev/null || true
      echo "the card services did not come up — the end of $LOG_DIR/card-sandbox.log:"
      grep -v '^\[' "$LOG_DIR/card-sandbox.log" | tail -30 || true
      exit 1
    }
  fi
  say "card services OK (ports and addresses: $CARD_JSON)"
fi

say "endpoint summary"
UNHEALTHY=""
SUMMARY=("8083/health" "8083/profiles/sandbox.json" "8083/oxide/sandbox.json" "$ACCOUNT_PORT/health" "$RESOLVER_PORT/health" "5090/health")
if [ "${SANDBOX_CARD:-0}" = "1" ]; then SUMMARY+=("5110/health" "5111/eligibility?country=MX"); fi
for p in "${SUMMARY[@]}"; do
  code=$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://localhost:$p" || true)
  printf "  %-30s %s\n" "$p" "$code"
  [ "$code" = "200" ] || UNHEALTHY="$UNHEALTHY $p"
done
# The relayer has no HTTP surface, so its liveness is the process itself.
if pgrep -f "oxide-relayer/dist/bin/oxide-relayer.js" >/dev/null 2>&1; then
  printf "  %-30s %s\n" "oxide-relayer (process)" "up"
else
  printf "  %-30s %s\n" "oxide-relayer (process)" "DOWN"
  UNHEALTHY="$UNHEALTHY oxide-relayer"
fi
echo ""
# Fail loudly. Every service here gates a flow that breaks far from its cause when the service is
# missing — a SIPA that is discovered but never broadcast, a sweep that never lands on L1.
if [ -n "$UNHEALTHY" ]; then
  echo "Stack is NOT healthy —$UNHEALTHY"
  echo "  grep -iE 'error|fatal' $LOG_DIR/servers.log"
  exit 1
fi
# ── 6. Web wallet dev server ───────────────────────────────────────────────
# Its environment: the stack's ports and the profile it boots from.
WALLET_ENV=(
  "ACCOUNT_SERVICE_TARGET=http://localhost:$ACCOUNT_PORT"
  "ENCLAVE_TARGET=http://localhost:$((5071 + ${PORT_OFFSET:-0}))"
  "RESOLVER_TARGET=http://localhost:$RESOLVER_PORT"
  "VITE_CONFIG_PROFILE_URL=http://localhost:8083/profiles/sandbox.json"
  "VITE_CONFIG_EXPECTED_PROFILE_ID=sandbox"
)
if [ "${SANDBOX_CARD:-0}" = "1" ]; then
  WALLET_ENV+=(
    "CARDHOLDER_API_TARGET=http://localhost:5111"
    "CARD_VAULTS_TARGET=http://localhost:5113"
    "WAITLIST_TARGET=http://localhost:5114"
    "VITE_CARD_ENABLED=true"
    # The dev page /dev/card is in a build with this flag only. The wallet mounts its control routes, which act as
    # the card provider and as a merchant, only for a loopback page (serviceMounts.ts).
    "VITE_CARD_SANDBOX=true"
    "CARD_CONTROL_TARGET=http://localhost:$CARD_CONTROL_PORT"
    # The dev page /dev/card makes the vault of a card against this registry, and reads the notes that this
    # account of the card service sends to the vault.
    "VITE_CARD_REGISTRY=$(node -p "require('$CARD_JSON').addresses.registry")"
    "VITE_CARD_SERVICE_ACCOUNT=$(node -p "require('$CARD_JSON').addresses.cardServiceAccount")"
  )
fi
if [ "$WALLET" = 0 ]; then
  echo "Stack is up. Next (or rerun with --wallet):"
  echo "  cd packages/web-wallet"
  for assignment in "${WALLET_ENV[@]}"; do echo "    $assignment \\"; done
  echo "    pnpm dev   # app on :5173"
  echo "  pnpm test:e2e:onboarding   # or test:e2e:paylink / test:e2e"
  exit 0
fi
# curl tries ::1 and 127.0.0.1, so this also finds a server vite bound to its default ::1 alone.
wallet_up() { curl -sf -m 3 -o /dev/null http://localhost:5173/; }
WALLET_LOG="$LOG_DIR/web-wallet.log"
if wallet_up; then
  say "web wallet already on 5173"
else
  say "starting the web wallet dev server (log: $WALLET_LOG)"
  (cd "$REPO_ROOT/packages/web-wallet" && {
    # IPv4 loopback, which a tunnel or port forwarder on this machine dials; browsers here still
    # reach it as localhost.
    "${DETACH[@]}" env "${WALLET_ENV[@]}" pnpm dev --strictPort --host 127.0.0.1 > "$WALLET_LOG" 2>&1 &
    echo $! > "$LOG_DIR/web-wallet.pid"
  })
  wait_until_pid "$(cat "$LOG_DIR/web-wallet.pid")" 120 wallet_up || {
    echo "the web wallet dev server did not come up — the end of $WALLET_LOG:"
    tail -30 "$WALLET_LOG"
    exit 1
  }
fi
echo "Stack and web wallet are up: http://localhost:5173 (log: $WALLET_LOG)"
