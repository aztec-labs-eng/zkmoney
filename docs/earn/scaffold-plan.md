> Historical reference: superseded for live integration by [the October 6 escrow integration map](./INTEGRATION.md) and [current handoff](./HANDOFF.md). SIPA routing, fee assumptions and task statuses below are not the current implementation contract.

# Earn scaffold: final plan

> Update 2026-09-30: Harry requested removal of Include cents. Its controls, calculator copy, preference and capability have been removed. This supersedes references to Include cents below; Harry also removed the frequency selector and monthly top-up controls; Add funds is one-time only.

Base: **port-first** (two of three judges; aggregate 111 vs 109), with the lifecycle-first grafts that make the port honest about time and money, and the minimal-diff grafts that protect Wednesday. Every contractError the judges raised is corrected below. Formatting is `.prettierrc` **100 cols, no semicolons**, not 120.

## Goal

A UI that matches the Figma "Earn" section (`11799:68812`, seven desktop frames) and reads from one port, `EarnService`, so Leila's option-3 adapter replaces a mock with **zero UI edits**. The mock runs on `wallet-pr-N.staging.zk.money` behind `VITE_EARN_MOCK_RAIL` and never lies: it declares `capabilities.movesFunds: false`, wears a `Mock rail` pill, and Home is `useBalance().walletBalance` verbatim.

## The port (see the TypeScript block)

Lives in `packages/front-core/src/core/services/earn/` (CLAUDE.md: persistence and non-contract logic → front-core). Shape:

- **Moves** are a `CachedRecordSource<EarnMove>`, so `useCachedRecords` (`front-core/src/hooks/useCachedRecords.ts:8-12`) consumes them unchanged. `EarnMove` carries **no derived state**: `delayed`, `exits`, `fundsLocation`, `stepIndex`, `etaMs` come from the pure `earnMoveView(move, now, health, opts)` at render, mirroring `isWithdrawalDelayed(record, now)` (`WithdrawalTrackingService.ts:153`) and `isStuckSweep` (`sipaStuck.ts`).
- **Position / rate / health** are one `useSyncExternalStore`-shaped `EarnSnapshot` (`getSnapshot/subscribe/refresh`), like `allowanceStore.ts:45-47`. No `homeDebitAtomic`: that was UI arithmetic on Home in disguise.
- **Phases** are `WithdrawalPhase` handed off to `SIPADepositPhase`, plus **`paid`** as the exit-l1 terminal (withdrawal `done` with no claim is not `claimed`). `EARN_TERMINAL_PHASES = claimed | paid | recovered | failed`. Copy is `earnPhaseCopy(kind, phase)` over a partial table per kind, so exit-l1 never needs `released…claimed` rows and stakes never need `paid`.
- **Units**: one rule, stated once in `types.ts`: everything crossing the port is a **base-unit `bigint`**. Adapters convert at the edge (the mock's persisted record and Leila's `WithdrawalRecord.rawAmount` are strings; both map to bigint in `list()`). `features/earn/earnFormat.ts` is the only bigint→display module.
- **Capabilities** decide what renders; the UI never branches on adapter identity. `movesFunds: false` is how the mock says so on screen.
- **Quote** carries `fees` (split exit/arrival), `netAtomic`, `limits` (public, protocol, floor, capacity with `refillMs`, **`sponsorship`** for the two ClaimFPC-sponsored txs), `expectedDurationMs` + `steps`, and `ok`.
- **Not on the port**: `cancel()` (no abort exists on `runBurn`), `rewards[]` (option 3 has no reward events), `kind`, `homeDebitAtomic`, and preferences. `EarnPreferencesStore` (front-core, key `@obsidion/earn/preferences`) holds `includeCents`/`monthlyTopUpAtomic` for the design-review path only, so Leila implements nothing for features the rail cannot run.
- `stake()/exitToL2()/exitToL1()` resolve once the move is recorded and the burn is on its way. **The UI keys nothing on the resolution point** (`runBurn`, `withdrawGateway.ts:264`, resolves at `l2_mined`); sheets close through `OperationHandOff` (`features/operations/OperationHandOff.tsx:36`) exactly like `WithdrawToWalletModal.tsx:56-95`.

Leila's adapter is a projection: filter `WithdrawalStorage` + `SIPADepositStore` by `intent ∈ {"earn-stake","earn-exit"}`, pair by `recipient` like `migrationMatcher`, map the two phase unions (withdrawal `done` → `paid` on exit-l1, → `released` when a SIPA arrival follows), read shares via a second `TokenService` pinned to `skyTuple.l2Token` (`historicTokenContext.ts:37`), and delegate `stake` to a `runBurn` gateway modelled on `runIntraRollupMigration.ts`, reaching `broadcastResolvedSipa` **through `getSipaDepositGateway()`** (`sipaGateway.ts:517`, method at `:1223`). Home stays `useBalance().walletBalance`; the real adapter's move debits it at `l2_mined` on chain.

## State model and copy

