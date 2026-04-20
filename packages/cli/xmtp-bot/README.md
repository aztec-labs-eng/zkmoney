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
# (xmtpAddress + xmtpInboxId are included in the register-tag body).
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
| `register`                         | Bootstraps the Aztec wallet (mirrors `bridge-relayer` setup), spins up the XMTP client to obtain an `inboxId`, then registers the tag with `ens-gateway` carrying `xmtpAddress` + `xmtpInboxId` in one call. Idempotent. `--fresh` wipes existing identity first. |
| `send-text <tag> <msg>`            | Send a plain XMTP text DM to `<tag>`. Resolves recipient via `ens-gateway` (`/resolve-l2/<tag>` returns the XMTP binding alongside the L2 address).                                                                                                               |
| `send-bad-metadata <tag> <amount>` | Send wire-identical metadata without a backing transfer. Exercises the recipient's unverified path on the phone.                                                                                                                                                  |
| `listen`                           | Stream all incoming messages from the inbox; print text + structured payment summaries. JSON-line output. SIGINT shuts down cleanly.                                                                                                                              |
| `send-payment <tag> <amount>`      | Real Aztec sandbox `transfer_in_private` to `<tag>`'s L2 address (resolved via ens-gateway), followed by the matching verified XMTP metadata. Strict ordering: no XMTP send if the on-chain tx fails.                                                             |

## Options

| Flag / env                                        | Default                              |
| ------------------------------------------------- | ------------------------------------ |
| `--tag <name>` / `XMTP_BOT_TAG`                   | `sandbox-bot`                        |
| `--ens-gateway-url` / `ENS_GATEWAY_URL`           | `http://localhost:5030`              |
| `--address-registry-url` / `ADDRESS_REGISTRY_URL` | `http://localhost:8082`              |
| `--aztec-node-url` / `AZTEC_NODE_URL`             | `http://localhost:8080`              |
| `--xmtp-env` / `XMTP_BOT_ENV`                     | `dev` (other: `production`, `local`) |
| `--network` / `NETWORK`                           | `sandbox`                            |
| `--home` / `XMTP_BOT_HOME`                        | `~/.obsidion-cli`                    |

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
