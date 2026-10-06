# Savings escrow integration map

Read with [HANDOFF.md](./HANDOFF.md). The configuration, valuation, persistence and runtime preparation below are implemented. The browser still mounts the mock; live transfer wiring is unfinished.

## Source revisions inspected

- [Sky design](https://github.com/aztec-labs-eng/oxide/blob/97b5df91b12488111e3d2447453c6a1a831b60f9/yarn-project/experiments/src/sky/README.md) and [runbook](https://github.com/aztec-labs-eng/oxide/blob/97b5df91b12488111e3d2447453c6a1a831b60f9/yarn-project/experiments/src/sky/deploy/RUNBOOK.md), from #1037.
- [Oxide #1074](https://github.com/aztec-labs-eng/oxide/pull/1074), inspected at `32d9c6ab21defc54eb799bfb95661d3046e58f52`.
- [Wallet #2328](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2328), inspected at `df914ad71434296463762f99119f841f400f6f02`.

This draft branch locally incorporates #2328 at the revision above and its #1074 pin. Neither upstream PR was merged on GitHub. Reconcile their final revisions when they land. The stated upstream order is #1074, then #2328 repinned to its merge. The PoC repository was inaccessible to this session; deployment claims from its thread were not independently verified.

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

## Configuration and runtime preparation

Resolve the active profile version's Main and Savings assets by portal pin, using each asset's `manifestUrl` or the primary manifest as fallback. Validate through the shared manifest/config helpers, including mainnet SHA requirements. Both deployments must belong to the intended L1 chain and L2 rollup; do not treat Sky as a newer DAI generation during historical scans.

`config/savingsConfig.ts` selects `assets.sUSDS` with its own manifest/SHA pin, falling back only to the Main manifest URL. `config/env.ts` carries this into runtime configuration. The optional factory comes from `version.contracts.skyEscrowFactory.address` (not the L2-only `boot.snapshot.contracts`). `validateSavingsDeployments` refuses conflicting factories, wrong chain/rollup and repeated Main/Savings tokens. `readSkySavingsBinding` verifies factory portal/underlying bindings and 18-decimal assets on chain. Missing Savings configuration leaves Main working.

`features/earn/skySavingsRuntime.ts` creates the explicit sUSDS TokenService, connects the deployment-specific signer on request, reads an EarnSnapshot and settles a saved move through the destination claimer. It checks the owner's `isCurrent()` callback before account-bound work, coalesces settlement of a move in one runtime and rejects records from different deployment pairs. The composition root must capture the account/network identity in that callback and recreate the runtime on a change. It is not yet mounted or polled by App.tsx.

The design routes stake release/run through DAI and unstake release/run through Sky. #2328 additionally permits `WithdrawalOptions.escrow.broadcaster` to route the escrow run separately. Verify the actual staging topology and use its resolved broadcasters; do not hardcode the dev workaround. Relayers must watch DAI payouts even for the sUSDS portal.

Keep the mock mainnet refusal. Before enabling a real adapter, follow `EARN_SWITCHOVER_CHECKLIST`: activation and sponsored-rail gates, real availability flags, removal of the mock preview flag. Account changes, logout and deployment changes must stop subscriptions and clear the old service instance.

## Saved moves and restoration

`SavingsMoveStore` wraps upstream `SavingsMove` in a versioned record with operation identity and immutable deployment/recovery context. It serializes strict writes, publishes only after persistence, refuses corrupt/newer blobs and rejects repeated operation IDs. All amounts remain strings on disk. Call `create` inside `runBurn`'s callback, after its withdrawal localId exists and before the token signs. Supply an adapter bound to the original account/rollup; the page-global webStorage reads the active scope dynamically and must not be passed directly to long-lived in-flight work.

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


## Staging evidence and immediate next steps

Read on October 6, 2026:

- Preview profile: `https://cdn.staging.zk.money/profiles/v5/current.json`, version `0.23.0`. It has no `assets` map. The profile owner must publish both `DAI` (the Main pin) and `sUSDS`; the shared schema rejects an assets map that omits Main.
- Main portal: `0x12E9Bf217CF5566Bb82253C54400798205E1bE62`.
- Sky portal: `0x125ab92a8d8a15883b37beab1b50802fdf9b9f64` (`v12-sky`).
- Factory from Main's manifest: `0xFd43BAA5A11479496c012517F3C5B8A927ac2c98`. Read-only RPC verified its DAI/SUSDS portal and underlying bindings.
- At Sepolia block `11853718`, 1,000 shares converted to 1,000 assets and `ssr()` was unavailable. This is not evidence of production Sky yield. `readSkySavingsValue` leaves rate unknown.

The addresses above are observations for handoff, not hardcoded runtime defaults. Re-read the live manifests before using them. The CLI PoC currently routes both escrow runs through Main's broadcaster while the release uses the source deployment; confirm this topology with Joe rather than deriving it from the older design text.

Remaining implementation belongs in a real EarnService adapter: live quotes/limits/sponsorship, confirmed fee handling at submit, strict intent creation before burn, source-withdrawal phase mapping, account-scoped polling, settled amount valuation and activity deduplication. Put the real routes behind the activation/sponsored-rail gates before mounting that adapter. Preserve the mock preview until this works.

`settleSavingsMove.onDeposit` now allows the runtime to save the observed deposit before the PXE call. A crash after `store_deposit` succeeds but before the completion write remains unresolved: the SDK documents inbox-index deduplication, so retrying blindly must not be treated as proof of a successful claim. Agree and verify a PXE/on-chain reconciliation API, including restoration after browser-data loss. No funded browser transfer or recovery is claimed complete by this preparation.
