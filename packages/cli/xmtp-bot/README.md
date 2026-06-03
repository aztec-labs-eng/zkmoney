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
| `listen`                           | Stream all incoming messages from the inbox; print text + structured payment summaries. JSON-line output. SIGINT shuts down cleanly.                                                                                                                              |
| `send-payment <tag> <amount>`      | Real Aztec sandbox `transfer_in_private` to `<tag>`'s L2 address (resolved via ens-gateway), followed by the matching verified XMTP metadata. Strict ordering: no XMTP send if the on-chain tx fails.                                                             |

## Options

| Flag / env                                        | Default                              |
| ------------------------------------------------- | ------------------------------------ |
| `--tag <name>` / `XMTP_BOT_TAG`                   | `sandbox-bot`                        |
| `--ens-gateway-url` / `ENS_GATEWAY_URL`           | `http://localhost:5030`              |
| `--address-registry-url` / `ADDRESS_REGISTRY_URL` | `http://localhost:8082`              |
| `--bridge-relayer-url` / `BRIDGE_RELAYER_URL`     | `http://localhost:3457`              |
| `--aztec-node-url` / `AZTEC_NODE_URL`             | `http://localhost:8080`              |
| `--l1-rpc-url` / `L1_RPC_URL`                     | `http://localhost:8545`              |
| `--l1-chain-id` / `L1_CHAIN_ID`                   | `31337`                              |
| `--l1-depositor-private-key` / `L1_DEPOSITOR_PRIVATE_KEY` | Anvil account #1 on sandbox |
| `--l1-token-address` / `L1_TOKEN_ADDRESS`         | fetched from address-registry        |
| `--xmtp-env` / `XMTP_BOT_ENV`                     | `dev` (other: `production`, `local`) |
| `--network` / `NETWORK`                           | `sandbox` (other: `testnet`)         |
| `--home` / `XMTP_BOT_HOME`                        | `~/.obsidion-cli`                    |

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
`send-payment`. If the bot's private balance is short, set
`L1_DEPOSITOR_PRIVATE_KEY` to a Sepolia key that holds the L1 USDC minted by the
deployment; the bot will top itself up through the gateway's CREATE2 deposit
flow before sending.

`XMTP_BOT_JSON=1` switches logging to JSON-per-line (use with `listen`). `XMTP_BOT_DEBUG=1` enables
debug-level logs.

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

`register` stores the bot's stealth deposit keys in `ens-gateway`. `send-payment`
checks the bot's private USDC balance before the tag-to-tag transfer. If the
balance is too low, it:

1. calls `ens-gateway` `GET /deposit-address/:tag` for a fresh CREATE2 address,
2. transfers the shortfall from the configured L1 depositor to that address,
3. polls `GET /deposit-status/:depositAddress` until the gateway/relayer sweep
   and TEE-backed L2 claim complete,
4. re-checks private balance, then sends the XMTP-backed L2 transfer.

The bot also uses `BRIDGE_RELAYER_URL` to call `/relayer-address` during PXE
bootstrap. Without that sender registration, the gateway can report the CREATE2
claim as done while the bot's local PXE still cannot discover the incoming
private note.

On sandbox the depositor key defaults to Anvil account #1, matching the backend
deploy script's test USDC recipient. On testnet, set `L1_DEPOSITOR_PRIVATE_KEY`
or pre-fund the bot's L2 account out of band.

## App Attest bypass

`ens-gateway` requires Apple App Attest in production. For the CLI, run the service with
`APP_ATTEST_ENABLED=false`. The CLI produces a real Schnorr signature over the canonical
register-tag preimage (which now includes `xmtpAddress`), so the core auth path is still exercised;
App Attest is skipped in test mode.

## Tests

```shell
pnpm test
```
