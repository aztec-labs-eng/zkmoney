#!/usr/bin/env bash
# Bring up the full local sandbox stack (headless) for the web wallet or a
# non-interactive mobile/CI run. Idempotent: every step checks before acting, so
# re-runs are cheap and a partially-up stack is completed rather than restarted.
#
#   1. Anvil on 8545 with the P256 precompile (Odyssey flag on foundry ≤1.3,
#      `--hardfork osaka` on newer anvils — EIP-7951 puts P256VERIFY at 0x100).
#   2. Aztec local network on 8080, pointed at that anvil (never the embedded
#      one — see docs/mobile/sandbox.md "embedded-Anvil trap").
#   3. Vendored @oxide/* build + the generated @oxide/noir-contracts.js package
#      (compile the two L2 contracts, codegen via the repo's @aztec/builder,
#      tsc) — deploySandboxOxide.ts imports its dest/ output by path.
#   4. Obsidion sandbox contracts (run:deploy with locally compiled artifacts;
#      ADMIN_SECRET_KEY auto-generated Fr-valid into packages/backend/.env) and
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
#
# After this, `pnpm dev` (VITE_* defaults already point at the local stack)
# and `pnpm test:smoke` to assert the app boots clean.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"

VENDOR_YP="$REPO_ROOT/vendor/oxide/yarn-project"
# The node, aztec-nargo and @aztec/builder all have to be the repo's pinned SDK version: bindings
# codegen'd by one @aztec/builder against another's artifacts don't typecheck. Read the pin rather
# than hardcoding it so a `pnpm bump` can't leave this behind. CI exports AZTEC_VERSION already.
AZTEC_VERSION="${AZTEC_VERSION:-$(node -p "require('$REPO_ROOT/packages/backend/package.json').dependencies['@aztec/aztec.js'].replace(/^v/, '')")}"
AZTEC_BIN_DIR="$HOME/.aztec/versions/$AZTEC_VERSION/bin"
LOG_DIR="${SANDBOX_LOG_DIR:-/tmp/webwallet-sandbox-logs}"
mkdir -p "$LOG_DIR"

# The config leaf, built before anything starts. Both the profile generator and the config server
# import its compiled output, and its build wipes @obsidion/core's dist — harmless here, but not
# once services are running off that dist. Unconditional: a stale dist would have the generator and
# the app exercising code the checkout no longer contains.
say "building @obsidion/config-service"
(cd "$REPO_ROOT/packages/backend" && pnpm build:config-service) > "$LOG_DIR/config-build.log" 2>&1 || {
  echo "@obsidion/config-service build failed (see $LOG_DIR/config-build.log)"; exit 1; }

# --no-ticker is consumed here; everything else is forwarded to the launcher.
# Seed --with-enclave (web paylinks need the TEE co-signer) so the array is never
# empty — "${arr[@]}" on an empty array trips `set -u` on macOS bash 3.2.
TICKER=1
SERVER_ARGS=(--with-enclave)
for arg in "$@"; do
  case "$arg" in
    --no-ticker) TICKER=0 ;;
    *) SERVER_ARGS+=("$arg") ;;
  esac
done

# ── 1. Anvil (P256 precompile at 0x100) ─────────────────────────────────────
P256_PROBE_INPUT=0x0b92600a3fc4f95111f4db01f5fff1d12fe27e40eb0d5ed003eca1746f890f9b881b0bf21e93b9d34dad9aa4258ebec86511cd417a77436689005006fef395db57e868579b1a3910ed9c8749f92948479afb2ff15c4904be4528ac00f3262a02946ae9bb523d43b8fbbe919389395edcacc95308085c450db20e3c0149a6b415a13929f9cf60c8b9f706c77cbca623dd430029547228f6315345f706c1b35709

