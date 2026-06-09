# @obsidion/xmtp-bot

A Node CLI that acts as a persistent second XMTP user for development. Owns its own Aztec sandbox
account, registers a tag in `ens-gateway` (which now owns the XMTP binding as part of the identity
consolidation in `docs/plans/2026-04-20-005-feat-xmtp-identity-consolidation-plan.md`), and can
send/receive DMs — including verified payment metadata backed by real Aztec tag-to-tag transfers.
Lets you exercise the mobile XMTP integration from your Mac without a second device.

See the requirements doc at `docs/brainstorms/2026-04-20-xmtp-test-counterparty-cli-requirements.md`
and the plan at `docs/plans/2026-04-20-004-feat-xmtp-test-counterparty-cli-plan.md`.

## Prerequisites

- Aztec sandbox running (`aztec start --local-network`)
- `ens-gateway` running with `APP_ATTEST_ENABLED=false`
- Node `>= 20.10.0`

## Quick start

```shell
cd packages/cli/xmtp-bot

# First run: generates identity, bootstraps XMTP, and registers the tag
# (xmtpAddress is included in the register-tag body).
pnpm start register

# Leave a listener open in one terminal:
pnpm start listen

# From another terminal or the phone, send to `sandbox-bot`:
pnpm start send-text <phone-tag> "hello phone"
pnpm start send-payment <phone-tag> 100
pnpm start send-bad-metadata <phone-tag> 999
```

## Subcommands

| Command                            | Description                                                                                                                                                                                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `register`                         | Bootstraps the Aztec wallet (mirrors `bridge-relayer` setup), spins up the XMTP client so the address is messageable, then registers the tag with `ens-gateway` carrying `xmtpAddress` in one call. Idempotent. `--fresh` wipes existing identity first. |
| `send-text <tag> <msg>`            | Send a plain XMTP text DM to `<tag>`. Resolves recipient via `ens-gateway` (`/resolve-l2/<tag>` returns the XMTP address alongside the L2 address).                                                                                                      |
| `send-bad-metadata <tag> <amount>` | Send wire-identical metadata without a backing transfer. Exercises the recipient's unverified path on the phone.                                                                                                                                                  |
| `listen`                           | Stream all incoming messages from the inbox; print text + structured payment summaries + QR-handshake connect-backs. JSON-line output. SIGINT shuts down cleanly.                                                                                                 |
| `send-payment <tag> <amount>`      | Real Aztec sandbox `transfer_in_private` to `<tag>`'s L2 address (resolved via ens-gateway), followed by the matching verified XMTP metadata. Strict ordering: no XMTP send if the on-chain tx fails.                                                             |
| `handshake-generate`               | Act as the QR-handshake **sharer**: mint an encrypted connect, render its QR in the terminal, and wait for the scanner's XMTP connect-back (revoking the connect on redeem). `--no-wait` mints + exits, `--no-qr` prints the link only, `--ttl <ms>` sets the connect TTL. |
| `handshake-scan <link>`            | Act as the QR-handshake **scanner**: resolve + decrypt a connect link the app generated, then send the connect-back over XMTP (the sharer adds this bot and revokes its connect).                                                                                       |

## Options

| Flag / env                                        | Default                              |
| ------------------------------------------------- | ------------------------------------ |
| `--tag <name>` / `XMTP_BOT_TAG`                   | `sandbox-bot`                        |
| `--ens-gateway-url` / `ENS_GATEWAY_URL`           | `http://localhost:5030`              |
| `--address-registry-url` / `ADDRESS_REGISTRY_URL` | `http://localhost:8082`              |
| `--aztec-node-url` / `AZTEC_NODE_URL`             | `http://localhost:8080`              |
| `--xmtp-env` / `XMTP_BOT_ENV`                     | `dev` (other: `production`, `local`) |
| `--network` / `NETWORK`                           | `sandbox` (other: `testnet`)         |
| `--home` / `XMTP_BOT_HOME`                        | `~/.obsidion-cli`                    |
| `--paylink-storage-url` / `PAYLINK_STORAGE_URL`   | SDK default (`@obsidion/core` constant) |

When `--network testnet` is set, the Aztec node URL defaults to
`https://rpc.testnet.aztec-labs.com` (override with `--aztec-node-url` /
`AZTEC_NODE_URL` if you run a private node). The backends (`ens-gateway`,
`address-registry`, `bridge-relayer`) are still expected to run locally — start
them with `packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh`.

## Testnet quickstart

```shell
# 1. From repo root, start the backend services in testnet mode.
./packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh

# 2. In another terminal, register the bot against testnet. Use a distinct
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
flow on one phone plus the terminal — no second device. Both sides hit the same `paylinkStorage`
connect store and talk over XMTP, so the bot and the app must agree on `PAYLINK_STORAGE_URL` and the
XMTP env. Neither command bootstraps the Aztec PXE, so they start fast.

> The bot reuses `HandshakeConnectService` (`@obsidion/sdk`) for the encrypted connect and `ConnectBackCodec`
> for the XMTP connect-back — the exact same primitives the mobile app uses. The link/QR format and
> connect version (`1.0:<network>`) mirror the mobile leaf in `wallet-mobile/src/utils/qrPayload.ts`.

### Bot generates, phone scans (tests the app's **scanner** side)

```shell
cd packages/cli/xmtp-bot
# Point at your local connect store + XMTP env if needed (must match the app build).
PAYLINK_STORAGE_URL=http://localhost:5020 pnpm start handshake-generate
```

Mints a connect, prints the `…zk.money/connect#<handle>.<key>` link, renders a **scannable QR** in the
terminal, then waits. Open the app's QR scanner and point it at the terminal QR — the app resolves
the connect, adds the bot as a contact, and sends an XMTP connect-back. The bot prints
`connect-back-received`, revokes the connect (single-use), and exits. Ctrl-C also revokes the connect.

The QR scans best on a **dark-background** terminal. Add `--no-qr` to print the link only, or
`--no-wait` to mint and exit without listening. The connect carries the bot's `l2Address` only if the
wallet has bootstrapped at least once (run `register` first); otherwise the app adds it handle-only.

### Phone generates, bot scans (tests the app's **generate** side + `ConnectBackReceiver`)

In the app, open your QR / "show code" screen so it mints a connect, then grab the link it logs
(`buildConnectLink` output) or decode the on-screen QR with any reader. Feed it to the bot:

```shell
pnpm start handshake-scan 'me.zk.money/connect#<handle>.<key>'
```

The bot resolves + decrypts the connect, prints `connect-resolved`, and sends the connect-back over XMTP
to the sharer's handle. The phone's `ConnectBackReceiver` then adds the bot as a contact and revokes
its connect.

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
