# @obsidion/xmtp-bot

A Node CLI that acts as a persistent full counterparty for development: the mobile app or the
web wallet can chat with it, send it tokens (which land as spendable balance), and exchange
payment requests — all without a second device. It runs the same front-core inbox pipeline the
real clients run (transfer, connect-back, and payment-request receivers over node adapters), so
exercising the bot exercises the shared code.

Contacts come from the QR/link handshake or Registry forward-resolution; the retired ens-gateway
is not consulted. On sandbox, `register-sandbox` claims the bot's tag in the oxide Registry (anvil
dev keys) so the wallets' sender-tag verification accepts the bot's transfers. Production tag
registration stays retired (App-Attest-gated, device-only).

Plan: `docs/plans/2026-07-30-001-feat-xmtp-bot-web-counterparty-plan.md`. The original charter is
`docs/brainstorms/2026-04-20-xmtp-test-counterparty-cli-requirements.md`.

## Prerequisites

- The sandbox stack up (`cd packages/web-wallet && pnpm sandbox:up`)
- Node `>= 20.10.0`
- Funding: send the bot tokens from any wallet (they arrive spendable), or via the portal rail:
  `cd packages/backend && pnpm sandbox:fund-asserted <botL2> <amountWei>` then paste its
  DEPOSIT_PARAMS into `pnpm start claim-deposit <leafIndex> <amount> <messageSecret>`
  (amounts are atomic — check the token's decimals with `pnpm start balance`)

## Quick start

```shell
cd packages/cli/xmtp-bot

# One-time per sandbox chain: bootstrap the wallet, then claim the tag.
pnpm start balance
pnpm start register-sandbox

# Leave the counterparty running in one terminal (auto-pays capped requests):
pnpm start listen

# Connect from the web wallet: paste this link into it (or scan its my-code the other way):
pnpm start handshake-generate

# From another terminal:
pnpm start send-payment <tag> 5
pnpm start send-request <tag> 5 --note "lunch"
```

## Subcommands

| Command                            | Description                                                                                                                                                                                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `register-sandbox`                 | SANDBOX ONLY: claim the bot's tag in the oxide Registry with public anvil dev keys (hard-refuses chain ≠ 31337). Idempotent. Without it, wallets reject the bot's transfers with `sender-tag-unknown`. |
| `listen [--auto-pay-max <atomic>]` | Run the full counterparty: front-core inbox driver + receivers. Verified transfers land as spendable balance; incoming requests within the cap are auto-paid (send + `request-fulfilled` + transfer message); text and events print as JSON lines. Default cap 1000 whole tokens (decimals-aware), `0` disables. |
| `send-payment <tag> <amount>`      | Real transfer to `<tag>`'s L2 address (contact store first, then Registry forward-resolve), followed by the verified XMTP transfer message. Strict ordering: no XMTP send if the on-chain tx fails. |
| `send-request <tag> <amount>`      | Send a payment request over XMTP (`--note` optional); the fulfilled/declined signal arriving in `listen` flips the local row. |
| `list-requests [--status] [--direction]` | Print payment-request rows from the bot's local store. Incoming rows only appear after `listen` has received them. |
| `send-bad-metadata <tag> <amount>` | Send wire-identical metadata without a backing transfer. Exercises the recipient's unverified path. |
| `balance`                          | Bootstrap the wallet (persists `l2Address` on first run) and print the private balance. |
| `handshake-generate`               | Act as the QR-handshake **sharer**: build an inline-packet connect, render its QR in the terminal, and wait for the scanner's XMTP connect-back. `--no-wait` mints + exits, `--no-qr` prints the link only. Serverless — nothing is uploaded. |
| `handshake-scan <link>`            | Act as the QR-handshake **scanner**: decode a connect link the app generated (locally, no server), then send the connect-back over XMTP (the sharer adds this bot).                                                                                       |

## Options

| Flag / env                                        | Default                              |
| ------------------------------------------------- | ------------------------------------ |
| `--tag <name>` / `XMTP_BOT_TAG`                   | `sandbox-bot`                        |
| `--ens-gateway-url` / `ENS_GATEWAY_URL`           | *(empty — deployed legacy gateway only)* |
| `--config-profile-url` / `XMTP_BOT_CONFIG_PROFILE_URL` | *(unset — registry mode)*       |
| `--address-registry-url` / `ADDRESS_REGISTRY_URL` | `http://localhost:8082` *(registry mode only)* |
| `--aztec-node-url` / `AZTEC_NODE_URL`             | `http://localhost:8080`              |
| `--l1-rpc-url` / `L1_RPC_URL`                     | per-network default                  |
| `OXIDE_MANIFEST_URL` *(registry mode only)*       | derived from the registry URL        |
| `OXIDE_MANIFEST_VERSION` *(registry mode only)*   | `v4`                                 |
| `--xmtp-env` / `XMTP_BOT_ENV`                     | `dev` (other: `production`, `local`) |
| `--network` / `NETWORK`                           | `sandbox` (other: `testnet`)         |
| `--home` / `XMTP_BOT_HOME`                        | `~/.obsidion-cli`                    |

### Two modes

Setting a profile URL switches the bot from the address registry to a config document. It then takes
the node URL, L1 RPC, chain id, oxide pointer and XMTP env from that document, and `--address-registry-url`
becomes an error rather than a silently-ignored flag.

Overrides apply to **endpoints**, not to **identity**. An RPC URL or node URL is local
infrastructure — your own key, a local anvil — so `--l1-rpc-url` and `--aztec-node-url` still win over
the document. The oxide manifest pointer and the L1 chain id say *which deployment this is*, so in
profile mode they come from the document and nothing overrides them: an env var that could move the
pointer would recreate the split the single-pointer rule prevents, and would strand the
`expectedGitSha` that only describes the manifest it shipped with. To point at a different manifest on
sandbox, edit the sandbox profile — the document stays the single knob.

Unset, everything resolves exactly as before, including deriving the oxide manifest URL from the
address-registry URL when `OXIDE_MANIFEST_URL` is not given.

`XMTP_BOT_CONFIG_EXPECTED_PROFILE_ID` is an optional assertion — when set, a document whose
`profileId` differs is refused; when unset there is no check, since pointing the CLI at a document by
URL is itself the intent. `XMTP_BOT_CONFIG_VERSION` pins a version instead of following the highest.

The CLI auto-loads `.env` files from the repo root, `packages/wallet-web/`, `packages/mobile/wallet-mobile/`, and the current working directory. Frontend-public names are accepted as fallbacks too: `EXPO_PUBLIC_ENS_GATEWAY_URL` / `VITE_ENS_GATEWAY_URL`, `EXPO_PUBLIC_ADDRESS_REGISTRY_URL` / `VITE_ADDRESS_REGISTRY_URL`, and `EXPO_PUBLIC_AZTEC_NODE_URL` / `VITE_AZTEC_NODE_URL`. Explicit flags and unprefixed env vars still take precedence.

When `--network testnet` is set, the Aztec node URL defaults to
`https://v4.testnet.rpc.aztec-labs.com` (override with `--aztec-node-url` /
`AZTEC_NODE_URL` if you run a private node). Backend URLs come from the env fallbacks above; without them, the CLI falls back to local development services.

## Testnet quickstart

```shell
# 1. Make sure the repo / wallet-web env points at the desired staging services.

# 2. Register the bot against testnet. Use a distinct
#    --tag so identity files for sandbox vs testnet stay separate.
cd packages/cli/xmtp-bot
pnpm start --network testnet --tag testnet-bot register

# 3. Leave a listener open and/or send a payment.
pnpm start --network testnet --tag testnet-bot listen
pnpm start --network testnet --tag testnet-bot send-payment <phone-tag> 1
```

Sends take noticeably longer than on sandbox because the PXE has the prover
**enabled** for testnet (real proofs are required). Expect tens of seconds per
`send-payment`. Funding via `bridge.drip_to_private` only works if your testnet
deployment uses a bridge that permits open drips — otherwise the bot needs to
be funded manually from the mobile wallet to its L2 address (printed on first
`register`).

`XMTP_BOT_JSON=1` switches logging to JSON-per-line (use with `listen`). `XMTP_BOT_DEBUG=1` enables
debug-level logs.

## QR contact-handshake testing

The bot can play **either side** of the QR / link contact handshake so you can exercise the whole
flow on one phone plus the terminal — no second device. The handshake is **serverless**: the whole
packet rides inline in the link fragment, so there is no connect store and the only shared
infrastructure is the XMTP env. Neither command bootstraps the Aztec PXE, so they start fast.

> The bot **mirrors** the inline CBOR codec (`encodeInline` / `decodeInline`) and link helpers from
> the mobile app, guarded by a committed golden vector
> (`packages/front-core/test/handshake/fixtures/inline-golden-vector.json`) so the two stay
> byte-for-byte in sync. The XMTP connect-back uses the same `ConnectBackCodec`. The link/QR format
> and connect version (`1.0:<network>`) mirror `wallet-mobile/src/utils/qrPayload.ts`.

### Bot generates, phone scans (tests the app's **scanner** side)

```shell
cd packages/cli/xmtp-bot
# Point at the XMTP env if needed (must match the app build).
pnpm start handshake-generate
```

Builds an inline-packet connect, prints the `…zk.money/connect#<packet>` link, renders a **scannable
QR** in the terminal, then waits. Open the app's QR scanner and point it at the terminal QR — the app
decodes the packet, adds the bot as a contact, and sends an XMTP connect-back. The bot prints
`connect-back-received` and exits. There is no server blob, so nothing is revoked.

The QR scans best on a **dark-background** terminal. Add `--no-qr` to print the link only, or
`--no-wait` to mint and exit without listening. The packet carries the bot's `l2Address` only if the
wallet has bootstrapped at least once (run `register` first); otherwise the app adds it handle-only.

### Phone generates, bot scans (tests the app's **generate** side + `ConnectBackReceiver`)

In the app, open your QR / "show code" screen so it mints a packet, then grab the link it logs
(`buildHandshakeLink` output) or decode the on-screen QR with any reader. Feed it to the bot:

```shell
pnpm start handshake-scan 'me.zk.money/connect#<packet>'
```

The bot decodes the packet locally, prints `connect-resolved`, and sends the connect-back over XMTP
to the sharer's handle. The phone's `ConnectBackReceiver` then adds the bot as a contact.

> **Optional dependency.** The terminal QR uses the `qrcode` package. If it isn't installed the
> command still prints the link and warns instead of rendering — run `pnpm install` (it's declared
> in this package's `package.json`).

## Identity persistence

The CLI stores its identity at `<home>/<tag>.json` and the XMTP encrypted SQLite at
`<home>/<tag>.db3`. Re-running without `--fresh` reuses the same inbox — the phone sees one stable
test contact across sessions.

> **`--fresh` warning.** XMTP enforces a 10-installation cap per inbox. Each `--fresh` cycle on the
> same Aztec secret consumes one installation slot. Use sparingly.

## Aztec wallet bootstrap

Same path as `packages/backend/bridge-relayer/`:
`ObsidionWalletBackend.create(node, { proverEnabled: false })` (in-process PXE), deterministic
Schnorr admin account derived from the CLI's secret with `salt = Fr.ONE`, and a sponsor FPC chosen
by:

1. **Our deployed `sponsorFPC`** (preferred) — fetched from `address-registry` via
   `ContractService`, registered on the PXE, used via `ObsidionFeeJuicePaymentMethod`. Same FPC the
   wallet itself uses.
2. **Aztec Labs' default `SponsoredFPC`** — fallback only when the registry has no entry. Mirrors
   the `setupFeePaymentMethod` behavior in `packages/backend/src/deploy.ts`.

The PXE data directory is `pxe-{rollupAddress}` in the CWD (matches the relayer). After a sandbox
restart the rollup address changes, so a fresh PXE dir is created — no manual cleanup.

## Funding

`send-payment` calls `ensureFunded` which dispatches
`obsidionTokenBridge.drip_to_private(amountAtomic)` against the bridge address fetched from
`address-registry` — the same code path the mobile wallet's `useFaucet` hook uses. If the bridge
address isn't in the registry, the CLI warns and continues; the operator can faucet manually from
the mobile wallet to the L2 address logged on first `register`.

## App Attest bypass

`ens-gateway` requires Apple App Attest in production. For the CLI, run the service with
`APP_ATTEST_ENABLED=false`. The CLI produces a real Schnorr signature over the canonical
register-tag preimage (which now includes `xmtpAddress`), so the core auth path is still exercised;
App Attest is skipped in test mode.

## Tests

```shell
pnpm test
```
