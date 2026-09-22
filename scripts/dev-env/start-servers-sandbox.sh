#!/bin/bash
# Start all backend services for sandbox development, including the resolver-service and
# oxide-relayer. Deploys the oxide stack AND the Obsidion contract set first when the chain is
# fresh (or --force-deploy). Pass --with-enclave to also start the mock TEE/enclave and register
# it on-chain, enabling withdrawals/TEE-signed sends; without it, deposits (which need no enclave)
# still work.
# Against the dual-rollup harness, pass --v4 (alpha worktree stack on :8080) or --v5 (this tree on
# :8081); no flag = plain sandbox on :8080.
# Requires: docker (for postgres) and a running aztec node for the selected mode (sandbox-up.sh
# brings one up on :8080; the dual-rollup harness serves :8081 for --v5).

set -e

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"
BACKEND_DIR="$(cd "$(dirname "$0")/../../packages/backend" && pwd)"
REPO_ROOT="$(cd "$BACKEND_DIR/../.." && pwd)"
NETWORK="sandbox"

WITH_ENCLAVE=0
FORCE_DEPLOY=0
GEN=""
for arg in "$@"; do
  case "$arg" in
    --with-enclave) WITH_ENCLAVE=1 ;;
    --force-deploy) FORCE_DEPLOY=1 ;;
    --v4) GEN=v4 ;;
    --v5) GEN=v5 ;;
  esac
done

# Contract version slot. Defaulted below once node is resolved, to CONTRACT_SERVICE_VERSION — the
# version slot every ContractService stamps locally, so a slot deployed under anything else is
# invisible to the wallet. Override for a one-off.
CONTRACT_VERSION="${CONTRACT_VERSION:-}"

# Dual-rollup harness modes (packages/sdk/test/migration/harness). This tree's Aztec pin can't speak to
# the 4.3.0 node-v4, so --v4 delegates to the alpha worktree's launcher against :8080; --v5 targets
# harness node-v5 on :8081. Run them sequentially — both stacks use the same backend ports.
if [ "$GEN" = "v4" ]; then
  V4_TREE="${V4_TREE:-$REPO_ROOT/../obsidion-wallet-migration-v4}"
  V4_LAUNCHER="$V4_TREE/packages/mobile/wallet-mobile/scripts/start-servers-sandbox.sh"
  if [ ! -f "$V4_LAUNCHER" ]; then
    echo "v4 launcher not found at $V4_LAUNCHER — create the alpha worktree first (scripts/snapshot-v4.sh)"
    exit 1
  fi
  PASS_ARGS=()
  for arg in "$@"; do [ "$arg" != "--v4" ] && PASS_ARGS+=("$arg"); done
  # Pre-upgrade v4 is canonical → base ports (its hardcoded SERVICE_PORTS clients work). PORT_OFFSET=0.
  # (Flips to the offset band once `make upgrade` demotes v4 to frozen; see GENERATIONS[v4].services.)
  export PORT_OFFSET="${PORT_OFFSET:-0}"
  exec "$V4_LAUNCHER" "${PASS_ARGS[@]}"
fi
if [ "$GEN" = "v5" ]; then
  export AZTEC_NODE_URL="${AZTEC_NODE_URL:-http://localhost:8081}"
  # Pre-upgrade v5 is frozen (non-canonical) → offset band so it coexists with the canonical v4 stack
  # on base ports. Must match GENERATIONS[v5].services (@obsidion/core).
  export PORT_OFFSET="${PORT_OFFSET:-100}"
  # Adopt the v4 band's shared L1 contracts (token/registry/factories) so both bands share one set —
  # the migration reclaim needs the exited v4 token to be the v5 portal's underlying. The v4 band
  # serves its manifest at base port 8082; deploySandboxOxide reads shared.* from it and deploys only
  # the per-generation v5 contracts. Unset it for a standalone v5 band that deploys everything fresh.
  export OXIDE_SANDBOX_ADOPT_SHARED_FROM="${OXIDE_SANDBOX_ADOPT_SHARED_FROM:-http://localhost:8082/oxide/sandbox.json}"
  echo "Harness v5 mode: AZTEC_NODE_URL=$AZTEC_NODE_URL PORT_OFFSET=$PORT_OFFSET ADOPT_SHARED_FROM=$OXIDE_SANDBOX_ADOPT_SHARED_FROM"
