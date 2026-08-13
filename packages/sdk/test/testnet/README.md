# Testnet SDK E2E Suite (U18)

Manual / pre-merge gate for the Cancel + Speed Up flows. Sandbox can't
exercise the real-block race window (sandbox blocks mine under a second);
testnet's 30-60s window is the minimum environment that actually exercises
R15 joint-state polling, R16 duplicate-nullifier resubmission, and
mempool replace-by-fee.

**Not a CI job.** Testnet is non-deterministic, costs gas, and slow.
Operator-run before merge of any cancel/speedup-touching PR.

## What's gated

| File | Validates | Default |
|---|---|---|
| `cancel-tx.testnet.test.ts` | Setup-only smoke + build-path proveCancel + tightened race (cancel wins) + biased race (cancel wins via fee bump). | smoke runs always; race tests gated on `TESTNET_FULL_CANCEL=1` |
| `speedup-tx.testnet.test.ts` | Same shape: setup smoke + build-path proveSpeedUp + tightened race + biased race + `InvalidMultiplier` rejection. | smoke runs always; race tests gated on `TESTNET_FULL_SPEEDUP=1` |
| `duplicate-nullifier-shape.testnet.test.ts` | Captures the actual node duplicate-nullifier rejection wire shape (post-mine replay). Writes JSON to `test-results/testnet/`. | gated on `TESTNET_DUPLICATE_NULLIFIER_CAPTURE=1` |
| `pending-record-resume.testnet.test.ts` | (Scaffold — `it.todo`.) Process-death recovery: NO_WAIT submit → wallet discarded → fresh wallet + TxLifecycleService over same `IPendingTxStore` → `resumeAll()` reconciles. Lives here but will likely move to front-core (TxLifecycleService is front-core, SDK can't import upward). | n/a — scaffold |
| `packages/mobile/wallet-mobile/test/testnet/xmtp-transfer-lifecycle.testnet.test.ts` | Mobile receiver lifecycle over real Aztec testnet + XMTP dev: sender submits a private token transfer, broadcasts the pre-mine XMTP payload, receiver stores a pending hint, waits for the mined receipt, consumes the offchain event, and promotes the receive row. | gated on `TESTNET_XMTP_TRANSFER_LIFECYCLE=1`; wallet-mobile manual run only |

## Funding model — Obsidion `sponsorFPC`, NOT Aztec `SponsoredFPC`

The test account does NOT need a pre-funded fee-juice balance. All txs
go through the Obsidion-deployed `sponsorFPC`, the same fee path the
mobile wallet uses on testnet. Seeded from the repo's
`packages/backend/address-registry/deployed-contracts.json` ledger —
the deploy tooling's source of truth — so nothing has to be running.

The oxide manifest pointer is required env: the token overlay and the
TEE signer resolve through it.

```bash
export OXIDE_MANIFEST_URL=https://<oxide-env-registry>/staging.json
export OXIDE_VERSION=v5
```

Without the pair, `setupTestnet()` errors out at `beforeAll`.

> **Do NOT use upstream Aztec's `SponsoredFPC`** (sponsored.aztec at
> `0x02a4...`). It is a different FPC with 0 fee juice on testnet, and
> the harness's `completeFeeOptions` monkey-patch deliberately routes
> around it. Verify with `FeeJuiceContract.balance_of_public(addr)` if
> you need to confirm.

## Account keys — fresh per run, no operator setup

`setupTestnet()` generates a fresh K256 signing key + Aztec secret key
via `Fr.random()` on every invocation. The account is deployed via
`sponsorFPC + entrypoint_setup` on the first tx. **No env vars, no
pre-funded keys, no manual onboarding.**

## Running

Pre-req: `OXIDE_MANIFEST_URL` + `OXIDE_VERSION` exported (see above).

```bash
# Always-on smoke tests (~30-60s each — setup tx + build-path prove)
pnpm --prefix packages/sdk vitest run test/testnet/cancel-tx.testnet.test.ts
pnpm --prefix packages/sdk vitest run test/testnet/speedup-tx.testnet.test.ts

# Full race tests (~2-3 min each — opt in)
TESTNET_FULL_CANCEL=1 pnpm --prefix packages/sdk vitest run test/testnet/cancel-tx.testnet.test.ts
TESTNET_FULL_SPEEDUP=1 pnpm --prefix packages/sdk vitest run test/testnet/speedup-tx.testnet.test.ts

# Capture the duplicate-nullifier wire shape (~2 min)
TESTNET_DUPLICATE_NULLIFIER_CAPTURE=1 pnpm --prefix packages/sdk vitest run test/testnet/duplicate-nullifier-shape.testnet.test.ts

# Full mobile XMTP transfer lifecycle (~10-20 min; deploys token + two PXEs + XMTP dev)
TESTNET_XMTP_TRANSFER_LIFECYCLE=1 pnpm --prefix packages/mobile/wallet-mobile exec vitest run test/testnet/xmtp-transfer-lifecycle.testnet.test.ts

# CI / no-network skip
TESTNET_SKIP=1 pnpm --prefix packages/sdk test
```