Position states from `earnSummary(snapshot, moves, capabilities, now)` (front-core, tested): `unavailable` (service null → `EarnUnavailableCard` "Earn isn't available on this network yet.", Home banner hidden), `hydrating` (Shimmer), `empty`, `funded`, `attention`. In-flight funds are never folded into either headline: the banner shows `On the way to Earn · $1,000.00` / `Leaving Earn · $500.00` summed from moves whose `fundsLocation === "in-transit"`. On the mock the Home line reads `Home balance · $1,250.00 · doesn't change on the mock rail`.

Phase copy (pill / status / money-location note in the `waitingNote.ts` voice / `expected`):

| phase | stake | exit-l2 | exit-l1 |
|---|---|---|---|
| submitting | Pending / Waiting for Aztec confirmation (proving: Proving privately) / "The amount is still in Home." / usually about a minute | same, "…still in Earn." | same |
| l2_mined, awaiting_proven | Moving / Releasing to Ethereum / "The amount has left Home and is not yet in Earn." / usually about 40 minutes | "…has left Earn and is not yet in Home." | same |
| finalizing_l1 | Moving / Releasing to Ethereum / "Ethereum has accepted the move. Waiting for a relayer to send the funds on." / usually about 15 minutes; delayed at 60 min → exits `check-again`, `finalize` | same; `health.sky === "paused"` → "Sky is paused, so this exit waits until Sky resumes." (no raw action) | same; paused + connected wallet = recipient → `raw-susds` |
| released, sweeping | Moving / Converting to savings / "The funds have reached Ethereum. Waiting for a relayer to convert them and send them to Earn." / usually about a minute; stuck at 4 min → `sweep`, `recover` | Converting to DAI, "…send them to Home." | n/a |
| pendingClaim | Crediting / Crediting to Earn / usually about a minute | Crediting to Home | n/a |
| claimed | Added / Added to Earn | Done / Back in Home | n/a |
| paid | n/a | n/a | Paid / "DAI was sent to the address you chose." |
| recoverable / recovered / failed | Needs recovery / Recovered / Failed ("…The amount is still in Home.") | ("…still in Earn.") | same |

Recover copy never says "back to Home": "Recovery sends the DAI to an Ethereum address you choose." Sky-paused exits stall at `finalizing_l1`, never `released`. Terminal rows show `rowTimestamp(endTime)` at once. `durationCopy(ms)`: < 2 min "About a minute", < 20 min "About {n} minutes", else "About an hour".

## Screens → components → port data

| Figma | Component | Reads |
|---|---|---|
| 1/6 Home banner | `HomeScreen.tsx:248-261` (ADAPT) | `useEarnService()`; hidden when null; title `Earn {summary.apyLabel} on your savings`; CSS moves from `earn.css:852-900` to `ui/shell.css` beside `.ww-banner--paylink` |
| 2/4/4b earn-banner | `EarnBalanceCard` (ADAPT) | `summary`, `capabilities`, `walletBalance`; Growth row; `splitTicking` only when `liveEstimate` with `title="Estimated at today's rate, refreshes with the network"`; Include cents disabled + `ComingSoonPill` (`Rows.tsx:157`) unless `centsSweep`; `Mock rail` pill when `!movesFunds`; attention strip; `PrimaryGradientButton title="Add funds" testId="earn-add-funds"` |
| 2 calculator, earnings-card | `EarningsCalculator`, `EarnPreviewCard` (KEEP + `apy` prop; caption "at today's rate"; "First $1.00 in growth") | `summary.apy` |
| 3 Add funds sheet | `EarnSheets.tsx AddFundsSheet` (ADAPT) | `useEarnQuote("stake", amount)`; rows `Leaving Home fee −$0.20`, `Entering Earn fee −$0.35`, `You'll add ≈ $999.45`, `Takes · About an hour` via `ConfirmationSheetDetailRow`; Every month disabled + pill unless `recurring`; CTA under `runOperation({ flow: "earn-stake" })` + `OperationHandOff`; sent `Toast kind="progress"` "Adding $1,000 to Earn. Usually about an hour." |
| 4/4b rewards-history | `EarnHistoryCard` (ADAPT) + `EarnMoveRow` (NEW) | `moves`; pending rows first with `StatusBadge`, subline, exits as buttons; rows keep `Balance transfer` / `Home → Earn` `+$1,000.00` (Earn-side sign) and `Earn → Home` `−$1,000.02`; `No transactions yet`; range kept; the `Total rewards \| Balance value` segment is dropped |
| 5 Withdraw sheet | `WithdrawSheet` (ADAPT) | `quote("exit-l2", sharesAtomic)` with dollars → shares at `sharePriceAtomic` shown `≈`, Token row `≈ 951.23 zk-sUSDS` via `tokenAmount`; `Growth since you added funds`; fee/receive/Takes rows; Max = all shares capped by `limits.maxAtomic` |
| 6 Home Activity rows | `earnActivity.tsx` + `useActivityEntries.tsx` (P1) | `ActivityEntry { id, ts, direction, pending, node: <EarnMoveRow/> }` |

## What changes from Maria's PR

