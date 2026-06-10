# Run two independent L1 sweepers

Two standalone sweeper instances, each with its **own L1 EOA**, both pulling
the gateway's `/pending-sweeps` feed and sweeping funded stealth deposits.
They coordinate only through the chain (CREATE2 dedup: one wins each deposit,
the other no-ops). The **claim is unchanged** — the existing bridge-relayer
still claims; these sweepers only do the L1 sweep leg.

See `docs/proposals/decentralized-relayer.md`.

## Prereqs

- An `ens-gateway` running with the `/pending-sweeps` route (this branch).
  Local default port `5030`; staging exposes it at its CloudFront alias.
- **Two distinct, gas-funded** L1 EOAs (one per sweeper instance).
- The L1 addresses (factory / portal / token). Pull the current values from the
  address registry:

```sh
# uses ADDRESS_REGISTRY_URL from your env (.env), network = testnet
curl -s "$ADDRESS_REGISTRY_URL" | jq '.l1Addresses.testnet'
# => { "token": "0x…", "portal": "0x…", "factory": "0x…" }
```

## Shared env

Set these once in each terminal (testnet / Sepolia example — adjust for sandbox):

```sh
export L1_RPC_URL="https://ethereum-sepolia-rpc.publicnode.com"
# Optional: a WebSocket RPC for low-latency funding events. Without it, funding
# detection falls back to HTTP block-polling (still event-style, just slower).
export L1_WS_URL="wss://ethereum-sepolia-rpc.publicnode.com"
export L1_CHAIN_ID="11155111"                  # omit / use LOCAL for anvil sandbox
export GATEWAY_URL="http://localhost:5030"      # or the staging ens-gateway URL
export SWEEP_POLL_INTERVAL_MS="5000"            # reconcile-tick cadence (funding is event-driven)

# Registry is the source of truth for L1 addresses AND the relayer set. With
# this set, you can DROP the FACTORY/PORTAL/TOKEN and RELAYER_SET vars below —
# the sweeper self-configures from it (env still overrides if you set them).
export ADDRESS_REGISTRY_URL="$ADDRESS_REGISTRY_URL"   # e.g. https://addresses.<zone>/addresses/latest.json
export NETWORK="testnet"

# Overrides / local fallback (only needed when the registry lacks them, e.g.
# local sandbox). Pull current addresses with the registry query above.
export FACTORY_ADDRESS="0x…"
export PORTAL_ADDRESS="0x…"
export L1_TOKEN_ADDRESS="0x…"

# Rendezvous: list BOTH sweeper EOAs — the *public addresses* of FUNDED_KEY_A
# and FUNDED_KEY_B below (not the private keys). Each instance derives its own
# rank from this same set, so the two split the deposits instead of racing.
export RELAYER_SET="0x<EOA_A>,0x<EOA_B>"
export STEAL_TIMEOUT_MS="20000"   # a rank-1 backup waits this long before stealing

# If the gateway is behind the CloudFront edge gate, also:
# export RELAYER_HEADERS='{"X-Obsidion-Client":"<secret>"}'
```

## Terminal 1 — sweeper A

```sh
cd packages/backend/bridge-relayer
RELAYER_PRIVATE_KEY="0x<FUNDED_KEY_A>" pnpm start:sweeper
```

## Terminal 2 — sweeper B

```sh
cd packages/backend/bridge-relayer
RELAYER_PRIVATE_KEY="0x<FUNDED_KEY_B>" pnpm start:sweeper
```

## What you should see

- Each instance logs its EOA + `relayerSet=2` at boot, then
  `[funding] watching Transfer on 0x… (ws|poll)` — funding is event-driven; the
  `SWEEP_POLL_INTERVAL_MS` tick is just the reconcile safety net.
- The instant a deposit is funded, **exactly one** instance (the rendezvous
  primary, rank 0) sweeps it:
  `sweeping 0x… as primary (balance=…)` → `swept 0x… tx=0x…`.
- The **other** instance is the backup (rank 1) for that deposit: it holds and
  does nothing — *unless* the primary fails to sweep within `STEAL_TIMEOUT_MS`,
  in which case it steals: `sweeping 0x… as backup#1 (steal after …ms)`.
- Across many deposits the primary role splits ~50/50 by hash, so the two
  instances **share the load** instead of racing. Separate EOAs ⇒ no nonce
  collisions.
- Kill the primary and watch the backup take over a held deposit after
  `STEAL_TIMEOUT_MS`.

## Notes

- Coordination is **rendezvous hashing** (`decentralized-relayer.md §3`): work
  is split deterministically, not raced, so there's no double-sweep gas waste in
  steady state. CREATE2 dedup remains the backstop for the rare genuine race
  (set disagreement / steal-window overlap): the loser's `factory.deploy`
  reverts and it logs `already swept by a peer — skipping`.
- **`RELAYER_SET` here is the *local* fallback.** In a deployed tier the set is
  the single source of truth in the address registry (`relayers[<network>]`,
  fetched via `ADDRESS_REGISTRY_URL`); env is only used when the registry has no
  `relayers` entry (e.g. local sandbox). Omit it entirely (or one EOA) for
  single-instance mode — every deposit ranks 0 and is swept immediately.
- The sweepers never touch L2 and never see `(recipient, sharedSecret)`. They
  consume only the public sweep params from `/pending-sweeps`.
- `MIN_SWEEP_BALANCE` (default `1`) guards against deploying a near-empty
  StealthDeposit (which would burn the single-use address).
```
