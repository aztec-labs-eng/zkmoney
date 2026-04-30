# Testnet SDK E2E Suite (U18)

Manual / pre-merge gate for the Cancel + Speed Up flows. Sandbox can't
exercise the real-block race window (sandbox blocks mine under a second);
testnet's 30-60s window is the minimum environment that actually exercises
R15 joint-state polling, R16 duplicate-nullifier resubmission, and
`TxLifecycleService` pending-record resume.

**Not a CI job.** Testnet is non-deterministic, costs gas, and slow.
Operator-run before merge of any cancel/speedup-touching PR.

## What's gated

| File | Validates |
|---|---|
| `cancel-tx.testnet.test.ts` | Full Cancel: `sendTx` → `proveCancel` → submit → 1Hz poll until terminal. 3× repeat to sample variance. |
| `speedup-tx.testnet.test.ts` | Full Speed Up + recipient-note decryption + sender-balance correctness (R24 payload-replay). |
| `duplicate-nullifier-shape.testnet.test.ts` | Captures the actual node duplicate-nullifier rejection wire shape. **Highest-value finding the suite produces** — sandbox-only matchers shipping to production is a known failure mode. |
| `pending-record-resume.testnet.test.ts` | Process-death recovery: NO_WAIT submit → wallet discarded → fresh wallet + TxLifecycleService over same `IPendingTxStore` → `resumeAll()` reconciles. Validates round-6 BLOCKER #2. |

## Funding model — SponsoredFPC, not L1 fee juice

The test account does NOT need a pre-funded fee-juice balance. All txs
go through the deployed `SponsoredFPC` (sponsored.aztec for testnet),
the same fee path the mobile wallet uses. The only on-chain cost is
gas the FPC sponsors.

If you need a token to transfer (cancel/speedup tests), the harness
faucets / mints it via the standard testnet faucet flow.

## Account keys — fresh per run, no operator setup

`setupTestnet()` generates a fresh K256 signing key + Aztec secret key
via `Fr.random()` on every invocation. The account is deployed via
SponsoredFPC and lives only for the suite's lifetime. **No env vars,
no pre-funded keys, no manual onboarding.** A developer runs the suite
the same way they'd run a sandbox test.

## Running

```bash
# Default — uses TESTNET_NODE_URL from @obsidion/core/constants
pnpm --prefix packages/sdk test:testnet

# Override the node URL (e.g. point at a fork or staging)
TESTNET_NODE_URL_OVERRIDE=https://… pnpm --prefix packages/sdk test:testnet

# CI / no-network skip
TESTNET_SKIP=1 pnpm --prefix packages/sdk test
```

The default node URL is pinned in `packages/core/src/constants/index.ts`
as `TESTNET_NODE_URL`. Override it via `TESTNET_NODE_URL_OVERRIDE` if
you need a fork / staging endpoint.

## Env vars

| Var | Default | Purpose |
|---|---|---|
| `TESTNET_NODE_URL_OVERRIDE` | unset | Override the canonical testnet node URL (forks, staging). |
| `TESTNET_SKIP` | unset | `1` skips every testnet suite. Set in CI. |

No account / fee-juice / FPC env vars. Keys are generated per run;
SponsoredFPC is auto-discovered via `getSponsoredFPCInstance()`.

## Variance

Testnet variance is intentional, not a flaw. Speed Up at 2× may lose to
the original on a quiet block; `proveCancel` may hit a sequencer
slowdown. The assertion is "the joint-state classifier landed on a
*correct* terminal state given what actually happened on chain", not
"speed-up always wins." Use `expect.toBeOneOf(...)` per the plan.

Each test logs absolute and relative timing (proving wall-clock,
time-to-mine, race window) to a file under `test-results/testnet/` so
empirical evidence accumulates across runs.

## Updating `error-shapes.ts` after a capture

`duplicate-nullifier-shape.testnet.test.ts` may surface a wire shape the
default regex matcher accepts but a structured `code` / `name` /
`cause` chain would catch more reliably. After a capture:

1. Read the logged err shape from
   `test-results/testnet/duplicate-nullifier-shape.json`.
2. Update `TESTNET_DUPLICATE_NULLIFIER_MATCHER` in
   `packages/front-core/src/core/services/transactions/error-shapes.ts`
   to match the structured shape.
3. Wire `TxLifecycleService.get(...)` with the testnet matcher when
   running in production against testnet (a deployment-time wire, not
   a test concern).

If sandbox + testnet shapes diverge, the production matcher must accept
BOTH. Don't replace the default — extend it with an OR.

## Implementation status (2026-05-01)

Scaffolding is in place; test bodies are `it.todo`. Operator picking up
this suite must:

1. Fill in `setupTestnet()` (the implementation sketch is in the file).
2. Fill in each `it.todo` body following the inline implementation
   sketches.
3. Add per-test logging to `test-results/testnet/`.
4. Add the `test:testnet` script to `packages/sdk/package.json`:
   ```json
   "test:testnet": "vitest run test/testnet --testTimeout 600000"
   ```
5. Run the suite end-to-end on testnet, capture the duplicate-nullifier
   shape, update `error-shapes.ts` if needed, commit the results
   summary to `test-results/testnet/SUMMARY.md`.
