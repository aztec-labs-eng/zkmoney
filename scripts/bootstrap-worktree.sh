#!/usr/bin/env bash
# Prepares a checkout for builds, tests and deploys: submodule, install, contract artifacts, a root build target
# (default build:web-deps) and, when asked, the v5 source generation. Laptops, deployctl and the web deploy workflows
# prepare through it; the Oxide periphery workflows build the deployer alone, with `pnpm build:l1-deployer`. Contract
# artifacts and Oxide's forge output are shared across worktrees through caches keyed by their sources and toolchain
# versions, so only the first worktree pays the Noir and Solidity compiles.
#
# usage: pnpm bootstrap [build-target ...]     e.g. pnpm bootstrap build:sdk
# env:   OBSIDION_BUILD_CACHE=<dir>            cache root (default ~/.cache/obsidion-wallet); "off" disables
#        OXIDE_PAT=<token>                     check out Oxide and the card repository over HTTPS with this token
#                                              (CI has no SSH key)
#        OXIDE_REFUND_CIRCUITS=required        extract Oxide's pinned refund circuits; fail without the pins
#        REQUIRE_SOURCE_GENERATIONS=true       fetch the v5 bundle (GH_TOKEN), building it when none is published
set -euo pipefail

ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"
# The Aztec toolchain pinned by `update-versions`, ahead of whatever `aztec-up` last made current.
AZTEC_VERSION=$(grep -o -- '--newVersion v\?[0-9a-zA-Z.-]*' package.json | head -1 | awk '{print $2}' | sed 's/^v//')
for d in "$HOME/.foundry/bin" "$HOME/.aztec/current/bin" "$HOME/.aztec/versions/$AZTEC_VERSION/bin"; do
  [ -d "$d" ] || continue
  # Move an existing entry to the front so the last directory listed wins.
  PATH=":$PATH:"
  PATH=${PATH//":$d:"/:}
  PATH="$d${PATH%:}"
done
# A CI job's Noir compile guard (install-noir-compile-guard.sh) stays in front of the toolchain.
if [ -d "${RUNNER_TEMP:-}/noir-compile-guard" ]; then PATH="$RUNNER_TEMP/noir-compile-guard:$PATH"; fi
export PATH
TARGETS=("$@")
[ ${#TARGETS[@]} -eq 0 ] && TARGETS=(build:web-deps)

# Each phase reports how long it took when the next one starts.
PHASE="" PHASE_START=$SECONDS
step() {
  [ -z "$PHASE" ] || echo "    ${PHASE}: $((SECONDS - PHASE_START))s"
  PHASE=$* PHASE_START=$SECONDS
  echo "==> $*"
}

# Tokens reach only the commands that need them, never install scripts or builds.
oxide_git=()
if [ -n "${OXIDE_PAT:-}" ]; then
  # A header, not the URL: git drops URL credentials on a libcurl with the CVE-2026-94266 fix.
  auth=$(printf 'x-access-token:%s' "$OXIDE_PAT" | base64 | tr -d '\n')
  [ -z "${GITHUB_ACTIONS:-}" ] || echo "::add-mask::$auth"
  oxide_git=(env GIT_CONFIG_COUNT=3
    GIT_CONFIG_KEY_0=url.https://github.com/aztec-labs-eng/.insteadOf GIT_CONFIG_VALUE_0=git@github.com:aztec-labs-eng/
    GIT_CONFIG_KEY_1=http.https://github.com/aztec-labs-eng/oxide.git.extraheader
    GIT_CONFIG_VALUE_1="AUTHORIZATION: basic $auth"
    GIT_CONFIG_KEY_2=http.https://github.com/aztec-labs-eng/zkmoney-card.git.extraheader
    GIT_CONFIG_VALUE_2="AUTHORIZATION: basic $auth")
fi
export -n OXIDE_PAT GH_TOKEN GITHUB_TOKEN

# The submodules must exist before install: pnpm links the vendor/oxide and vendor/zkmoney-card workspace members only if
# they are on disk, and the root `prepare` that checks them out runs after linking. The recursion also checks out the
# card repository's own vendor/oxide, which its vault contract compiles against (@obsidion/card-build).
step "submodules"
# An earlier .gitmodules gave vendor/zkmoney-card `update = none`, and `git submodule init` copied it into .git/config.
if [ "$(git config --get submodule.vendor/zkmoney-card.update)" = none ]; then
  git config --unset submodule.vendor/zkmoney-card.update
fi
${oxide_git[@]+"${oxide_git[@]}"} git submodule update --init --recursive
step "pnpm install"
pnpm install --frozen-lockfile

CACHE_ROOT=${OBSIDION_BUILD_CACHE:-$HOME/.cache/obsidion-wallet}
# build-oxide-tee.mjs skips the forge compile when this directory holds the artifacts and its pin stamp.
OXIDE_L1_DIST=vendor/oxide/dist/l1_contracts
# The inputs that decide the forge output.
forge_key() {
  {
    git -C vendor/oxide rev-parse HEAD
    echo "$AZTEC_VERSION"
    forge --version 2>/dev/null || echo "no-forge"
    git hash-object packages/oxide-build/scripts/build-oxide-tee.mjs packages/oxide-build/package.json pnpm-lock.yaml
  } | git hash-object --stdin | cut -c1-16
}

# An uncommitted vendor/oxide edit is not in the forge key, so it must neither read nor fill the shared caches.
if [ -n "$(git -C vendor/oxide status --porcelain --untracked-files=no)" ]; then
  step "vendor/oxide has local changes: caches off"
  CACHE_ROOT=off
fi

# restore <name> <key> <dir>: copy a cached <dir> into place; fails on a miss.
restore() {
  [ "$CACHE_ROOT" != off ] && [ -d "$CACHE_ROOT/$1/$2/out" ] || return 1
  rm -rf "$3"
  mkdir -p "$(dirname "$3")"
  cp -r "$CACHE_ROOT/$1/$2/out" "$3"
}
store() {
  [ "$CACHE_ROOT" != off ] && [ -d "$3" ] && [ ! -d "$CACHE_ROOT/$1/$2/out" ] || return 0
  mkdir -p "$CACHE_ROOT/$1"
  local tmp dest="${CACHE_ROOT:?}/$1/$2"
  tmp=$(mktemp -d "$CACHE_ROOT/$1/.tmp.XXXXXX")
  cp -r "$3" "$tmp/out"
  # Replace only an incomplete entry: another worktree may have published this key during the copy.
  [ -d "$dest/out" ] || rm -rf "${dest:?}"
  # mv into an entry that exists by now nests tmp inside it.
  mv "$tmp" "$dest" 2>/dev/null || true
  rm -rf "${tmp:?}" "${dest:?}/${tmp##*/}"
}

# Before oxide-build, which runs forge.
FK=$(forge_key)
if [ ! -f "$OXIDE_L1_DIST/.vendor-sha" ] && restore oxide-forge "$FK" "$OXIDE_L1_DIST"; then
  step "oxide forge artifacts: cache hit $FK"
fi

# Sets UNION_ARGS to the filters of one pnpm run that builds every target, so a package two targets
# share builds once. Fails unless every target is a plain filtered build with the same exclusions,
# since an exclusion applies to the whole run.
union_args() {
  local filters filter
  filters=$(node -e '
    const { scripts } = require("./package.json")
    const filters = new Set()
    const exclusions = new Set()
    for (const target of process.argv.slice(1)) {
      const plainBuild = /^pnpm ((?:--filter \x27[^\x27]+\x27 )+)-r --if-present run build$/
      const run = plainBuild.exec(scripts[target])
      if (!run) process.exit(1)
      const own = [...run[1].matchAll(/--filter \x27([^\x27]+)\x27/g)].map((match) => match[1])
      for (const filter of own) filters.add(filter)
      exclusions.add(own.filter((filter) => filter.startsWith("!")).sort().join(" "))
    }
    if (exclusions.size > 1) process.exit(1)
    console.log([...filters].join("\n"))
  ' "${TARGETS[@]}") || return 1
  UNION_ARGS=()
  while IFS= read -r filter; do UNION_ARGS+=(--filter "$filter"); done <<<"$filters"
}

OXIDE_PID=
# oxide-build reads no Obsidion artifact, so it runs alongside the contract steps.
start_oxide_build() {
  OXIDE_LOG=$(mktemp)
  step "oxide-build, in the background (log: $OXIDE_LOG)"
  pnpm --filter @obsidion/oxide-build run build >"$OXIDE_LOG" 2>&1 &
  OXIDE_PID=$!
  # Killed mid-build, it can leave output its next run trusts, so a run that stops early waits.
  trap '[ -z "$(jobs -pr)" ] || { step "waiting for oxide-build before exiting"; wait; }' EXIT
}
targets_build_oxide() {
  local projects
  union_args && projects=$(pnpm "${UNION_ARGS[@]}" ls -r --depth -1 --json) &&
    grep -q '"name": "@obsidion/oxide-build"' <<<"$projects"
}
compile_contracts() {
  start_oxide_build
  # The targets' run builds the contracts' dist; build_contracts.sh's own would race oxide-build.
  SKIP_CONTRACTS_DIST_REBUILD=1 CODEGEN_JOBS=${CODEGEN_JOBS:-4} pnpm build-contracts ${1+"$@"}
  TARGETS=(build:contracts "${TARGETS[@]}")
}

# CI points NOIR_STORE at its .noir-store, so deploys and CI share compiled packages.
NOIR_STORE=${NOIR_STORE:-$CACHE_ROOT/noir}
noir_cache() { env -u GITHUB_OUTPUT -u GITHUB_STEP_SUMMARY AZTEC_VERSION="$AZTEC_VERSION" \
  node .github/scripts/noir-cache.mjs "$@" --store "$NOIR_STORE"; }
# The source key a complete artifact set was built from, stamped by build_contracts.sh, this script, or the CI job that
# compiled a set this checkout downloaded.
NOIR_STAMP=packages/contracts/src/artifacts/target/.noir-store-key
NOIR_KEY=$(noir_cache store-key)
# Compiled Noir packages, cached per package under CI's keys, so only changed packages compile.
if [ "$(cat "$NOIR_STAMP" 2>/dev/null)" = "$NOIR_KEY" ]; then
  step "contract artifacts: current"
  if targets_build_oxide; then start_oxide_build; fi
elif [ "$CACHE_ROOT" = off ]; then
  step "contract artifacts: compiling"
  compile_contracts
else
  out=$(noir_cache restore)
  grep -v '=' <<<"$out" || true
  if grep -qx 'all-hit=true' <<<"$out"; then
    if targets_build_oxide; then start_oxide_build; fi
  else
    read -ra exclude <<<"$(sed -n 's/^exclude-args=//p' <<<"$out")"
    step "contract artifacts: compiling the misses"
    compile_contracts ${exclude[@]+"${exclude[@]}"}
    # The Nix store caches a Nix build; only host builds enter the store that bootstraps without ENABLE_NIX restore.
    [ "${ENABLE_NIX:-0}" = 1 ] || noir_cache save --no-prune
  fi
  # A hit skips build_contracts.sh's VK pinning, so redo it from the restored artifacts.
  if ! grep -qx 'hit-count=0' <<<"$out"; then
    step "contract artifacts: regenerating VK pins"
    # The same 15-minute cap as build_contracts.sh: Barretenberg has hung here before.
    to=$(command -v gtimeout || command -v timeout || true)
    for c in golden_ticket eligibility; do
      ${to:+"$to" 15m} node packages/sdk/scripts/generate-vk.mjs \
        --in "packages/contracts/src/artifacts/target/$c/$c.json" --out packages/core/src/constants/index.ts --circuit "$c"
    done
  fi
  # build_contracts.sh stamps only an unfiltered build; the desktop build rebuilds every contract without it.
  echo "$NOIR_KEY" > "$NOIR_STAMP"
fi
# A build skips codegen for pinned packages, so regenerate the bindings before the check. The stamp holds the inputs
# and bindings of the last run that matched, so an unchanged tree skips the regeneration.
CODEGEN_STAMP=packages/contracts/src/artifacts/target/.codegen-key
CODEGEN_KEY=$({ echo "$NOIR_KEY"; readlink -f "$(command -v aztec)"
  git hash-object packages/contracts/pinned/pins.json packages/contracts/scripts/{codegen.sh,transform-artifact.cjs}
  git ls-files -s packages/contracts/src/artifacts; git status --porcelain packages/contracts/src/artifacts
} | git hash-object --stdin)
if [ "$(cat "$CODEGEN_STAMP" 2>/dev/null)" != "$CODEGEN_KEY" ]; then
  step "contract artifacts: regenerating bindings"
  pnpm codegen
  rm -f codegenCache.json
fi
# A bad cache, a different toolchain or uncommitted contract changes all show up as generated bindings that differ
# from the commit.
step "contract artifacts: drift check"
.github/scripts/assert-no-drift.sh "pnpm build-contracts && pnpm codegen" packages/contracts/src/artifacts
echo "$CODEGEN_KEY" > "$CODEGEN_STAMP"
step "pinned contract class ids"
node packages/contracts/scripts/pinned-contracts.mjs verify

if [ -n "$OXIDE_PID" ]; then
  step "waiting for oxide-build"
  if ! wait "$OXIDE_PID"; then
    tail -40 "$OXIDE_LOG"
    echo "oxide-build failed; full log: $OXIDE_LOG" >&2
    exit 1
  fi
  rm -f "$OXIDE_LOG"
fi

if union_args; then
  step "pnpm ${TARGETS[*]}, as one run"
  pnpm "${UNION_ARGS[@]}" -r --if-present run build
else
  for t in "${TARGETS[@]}"; do
    step "pnpm $t"
    pnpm "$t"
  done
fi
# Only output built from the current pin; a target that skipped oxide-build can leave an older pin's output here.
if [ "$(cat "$OXIDE_L1_DIST/.vendor-sha" 2>/dev/null)" = "$(git -C vendor/oxide rev-parse HEAD)" ]; then
  store oxide-forge "$FK" "$OXIDE_L1_DIST"
fi

# A build that requires source generations fails without the v5 bundle.
if [ "${REQUIRE_SOURCE_GENERATIONS:-}" = true ]; then
  step "v5 source generation"
  v5=0
  GH_TOKEN=${GH_TOKEN:-${GITHUB_TOKEN:-}} pnpm --filter @obsidion/generation-v5 fetch:bundle || v5=$?
  # 2: the release holds no bundle for this checkout's inputs yet.
  if [ "$v5" = 2 ]; then
    V5_AZTEC=$(node -p 'require("./packages/generation-v5/source.json").aztecVersion')
    if [ ! -x "$HOME/.aztec/versions/$V5_AZTEC/bin/aztec" ]; then
      # The installer expects noirup in ~/.nargo and makes its own version current.
      env -u NARGO_HOME "$HOME/.aztec/bin/aztec-up" install "$V5_AZTEC"
      "$HOME/.aztec/bin/aztec-up" use "$AZTEC_VERSION"
    fi
    # Its v5 checkout pulls its own Oxide submodule.
    ${oxide_git[@]+"${oxide_git[@]}"} pnpm --filter @obsidion/generation-v5 build:bundle
  elif [ "$v5" != 0 ]; then
    exit "$v5"
  fi
  pnpm --filter @obsidion/generation-v5 check:bundle
fi
step "done in ${SECONDS}s"
