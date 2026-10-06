# Savings escrow integration map

Read with [HANDOFF.md](./HANDOFF.md). This is an implementation handoff, not a claim that live wiring exists.

## Source revisions inspected

- [Sky design](https://github.com/aztec-labs-eng/oxide/blob/97b5df91b12488111e3d2447453c6a1a831b60f9/yarn-project/experiments/src/sky/README.md) and [runbook](https://github.com/aztec-labs-eng/oxide/blob/97b5df91b12488111e3d2447453c6a1a831b60f9/yarn-project/experiments/src/sky/deploy/RUNBOOK.md), from #1037.
- [Oxide #1074](https://github.com/aztec-labs-eng/oxide/pull/1074), inspected at `32d9c6ab21defc54eb799bfb95661d3046e58f52`.
- [Wallet #2328](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2328), inspected at `df914ad71434296463762f99119f841f400f6f02`.

These are dependency references, not merged dependencies of this preparation. Re-read their final merge revisions before wiring. The stated order is #1074, then #2328 repinned to its merge. The PoC repository was inaccessible to this session; deployment claims from its thread were not independently verified.

## Existing code and upstream seams

Paths below are relative to the repository root. Upstream paths/functions mean #2328/#1074, not necessarily this branch.

| Responsibility | Existing UI/scaffold | Upstream seam and remaining work |
| --- | --- | --- |
| Service composition | `packages/web-wallet/src/features/earn/earnGateway.ts` | Compose a real `EarnService` after resolving both deployments. Keep mock selection isolated. Replace the current page-global memo with account/deployment-scoped lifecycle for real services. |
| Browser config | `packages/web-wallet/src/config/env.ts` (`resolveBootConfig`, `mergeProfileConfig`) | Consume #2328 `versions[id].assets`, optional asset `manifestUrl`, and contract configuration; pass resolved runtime values down without importing config-client into front-core. |
| Token runtime | `packages/front-core/src/hooks/useEarn.tsx` consumes snapshots | Use explicit sUSDS `TokenService.create` and deployment-specific `createOxideTeeSignerSource({ getTuple })`. Resolve Sky's token/enclave separately from DAI. |
| Quotes | `EarnService.quote`, `EarnSheets.tsx`, `useEarnQuote.ts` | Use SDK `quoteSkyReleaseTip` and `quoteSkyEscrowTip`, portal cuts/capacity and share-price reads. Do not hardcode the mock APY or fees. |
| Submission | gateway `runStake` / `runExitToL2`, existing operations flow | Use Oxide `buildSkyEscrowWithdrawal`, `deriveSkyEscrowSalts`, and SDK `WithdrawalOptions.escrow`. Persist the intent before broadcasting; link to the source withdrawal record. |
| Settlement | `EarnService.start`, `refresh`, cached move subscriptions | Drive upstream `settleSavingsMove` from sync with destination-specific claimer; persist its returned record, including unclaimed deposits when `claimError` is present. |
| Recovery | `EarnMoveExit`, `EarnMoveRow.tsx` | SDK `buildSkyEscrowRunCall` / `buildSkyEscrowRecoverCall` provide calls, not the UI/signing/watch flow. Escrow-owned `withdrawInShares` needs additional wiring; #2328 has no dedicated helper for that path. |
| Activity | `useSavingsActivityEntries.tsx`, `EarnHistoryCard.tsx`, `EarnMoveRow.tsx` | Map one move to one transfer. Correlate withdrawal/escrow/deposit so generic feeds do not also show each leg as a separate transaction. |
| Balance/growth | `HomeSavings.tsx`, `EarnBalanceCard.tsx`, `earnSummary.ts` | Read private shares, chain share price and current savings rate. Cost basis and `earningSince` are optional; do not invent them from the current balance. |

## Port mapping

The port is `packages/front-core/src/core/services/earn/types.ts`. Keep base-unit bigint values at this boundary. Upstream `SavingsMove` stores strings; convert at the adapter edge, never through JS Number for money.

| Port value | Evidence/source |
| --- | --- |
| `kind: stake / exit-l2` | Upstream `SavingsMove.direction: in / out`. Direct `exit-l1` is a separate withdrawal path. |
| `inputAtomic` | `SavingsMove.amount`: DAI on stake, sUSDS shares on exit. |
| `recipient` | Per-move escrow; direct L1 withdrawal uses the chosen recipient instead. |
| `submitting → l2_mined → awaiting_proven → finalizing_l1` | Source withdrawal tracking. Never advance live phases using the mock clock. |
| `released` | Confirmed release funded the escrow. Source withdrawal completion alone does not complete the Savings move. |
| `executingEscrow` | Escrow execution pending/being reconciled; destination deposit not yet observed. `hashes.escrowRun` records the execution transaction. |
| `pendingClaim` | Destination deposit exists, `deposit.claimed` is false. A retryable claim error stays pending. |
| `claimed` | Destination claim confirmed. `arrival.settled` and actual credited amounts come from chain evidence. |
| `recoverable / recovered` | Escrow cannot complete / recovery confirmed on L1. Neither restores Main or Savings. |

For stakes, destination `deposit.amount` is shares; for unstakes it is DAI. Record valuation time/share price separately from token amount. Do not reuse the submitted quote as a settled amount.

Fees are `releaseTip + portalCut + (escrowTip ?? 0)` for the supported zero-prover-tip flow. Stake pays the DAI withdrawal cut; unstake pays the DAI deposit cut; the Sky portal takes zero. The release subsidy reduces the release tip; it does not pay the escrow tip. Both tips are in DAI even when the input is shares. Requote and revalidate balances, both portals' limits and sponsorship at submission. If an early-proof/prover fee is later enabled, represent it explicitly before allowing it; the current port does not model it.

The mock retains approximate timers. These are not staging duration measurements or an SLA. Display estimates only when the live adapter has a defensible source.

## Configuration requirements (not implemented here)

Resolve the active profile version's Main and Savings assets by portal pin, using each asset's `manifestUrl` or the primary manifest as fallback. Validate through the shared manifest/config helpers, including mainnet SHA requirements. Both deployments must belong to the intended L1 chain and L2 rollup; do not treat Sky as a newer DAI generation during historical scans.

There is a source discrepancy to resolve with Joe/Mitch: #1037's runbook excludes `skyEscrowFactory` from the manifest and places it in app config; #2328 also parses an optional tuple `skyEscrowFactory`, and the thread says staging added it. Establish the supported precedence explicitly. If both values are present and conflict, refuse to submit rather than guess. Missing Savings config should leave Main working and Savings unavailable.

The design routes stake release/run through DAI and unstake release/run through Sky. #2328 additionally permits `WithdrawalOptions.escrow.broadcaster` to route the escrow run separately. Verify the actual staging topology and use its resolved broadcasters; do not hardcode the dev workaround. Relayers must watch DAI payouts even for the sUSDS portal.

Keep the mock mainnet refusal. Before enabling a real adapter, follow `EARN_SWITCHOVER_CHECKLIST`: activation and sponsored-rail gates, real availability flags, removal of the mock preview flag. Account changes, logout and deployment changes must stop subscriptions and clear the old service instance.

## Saved moves and restoration (design, not a new parallel store)

Use upstream `SavingsMove` as the protocol record after #2328 lands. Do not duplicate its cryptographic fields or escrow encoding. Wrap it in a versioned front-core record with UI identity/timestamps, operation ID, deployment scope and reconciliation metadata.

The store must be scoped to wallet identity, L1 chain, L2 rollup/version and the source/destination deployment pair. Keep enough immutable context to resume older moves after a profile switches: source/destination portal and token, escrow factory, withdrawal executor, broadcaster choices and deployment block anchors. Do not resolve an old move against whichever deployment happens to be current.

Persist the nonce, recipient commitment, route, amounts, committed tips and recovery-account identity before the burn; link the resulting `withdrawalLocalId`/transaction after submission. Use strict writes so storage failure prevents a burn with no durable recovery metadata. Never persist the master secret in this record. Derive salts through `deriveSkyEscrowSalts` when needed.

Serialize reconciliation per move, persist observed deposit before retrying a claim, reconcile previously submitted claims after reload, and confirm before marking completed/recovered. Treat chain reorgs and partially completed submission as resumable states. Keep failed pre-burn intents distinguishable from burns already sent. Separate mock storage (`@obsidion/earn/mock-records`) from the real store permanently.

Deriving salts from the master secret and nonce does not itself rediscover the nonce, route, amounts or deployment. Agree how a restored wallet finds move records (existing withdrawal metadata/rescan or another supported mechanism) before claiming recovery and history survive browser-data loss. Unknown historical earnings/streaks stay unknown.

## Focused acceptance for the eventual integration

1. Real staging Main → Savings → Main, verifying both private balances and one activity row per move, including actual combined fees.
2. Reload after burn, release, deposit and claim submission; each move resumes without a duplicate burn/claim or lost recovery data.
3. Separate manifests and deployment-specific signer/broadcaster selection; absent Savings config still boots Main.
4. Sky pause, full/frozen destination portal, missing relayer execution and failed claim. Confirm funds location and working recovery rather than merely checking status labels.
5. Account/deployment switching and wallet restore; verify isolation and discovery before displaying historical growth.

Contract deployment and fleet/relayer operations belong to the deployment owners. The UI should not expose Sky SIPA deposit addresses. The normal observer does not monitor Sky, so successful browser rendering is not evidence of deployment health.
