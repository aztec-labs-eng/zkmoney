#!/usr/bin/env bash
# Shared helpers for the sandbox dev-env scripts (sandbox-up/down, start-servers).
# Sourced, never executed. Callers set REPO_ROOT before sourcing, or rely on the
# fallback here (this file lives at $REPO_ROOT/scripts/dev-env/lib.sh).

: "${REPO_ROOT:=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
BACKEND_DIR="$REPO_ROOT/packages/backend"

say() { echo ">>> $*"; }

# Every backend/chain port the sandbox stack binds. 8081 is Metro (mobile only);
# listing it here is harmless on web (nothing binds it) and lets one teardown
# cover both surfaces.
SANDBOX_PORTS=(8080 8081 8083 8545 5001 5060 5070 5071 5090)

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
