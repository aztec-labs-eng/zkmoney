#!/usr/bin/env bash
# Shared helpers for the sandbox dev-env scripts (sandbox-up/down, start-servers).
# Sourced, never executed. Callers may override REPO_ROOT.

: "${REPO_ROOT:=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd)}"
BACKEND_DIR="$REPO_ROOT/packages/backend"
SANDBOX_ENV_DIR="$REPO_ROOT/packages/tooling/sandbox-env"
# The deployer's sandbox resume state and the contracts envelope the sandbox profile is built from.
SANDBOX_DEPLOY_STATE="$REPO_ROOT/packages/tooling/l2-contracts-deployer/.deploy-state/sandbox"

say() { echo ">>> $*"; }

# The oxide relayer's and resolver's state for the sandbox deployment. A redeploy on a fresh chain
# reproduces the l2Token they key it on but not the broadcaster, which the relayer then refuses as a
# deployment mismatch, so every oxide deploy drops it.
drop_oxide_service_state() {
  rm -f "$SANDBOX_ENV_DIR/oxide-relayer/state/"oxide-relayer.*.sqlite3*
  rm -rf "$SANDBOX_ENV_DIR/resolver-service/data"/sandbox-resolver*
}

# One sandbox:up at a time. A second run, such as a preview relaunch fired mid bring-up, would rebuild
# the dists the first is loading and start every service twice, so it waits, then finds the stack up.
# A perl child holds a kernel lock on the file until this shell exits, however it exits, so the
# services the shell starts never inherit it. It watches $$, so call this from the script's main shell.
hold_sandbox_up_lock() {
  local state=""
  exec 8< <(exec perl -MFcntl=:flock -e '
    $| = 1;
    my ($path, $shell) = @ARGV;
    open(my $lock, ">>", $path) or die "$path: $!\n";
    unless (flock($lock, LOCK_EX | LOCK_NB)) { print "busy\n"; flock($lock, LOCK_EX) or die "$!\n" }
    print "locked\n";
    sleep 1 while getppid() == $shell;
  ' "$1/sandbox-up.lock" "$$")
  read -r state <&8 || true
  if [ "$state" = busy ]; then
    say "waiting for the sandbox:up already running"
    read -r state <&8 || true
  fi
  exec 8<&-
  [ "$state" = locked ] || { echo "could not lock $1/sandbox-up.lock"; exit 1; }
}

# Stops the wallet dev server `sandbox-up --wallet` recorded in $1, which leads its own process group,
# only while a member of that group still runs `pnpm dev --strictPort`, starting or serving: the pid
# can be stale and reused, and a server started by hand keeps running. [P] keeps awk off itself.
stop_recorded_wallet() {
  local pidfile="$1/web-wallet.pid" pid
  [ -f "$pidfile" ] || return 0
  pid=$(cat "$pidfile")
  if ps -A -o pgid=,args= | awk -v g="$pid" '$1 == g && /--strict[P]ort/ { f = 1 } END { exit !f }'; then
    say "stopping web wallet dev server"
    kill -- -"$pid" 2>/dev/null || true
  fi
  rm -f "$pidfile"
}

# Prefix for a long-lived service, as in `"${DETACH[@]}" anvil … &`: it runs in a session of its own, so
# the hangup of the terminal or session that started the stack never reaches it. nohup is not
# enough, because node resets SIGHUP to its default at startup. macOS has no setsid(1).
if command -v setsid >/dev/null 2>&1; then
  DETACH=(setsid)
else
  DETACH=(perl -MPOSIX=setsid -e 'setsid(); exec { $ARGV[0] } @ARGV or die "$ARGV[0]: $!\n"')
fi

# account-service on the sandbox profile, in a subshell. Needs ACCOUNT_PORT and CONFIG_PORT.
# The profile triple is passed explicitly, like PORT: the values are static, and a warm sandbox's
# generated .env.sandbox can predate profile-only boot — sourcing it must not decide whether the
# service can boot at all.
# The claim validity window is widened to 24h of chain time: deadlines are signed against the chain
# clock, which the block ticker warps ~7x wall speed — at the 1h default a registration SIPA funded
# more than ~8 wall-minutes after its claim sweeps into RegistrationController__TermsExpired forever.
start_account_service() (
  cd "$BACKEND_DIR/account-service" || exit 1
  if [ -f .env.sandbox ]; then set -a; . ./.env.sandbox; set +a; fi
  PORT="$ACCOUNT_PORT" \
  CONFIG_PROFILE_URL="http://localhost:$CONFIG_PORT/profiles/sandbox.json" \
  CONFIG_EXPECTED_PROFILE_ID="sandbox" \
  NETWORK="sandbox" \
  OXIDE_ACCOUNT_L1_RPC_URL="${OXIDE_ACCOUNT_L1_RPC_URL:-http://localhost:8545}" \
  OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS="${OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS:-86400}" \
  "${PNPM[@]:-pnpm}" exec tsx app.ts
)

start_resolver_service() (
  cd "$SANDBOX_ENV_DIR/resolver-service" && ./run.sh
)

# Every backend/chain port the sandbox stack binds. 5097 serves the sanctions-list fixture; 8081 and
# 8881 are the second rollup destinationRollup.sh starts.
SANDBOX_PORTS=(8080 8083 8545 5001 5060 5070 5071 5090 5097 8081 8881)

# The card services that SANDBOX_CARD=1 starts (vendor/zkmoney-card, e2e/sandbox/start.ts): the health and
# control port, the cardholder API, the card service, the vault registration, the waitlist and the false Reap
# server. One process listens on all of them.
CARD_PORTS=(5110 5111 5112 5113 5114 5115)
SANDBOX_PORTS+=("${CARD_PORTS[@]}")

# The card checkout: SANDBOX_CARD_DIR as an absolute path, or the submodule. A relative SANDBOX_CARD_DIR counts from
# the directory of the command (pnpm keeps it in INIT_CWD). Fails when the directory does not exist.
card_dir() {
  local dir="${SANDBOX_CARD_DIR:-}"
  if [ -z "$dir" ]; then
    echo "$REPO_ROOT/vendor/zkmoney-card"
    return
  fi
  case "$dir" in /*) ;; *) dir="${INIT_CWD:-$PWD}/$dir" ;; esac
  (cd "$dir" && pwd)
}

# The card source that a build and a running card process follow, for the checkout $1: its commit, and a hash of the
# uncommitted changes of the checkout and of its vendor/oxide (the hash of nothing when both are clean). The commit of
# the submodule is its pin in the index, as `git submodule update` reads it, also before the checkout follows a new pin.
card_source_key() {
  local dir="$1" commit
  if [ -n "${SANDBOX_CARD_DIR:-}" ]; then
    commit=$(git -C "$dir" rev-parse HEAD) || return 1
  else
    commit=$(git -C "$REPO_ROOT" rev-parse :vendor/zkmoney-card) || return 1
  fi
  local changes
  changes=$(for repo in "$dir" "$dir/vendor/oxide"; do
    [ -e "$repo/.git" ] || continue
    git -C "$repo" status --porcelain
    git -C "$repo" diff HEAD
  done | cksum | cut -d' ' -f1)
  echo "$commit $changes"
}

# PIDs LISTENING on a port. Deliberately NOT plain `lsof -ti:PORT`: that also
# returns processes with an *established* connection to the port — e.g. a browser
# tab talking to the aztec node on 8080 or the dev server — so killing that list
# takes the user's browser down with the stack. `-sTCP:LISTEN` restricts to the
# servers we actually started.
listeners_on() { lsof -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null || true; }

# Kill the listener(s) on a port: TERM, brief grace, then KILL. label is cosmetic.
kill_port() {
  local port="$1" label="${2:-}"
  local pids
  pids=$(listeners_on "$port")
  if [ -n "$pids" ]; then
    say "stopping ${label:-port $port} (:$port)"
    echo "$pids" | xargs kill 2>/dev/null || true
    sleep 1
    pids=$(listeners_on "$port")
    [ -n "$pids" ] && echo "$pids" | xargs kill -9 2>/dev/null || true
  fi
}

# Kill a process and all its descendants.
kill_tree() {
  local child
  for child in $(pgrep -P "$1"); do kill_tree "$child"; done
  kill "$1" 2>/dev/null || true
}

# 0 if something is LISTENING on the port (used to skip re-spawns on bring-up).
port_in_use() { [ -n "$(listeners_on "$1")" ]; }

# Poll an HTTP URL until it answers 2xx/3xx or tries run out. url, tries, [sleep].
wait_http() {
  local url="$1" tries="$2" nap="${3:-2}"
  for _ in $(seq 1 "$tries"); do
    curl -sf -m 3 "$url" >/dev/null 2>&1 && return 0
    sleep "$nap"
  done
  return 1
}

# Run "$@" every second until it succeeds, while $pid stays alive. pid, seconds, then the command.
# 0 = it succeeded, 1 = ran out of seconds, 2 = the process died. Separating those two is the
# point: a service that died and one still starting both refuse a connection, and only the pid
# tells them apart.
wait_until_pid() {
  local pid="$1" secs="$2"
  shift 2
  local deadline=$(( $(date +%s) + secs ))
  until "$@" >/dev/null 2>&1; do
    kill -0 "$pid" 2>/dev/null || return 2
    [ "$(date +%s)" -lt "$deadline" ] || return 1
    sleep 1
  done
}

# The anvil arguments that fork Ethereum mainnet, into FORK_ANVIL_ARGS: none without
# SANDBOX_L1_FORK_URL, and the pinned block when SANDBOX_L1_FORK_BLOCK names one. Returns 1 on a
# malformed value. It names the variable and never the URL, which may carry an RPC key.
fork_anvil_args() {
  FORK_ANVIL_ARGS=()
  if [ -z "${SANDBOX_L1_FORK_URL:-}" ]; then
    [ -z "${SANDBOX_L1_FORK_BLOCK:-}" ] && return 0
    echo "SANDBOX_L1_FORK_BLOCK is set without SANDBOX_L1_FORK_URL" >&2
    return 1
  fi
  case "$SANDBOX_L1_FORK_URL" in
    http://?* | https://?* | ws://?* | wss://?*) ;;
    *) echo "SANDBOX_L1_FORK_URL must be an http(s) or ws(s) URL" >&2; return 1 ;;
  esac
  FORK_ANVIL_ARGS=(--fork-url "$SANDBOX_L1_FORK_URL")
  [ -n "${SANDBOX_L1_FORK_BLOCK:-}" ] || return 0
  case "$SANDBOX_L1_FORK_BLOCK" in
    *[!0-9]*) echo "SANDBOX_L1_FORK_BLOCK must be a block number" >&2; return 1 ;;
  esac
  FORK_ANVIL_ARGS+=(--fork-block-number "$SANDBOX_L1_FORK_BLOCK")
}

# The scheme and host of an RPC URL, for logs: its userinfo, path and query may carry a key.
rpc_origin() {
  printf '%s\n' "$1" | sed -E 's|^([a-zA-Z][a-zA-Z0-9+.-]*://)([^/?#]*@)?([^/?#]+).*|\1\3|'
}

# Poll every 500ms for $1 seconds, waiting for every listed port to lose its LISTENER, then print
# " port:command" for each port still held and return 1. A killed listener keeps
# the port bound until the kernel reaps it, so a single check right after the kill
# reports ports that are about to clear.
wait_ports_clear() {
  local budget="$1"
  shift
  local naps=$((budget * 2)) port held
  while :; do
    held=""
    for port in "$@"; do
      if [ -n "$(listeners_on "$port")" ]; then held="$held $port"; fi
    done
    if [ -z "$held" ]; then return 0; fi
    if [ "$naps" -le 0 ]; then break; fi
    naps=$((naps - 1))
    sleep 0.5
  done
  for port in $held; do
    printf ' %s:%s' "$port" "$(lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | awk 'NR==2{print $1}')"
  done
  return 1
}
