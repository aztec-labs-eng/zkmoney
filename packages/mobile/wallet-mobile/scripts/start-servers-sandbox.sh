#!/bin/bash
# Start all backend services for sandbox development, including the resolver-service and
# oxide-relayer. Deploys the oxide stack AND the Obsidion contract set first when the chain is
# fresh (or --force-deploy). Pass --with-enclave to also start the mock TEE/enclave and register
# it on-chain, enabling withdrawals/TEE-signed sends; without it, deposits (which need no enclave)
# still work.
# Requires: docker (for postgres), aztec sandbox running on localhost:8080

set -e

BACKEND_DIR="$(cd "$(dirname "$0")/../../../backend" && pwd)"
REPO_ROOT="$(cd "$BACKEND_DIR/../.." && pwd)"
NETWORK="sandbox"

WITH_ENCLAVE=0
FORCE_DEPLOY=0
for arg in "$@"; do
  case "$arg" in
    --with-enclave) WITH_ENCLAVE=1 ;;
    --force-deploy) FORCE_DEPLOY=1 ;;
  esac
done

echo "Starting backend services for $NETWORK..."
echo "Backend dir: $BACKEND_DIR"
echo ""

# Backend services import compiled @obsidion/sdk → @obsidion/contracts dist output.
CONTRACTS_DIST="$BACKEND_DIR/../contracts/dist/index.js"
SDK_DIST="$BACKEND_DIR/../sdk/dist/index.js"
if [ ! -f "$CONTRACTS_DIST" ] || [ ! -f "$SDK_DIST" ]; then
  echo "Building @obsidion/sdk (missing compiled contracts/sdk dist)..."
  (cd "$BACKEND_DIR" && pnpm build:sdk)
  echo ""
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
MANIFEST_PATH="$BACKEND_DIR/address-registry/sandbox.json"
NEEDS_DEPLOY=0
if [ ! -f "$MANIFEST_PATH" ] || [ "$FORCE_DEPLOY" = "1" ]; then
  NEEDS_DEPLOY=1
elif ! node -e "const v = require('$MANIFEST_PATH').shared?.nitroValidator; process.exit(v && !/^0x0+$/i.test(v) ? 0 : 1)" 2>/dev/null; then
  echo "Existing sandbox.json predates resolver-service/oxide-relayer/mock-tee support; redeploying."
  NEEDS_DEPLOY=1
fi

# A restarted chain wipes the deployed contracts while sandbox.json survives, so a valid-looking
# manifest can point at a dead deployment. Probe the manifest's portal for L1 code and redeploy
# when it's gone. Skipped when L1 isn't answering — the deploy itself will fail loudly then.
if [ "$NEEDS_DEPLOY" = "0" ]; then
  PORTAL=$(node -e "process.stdout.write(require('$MANIFEST_PATH').versions?.[process.env.OXIDE_VERSION || 'v4']?.current?.portal ?? '')" 2>/dev/null)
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
  (cd "$BACKEND_DIR" && pnpm run oxide:sandbox:deploy)
  echo ""
fi

# 0c. Bootstrap the Obsidion L2 contract set when the chain is fresh or the sandbox slot was never
# filled. Order matters: sandbox never bridges fee-juice into a fresh sponsorFPC, and every other
# contract pays its own deploy through it. run:deploy is idempotent and on sandbox re-checks that
# registry addresses actually exist on-chain, so a rerun self-heals partial deploys.
OBSIDION_VERSION="${OBSIDION_CONTRACTS_VERSION:-0.0.2}"
REGISTRY_PATH="$BACKEND_DIR/address-registry/deployed-contracts.json"
NEEDS_OBSIDION="$NEEDS_DEPLOY"
if [ "$NEEDS_OBSIDION" = "0" ] && \
   ! node -e "process.exit(require('$REGISTRY_PATH')['$OBSIDION_VERSION']?.sponsorFPC?.address?.sandbox ? 0 : 1)" 2>/dev/null; then
  NEEDS_OBSIDION=1
fi
if [ "$NEEDS_OBSIDION" = "1" ]; then
  echo "Deploying Obsidion contracts (version $OBSIDION_VERSION)..."
  (cd "$BACKEND_DIR" && \
    export EMAIL_REGISTRY_URL_SANDBOX="${EMAIL_REGISTRY_URL_SANDBOX:-http://localhost:5010/email}" && \
    pnpm run:deploy -n sandbox --version "$OBSIDION_VERSION" --includes sponsorFPC && \
    pnpm sandbox:fund-sponsor-fpc && \
    pnpm run:deploy -n sandbox --version "$OBSIDION_VERSION")
  echo ""
fi

# 1. Start PostgreSQL
echo "Starting PostgreSQL..."
(cd "$BACKEND_DIR/email-registry" && docker compose up -d 2>/dev/null) || echo "  Docker not available or already running"
(cd "$BACKEND_DIR" && docker compose up -d 2>/dev/null) || echo "  Docker not available or already running"
sleep 2

# 2. Create tables if needed
echo "Ensuring DB tables exist..."
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  npx tsx src/scripts/create_tables.ts 2>/dev/null) || echo "  Tables already exist"

