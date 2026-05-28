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

# Initialize the vendor/oxide submodule before ANY downstream build step.
# Needed by:
#   - scripts/build_contracts.sh (Noir compile reads vendor/oxide/noir-projects)
#   - Dockerfile.service (pnpm install resolves vendor/oxide/yarn-project/* as
#     workspaces per pnpm-workspace.yaml)
# OXIDE_SUBMODULE_PAT comes via setsid env from the workflow kickoff. Without
# it, vendor/oxide stays empty and the docker build fails on missing workspace
# package.jsons. Credential rewrite keeps the PAT out of any committed/persisted
# git config.
if [ -n "${OXIDE_SUBMODULE_PAT:-}" ]; then
  sudo -u ubuntu git -C "$REPO_PATH" \
    -c "url.https://${OXIDE_SUBMODULE_PAT}@github.com/aztec-labs-eng/.insteadOf=https://github.com/aztec-labs-eng/" \
    submodule update --init --recursive vendor/oxide
else
  echo "::warning::OXIDE_SUBMODULE_PAT not set — skipping vendor/oxide submodule init. Builds that depend on it will fail."
fi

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

# Toolchain bootstrap — idempotent. node/pnpm/yarn aren't strictly required
# by this script anymore (Dockerfile.service does pnpm install + sdk build
# inside the image as of the 3-stage rewrite), but keep them around so the
# aztec installer + any ad-hoc operator commands on the box still work.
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

# S3-cached contract artifacts (keyed by .nr sha256 from prepare-contracts) skip ~10 min nargo
# compile. Falls back to local build when CONTRACTS_SHA is unset. The resulting tree at
# packages/contracts/src/artifacts/ rides into Dockerfile.service stage 2 via the COPY of
# packages/ (it's the one piece of pre-build state Docker can't generate itself — needs nargo).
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

# `pnpm install` + `pnpm --filter @obsidion/sdk build` used to run here on
# the host to populate packages/*/dist/, which then got COPY'd into Docker
# stage 2. That mutated packages/ between deploys, which busted Docker's
# layer cache for every service on every run — turning "nothing changed"
# deploys into 25-30 min image rebuilds.
#
# As of the Dockerfile 3-stage rewrite (deps / build / runtime), the SDK
# chain compiles inside the `build` stage. The cache key for that stage
# only changes when source under packages/{core,contracts,sdk,front-core,
# l1-bridge,proving-progress} actually changes. A "nothing changed" deploy
# now hits the cache and skips re-building entirely.
#
# `pnpm install` (WITHOUT the sdk build step) was re-added on 2026-05-28
# for forge build below. Post-oxide-merge, packages/l1-bridge/foundry.toml
# remappings resolve `@oz/`, `@aztec/`, etc. through
# `node_modules/@aztec/l1-artifacts/l1-contracts/lib/openzeppelin-contracts/...`
# — that path requires `pnpm install` to extract from the npm tarball.
# Cache impact: zero. `**/node_modules` is in iac/backend-compose/.dockerignore,
# so the host's node_modules never enters Docker's build context. The host's
# install is purely transient for the forge build's use.
# --ignore-scripts skips postinstall hooks that could mutate files outside
# of node_modules and bust the Docker cache.
sudo -u ubuntu pnpm -C "$REPO_PATH" install --frozen-lockfile --ignore-scripts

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
  #
  # BuildKit explicitly enabled because Dockerfile.service uses --mount=type=cache
  # and --mount=type=bind in RUN statements. Default in Docker 23+ + compose v2,
  # but pinning here avoids surprises if the host's docker rolls back.
  DOCKER_BUILDKIT=1 \
  COMPOSE_DOCKER_CLI_BUILD=1 \
  COMPOSE_PARALLEL_LIMIT=4 \
    docker compose \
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

# Classic docker prune handles stopped containers, dangling images, unused
# networks. Volumes (pgdata, paylink-data) are intentionally preserved.
docker system prune -f --filter "until=24h" >/dev/null

# BuildKit caches (per-image layer cache + `--mount=type=cache` mounts like
# pnpm-store) live in a separate storage area and are NOT touched by
# `docker system prune`. Without this, the pnpm-store cache + cold deps-
# stage layers grow unbounded across deploys. 72h retention keeps the cache
# warm across a few days of consecutive deploys, then ages out — long
# enough to absorb a weekend without re-downloading every dependency.
docker builder prune -f --filter "until=72h" >/dev/null

echo "deploy-ok"