fi

prepend_path_dir() {
  case ":$PATH:" in
    *":$1:"*) ;;
    *) PATH="$1:$PATH"; export PATH ;;
  esac
}

resolve_node() {
  if command -v node >/dev/null 2>&1; then
    prepend_path_dir "$(dirname "$(command -v node)")"
    return
  fi
  for node_path in "${NVM_BIN:-}/node" "$HOME/.nvm/versions/node"/*/bin/node /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -x "$node_path" ]; then
      prepend_path_dir "$(dirname "$node_path")"
      return
    fi
  done
  echo "node is required but was not found. Load nvm or install Node.js >= 20.10.0."
  exit 1
}

resolve_pnpm() {
  if command -v pnpm >/dev/null 2>&1; then
    PNPM=(pnpm)
    return
  fi
  for pnpm_path in "${PNPM_HOME:-}/pnpm" "$HOME/Library/pnpm/pnpm" "$HOME/.local/share/pnpm/pnpm" /opt/homebrew/bin/pnpm /usr/local/bin/pnpm; do
    if [ -x "$pnpm_path" ]; then
      prepend_path_dir "$(dirname "$pnpm_path")"
      PNPM=(pnpm)
      return
    fi
  done
  if command -v corepack >/dev/null 2>&1; then
    prepend_path_dir "$(dirname "$(command -v corepack)")"
    PNPM=(corepack pnpm)
    return
  fi
  echo "pnpm is required but was not found. Run 'corepack enable' or install pnpm@9.14.4."
  exit 1
}
resolve_node
resolve_pnpm

: "${CONTRACT_VERSION:=$(cd "$BACKEND_DIR" && node -e "import('@obsidion/core/constants').then(m => console.log(m.CONTRACT_SERVICE_VERSION))")}"

if [ "$GEN" = "v5" ] && [ -z "${FEE_ASSET_HANDLER:-}" ]; then
  HARNESS_ADDRS="$REPO_ROOT/packages/sdk/test/migration/harness/state/addresses.json"
  if [ -f "$HARNESS_ADDRS" ]; then
    FEE_ASSET_HANDLER="$(node -e "const fs=require('fs'); const v=JSON.parse(fs.readFileSync(process.argv[1], 'utf8')).feeAssetHandler; if (v) process.stdout.write(v)" "$HARNESS_ADDRS")"
    if [ -n "$FEE_ASSET_HANDLER" ]; then
      export FEE_ASSET_HANDLER
      echo "Harness v5 mode: FEE_ASSET_HANDLER=$FEE_ASSET_HANDLER"
    fi
  fi
fi

echo "Starting backend services for $NETWORK..."
echo "Backend dir: $BACKEND_DIR"
echo ""

# Backend services import compiled @obsidion/sdk → @obsidion/contracts dist output.
CONTRACTS_DIST="$BACKEND_DIR/../contracts/dist/index.js"
SDK_DIST="$BACKEND_DIR/../sdk/dist/index.js"
if [ ! -f "$CONTRACTS_DIST" ] || [ ! -f "$SDK_DIST" ]; then
  echo "Building @obsidion/sdk (missing compiled contracts/sdk dist)..."
  (cd "$BACKEND_DIR" && "${PNPM[@]}" build:sdk)
  echo ""
fi

# The profile generator and config-service import the compiled @obsidion/config-client leaf.
CONFIG_LEAF_DIST="$REPO_ROOT/packages/config-client/dist/index.js"
if [ ! -f "$CONFIG_LEAF_DIST" ]; then
  echo "Building @obsidion/config-client (missing compiled leaf dist)..."
  (cd "$BACKEND_DIR" && "${PNPM[@]}" build:config-client)
  echo ""
fi

# 0. Mock TEE/enclave process (--with-enclave only). Started here, registered at step 5: it binds
# its TCP port only after Barretenberg CRS init and worker spin-up — the longest single wait in
# this script — and nothing it does at boot touches the chain, so it warms up underneath the
# deploys and every service below. Registration is what needs contracts, and that stays put.
PID_ENCLAVE=""
ENCLAVE_HTTP_PORT=$((5071 + ${PORT_OFFSET:-0}))
ENCLAVE_TCP_PORT=$((5001 + ${PORT_OFFSET:-0}))
clear_enclave_ports() {
  # Preserve a running enclave until its replacement is about to start.
  for port in $ENCLAVE_HTTP_PORT $ENCLAVE_TCP_PORT; do
    lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
  done
}
if [ "$WITH_ENCLAVE" = "1" ]; then
  "$REPO_ROOT/scripts/dev-env/seed-bb-crs.sh"
fi
if [ "$WITH_ENCLAVE" = "1" ] && [ "${SANDBOX_UP_SERIAL:-0}" != "1" ]; then
  echo "Starting mock TEE/enclave (registers once the chain is ready)..."
  clear_enclave_ports
  (cd "$BACKEND_DIR/mock-oxide-tee" && ./run.sh) &
  PID_ENCLAVE=$!
fi

# 0a. Verify the committed resolver_circuit pin (the verifier regenerated from the pinned vk still
# matches PinnedResolverVerifier.sol) before starting services, so a drifted pin fails loudly here
# instead of reverting every on-chain resolve. Idempotent: no-op while the vendor sha matches the
# last verify.
echo "Verifying resolver_circuit pin..."
"$REPO_ROOT/scripts/build-oxide-resolver-circuit.sh"

# 0b. Deploy the sandbox oxide stack if it hasn't been deployed yet, is stale (a manifest with a
# missing or zero shared.nitroValidator predates resolver-service/oxide-relayer/mock-tee support,
# so the generated .env.sandbox files this launcher now depends on are missing too), or
# --force-deploy.
MANIFEST_PATH="$BACKEND_DIR/config-service/generated/oxide/sandbox.json"
NEEDS_DEPLOY=0
if [ ! -f "$MANIFEST_PATH" ] || [ "$FORCE_DEPLOY" = "1" ]; then
  NEEDS_DEPLOY=1
elif ! node -e "const v = require('$MANIFEST_PATH').deployments?.at(-1)?.nitroValidator; process.exit(v && !/^0x0+$/i.test(v) ? 0 : 1)" 2>/dev/null; then
  echo "Existing sandbox.json predates resolver-service/oxide-relayer/mock-tee support; redeploying."
  NEEDS_DEPLOY=1
else
  # Chain-liveness probe: the manifest outlives a sandbox/harness reset. If its
  # L1 nitroValidator has no code on the live chain, every address in it is stale.
  NV=$(node -e "process.stdout.write(require('$MANIFEST_PATH').deployments.at(-1).nitroValidator || '')")
  L1_CODE=$(curl -s -X POST "${L1_RPC_URL:-http://localhost:8545}" -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"method\":\"eth_getCode\",\"params\":[\"$NV\",\"latest\"],\"id\":1}" \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).result||'0x')}catch{process.stdout.write('0x')}})")
  if [ "$L1_CODE" = "0x" ] || [ -z "$L1_CODE" ]; then
    echo "Manifest's L1 contracts have no code on the live chain (sandbox/harness was reset); redeploying oxide stack."
    NEEDS_DEPLOY=1
  fi
fi

# A restarted chain wipes the deployed contracts while sandbox.json survives, so a valid-looking
# manifest can point at a dead deployment. Probe the manifest's portal for L1 code and redeploy
# when it's gone. Skipped when L1 isn't answering — the deploy itself will fail loudly then.
if [ "$NEEDS_DEPLOY" = "0" ]; then
  PORTAL=$(node -e "process.stdout.write(require('$MANIFEST_PATH').deployments?.at(-1)?.portal ?? '')" 2>/dev/null)
  if [ -n "$PORTAL" ]; then
    PORTAL_CODE=$(curl -s -m 3 -X POST http://localhost:8545 -H 'Content-Type: application/json' \
      -d "{\"jsonrpc\":\"2.0\",\"method\":\"eth_getCode\",\"params\":[\"$PORTAL\",\"latest\"],\"id\":1}" \
      | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).result??'')}catch{}})" 2>/dev/null)
    if [ "$PORTAL_CODE" = "0x" ]; then
      echo "Manifest portal $PORTAL has no code on localhost:8545 (fresh chain); redeploying."
      NEEDS_DEPLOY=1
    fi
  fi
fi

if [ "$NEEDS_DEPLOY" = "1" ]; then
  echo "Deploying sandbox oxide stack..."
  (cd "$BACKEND_DIR" && "${PNPM[@]}" run oxide:sandbox:deploy)
  echo ""
  # A fresh oxide deploy means a fresh (or reset) chain — run the Obsidion deploy too; its
  # on-chain inventory sees the empty chain and redeploys everything.
  FORCE_DEPLOY=1
fi

# 0c. Bootstrap the Obsidion L2 contract set (FPCs, oidcKeyRegistry, ClaimFPC) on top
# of the oxide stack — deploy.ts requires that order (oxide first: ClaimFPC's config binds the oxide
# manifest). One run:deploy covers the whole graph, funding included; it is idempotent against the
# CHAIN (deterministic addresses + on-chain inventory), so a rerun self-heals partial deploys and a
# fresh chain redeploys everything without any force flag. The gate is the deploy's persisted
# envelope: its slot must match this checkout's version, carry a deployed sponsorFPC, and spell its
# account entry the way this checkout's profile generator reads it — an envelope written before a
# contract-key rename would otherwise skip the deploy and fail the generator instead.
OBSIDION_VERSION="${OBSIDION_CONTRACTS_VERSION:-$CONTRACT_VERSION}"
ENVELOPE_PATH="$BACKEND_DIR/.deploy-state/sandbox/manifest-slice.json"
NEEDS_OBSIDION="$NEEDS_DEPLOY"
if [ "$FORCE_DEPLOY" = "1" ] || [ ! -f "$ENVELOPE_PATH" ]; then
  NEEDS_OBSIDION=1
elif [ "$NEEDS_OBSIDION" = "0" ] && \
   ! node -e "const e=require('$ENVELOPE_PATH');process.exit(e?.slot==='$OBSIDION_VERSION'&&e?.contracts?.sponsorFPC?.address&&e?.contracts?.obsidionAccountAlpha ? 0 : 1)" 2>/dev/null; then
  NEEDS_OBSIDION=1
fi
if [ "$NEEDS_OBSIDION" = "1" ]; then
  echo "Deploying Obsidion contracts (version $OBSIDION_VERSION)..."
  (cd "$BACKEND_DIR" && \
    export GOOGLE_CLIENT_ID_SANDBOX="${GOOGLE_CLIENT_ID_SANDBOX:-local-sandbox-google-client-id}" && \
    export MANIFEST_SLICE_PATH="$BACKEND_DIR/.deploy-state/sandbox/manifest-slice.json" && \
    export DEPLOY_SOURCE_COMMIT="$(git rev-parse HEAD)" && \
    pnpm run:deploy -n sandbox --version "$OBSIDION_VERSION")
  echo ""
fi

# 1. Start the shared datastores (postgres for account-service, redis for the resolver's
# fleet-wide rate limit — it refuses to boot without one).
echo "Starting PostgreSQL + Redis..."
(cd "$BACKEND_DIR" && docker compose up -d 2>/dev/null) || echo "  Docker not available or already running"
sleep 2

# 2. Create the account-service database (App-Attest counters + claim ledgers) on the shared
# root-compose Postgres (:5432). CREATE DATABASE covers volumes predating
# POSTGRES_DB=account_service. The tables themselves are the migration step below.
(docker exec -i ens-gateway-db psql -U postgres -c "CREATE DATABASE account_service" 2>/dev/null) \
  || echo "  account_service DB already exists"

# Per-generation port offset (frozen/non-canonical uses +100; canonical/base uses 0). Must match
# GENERATIONS[<gen>].services (@obsidion/core) — the URLs the app routes each generation to.
# config-service is deliberately UNOFFSET: one document server on the base band, serving the
# profile and oxide manifest this tree just generated (each band lives in its own tree).
PORT_OFFSET="${PORT_OFFSET:-0}"
ACCOUNT_PORT=$((5060 + PORT_OFFSET))
CONFIG_PORT=8083
RESOLVER_PORT=$((5070 + PORT_OFFSET))

# account-service tenant DB (domain_claims / app_attest_keys) —
# its postgres came up with packages/backend/docker-compose.yml above. Apply migrations
# (idempotent); retry while postgres is not yet accepting connections, then give up. Without the
# tables the domain signer's /sign 503s "name policy store unavailable" and onboarding never
# lands a claim, so the wallet never reveals a deposit address.
# The budget assumes postgres is the only thing starting. It is not: the deploys and the enclave's
# Barretenberg init run alongside it now, and a container coming up under that load took longer
# than a minute of retries allowed. Overridable for a slower box.
echo "Migrating account-service DB..."
ACCOUNT_DB_MIGRATED=0
for _ in $(seq 1 "$(( ${ACCOUNT_DB_WAIT_SECS:-300} / 2 ))"); do
  (cd "$BACKEND_DIR/account-service" && \
    DATABASE_URL="postgresql://postgres:postgres@localhost:5432/account_service" \
    "${PNPM[@]}" db:migrate) && { ACCOUNT_DB_MIGRATED=1; break; }
  sleep 2
done
# account-service's /health does not read postgres, so the endpoint summary calls the stack up
# either way and the break only shows as an e2e timeout twenty minutes downstream. Stop here.
# `docker exec ens-gateway-db` reaching postgres while :5432 refuses means the container is
# running without its host port published.
if [ "$ACCOUNT_DB_MIGRATED" != 1 ]; then
  echo "account-service migrations failed — postgres never accepted a connection on :5432 within ${ACCOUNT_DB_WAIT_SECS:-300}s." >&2
  echo "  docker compose -f $BACKEND_DIR/docker-compose.yml ps" >&2
  exit 1
fi

echo ""
echo "Starting services (PORT_OFFSET=$PORT_OFFSET)..."
echo "  Config Service      → localhost:$CONFIG_PORT"
echo "  Account Service     → localhost:$ACCOUNT_PORT"
echo "  Resolver Service    → localhost:$RESOLVER_PORT"
if [ "$WITH_ENCLAVE" = "1" ]; then
  echo "  Mock TEE Enclave    → localhost:$ENCLAVE_HTTP_PORT"
fi
echo ""

# Enclave ports are cleared only when starting an enclave, never by this service sweep.
for port in $ACCOUNT_PORT $CONFIG_PORT $RESOLVER_PORT; do
  lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
done

sleep 1

# 3. Sandbox config profile + config-service first — the document server profile-mode clients boot
# from, and the manifest authority. It must be serving /oxide/sandbox.json before any manifest
# consumer starts: the relayer's run.sh fetches it once with no retry.
CONFIG_DIR="$BACKEND_DIR/config-service"
PROFILE_DIR="$CONFIG_DIR/generated"
echo "Generating sandbox config profile..."
(cd "$CONFIG_DIR" && "${PNPM[@]}" generate:sandbox)
(cd "$CONFIG_DIR" && \
  PORT=$CONFIG_PORT \
  CONFIG_SERVICE_PROFILES_DIR="$PROFILE_DIR" \
  OXIDE_SANDBOX_MANIFEST_PATH="${OXIDE_SANDBOX_MANIFEST_PATH:-$MANIFEST_PATH}" \
  "${PNPM[@]}" start) &
PID_CONFIG=$!
config_service_ready() {
  curl -sf "http://localhost:$CONFIG_PORT/profiles/sandbox.json" >/dev/null 2>&1 \
    && curl -sf "http://localhost:$CONFIG_PORT/oxide/sandbox.json" >/dev/null 2>&1
}
for _ in $(seq 1 30); do
  config_service_ready && break
  kill -0 $PID_CONFIG 2>/dev/null || break
  sleep 1
done
if ! config_service_ready; then
  echo "config-service is not serving /profiles/sandbox.json and /oxide/sandbox.json on :$CONFIG_PORT"
  kill $PID_CONFIG 2>/dev/null || true
  exit 1
fi

# 4. Start all other services in background
# The profile triple is passed explicitly, like PORT: the values are static, and a warm sandbox's
# generated .env.sandbox can predate profile-only boot — sourcing it must not decide whether the
# service can boot at all.
# The claim validity window is widened to 24h of chain time: deadlines are signed against the chain
# clock, which the block ticker warps ~7x wall speed — at the 1h default a registration SIPA funded
# more than ~8 wall-minutes after its claim sweeps into RegistrationController__TermsExpired forever.
(cd "$BACKEND_DIR/account-service" && \
  if [ -f .env.sandbox ]; then set -a; . ./.env.sandbox; set +a; fi; \
  PORT="$ACCOUNT_PORT" \
  CONFIG_PROFILE_URL="http://localhost:$CONFIG_PORT/profiles/sandbox.json" \
  CONFIG_EXPECTED_PROFILE_ID="sandbox" \
  NETWORK="sandbox" \
  OXIDE_ACCOUNT_L1_RPC_URL="${OXIDE_ACCOUNT_L1_RPC_URL:-http://localhost:8545}" \
  OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS="${OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS:-86400}" \
  "${PNPM[@]}" exec tsx app.ts) &
PID_ACCOUNT=$!

(cd "$BACKEND_DIR/resolver-service" && ./run.sh) &
PID_RESOLVER=$!

# 5. Mock TEE/enclave (--with-enclave only) — must be up + registered before the relayer runs
# withdrawals mode, since FleetSigner.connect fails without a registered binding.
if [ "$WITH_ENCLAVE" = "1" ]; then
  # @oxide/tee-enclave, @oxide/oxide-client, and @oxide/l1-contracts export gitignored dest/
  # output. mock-oxide-tee/run.sh builds it too, but registerSandboxEnclave.ts's static imports
  # of those packages resolve at module load — before anything inside the script could trigger a
  # build — so it must already exist here, not just inside run.sh. Idempotent/sentinel-gated: a
  # no-op once built.
  node "$REPO_ROOT/scripts/build-oxide-tee.mjs"

  # Both enclave ports must be up before registration: tee-proxy binds the HTTP port and answers
  # /health immediately WITHOUT probing the enclave behind it, while the enclave binds its TCP
  # port only after Barretenberg CRS init and worker spin-up — minutes on a cold CI runner. A
  # /health-only wait hands registration a live proxy with no backend: 502/ECONNREFUSED.
  wait_enclave() {
    for _ in $(seq 1 "${ENCLAVE_BOOT_SECS:-300}"); do
      if curl -sf "http://localhost:$ENCLAVE_HTTP_PORT/health" >/dev/null 2>&1 &&
        (exec 3<>"/dev/tcp/127.0.0.1/$ENCLAVE_TCP_PORT") 2>/dev/null; then
        return 0
      fi
      sleep 1
    done
    echo "Enclave not ready ($ENCLAVE_HTTP_PORT/health + tcp $ENCLAVE_TCP_PORT) within ${ENCLAVE_BOOT_SECS:-300}s."
    return 1
  }

  # Started at step 0 unless SANDBOX_UP_SERIAL=1 held it back to here.
  if [ -z "$PID_ENCLAVE" ]; then
    echo "Starting mock TEE/enclave..."
    clear_enclave_ports
    (cd "$BACKEND_DIR/mock-oxide-tee" && ./run.sh) &
    PID_ENCLAVE=$!
  fi
  wait_enclave || {
    kill $PID_CONFIG $PID_ACCOUNT $PID_RESOLVER $PID_ENCLAVE 2>/dev/null || true
    exit 1
  }

  echo "Registering enclave..."
  if ! (cd "$BACKEND_DIR" && "${PNPM[@]}" exec tsx scripts/registerSandboxEnclave.ts); then
    # Registration does not retry against the same enclave process: a mid-registration crash can
    # leave a binding on L1 with no L2 consume, and re-registering the same (still-live) keys
    # reverts AlreadyRegistered. Restart the enclave (fresh keys) before one retry.
    echo "Registration failed — restarting the enclave (fresh keys) before one retry..."
    kill "$PID_ENCLAVE" 2>/dev/null || true
    clear_enclave_ports
    (cd "$BACKEND_DIR/mock-oxide-tee" && ./run.sh) &
    PID_ENCLAVE=$!
    wait_enclave || {
      kill $PID_CONFIG $PID_ACCOUNT $PID_RESOLVER $PID_ENCLAVE 2>/dev/null || true
      exit 1
    }
    if ! (cd "$BACKEND_DIR" && "${PNPM[@]}" exec tsx scripts/registerSandboxEnclave.ts); then
      echo "Registration failed twice — exiting. Re-run the launcher to try again."
      kill $PID_CONFIG $PID_ACCOUNT $PID_RESOLVER $PID_ENCLAVE 2>/dev/null || true
      exit 1
    fi
  fi
fi

# 6. Oxide relayer — broadcast L1 operations (withdrawal completion, swap-on-withdraw escrow
# deploys). Withdrawal completion needs the registered enclave. The resolver service sweeps deposits.
RELAYER_MODES="l1-operations"
stop_services() {
  kill $PID_CONFIG $PID_ACCOUNT $PID_RESOLVER $PID_ENCLAVE $PID_RELAYER 2>/dev/null || true
}

# Pin the deposit poll rather than inheriting the upstream default: the e2e sizes its sweep waits
# against this number, and a wait tuned to a value nobody set silently changes on a vendor bump.
(cd "$BACKEND_DIR/oxide-relayer" && NETWORK=sandbox OXIDE_RELAYER_MODES="$RELAYER_MODES" \
  OXIDE_RELAYER_DEPOSIT_POLL_INTERVAL_MS="${OXIDE_RELAYER_DEPOSIT_POLL_INTERVAL_MS:-5000}" \
  "$BACKEND_DIR/oxide-relayer/run.sh") &
PID_RELAYER=$!

# run.sh builds its runtime copy before the relayer process exists — minutes on a cold checkout.
# Steady state does not include it: nothing needs a sweeper until a deposit is funded, and the
# caller reaches that long after this returns (the e2e blocks on the sweeper in its own global
# setup). A short probe still catches a runner that dies on the spot.
RELAYER_BIN="$BACKEND_DIR/oxide-relayer/runtime/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js"
echo "Oxide relayer starting in the background..."
for _ in $(seq 1 6); do
  pgrep -f "$RELAYER_BIN" > /dev/null 2>&1 && break
  kill -0 "$PID_RELAYER" 2>/dev/null || {
    echo "oxide-relayer runner exited during startup" >&2
    stop_services
    exit 1
  }
  sleep 5
done

# run.sh builds the resolver runtime before the process exists, so a refused connection means
# "still building" or "died" and only the pid separates them. sandbox-up.sh derives this deadline
# from its own, so this wait always expires first.
RESOLVER_READY_SECS="${RESOLVER_READY_SECS:-420}"
# A caller that shrinks the outer budget below the 60s sandbox-up.sh subtracts would hand us a
# useless deadline. Take the floor instead of failing a bring-up over it.
[ "$RESOLVER_READY_SECS" -ge 60 ] 2>/dev/null || RESOLVER_READY_SECS=60
echo "Waiting for the resolver on $RESOLVER_PORT (up to ${RESOLVER_READY_SECS}s)..."
RESOLVER_WAIT=0
wait_until_pid "$PID_RESOLVER" "$RESOLVER_READY_SECS" \
  curl -sf -m 3 "http://localhost:$RESOLVER_PORT/health" || RESOLVER_WAIT=$?
case $RESOLVER_WAIT in
  0) ;;
  2)
    echo "resolver-service exited during startup" >&2
    stop_services
    exit 1
    ;;
  *)
    echo "resolver-service did not answer $RESOLVER_PORT within ${RESOLVER_READY_SECS}s" >&2
    stop_services
    exit 1
    ;;
esac

echo ""
echo "All services started ($NETWORK)"
echo "  Config Service    PID: $PID_CONFIG"
echo "  Account Service   PID: $PID_ACCOUNT"
echo "  Resolver Service  PID: $PID_RESOLVER"
if [ -n "$PID_ENCLAVE" ]; then
  echo "  Mock TEE Enclave  PID: $PID_ENCLAVE"
fi
echo "  Oxide Relayer     PID: $PID_RELAYER"
echo ""
echo "Mobile env: EXPO_PUBLIC_NETWORK=sandbox EXPO_PUBLIC_OXIDE_ENV=local"
echo ""
echo "Press Ctrl+C to stop all services"

trap "echo 'Stopping...'; stop_services; exit" SIGINT SIGTERM

# Steady state: every service is started, the resolver answered /health once, and no start-up path
# above can still tear them down. A supervising sandbox-up.sh waits on this before it trusts the
# ports.
if [ -n "${LAUNCHER_READY_FILE:-}" ]; then
  : > "$LAUNCHER_READY_FILE"
fi

wait