echo ""
echo "Starting services..."
echo "  Email Registry      → localhost:5010"
echo "  Fees Service        → localhost:5040"
echo "  Address Registry    → localhost:8082"
echo "  Account Service     → localhost:5060"
echo "  Resolver Service    → localhost:5070"
if [ "$WITH_ENCLAVE" = "1" ]; then
  echo "  Mock TEE Enclave    → localhost:5071"
fi
echo ""

# Kill any existing processes on these ports (5071/5001 are idempotent even without --with-enclave —
# harmless if nothing is listening, and cleans up a prior --with-enclave run's leftovers)
for port in 5010 5040 5060 8082 5070 5071 5001; do
  lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
done

sleep 1

# 3. Start address registry first — other services fetch L1 addresses from it
(cd "$BACKEND_DIR/address-registry" && \
  PORT=8082 \
  OXIDE_SANDBOX_MANIFEST_PATH="${OXIDE_SANDBOX_MANIFEST_PATH:-sandbox.json}" \
  npx tsx serve.ts) &
PID_ADDR=$!
sleep 2

# 4. Start all other services in background
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_EMAIL=$!

(cd "$BACKEND_DIR/fees" && \
  PORT=5040 NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_FEES=$!

(cd "$BACKEND_DIR/account-service" && \
  if [ -f .env.sandbox ]; then set -a; . ./.env.sandbox; set +a; fi; \
  PORT="${PORT:-5060}" \
  OXIDE_ACCOUNT_L1_RPC_URL="${OXIDE_ACCOUNT_L1_RPC_URL:-http://localhost:8545}" \
  npx tsx app.ts) &
PID_ACCOUNT=$!

(cd "$BACKEND_DIR/resolver-service" && ./run.sh) &
PID_RESOLVER=$!

# 5. Mock TEE/enclave (--with-enclave only) — must be up + registered before the relayer runs
# withdrawals mode, since RemoteTeeSigner.connect fails without a registered binding.
PID_ENCLAVE=""
if [ "$WITH_ENCLAVE" = "1" ]; then
  # @oxide/tee-enclave, @oxide/oxide-client, and @oxide/l1-contracts export gitignored dest/
  # output. mock-oxide-tee/run.sh builds it too, but registerSandboxEnclave.ts's static imports
  # of those packages resolve at module load — before anything inside the script could trigger a
  # build — so it must already exist here, not just inside run.sh. Idempotent/sentinel-gated: a
  # no-op once built.
  node "$REPO_ROOT/scripts/build-oxide-tee.mjs"

  echo "Starting mock TEE/enclave..."
  (cd "$BACKEND_DIR/mock-oxide-tee" && ./run.sh) &
  PID_ENCLAVE=$!
  for i in $(seq 1 30); do
    curl -sf http://localhost:5071/health >/dev/null 2>&1 && break
    sleep 1
  done

  echo "Registering enclave..."
  if ! (cd "$BACKEND_DIR" && npx tsx scripts/registerSandboxEnclave.ts); then
    # Registration does not retry against the same enclave process: a mid-registration crash can
    # leave a binding on L1 with no L2 consume, and re-registering the same (still-live) keys
    # reverts AlreadyRegistered. Restart the enclave (fresh keys) before one retry.
    echo "Registration failed — restarting the enclave (fresh keys) before one retry..."
    kill "$PID_ENCLAVE" 2>/dev/null || true
    lsof -ti:5071 2>/dev/null | xargs kill -9 2>/dev/null || true
    lsof -ti:5001 2>/dev/null | xargs kill -9 2>/dev/null || true
    (cd "$BACKEND_DIR/mock-oxide-tee" && ./run.sh) &
    PID_ENCLAVE=$!
    for i in $(seq 1 30); do
      curl -sf http://localhost:5071/health >/dev/null 2>&1 && break
      sleep 1
    done
    if ! (cd "$BACKEND_DIR" && npx tsx scripts/registerSandboxEnclave.ts); then
      echo "Registration failed twice — exiting. Re-run the launcher to try again."
      kill $PID_EMAIL $PID_FEES $PID_ADDR $PID_ACCOUNT $PID_RESOLVER $PID_ENCLAVE 2>/dev/null || true
      exit 1
    fi
  fi
fi

# 6. Oxide relayer — deposits-only baseline; deposits+withdrawals once the enclave is registered.
RELAYER_MODES="deposits"
if [ "$WITH_ENCLAVE" = "1" ]; then
  RELAYER_MODES="deposits,withdrawals"
fi
(cd "$BACKEND_DIR/oxide-relayer" && NETWORK=sandbox OXIDE_RELAYER_MODES="$RELAYER_MODES" ./run.sh) &
PID_RELAYER=$!

echo ""
echo "All services started ($NETWORK)"
echo "  Email Registry    PID: $PID_EMAIL"
echo "  Fees Service      PID: $PID_FEES"
echo "  Address Registry  PID: $PID_ADDR"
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

trap "echo 'Stopping...'; kill $PID_EMAIL $PID_FEES $PID_ADDR $PID_ACCOUNT $PID_RESOLVER $PID_ENCLAVE $PID_RELAYER 2>/dev/null; exit" SIGINT SIGTERM
wait