KEEP: `EarnPreviewCard`, `EarningsCalculator`, `earn.css` (tokens instead of hex where touched), route, nav, icon, assets, provenance, `mobileShell.test` order. ADAPT: `EarnScreen`, `EarnBalanceCard`, `EarnHistoryCard`, `EarnSheets`, Home banner. MOVE: `earnMath.ts` → front-core with `apy` parameter (`APY_LABEL` importers: `HomeScreen.tsx:33`, `EarnSheets.tsx:5`, `EarnBalanceCard.tsx:3`, `EarnPreviewCard.tsx:2`); formatters → `earnFormat.ts`. DELETE: `earnLedger.ts`, `useEarn.ts`, `test/earnLedger.test.ts`, `"webwallet.earn"` from `DEVICE_KEYS` (`rollupStorage.ts:22`). NEW gating: `NAV_MAIN`/`NAV_PHONE`/route filtered on `earnEnabled` (`features.ts`), so `next` without the flag ships no Earn. `/earn` stays **out of** `ACTIVATION_GATED` and `SponsoredRailGate` until the real adapter burns (a mock that moves nothing must not raise the activation sheet); the switch-over checklist in `earnGateway.ts` names both.

## Mock adapter

`createMockEarnService(storage, options)` is a **factory** (not a `get(storage, opts)` singleton, which drops later args); `earnGateway.ts` memoizes one per page load. Records persist in its own `RecordStorage` under `"@obsidion/earn/mock-records"` through `webStorage`, never `WithdrawalStorage`/`SIPADepositStore`. Phase is **derived from elapsed time** against a profile on every 1 s tick, so a closed tab does not pause a move and fake timers drive tests. Profiles: `realistic` (≈57 min: 6 s submit stages → 20 s → 40 min → 15 min → 10 s → 50 s → 45 s), `fast` (÷100, ≈35 s; proving still visible), `instant` (0 ms on a `setTimeout(0)` chain, for tests). Scripts (composable, `?earnMock=fast,stalled`, latched to `sessionStorage "webwallet.earnMock"`, also toggled from the on-page `EarnMockPanel`): `stalled`, `stuck-sweep`, `sky-paused` (exits stall at `finalizing_l1`), `cap`, `fail`, `frozen`, `reorg` (demote `claimed` → `pendingClaim` for 30 s), `seeded` (one claimed $1,000 stake), `figma` (turns `centsSweep`/`recurring` on for design review; nothing moves, the panel says so). Fees are **placeholders** (`0.10 + 0.10 + 0.35`, the `dev/demoFixtures.ts` figures, not deployed values); the panel states "Fees are placeholders". Rate fixed at `apy 0.055`; share price grows continuously; cost basis booked at `claimed` so Growth is exact in the mock.

Flag: `earnMockRailEnabled = import.meta.env.VITE_EARN_MOCK_RAIL === "true"`; workflow line `VITE_EARN_MOCK_RAIL: ${{ needs.guard.outputs.target == 'staging' && 'true' || '' }}` (`ci-web-wallet-preview.yml:205` precedent); `env.ts` throws on mainnet beside `resolveAccountServiceTestMode` (`env.ts:162-166`).

## Honesty changes vs the Figma

1. "Move … instantly" → pending rows, `Takes` row, phase ladder, in-flight lines; CTA "Add $1,000 to Earn" (product may keep "Move").
2. "No fee." → split fee rows and floor error "Add at least $1 to cover the fee."
3. Three APYs → one `summary.apyLabel` everywhere, "Rate unavailable" when null, pill title "Sky Savings Rate today. It can change."
4. "Total rewards" / reward rows / segment → one "Growth" figure (`valueAtomic − costBasisAtomic`, "not available on this device" when unknown); no reward rows.
5. Micro-cent ticker → kept only under `liveEstimate`, labeled an estimate, reconciled at each read.
6. Include cents / Every month → rendered, disabled, `ComingSoonPill`; live only under `?earnMock=figma`, where they save a preference and move nothing.
7. Max in dollars → all shares, `≈` at today's price, `limits.maxAtomic`.
8. Home `wallet − principal` → `useBalance().walletBalance` verbatim.
9. "Shows in Activity" → copy ships with the P1 Activity task, not before.
10. Failure states the design lacks: delayed, stuck sweep, Sky paused, frozen portal, interrupted move.
11. "Add money" → "Add funds"; `ⓘ` → `Icon name="info"`.

## Build gate and Thursday cut

Web-wallet resolves `@obsidion/front-core` as `dist/index.js` with no source alias, and the worktree has no `node_modules`. T0 must prove `pnpm --filter @obsidion/front-core build` by Tuesday noon; if it cannot, every `front-core/src/core/services/earn/*` path in the tasks becomes `packages/web-wallet/src/features/earn/port/*` with identical basenames and tests under `packages/web-wallet/test/earnPort*.test.ts`, moved down in the next PR. **Thursday build** = T0–T19 (port, copy, view, summary, mock, hook, gateway, flags, ops vocabulary, banner, sheets, history with `Check again` only, mock panel, tests). P1 (after Thursday) = T20 Activity rows, T21 exit modal, T22 funnel.

## Open questions

See `questionsForLeila`, `questionsForMaria`, `decisionsNeededFromHarry`.