anvil_up() { curl -sf -m 2 -X POST http://127.0.0.1:8545 -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' >/dev/null 2>&1; }

if anvil_up; then
  say "anvil already on 8545"
else
  say "starting anvil"
  # Foundry ≤1.3 ships --odyssey; later anvils reach the same P256 precompile via osaka.
  if anvil --help 2>/dev/null | grep -q -- --odyssey; then
    ANVIL_FLAGS="--odyssey"
  else
    ANVIL_FLAGS="--hardfork osaka"
  fi
  nohup anvil $ANVIL_FLAGS --host 0.0.0.0 --port 8545 --chain-id 31337 > "$LOG_DIR/anvil.log" 2>&1 &
  for _ in $(seq 1 15); do anvil_up && break; sleep 1; done
  anvil_up || { echo "anvil did not come up (see $LOG_DIR/anvil.log)"; exit 1; }
fi

probe=$(cast call 0x0000000000000000000000000000000000000100 "$P256_PROBE_INPUT" --rpc-url http://127.0.0.1:8545 2>/dev/null || true)
if [ "$probe" != "0x0000000000000000000000000000000000000000000000000000000000000001" ]; then
  echo "P256 precompile absent at 0x100 (got '$probe')."
  echo "The running anvil lacks Odyssey/Osaka P256 — onboarding will revert AA23."
  echo "Stop it and re-run this script (or start anvil with --odyssey / --hardfork osaka)."
  exit 1
fi
say "P256 precompile OK"

# ── 2. Aztec local network ──────────────────────────────────────────────────
aztec_up() { curl -sf -m 3 -X POST http://localhost:8080 -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}' 2>/dev/null | grep -q l1ContractAddresses; }

if aztec_up; then
  say "aztec node already on 8080"
else
  say "starting aztec local network (30-60s)"
  # `aztec start --local-network` always spawns its own bare anvil (aztec.sh), and --l1-rpc-urls
  # only redirects the node, not that spawn. Left on 8545 it races ours: on linux it just fails to
  # bind, but on macOS a 127.0.0.1 bind wins over our 0.0.0.0 one and every L1 call silently lands
  # on a chain with no P256 precompile. ANVIL_PORT parks it out of the way.
  ANVIL_PORT=8546 PATH="$AZTEC_BIN_DIR:$PATH" nohup aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545 > "$LOG_DIR/aztec.log" 2>&1 &
  for _ in $(seq 1 45); do aztec_up && break; sleep 2; done
  aztec_up || { echo "aztec node did not come up (see $LOG_DIR/aztec.log)"; exit 1; }
fi

# ── 2b. Stale oxide manifest guard ──────────────────────────────────────────
# After an anvil/aztec restart the chain is empty but sandbox.json (gitignored,
# per-sandbox output) survives, and the service launcher skips the oxide deploy
# whenever the file exists — every service would then point at dead contracts.
# Probe the manifest's Registry for code; no code → wipe so the launcher redeploys.
MANIFEST="$BACKEND_DIR/address-registry/sandbox.json"
if [ -f "$MANIFEST" ]; then
  registry_addr=$(node -e "const s = require('$MANIFEST').shared; console.log(s?.accountRegistry ?? s?.registry ?? '')")
  code=$(cast code "$registry_addr" --rpc-url http://127.0.0.1:8545 2>/dev/null || echo "")
  if [ -z "$code" ] || [ "$code" = "0x" ]; then
    say "sandbox.json points at a dead chain (no code at Registry $registry_addr) — removing for redeploy"
    rm "$MANIFEST"
  fi
fi

# ── 3. Vendored oxide packages + generated noir-contracts.js ────────────────
say "building vendored @oxide/* (idempotent)"
(cd "$REPO_ROOT" && node scripts/build-oxide-tee.mjs) > "$LOG_DIR/oxide-vendor.log" 2>&1

# Stamped by vendor SHA: deploySandboxOxide deploys OxideToken/SIPABroadcaster THROUGH this
# package, so a dest left over from an older pin silently deploys the old contract classes
# even after a full sandbox wipe.
NC_STAMP="$VENDOR_YP/noir-contracts.js/dest/.vendor-sha"
VENDOR_SHA=$(git -C "$REPO_ROOT/vendor/oxide" rev-parse HEAD)
if [ ! -f "$VENDOR_YP/noir-contracts.js/dest/SIPABroadcaster.js" ] || [ "$(cat "$NC_STAMP" 2>/dev/null)" != "$VENDOR_SHA" ]; then
  say "materializing @oxide/noir-contracts.js (compile + codegen + tsc)"
  (cd "$REPO_ROOT/vendor/oxide/noir-projects" && \
    PATH="$AZTEC_BIN_DIR:$PATH" ./bootstrap.sh oxide_token_contract sipa_broadcaster_contract) \
    > "$LOG_DIR/noir-contracts-compile.log" 2>&1
  # generate-types.sh expects @aztec/builder under yarn-project/node_modules; link the repo's pin.
  # It's nobody's direct dependency (pnpm pulls it in under @aztec/pxe), so there's no hoisted copy
  # to resolve — reach into the store.
  mkdir -p "$VENDOR_YP/node_modules/@aztec"
  # Match the version exactly, testing candidates rather than globbing: a bare `*` also matches
  # prerelease siblings of the same release (`5.2.0-nightly.<date>` sorts BEFORE
  # `5.2.0_<peerhash>`, since `-` < `_`), so a store holding both a nightly and its release would
  # silently link the nightly builder. Both pnpm layouts are candidates — bare, and peer-suffixed.
  builder_dir=""
  for candidate in \
    "$REPO_ROOT"/node_modules/.pnpm/@aztec+builder@"$AZTEC_VERSION"/node_modules/@aztec/builder \
    "$REPO_ROOT"/node_modules/.pnpm/@aztec+builder@"$AZTEC_VERSION"_*/node_modules/@aztec/builder; do
    [ -d "$candidate" ] && { builder_dir="$candidate"; break; }
  done
  [ -n "$builder_dir" ] || { echo "@aztec/builder@$AZTEC_VERSION not in the pnpm store — run \`pnpm install\`"; exit 1; }
  ln -sfn "$(realpath "$builder_dir")" "$VENDOR_YP/node_modules/@aztec/builder"
  (cd "$VENDOR_YP/noir-contracts.js" && ./scripts/generate-types.sh && ./node_modules/.bin/tsc -p tsconfig.json) \
    > "$LOG_DIR/noir-contracts-codegen.log" 2>&1
  echo "$VENDOR_SHA" > "$NC_STAMP"
fi
say "@oxide/noir-contracts.js OK"

# ── 3b. Oxide sandbox stack (Registry, portal, factories, manifest) ─────────
# The service launcher would also do this, but the obsidion deploy below runs
# first and the proven order is oxide-stack-first.
if [ ! -f "$MANIFEST" ]; then
  say "deploying oxide sandbox stack"
  (cd "$BACKEND_DIR" && pnpm run oxide:sandbox:deploy) > "$LOG_DIR/oxide-deploy.log" 2>&1 || {
    echo "oxide sandbox deploy failed (see $LOG_DIR/oxide-deploy.log)"; exit 1; }
fi
say "oxide sandbox stack OK"

# ── 4. Obsidion sandbox contracts + sponsorFPC funding ──────────────────────
if ! grep -q '^ADMIN_SECRET_KEY=' "$BACKEND_DIR/.env" 2>/dev/null; then
  say "generating ADMIN_SECRET_KEY into packages/backend/.env"
  (cd "$BACKEND_DIR" && umask 077 && node -e "import('@aztec/foundation/curves/bn254').then(m => require('fs').appendFileSync('.env', 'ADMIN_SECRET_KEY=' + m.Fr.random().toString() + '\n'))")
fi

REGISTRY_JSON="$BACKEND_DIR/address-registry/deployed-contracts.json"
# Deploy into the version slot clients actually read: the profile generator reads the ledger's
# CONTRACT_SERVICE_VERSION slot and every ContractService stamps the same constant as its local
# version, so a slot deployed under any other key is invisible to the wallet.
DEPLOY_VERSION="${DEPLOY_VERSION:-$(cd "$BACKEND_DIR" && node -e "import('@obsidion/core/constants').then(m => console.log(m.CONTRACT_SERVICE_VERSION))")}"
run_deploy() {
  (cd "$BACKEND_DIR" && set -a && . ./.env && set +a && \
    USE_HARDCODED_ARTIFACT=true \
    GOOGLE_CLIENT_ID_SANDBOX="${GOOGLE_CLIENT_ID_SANDBOX:-local-sandbox-google-client-id}" \
    pnpm run:deploy -n sandbox --version "$DEPLOY_VERSION")
}

fpc_addr() { node -e "console.log(require('$REGISTRY_JSON')['$DEPLOY_VERSION']?.sponsorFPC?.address?.sandbox ?? '')" 2>/dev/null; }
fpc_before=$(fpc_addr)

say "deploying obsidion sandbox contracts (version $DEPLOY_VERSION)"
if ! run_deploy > "$LOG_DIR/obsidion-deploy.log" 2>&1; then
  # First cold run: sponsorFPC deploys with zero fee juice, then everything
  # paying through it fails "Insufficient fee payer balance". Fund + retry once.
  say "deploy incomplete — funding sponsorFPC and retrying"
  (cd "$BACKEND_DIR" && OXIDE_SANDBOX_VERSION_OBSIDION="$DEPLOY_VERSION" pnpm sandbox:fund-sponsor-fpc) > "$LOG_DIR/fund-fpc.log" 2>&1
  run_deploy > "$LOG_DIR/obsidion-deploy-retry.log" 2>&1 || {
    echo "obsidion deploy failed twice (see $LOG_DIR/obsidion-deploy-retry.log)"; exit 1; }
elif [ "$(fpc_addr)" != "$fpc_before" ]; then
  # Fresh sponsorFPC starts at zero fee juice; fund it even when the deploy
  # itself sailed through on the canonical bootstrap payer.
  say "fresh sponsorFPC — funding fee juice"
  (cd "$BACKEND_DIR" && OXIDE_SANDBOX_VERSION_OBSIDION="$DEPLOY_VERSION" pnpm sandbox:fund-sponsor-fpc) > "$LOG_DIR/fund-fpc.log" 2>&1 || {
    echo "sponsorFPC funding failed (see $LOG_DIR/fund-fpc.log)"; exit 1; }
fi
node -e "
const j = require('$REGISTRY_JSON')['$DEPLOY_VERSION']
const missing = ['sponsorFPC','obsidionFPC','oidcKeyRegistry','assertedToken'].filter(k => !j?.[k]?.address?.sandbox)
if (missing.length) { console.error('missing sandbox addresses: ' + missing.join(', ')); process.exit(1) }
"
say "obsidion contracts OK"

# ── 4b. ClaimFPC (claim-gated sponsorship; real Registry/factory constants) ─
# The same `run:deploy` path testnet uses, scoped to this one contract. Idempotent: skips a live
# instance whose config fingerprint still matches, and skips funding a funded one.
#
# MUST carry the same artifact env as run_deploy above. ClaimFPC's immutable config bakes the
# whitelisted class ids and selectors, which are read off the artifacts — so a run that resolves
# artifacts differently builds a materially different config from the one step 4 just deployed, and
# the fingerprint reports drift that is really a flag mismatch. Without the flag there is no
# artifact source left for a cold PXE, and resolution fails outright.
say "deploying ClaimFPC"
(cd "$BACKEND_DIR" && set -a && . ./.env && set +a && \
  USE_HARDCODED_ARTIFACT=true \
  pnpm sandbox:deploy-claim-fpc) > "$LOG_DIR/claim-fpc.log" 2>&1 || {
  echo "ClaimFPC deploy failed (see $LOG_DIR/claim-fpc.log)"; exit 1; }
say "ClaimFPC OK"

# ── 5. Backend services ─────────────────────────────────────────────────────
if wait_http http://localhost:8083/health 1 && wait_http http://localhost:5060/health 2; then
  say "backend services already up"
else
  say "starting backend services launcher (${SERVER_ARGS[*]})"
  nohup "$HERE/start-servers-sandbox.sh" "${SERVER_ARGS[@]}" > "$LOG_DIR/servers.log" 2>&1 &
  wait_http http://localhost:8083/health 120 || { echo "config-service did not come up (see $LOG_DIR/servers.log)"; exit 1; }
  wait_http http://localhost:5060/health 60 || { echo "account-service did not come up (see $LOG_DIR/servers.log)"; exit 1; }
fi

# ── 5a. Analytics ingest (zkmoney-api on 5090 + its dockerized postgres) ─────
# 5090, not SERVICE_PORTS.zkmoneyApi (5070): resolver-service owns 5070 in this
# stack. Wallet side: VITE_ZKMONEY_API_URL=http://localhost:5090.
# Query events: psql postgresql://postgres:postgres@localhost:5434/zkmoney_api -c 'table events'
ZKM_DIR="$BACKEND_DIR/zkmoney-api"
ZKM_DB_URL="postgresql://postgres:postgres@localhost:5434/zkmoney_api"
if port_in_use 5090; then
  say "zkmoney-api already on 5090"
else
  say "starting zkmoney-api (postgres + migrate + serve)"
  (cd "$ZKM_DIR" && docker compose up -d --wait) > "$LOG_DIR/zkmoney-db.log" 2>&1 || {
    echo "zkmoney-api postgres did not come up:"; tail -40 "$LOG_DIR/zkmoney-db.log"; exit 1; }
  # Retry: a fresh postgres container reports healthy during initdb's temp server, then
  # restarts — the first connection can land in that gap (ECONNRESET).
  for i in 1 2 3 4 5; do
    (cd "$ZKM_DIR" && DATABASE_URL="$ZKM_DB_URL" pnpm db:migrate) >> "$LOG_DIR/zkmoney-db.log" 2>&1 && break
    [ "$i" = 5 ] && { echo "zkmoney-api migrate failed:"; tail -40 "$LOG_DIR/zkmoney-db.log"; exit 1; }
    sleep 2
  done
  # ANALYTICS_PEPPER is required at boot (paylink funnel join key) and must be 32+ chars; a fixed
  # sandbox value keeps pids stable across restarts. Never use this off a local machine.
  (cd "$ZKM_DIR" && PORT=5090 DATABASE_URL="$ZKM_DB_URL" \
    ANALYTICS_PEPPER="sandbox-pepper-0000000000000000000000000000000000" \
    nohup pnpm start > "$LOG_DIR/zkmoney-api.log" 2>&1 &)
  wait_http http://localhost:5090/health 15 1 || { echo "zkmoney-api did not come up:"; tail -40 "$LOG_DIR/zkmoney-api.log"; exit 1; }
fi
say "zkmoney-api OK"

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
    (cd "$BACKEND_DIR" && nohup pnpm sandbox:drive-blocks > "$LOG_DIR/drive-blocks.log" 2>&1 &)
  fi
else
  say "block ticker disabled (--no-ticker): self-driving flows only; avoids chain-clock midnight drift"
fi

# ── 5c. Sandbox config profile refresh ────────────────────────────────────────
# config-service itself came up inside start-servers-sandbox.sh (step 5), serving the generated
# profile dir and the oxide manifest. Regenerate the profile here so a reused stack still gets a
# fresh document: it expires 24h after generation and clients hard-fail an expired one, and the
# server re-reads per request, so no restart is needed.
CONFIG_DIR="$BACKEND_DIR/config-service"
PROFILE_DIR="$CONFIG_DIR/generated"
say "generating sandbox config profile"
(cd "$CONFIG_DIR" && pnpm generate:sandbox) > "$LOG_DIR/config-profile.log" 2>&1 || {
  echo "sandbox profile generation failed (see $LOG_DIR/config-profile.log)"; exit 1; }

if port_in_use 8083; then
  say "config-service already on 8083"
else
  say "starting config-service (serving $PROFILE_DIR)"
  (cd "$CONFIG_DIR" && PORT=8083 CONFIG_SERVICE_PROFILES_DIR="$PROFILE_DIR" \
    OXIDE_SANDBOX_MANIFEST_PATH="$BACKEND_DIR/address-registry/sandbox.json" \
    nohup pnpm start > "$LOG_DIR/config-service.log" 2>&1 &)
  wait_http http://localhost:8083/health 30 1 || {
    echo "config-service did not come up (see $LOG_DIR/config-service.log)"; exit 1; }
fi
# A listener is not the right listener: the testnet launcher also binds 8083, serving the committed
# staging document and no sandbox profile at all. Assert the document this run just generated is
# actually reachable rather than reporting OK for someone else's server — and that the oxide
# manifest route the profile points at answers too.
wait_http http://localhost:8083/profiles/sandbox.json 10 1 || {
  echo "8083 is serving something other than this sandbox profile — stop the other config-service"
  echo "(scripts/start-servers-testnet.sh also binds it) and rerun."; exit 1; }
wait_http http://localhost:8083/oxide/sandbox.json 10 1 || {
  echo "8083 is not serving the sandbox oxide manifest (see $LOG_DIR/config-service.log)"; exit 1; }
say "config profile OK (http://localhost:8083/profiles/sandbox.json)"

echo ""
say "endpoint summary"
for p in "8083/health" "8083/profiles/sandbox.json" "8083/oxide/sandbox.json" "5060/health" "5070/health" "5090/health"; do
  printf "  %-30s %s\n" "$p" "$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://localhost:$p")"
done
echo ""
echo "Stack is up. Next:"
echo "  cd packages/web-wallet && pnpm dev          # app on http://localhost:5173"
echo "  cd packages/web-wallet && pnpm test:smoke   # headless boot assertion"
echo "  (resolver-service on 5070 finishes its one-time build in the background;"
echo "   it gates SIPA deposits only — watch $LOG_DIR/servers.log)"
