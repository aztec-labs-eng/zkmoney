#!/usr/bin/env bash
# Runs the card e2e through the wallet's code: starts a local network on the port base 22000, runs `walletRun.ts`, and
# stops the network. It uses the Card System repo (CARD_REPO, default the c6-record-2 worktree) for the network setup,
# the services and the L2 client. Start it under the one e2e ticket of the Card System agent:
#   fairlock.sh e2e c6-record-2 'timeout 2700 /data/worktrees/obsidion-wallet/c6-record-2/packages/sdk/scripts/card-e2e/run.sh'
# Postgres must listen on PG_URL (default 127.0.0.1:22432), as for e2e/card/run.sh.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
sdk=$(cd "$here/../.." && pwd)
wallet=$(cd "$sdk/../.." && pwd)
export CARD_REPO=${CARD_REPO:-/data/worktrees/zkmoney-card/c6-record-2}
log=${CARD_LOG_DIR:-$CARD_REPO/e2e/card/logs}
mkdir -p "$log"
stamp=$(date -u +%Y%m%dT%H%M%S)
snapshot=$(mktemp -d "${TMPDIR:-/tmp}/c6r2w-artifacts.XXXXXX")
cp "$CARD_REPO"/contracts/target/*.json "$snapshot"/
# The wallet's Vault artifact must be the one that the Card System compiled: the driver checks that both compute one address.
"$wallet/packages/contracts/scripts/refresh-card-vault.sh" "$snapshot" >/dev/null
(cd "$wallet" && pnpm --filter @obsidion/contracts run build >/dev/null)
export ANVIL_PORT=22545 AZTEC_PORT=22080 AZTEC_NODE_URL=http://localhost:22080 L1_RPC_URL=http://localhost:22545
export CARD_ARTIFACTS=$snapshot CARD_RESULTS=$log/wallet-results-$stamp.json
ports='( sport = :22080 or sport = :22545 or sport = :22880 )'
# Refuse to start on busy ports: then every listener on them after the start is this run's network.
if [ -n "$(ss -ltnH "$ports")" ]; then echo "run.sh: ports 22080/22545/22880 are busy; not starting" >&2; exit 1; fi
setsid aztec start --local-network --node-debug --port 22080 --admin-port 22880 >"$log/wallet-network-$stamp.log" 2>&1 &
net=$!
ours=""
# Stops the process groups that this run started: the setsid group and the groups recorded at start.
stop_network() {
	kill -- -"$net" 2>/dev/null || true
	for pgid in $ours; do kill -- -"$pgid" 2>/dev/null || true; done
	rm -rf "$snapshot"
}
trap stop_network EXIT
for _ in $(seq 1 180); do
	curl -sf -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"node_getNodeInfo","params":[]}' http://localhost:22080 >/dev/null && break
	sleep 2
done
for pid in $(ss -ltnpH "$ports" | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do
	ours="$ours $(ps -o pgid= -p "$pid" | tr -d ' ')"
done
cd "$sdk"
node --conditions=source --import tsx scripts/card-e2e/walletRun.ts 2>&1 | tee "$log/wallet-driver-$stamp.log"
exit "${PIPESTATUS[0]}"
