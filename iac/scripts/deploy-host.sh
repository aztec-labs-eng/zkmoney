#!/usr/bin/env bash
# Long-running deploy work for the dev backend tier. Kicked off detached by
# deploy-backend-dev.yml so SSM's IPC heartbeat doesn't get held open for
# 30+ minutes. Writes DEPLOY_OK / DEPLOY_FAILED to STATUSFILE on exit; the
# workflow's poll step reads that + tails LOGFILE.
#
# Env in: REPO_PATH, DEPLOY_REF (already checked out), SERVICES (empty = all)

set -euo pipefail

STATUSFILE=/tmp/obsidion-deploy.status

on_exit() {
  rc=$?
  if [ $rc -eq 0 ]; then
    echo "DEPLOY_OK $(date -u +%FT%TZ)" > "$STATUSFILE"
  else
    echo "DEPLOY_FAILED rc=$rc $(date -u +%FT%TZ)" > "$STATUSFILE"
  fi
}
trap on_exit EXIT

REPO_PATH="${REPO_PATH:-/home/ubuntu/obsidion-wallet}"
SERVICES="${SERVICES:-}"
AZTEC_VERSION=4.3.0-nightly.20260513
NODE_REQUIRED_MAJOR=24

cd "$REPO_PATH"

# Idempotent toolchain fallbacks — cloud-init covers fresh hosts.
if ! command -v aws >/dev/null 2>&1; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y unzip
  curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscliv2.zip
  unzip -q /tmp/awscliv2.zip -d /tmp
  sudo /tmp/aws/install
  rm -rf /tmp/awscliv2.zip /tmp/aws
fi

# /compose/* → .env.dev; NextToken loop handles >10 keys/page.
umask 077
envfile="$REPO_PATH/iac/backend-compose/.env.dev"
: > "$envfile"
next=""
while :; do
  if [ -n "$next" ]; then
    page=$(aws ssm get-parameters-by-path \
      --region eu-west-2 --path /obsidion/dev/compose/ \
      --with-decryption --no-recursive --next-token "$next")
  else
    page=$(aws ssm get-parameters-by-path \
      --region eu-west-2 --path /obsidion/dev/compose/ \
      --with-decryption --no-recursive)
  fi
  echo "$page" | jq -r '.Parameters[] | "\(.Name | split("/") | last)=\(.Value)"' >> "$envfile"
  next=$(echo "$page" | jq -r '.NextToken // empty')
  [ -z "$next" ] && break
done
sudo chown ubuntu:ubuntu "$envfile"
chmod 600 "$envfile"

# Workspace dist/ must exist before compose build (Dockerfile uses --ignore-scripts).
if ! command -v make >/dev/null 2>&1; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y build-essential
fi
if ! command -v node >/dev/null 2>&1 \
  || ! node -e "process.exit(parseInt(process.versions.node.split('.')[0]) >= $NODE_REQUIRED_MAJOR ? 0 : 1)"; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_REQUIRED_MAJOR}.x" | sudo bash -
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs
fi
command -v pnpm >/dev/null 2>&1 || sudo npm install -g pnpm@9.14.4
command -v yarn >/dev/null 2>&1 || sudo npm install -g yarn
if [ ! -x /home/ubuntu/.aztec/current/node_modules/.bin/aztec ]; then
  bash -i -c "VERSION=${AZTEC_VERSION} bash -i <(curl -sL https://install.aztec.network/${AZTEC_VERSION})"
fi

export PATH="/home/ubuntu/.aztec/bin:/home/ubuntu/.aztec/current/bin:/home/ubuntu/.aztec/current/node_modules/.bin:$PATH"
pnpm install --frozen-lockfile

# S3-cached contract artifacts (keyed by .nr sha256 from prepare-contracts) skip ~10 min nargo
# compile. Falls back to local build when CONTRACTS_SHA is unset.
if [ -n "${CONTRACTS_SHA:-}" ] && [ -n "${CONTRACTS_ARTIFACTS_BUCKET:-}" ]; then
  echo "Fetching contracts tarball $CONTRACTS_SHA from S3..."
  aws s3 cp \
    "s3://${CONTRACTS_ARTIFACTS_BUCKET}/artifacts/${CONTRACTS_SHA}.tar.gz" \
    /tmp/contracts-artifacts.tar.gz
  rm -rf packages/contracts/src/artifacts
  mkdir -p packages/contracts/src/artifacts
  tar -xzf /tmp/contracts-artifacts.tar.gz -C packages/contracts/src/artifacts
  rm /tmp/contracts-artifacts.tar.gz
else
  echo "CONTRACTS_SHA not set; falling back to local nargo build (slow)..."
  bash scripts/build_contracts.sh
fi

pnpm --filter @obsidion/sdk build

# ens-gateway reads StealthDeposit bytecode at runtime via loadStealthDepositBytecode();
# `out/` is gitignored and foundry isn't in the base image, so build on host before compose.
if ! command -v forge >/dev/null 2>&1; then
  curl -fsSL https://foundry.paradigm.xyz | bash
  export PATH="/home/ubuntu/.foundry/bin:$PATH"
  /home/ubuntu/.foundry/bin/foundryup
fi
export PATH="/home/ubuntu/.foundry/bin:$PATH"
# forge needs lib/openzeppelin-contracts and lib/forge-std — both git
# submodules. The kickoff `git clone` / `git fetch` doesn't init them.
sudo -u ubuntu git -C "$REPO_PATH" submodule update --init --recursive -- \
  packages/l1-bridge/lib/openzeppelin-contracts \
  packages/l1-bridge/lib/forge-std
( cd "$REPO_PATH/packages/l1-bridge" && forge build )

compose() {
  # Base compose + dev-tier CloudWatch overlay (each container's stdout/stderr
  # ships to /obsidion/dev/<service> via docker's awslogs driver). Layered
  # rather than swapping the base file so local-dev `docker compose up` keeps
  # the json-file driver (no AWS creds needed).
  COMPOSE_PARALLEL_LIMIT=2 docker compose \
    -f "$REPO_PATH/iac/backend-compose/docker-compose.yml" \
    -f "$REPO_PATH/iac/backend-compose/docker-compose.cloudwatch.yml" \
    --env-file "$REPO_PATH/iac/backend-compose/.env.dev" "$@"
}

# bridge-relayer migrates from its own app.ts.
MIGRATE_SERVICES="ens-gateway email-registry"

migrate_for() {
  for svc in "$@"; do
    case " $MIGRATE_SERVICES " in
      *" $svc "*) compose run --rm "$svc" pnpm db:migrate ;;
    esac
  done
}

if [ -n "$SERVICES" ]; then
  targets=$(echo "$SERVICES" | tr "," " ")
  compose build $targets
  migrate_for $targets
  compose up -d --no-deps --wait --wait-timeout 300 $targets
else
  compose build
  migrate_for $MIGRATE_SERVICES
  compose up -d --remove-orphans --wait --wait-timeout 300
fi

docker system prune -f --filter "until=24h" >/dev/null
echo "deploy-ok"