The default node URL is pinned in `packages/core/src/constants/index.ts`
as `TESTNET_NODE_URL`. Override via `TESTNET_NODE_URL_OVERRIDE` for
forks / staging. `TESTNET_REGISTRY_PATH` overrides the ledger file
(default `packages/backend/address-registry/deployed-contracts.json`).

## Env vars

| Var | Default | Purpose |
|---|---|---|
| `TESTNET_SKIP` | unset | `1` skips every testnet suite. Set in CI. |
| `OXIDE_MANIFEST_URL` / `OXIDE_VERSION` | **required** | The oxide manifest pointer (token overlay + TEE signer). |
| `OXIDE_EXPECTED_GIT_SHA` | unset | Same-sha drift pin for the manifest. |
| `TESTNET_NODE_URL_OVERRIDE` | unset | Override the canonical testnet node URL (forks, staging). |
| `TESTNET_REGISTRY_PATH` | the repo ledger | Override the deployed-contracts.json path. |
| `TESTNET_L1_RPC_URL` | unset | L1 JSON-RPC for the TEE binding (`attachTeeSigner`). |
| `TESTNET_FULL_CANCEL` | unset | `1` opts into the cancel race tests. |
| `TESTNET_FULL_SPEEDUP` | unset | `1` opts into the speedup race tests. |
| `TESTNET_DUPLICATE_NULLIFIER_CAPTURE` | unset | `1` opts into the duplicate-nullifier capture run. |
| `TESTNET_XMTP_TRANSFER_LIFECYCLE` | unset | `1` opts into the wallet-mobile XMTP transfer lifecycle E2E. Uses XMTP `dev` and real Aztec testnet; not part of normal SDK or mobile CI. |

## Variance

Testnet variance is intentional, not a flaw. The biased race tests
deliberately load the dice (cancel/speedup with min-fee original) so
the replacement *should* win in most runs, but a quiet block can still
let the original through. The kernel invariant assertion is
"exactly one of {original, replacement} mines" — that always holds.
Per-test logging records absolute and relative timing (proving
wall-clock, time-to-mine, race window).

Per-run JSON output lives under `test-results/testnet/` (gitignored).

The mobile XMTP lifecycle test has two extra sources of variance: XMTP dev
delivery and the receiver PXE scan catching up after the testnet receipt has a
block number. It intentionally covers only the happy path so failures point at
the transaction/XMTP lifecycle rather than tag-service, ENS, or negative-case
behavior. The sender tag is resolved locally inside the test.

## Tightened race pattern (cancel + speedup full path)

The race tests pre-prove BOTH the original and its replacement
(via `wallet.buildSendRequest` + `proveTxWithProgress`, bypassing
`node.sendTx`), seed `pendingTxStore` with the predicted record, then:

1. Submit original via `provenOriginal.send({ wait: NO_WAIT })`.
2. Sleep 3s.
3. Submit replacement.

This compresses the original→replacement gap from ~12s (proving time
included) to 3s, giving the replacement a real shot at mempool
replace-by-fee. With the priority-fee fix in
`proveCancel`/`proveSpeedUp` (priority pinned to bumped max when
original was empty), the replacement evicts the original deterministically.

## Updating `error-shapes.ts` after a capture

`duplicate-nullifier-shape.testnet.test.ts` runs the matcher locally
against the captured shape and emits a `console.warn` if the matcher
misses. After a capture:

1. Read the logged err shape from
   `test-results/testnet/duplicate-nullifier-shape.json`.
2. Add a regex for the new shape to
   `DUPLICATE_NULLIFIER_MESSAGE_PATTERNS` in
   `packages/front-core/src/core/services/transactions/error-shapes.ts`.
3. Add a positive case to `error-shapes.test.ts` (front-core) so a
   future regression is caught at unit-test time.

If sandbox + testnet shapes diverge, the matcher must accept BOTH —
extend the pattern list, don't replace it.
