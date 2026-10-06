> Historical reference: superseded for live integration by [the October 6 escrow integration map](./INTEGRATION.md) and [current handoff](./HANDOFF.md). SIPA routing, fee assumptions and task statuses below are not the current implementation contract.

# Earn scaffold: task list (from the design pass)

> Update 2026-09-30: Harry requested removal of Include cents. Its controls, calculator copy, preference and capability have been removed. This supersedes references to Include cents below; Harry also removed the frequency selector and monthly top-up controls; Add funds is one-time only.

T0 and T20–T22 are out of the Thursday cut. Status is tracked in HANDOFF.md.

## T0 Prove the front-core build in the worktree, or declare the fallback path

- depends on: none
- files: packages/front-core/package.json, packages/web-wallet/vitest.config.ts

Run `pnpm install` at the repo root, then `pnpm --filter @obsidion/front-core build` and `pnpm --filter @obsidion/web-wallet typecheck`. Web-wallet resolves `@obsidion/front-core` as `dist/index.js` (front-core/package.json:4) with no vitest/tsconfig source alias (only `@obsidion/web-ds` and `virtual:baked-config-profile` are aliased), so nothing in front-core is visible to web-wallet until the build runs. If the build cannot be made to pass by Tuesday 12:00, post the decision in the task log: every path `packages/front-core/src/core/services/earn/<file>` in T1–T7 becomes `packages/web-wallet/src/features/earn/port/<file>` with identical basenames, `packages/front-core/src/hooks/useEarn.tsx` becomes `packages/web-wallet/src/features/earn/port/useEarn.tsx`, and front-core tests move to `packages/web-wallet/test/earnPort<Subject>.test.ts`. Do not change formatting: `.prettierrc` is printWidth 100, semi false.

**Acceptance:** Either both commands exit 0 in the worktree and a `front-core:watch`/build step is documented in the PR body, or the fallback decision is posted before T1 starts and all later tasks use the fallback paths.

## T1 Write the Earn port types and barrel in front-core

- depends on: T0
- files: packages/front-core/src/core/services/earn/types.ts, packages/front-core/src/core/services/earn/index.ts, packages/front-core/src/core/services/index.ts

Create `types.ts` verbatim from the portInterface block (`EarnMoveKind`, `EarnMovePhase` incl. `paid`, `EARN_TERMINAL_PHASES`, `EARN_PHASES_BY_KIND`, `EarnStage`, `EarnExitStage`, `EarnFees`, `EarnArrival`, `EarnMoveHashes`, `EarnMove` with no `delayed`/`exits`, `EarnToken`, `EarnRate`, `EarnPosition`, `EarnHealth`, `EarnCapabilities` incl. `movesFunds`, `EarnLimitCheck` incl. `sponsorship`, `EarnDurationStep`, `EarnQuote`, `EarnMoveExit`, `EarnSnapshot` with no `homeDebitAtomic`, `EarnActionOptions`, `EarnExitOptions`, `EarnService extends CachedRecordSource<EarnMove>`). Import `CachedRecordSource` from `../../../hooks/useCachedRecords`. State the bigint-at-the-boundary rule once in the file docblock. `index.ts` is an explicit named-export barrel like `bridge/index.ts`; add `export * from "./earn"` to `services/index.ts`. Terse comments, US spelling, 100 cols.

**Acceptance:** `pnpm --filter @obsidion/front-core build` passes; `import { EarnService, EARN_TERMINAL_PHASES } from "@obsidion/front-core"` typechecks from web-wallet after the build.

## T2 Phase copy table, steps ladder and duration copy

- depends on: T1
- files: packages/front-core/src/core/services/earn/earnCopy.ts, packages/front-core/src/core/services/earn/earnSteps.ts, packages/front-core/test/services/earn/earnCopy.test.ts

`earnCopy.ts`: `earnPhaseCopy(kind, phase)` over a `Partial<Record<EarnMovePhase, EarnPhaseCopy>>` per kind (throw on a pair absent from `EARN_PHASES_BY_KIND`), with the exact strings from the design doc table: pills Pending/Moving/Crediting/Added/Done/Paid/Needs recovery/Recovered/Failed; statuses "Waiting for Aztec confirmation", "Releasing to Ethereum", "Converting to savings" (stake) / "Converting to DAI" (exit-l2), "Crediting to Earn" / "Crediting to Home", "Added to Earn", "Back in Home", "Paid"; `proving: "Proving privately"`; notes in the `waitingNote.ts` voice ("The amount is still in Home.", "The amount has left Home and is not yet in Earn.", exit variants with Earn/Home swapped, "DAI was sent to the address you chose."); `expected` strings "usually about a minute" / "usually about 40 minutes" / "usually about 15 minutes"; `delayedNote` "It's taking longer than usual, so you can send that transaction yourself." on `finalizing_l1`; `EARN_DELAYED_SUBLINE = "Taking longer than usual"`; `EARN_RECOVER_NOTE`; `durationCopy(ms)` thresholds (< 2 min "About a minute", < 20 min "About {n} minutes", else "About an hour"); `apyLabel(apy)` → "5.5% APY". `earnSteps.ts` mirrors `bridge/withdrawalSteps.ts`: stake [Sent on Aztec, Releasing to Ethereum, Converting to savings, Added to Earn], exit-l2 [..., Converting to DAI, Back in Home], exit-l1 [Sent on Aztec, Releasing to Ethereum, Paid]; `failed` parks on the releasing rung. Never say "back to Home" in recover copy.

**Acceptance:** `earnCopy.test.ts` asserts every (kind, phase) pair in `EARN_PHASES_BY_KIND` returns status + note, stake notes name Home as source and Earn as destination, exit-l2 notes the reverse, `earnPhaseCopy("stake","paid")` throws, `durationCopy(35_000) === "About a minute"`, `durationCopy(57*60_000) === "About an hour"`; passes under `pnpm --filter @obsidion/front-core test`.

## T3 Pure move view: delayed, exits, funds location, ETA

- depends on: T1
- files: packages/front-core/src/core/services/earn/earnMoveView.ts, packages/front-core/test/services/earn/earnMoveView.test.ts

Implement `earnMoveView(move, now, health, opts)` per the portInterface: clocks `EARN_SUBMIT_TIMEOUT_MS` 10 min, `EARN_RELEASE_DELAYED_MS` 60 min, `EARN_SWEEP_STUCK_MS` 4 min, `EARN_CREDIT_DELAYED_MS` 5 min, overridable via `opts.thresholds` so the fast mock scales them. Exits: `finalizing_l1` + delayed → [check-again, finalize]; `released`/`sweeping` + stuck → [check-again, sweep, recover]; `recoverable` → [recover]; exit-l1 + `finalizing_l1` + delayed + `health.sky === "paused"` + `opts.connectedL1Address` equals `move.recipient` (case-insensitive) → append `raw-susds`; exit-l2 never offers `raw-susds`. `fundsLocationFor`: submitting/failed → source, claimed/paid → destination, else in-transit; recovered → destination is wrong, use "source"-neither: model `recovered` as `in-transit` = false, return "destination" only for claimed/paid and "source" for submitting/failed/recoverable/recovered. `etaMs` = expected phase duration (from `EARN_MOCK_TIMELINES.realistic` is NOT allowed here; take an `expectedMs` map argument with defaults 40 min / 15 min / 1 min) minus elapsed, undefined once delayed or terminal.

**Acceptance:** Tests: stake at `finalizing_1` for 59 min not delayed, 61 min delayed with exits [check-again, finalize]; sweeping 5 min → [check-again, sweep, recover]; exit-l1 delayed + paused + matching address → includes raw-susds, mismatched address excludes it; exit-l2 never includes raw-susds; `fundsLocationFor` table; thresholds override works.

## T4 Move earnMath to front-core with apy as a parameter; formatters to earnFormat.ts

- depends on: T0
- files: packages/front-core/src/core/services/earn/earnMath.ts, packages/front-core/test/services/earn/earnMath.test.ts, packages/web-wallet/src/features/earn/earnFormat.ts, packages/web-wallet/src/features/earn/earnMath.ts, packages/web-wallet/test/earnMath.test.ts

Copy Maria's math (`grow`, `projectLumpSum`, `projectSeries`, `simpleEarnings`, `daysToEarn`) into front-core `earnMath.ts` with `apy` as the last parameter (`daysToEarn(amount, apy, target = 1)`), drop `EARN_APY`/`APY_LABEL`, add `apyFromSsr`, `ssrFromApy`, `projectValueAtomic`, `sharesToDai`, `daiToShares` (bigint, 1e18 scale). Use 365.25 days in both `grow` and `simpleEarnings`. Move Maria's five `earnMath.test.ts` cases to front-core passing `0.055`; the `usdKilo`/`usdCompact`/`splitTicking` cases move to a new `packages/web-wallet/test/earnFormat.test.ts` (create it in this task). Create `earnFormat.ts` in web-wallet with `usdAtomic`, `usdFigureAtomic`, `usdCompactAtomic`, `usdKilo`, `splitTicking(atomic: bigint)`, `sharesLabel`, `parseUsdToAtomic` built on `ui/format.ts` (`usdBalance`, `usdFigure`, `tokenAmount`, `parseAmount`) and viem `formatUnits`/`parseUnits`. Delete web-wallet `earnMath.ts` and `test/earnMath.test.ts`. Importers (`HomeScreen.tsx:33`, `EarnSheets.tsx:5`, `EarnBalanceCard.tsx:3`, `EarnPreviewCard.tsx:2`, `EarningsCalculator.tsx`, `EarnHistoryCard.tsx`) are rewritten by their own tasks; the branch compiles at the end of the wave, not mid-wave.

**Acceptance:** front-core `earnMath.test.ts` passes with `grow(1000, YEAR, 0.055) ≈ 1055` and `daysToEarn(1000, 0.055) === 7`; web-wallet `earnFormat.test.ts` passes `splitTicking(1000_001183_000000000000n)` → `{ whole: "$1,000.00", ticking: "1183" }`, `usdCompactAtomic(1000_020000000000000000n) === "$1,000.02"`, `parseUsdToAtomic("1,000") === 1000n * 10n**18n`; `grep -rn "APY_LABEL\|EARN_APY" packages/web-wallet/src` returns nothing after the wave.

## T5 earnSummary view-model

- depends on: T1, T3, T2, T4
- files: packages/front-core/src/core/services/earn/earnSummary.ts, packages/front-core/test/services/earn/earnSummary.test.ts

Pure `earnSummary(snapshot, moves, capabilities, now, opts)` → `EarnSummary` per the portInterface. `funded = position !== null && sharesAtomic > 0n`. `estimatedValueAtomic = projectValueAtomic(valueAtomic, readAt, now, rate.apy)` only when `capabilities.liveEstimate && rate`, else `valueAtomic`. `growthAtomic = null` unless `capabilities.growthFigure && costBasisAtomic !== undefined`. `pending` = non-terminal moves newest first mapped through `earnMoveView`; `attention` = views with `delayed` or phase recoverable/failed. `inTransitToEarnAtomic` sums stake `inputAtomic` for views with `fundsLocation === "in-transit"`; `inTransitToHomeAtomic` sums exit-l2 `arrival.daiNetAtomic ?? sharesToDai(inputAtomic, sharePriceAtomic)`. `canStake = snapshot.hydrated && health.depositPortal !== "frozen"`; `canExit = funded && health.withdrawalPortal !== "frozen"`. `apyLabel` from `earnCopy.apyLabel`. No Home arithmetic anywhere.

**Acceptance:** Tests cover empty, funded, funded with a pending stake (in-transit sum equals input, headline unchanged), attention on delayed, `growthAtomic === null` when cost basis missing or `growthFigure` false, `canExit` false when `withdrawalPortal` frozen, live estimate strictly greater than value after 1 h at 5.5%.

## T6 MockEarnService: scripted tracker over RecordStorage

- depends on: T1, T3, T4
- files: packages/front-core/src/core/services/earn/mockProfiles.ts, packages/front-core/src/core/services/earn/MockEarnService.ts, packages/front-core/test/services/earn/MockEarnService.test.ts

`mockProfiles.ts`: `EARN_MOCK_TIMELINES` realistic (submitting 6 000 with stages building 1 000 → proving 3 000 → submitting 2 000, l2_mined 20 000, awaiting_proven 2 400 000, finalizing_l1 900 000, released 10 000, sweeping 50 000, pendingClaim 45 000), fast (each ÷100, proving floor 1 000), instant (all 0, advanced on a `setTimeout(0)` chain); `EARN_MOCK_FEES` = 0.10/0.10/0.35 DAI with a comment naming them placeholders from `dev/demoFixtures.ts`; `EARN_MOCK_APY = 0.055`; scripts union. `MockEarnService.ts`: `createMockEarnService(storage, options)` factory; `RecordStorage<MockEarnRecord>` (string base units, `keyOf: r => r.id`, key `"@obsidion/earn/mock-records"`, ids `earn_<base36 ts>_<rand>`) plus one state record `{ sharesAtomic, costBasisAtomic, profile }`; `list()` maps records to `EarnMove` (bigint) and derives `phase` from `startTime` + timeline on every 1 s tick (`start()`), so reload resumes and fake timers advance; `onListChanged` fires on phase change. Rate: `ssrRay = ssrFromApy(0.055)`; share price `1.05e18 × 1.055^(elapsed/year)` per read; `readAt` bumps every 20 s; cost basis booked at `claimed`, reduced pro rata at exit `claimed`. `quote`: fees per kind (stake 0.55, exit-l2 0.55, exit-l1 0.20), `floorAtomic` 1 DAI, publicLimit over > 2 500, protocolCeiling over > 10 000 shares, capacity `{ fits, availableAtomic: 48_250e18, refillMs }`, `sponsorship: "ok"`, `maxAtomic = min(homeBalanceAtomic() − total, 2 500, capacity)` for stakes / all shares for exits, `steps` from the timeline, `ok`. Capabilities default `{ exitToL1: false, rawSusds: false, recurring: false, centsSweep: false, liveEstimate: true, growthFigure: true, movesFunds: false }`; `figma` script flips `recurring`/`centsSweep` to true only. Scripts: `stalled` (park finalizing_l1; `checkAgain` advances on the second press; `runExit(finalize)` stages signing → awaiting-browser → confirming over 3 s then continues), `stuck-sweep` (park sweeping; `runExit(sweep)` 3 s; `runExit(recover)` → recovered with `recoveryTarget = destination`), `sky-paused` (`health.sky = "paused"`, exits park at `finalizing_l1`, never `released`), `cap` (capacity short 400 DAI, `ok: false` above), `fail` (`stake()` rejects after proving with "This move was interrupted before it finished. The amount is still in Home."; record `failed`), `frozen` (`withdrawalPortal = "frozen"`), `reorg` (demote a `claimed` stake to `pendingClaim` for 30 s, `reorgEpoch++`, position drops), `seeded` (one claimed $1,000 stake dated 24 h ago on first load). Fast profile scales the delayed/stuck thresholds it passes to the view. Hashes `0x` + 64 hex from a seeded PRNG. Never touch `WithdrawalStorage`/`SIPADepositStore`. The mock never debits Home.

**Acceptance:** `MockEarnService.test.ts` with `InMemoryStorageAdapter` + `vi.useFakeTimers()`: instant profile lands `claimed` after `advanceTimersByTime(1)`; fast profile walks every phase in order with `onListChanged` per change; a second service over the same adapter resumes mid-phase after a simulated reload; quote fees/floor/limits/max; cost basis and growth after stake then exit; each script branch; `sky-paused` exit is at `finalizing_l1` not `released`; `capabilities.movesFunds === false`; `getSnapshot()` has no `homeDebitAtomic` key.

## T7 EarnServiceProvider, useEarn, useEarnPreferences in front-core hooks

- depends on: T5, T6
- files: packages/front-core/src/hooks/useEarn.tsx, packages/front-core/src/hooks/index.ts, packages/front-core/src/core/services/earn/EarnPreferencesStore.ts, packages/front-core/test/hooks/useEarn.test.tsx

`useEarn.tsx`: `EarnServiceContext`, `EarnServiceProvider({ service, children }): React.JSX.Element` (React 19: no global `JSX`) which calls `service.start()` in an effect and stops on unmount/service change; `useEarnService()`; `useEarn(opts)` = `useCachedRecords(service)` for moves + `useSyncExternalStore(service.subscribe, service.getSnapshot)` + a clock (120 ms while `liveEstimate` and funded, 1 s while any move is pending, off otherwise) + `useMemo(earnSummary(...))`; throws if no provider service. `EarnPreferencesStore` singleton `static get(storage?)` over one JSON record under `"@obsidion/earn/preferences"` (bigint serialized as string); `useEarnPreferences()` over it. Export both from `hooks/index.ts`.

**Acceptance:** `useEarn.test.tsx` with `renderHook` + a `createMockEarnService(instant)`: `hydrated` flips true, `summary.funded` becomes true after a stake and `advanceTimersByTime(1)`, `useEarnService()` returns null outside a service; `useEarnPreferences().setPreferences({ includeCents: true })` persists through the in-memory adapter.

## T8 Feature flag, mainnet refusal, staging-gated preview env

- depends on: none
- files: packages/web-wallet/src/config/features.ts, packages/web-wallet/src/config/env.ts, .github/workflows/ci-web-wallet-preview.yml, packages/web-wallet/test/envEarnMockRail.test.ts

`features.ts`: `export const earnMockRailEnabled = import.meta.env.VITE_EARN_MOCK_RAIL === "true"` and `export const earnEnabled = earnMockRailEnabled` with a docblock: on for staging previews until the Sky adapter lands; `earnEnabled` becomes `earnMockRailEnabled || <real adapter wired>` then; never on mainnet. `env.ts`: beside `resolveAccountServiceTestMode` (162-166) add `resolveEarnMockRail(env, network)` that throws `"VITE_EARN_MOCK_RAIL=true simulates the Earn rail — not valid on mainnet"` when `network === Network.MAINNET`, called from `loadConfig`. Workflow: add `VITE_EARN_MOCK_RAIL: ${{ needs.guard.outputs.target == 'staging' && 'true' || '' }}` under the `VITE_E2E_VIRTUAL_AUTHENTICATORS` line (:205) with a one-line comment; `.github/**` is CODEOWNERS-protected, request the reviewer the same day.

**Acceptance:** `envEarnMockRail.test.ts`: `loadConfig({ ...base, VITE_NETWORK: "mainnet", VITE_EARN_MOCK_RAIL: "true" })` throws; staging/sandbox with the flag does not; `pnpm --filter @obsidion/web-wallet test` passes; workflow YAML parses (`node -e "require('js-yaml')"` or `yq`).

## T9 earnGateway and earnMockOptions in web-wallet

- depends on: T6, T7, T8, T10
- files: packages/web-wallet/src/features/earn/earnGateway.ts, packages/web-wallet/src/features/earn/earnMockOptions.ts, packages/web-wallet/test/earnGateway.test.ts

`earnMockOptions.ts`: parse `?earnMock=fast,stalled,...` into `EarnMockProfile` (speed word + script words), latch to `sessionStorage "webwallet.earnMock"` on first read, export `readEarnMockProfile()`, `writeEarnMockProfile(profile)`; plain code (survives production builds; must not use `isDemoMode()`). `earnGateway.ts`: `getEarnService(deps: { homeBalanceAtomic: () => bigint | null; connectedL1Address?: () => string | undefined }): EarnService | null` — memoized per page load; when `earnMockRailEnabled` returns `createMockEarnService(webStorage, { profile: readEarnMockProfile(), ...deps })`, else `null` with the comment `// Leila: return createSkyEarnService(...) here (runBurn via withdrawGateway, broadcastResolvedSipa via getSipaDepositGateway())`. `runStake(service, inputAtomic, onStage)` and `runExitToL2(...)` wrap the port calls in `runOperation({ operationId: nextOperationId("earn-stake"), flow: "earn-stake", summary }, ...)` / `"earn-exit"`, with `showReportableError(e, "earn:stake")` on reject. Also export `EARN_SWITCHOVER_CHECKLIST` comment block: add `/earn` to `ACTIVATION_GATED`, move the route under `SponsoredRailGate`, remove the mock flag from the workflow.

**Acceptance:** `earnGateway.test.ts`: flag off → `getEarnService()` null; flag on (via `vi.mock("../src/config/features")`) → mock service whose `getProfile()` reflects `?earnMock=fast,stalled`; `runStake` runs under `runOperation` using `test/support/fakeOperations.ts` and rejects with `showReportableError` called on the `fail` script.

## T10 Operation flow, flow copy, analytics vocabulary and the backend export contract

- depends on: none
- files: packages/web-wallet/src/features/operations/operations.ts, packages/web-wallet/src/features/operations/operationCopy.ts, packages/web-wallet/src/lib/analytics.ts, packages/backend/zkmoney-api/src/routes/events.ts

`operations.ts`: `OperationFlow += "earn-stake" | "earn-exit"`. `operationCopy.ts`: `flowCopy` entries `earn-stake` (live "Adding to Earn", settled "Added to Earn", failed "Adding to Earn failed", busy "Adding…", icon "earn", outcome "record", `failures(true)`) and `earn-exit` (live "Withdrawing from Earn", settled "Back in Home", …). `analytics.ts`: under `// ── Earn funnel ──` add `earn_opened`, `earn_stake_confirmed`, `earn_stake_submitted`, `earn_stake_settled`, `earn_exit_confirmed`, `earn_exit_submitted`, `earn_exit_settled`. The contract test `test/analyticsExportContract.test.ts` imports `FORWARDED_EVENTS`/`FORWARDED_PROPS` from `../../backend/zkmoney-api/src/routes/events` (same monorepo) and asserts every declared event is exported and every literal `flow` value fits the enum at `events.ts:~284`; so add the seven events to `FORWARDED_EVENTS` and `"earn-stake"`, `"earn-exit"` to the `flow` enum in the same task.

**Acceptance:** `pnpm --filter @obsidion/web-wallet test -- analyticsExportContract` passes with the new events and flow literals; `pnpm --filter zkmoney-api test` (or its typecheck) passes.

## T11 Provider mount, flag-gated route and nav, storage and ledger removal

- depends on: T7, T8, T9
- files: packages/web-wallet/src/App.tsx, packages/web-wallet/src/ui/AppShell.tsx, packages/web-wallet/src/platform/storage/rollupStorage.ts, packages/web-wallet/src/features/earn/earnLedger.ts, packages/web-wallet/src/features/earn/useEarn.ts, packages/web-wallet/test/earnLedger.test.ts, packages/web-wallet/test/mobileShell.test.tsx

`App.tsx`: inside `WalletGate` (321-345, next to `<SipaDepositsMount />`) render `<EarnServiceProvider service={earnService}>` around `<Outlet />` where `earnService = getEarnService({ homeBalanceAtomic })` built from `useBalance()` in a small `EarnServiceMount`-style wrapper component; Home and Earn share it. Route at :531 stays under `NameGate` but renders only when `earnEnabled` (`{earnEnabled && <Route path="earn" .../>}`); do NOT add `/earn` to `ACTIVATION_GATED` or `SponsoredRailGate` (a mock that moves nothing must not raise the activation sheet; the switch-over checklist in earnGateway.ts names both). `AppShell.tsx`: filter the Earn entry out of `NAV_MAIN`/`NAV_PHONE` when `!earnEnabled`; keep `/earn` in `activePath`. `rollupStorage.ts`: remove `"webwallet.earn"` and its comment from `DEVICE_KEYS`. Delete `earnLedger.ts`, `useEarn.ts`, `test/earnLedger.test.ts`. `mobileShell.test.tsx:187`: keep the expected order and set the flag via `vi.mock("../src/config/features", () => ({ earnEnabled: true, earnMockRailEnabled: true, emailLockedLinksEnabled: false }))`.

**Acceptance:** `mobileShell.test.tsx` passes with `"Withdraw", "Earn", "Activity"`; a second case with `earnEnabled: false` asserts no `Earn` item; `grep -rn "webwallet.earn\b" packages/web-wallet/src` returns nothing; web-wallet typecheck passes at the end of the wave.

## T12 EarnMoveRow: one row per move with pill, subline, ladder and exits

- depends on: T2, T3, T4
- files: packages/web-wallet/src/features/earn/EarnMoveRow.tsx, packages/web-wallet/test/earnMoveRow.test.tsx

Props `{ view: EarnMoveView; onCheckAgain(id); onExit?(id, exit) }`. Title by kind: stake and exit-l2 "Balance transfer" with subtitle "Home → Earn" / "Earn → Home" (Figma; keep the arrow for now, product may swap to an icon), exit-l1 "Withdrawal" / `shortAddr(recipient)`. Amount: stake `+${usdAtomic(inputAtomic)}` (`data-positive`, Earn-side sign), exit-l2 `−${usdAtomic(arrival.daiNetAtomic ?? sharesToDai(...))}` prefixed `≈` until `arrival.settled`. Non-terminal: `StatusBadge badgeStyle="pending"` with `earnPhaseCopy(...).pill`, subline status or `EARN_DELAYED_SUBLINE` when `view.delayed`, a 3/4-rung ladder from `earnSteps` with `stepIndex`, exits rendered as `ListRow` trailing buttons in order: "Check again", "Finalize manually", "Sweep manually", "Recover", "Receive sUSDS instead"; in the Thursday cut only "Check again" is enabled, the others are `disabled` with `title={EARN_RECOVER_NOTE}` until T21. Terminal rows: `rowTimestamp(endTime)` at once. Avatar letter "E". Reuse `.ww-earn-row*` classes; add `[data-pending]` and `.ww-earn-row__ladder` in T17's CSS.

**Acceptance:** `earnMoveRow.test.tsx` (createRoot + act, `vi.mock("@obsidion/web-ds")`): delayed `finalizing_l1` stake shows "Taking longer than usual" and an enabled "Check again" button; claimed row shows `rowTimestamp`; exit-l1 row with `raw-susds` shows "Receive sUSDS instead"; stake amount starts with "+$".

## T13 EarnHistoryCard over EarnMove[]

- depends on: T12
- files: packages/web-wallet/src/features/earn/EarnHistoryCard.tsx

Props `{ moves: EarnMove[]; health: EarnHealth; now: number; onCheckAgain; connectedL1Address? }`. Drop the `Total rewards | Balance value` segment and the `"reward"` row kind; keep the range `<select>` (All time / 30 days / 7 days, filter by `startTime`). Body: pending views first (via `earnMoveView`), then terminal newest first, each an `EarnMoveRow`. Empty copy "No transactions yet" (Figma) when no moves at all; "Nothing in this period." only when a range filter empties it. Section `aria-label="Earn history"` kept.

**Acceptance:** Manual staging check on `?earnMock=fast,seeded`: history shows the seeded `Balance transfer / Home → Earn / +$1,000.00 / <timestamp>` row; after a new Add, the pending row sits above it with a Moving pill; the segmented control is gone; unit coverage comes from T19.

## T14 EarnBalanceCard and EarnUnavailableCard over EarnSummary

- depends on: T5, T7, T4
- files: packages/web-wallet/src/features/earn/EarnBalanceCard.tsx, packages/web-wallet/src/features/earn/EarnUnavailableCard.tsx

Props `{ summary: EarnSummary; capabilities: EarnCapabilities; hydrated: boolean; walletBalance: string; balanceKnown: boolean; preferences: EarnPreferences; onPreference(patch); onAdd; onWithdraw; onCheckAgain }`. Markup and classes kept. Head: "Earn balance" + `apy-pill` from `summary.apyLabel` ("Rate unavailable" muted when null, `title="Sky Savings Rate today. It can change."`). Amount `data-testid="earn-balance"`: `Shimmer` while `!hydrated`; `usdAtomic(estimatedValueAtomic)`; `splitTicking` micro digits only when `capabilities.liveEstimate && funded`, inside `<small aria-hidden title="Estimated at today's rate, refreshes with the network">`. Second stat: label "Growth" (was "Total rewards") with `Icon name="info"` (`aria-label="About growth"`, `title="What your Earn balance is worth above what you added, at today's share price."`) and value `+${usdAtomic(growthAtomic)}` green, or "not available on this device" when null. In-flight lines: `On the way to Earn · ${usdAtomic(inTransitToEarnAtomic)}` and `Leaving Earn · …` when non-zero, each with a Moving pill. Home row: `Home balance · ${usdBalance(walletBalance)}` ("—" when `!balanceKnown`), and when `!capabilities.movesFunds` append ` · doesn't change on the mock rail`; never subtract anything. `Include cents` `GradientToggle` disabled with `ComingSoonPill` unless `capabilities.centsSweep`; when enabled it only saves `preferences.includeCents`. `Mock rail` pill in the head when `!capabilities.movesFunds`. Attention strip `role="status"` above the buttons: delayed → "A move is taking longer than usual." + Check again; recoverable → "A move needs recovery."; failed → "A move failed. The amount is still in your Home balance." / "…Earn balance."; `health.sky === "paused"` → "Sky is paused. Withdrawals complete when it resumes."; frozen → "Withdrawals are paused on this network.". Buttons: `PrimaryGradientButton title="Add funds" testId="earn-add-funds" isDisabled={!summary.canStake}`; Withdraw `disabled={!summary.canExit}` `data-testid="earn-withdraw"`. Standing top-up line under the buttons when `preferences.monthlyTopUpAtomic`: `Adds ${usdCompactAtomic(x)} every month on the 1st · Stop`. `EarnUnavailableCard`: "Earn isn't available on this network yet."

**Acceptance:** Manual staging check: empty state renders `$0.00`, Growth `$0.00`, Withdraw disabled, `Mock rail` pill, Home line ends with "doesn't change on the mock rail", Include cents shows the Coming soon pill and is not toggleable; on `?earnMock=fast` after Add, the `On the way to Earn · $1,000.00` line appears and the headline stays `$0.00` until claimed. Unit coverage in T19.

## T15 EarnSheets with quotes, honest rows, async CTA and useEarnQuote

- depends on: T7, T9, T10, T4, T2
- files: packages/web-wallet/src/features/earn/EarnSheets.tsx, packages/web-wallet/src/features/earn/useEarnQuote.ts

`useEarnQuote(service, kind, inputAtomic | null, recipient?)` → `{ quote: EarnQuote | null; pending: boolean; error?: string }`, 250 ms debounce, latest-wins. `AddFundsSheet({ service, summary, capabilities, walletBalance, preferences, onPreference, onClose })`: keep `Sheet`/`Route`/`Amount`/chips/projections; Route `Home · ${usdBalance(walletBalance)}` → `Earn · ${summary.apyLabel ?? "Rate unavailable"}`; frequency segment "One time | Every month" + `<small>auto top-up on the 1st</small>` disabled + `ComingSoonPill` unless `capabilities.recurring` (enabled it saves `monthlyTopUpAtomic`); projections via `projectLumpSum(parsed, years, summary.apy ?? 0)`; new `ConfirmationSheetDetailRow`s: "Leaving Home fee" `−${usdFigureAtomic(fees.exitTip + fees.exitCut)}`, "Entering Earn fee" `−${usdFigureAtomic(fees.arrivalFee)}`, "You'll add" `≈ ${usdAtomic(netAtomic)}`, "Takes" `durationCopy(expectedDurationMs)`, `Shimmer` while pending; errors from `quote.limits`: floor "Add at least $1 to cover the fee." (from `floorAtomic`), publicLimit "Over the $2,500 limit", capacity short "Waiting for network capacity", sponsorship exhausted → `SponsoredActionNotice` copy, overspend "Home balance not enough" (input + fees.total > walletBalance, only when `balanceKnown`); helper "Leaves Home now and lands in Earn in about an hour. Withdraw back to Home any time."; CTA `Add ${usdCompactAtomic} to Earn` (product may revert to "Move"), `testId="earn-stake-confirm"`, `isDisabled={!quote?.ok}`, `isLoading` with stage line building → "Preparing", proving → "Proving privately", submitting → "Sending on Aztec"; on click `runStake(service, atomic, setStage)` from earnGateway, then `OperationHandOff` closes the sheet like `WithdrawToWalletModal.tsx:56-95` (never on the promise resolving); `useProvingOutcome("earn-stake")`; `Toast kind="progress"` "Adding $1,000 to Earn. Usually about an hour."; `fireEvent("earn_stake_confirmed")` / `"earn_stake_submitted"` with `amount_bucket`. `WithdrawSheet`: "Withdraw to Home", Route `Earn · ${usdAtomic(valueAtomic)}` → `Home · …`; dollars typed → `daiToShares(atomic, sharePriceAtomic)`, Max = all shares capped by `limits.maxAtomic`, shown with `≈` and a Token row `≈ ${sharesLabel(shares, token)}`; "Growth since you added funds" `+$…` only when `growthAtomic !== null`; fee/"You'll receive"/Takes rows; helper "Lands in Home in about an hour and shows in Activity once it lands." → use "Lands in Home in about an hour." until T20 ships; CTA `Withdraw ${usd} to Home` `testId="earn-exit-confirm"` under `flow: "earn-exit"`; error "Earn balance not enough". Remove the strings "No fee", "instantly", "Shows as a balance transfer in Activity".

**Acceptance:** Manual staging check on `?earnMock=fast`: Add funds sheet shows the two fee rows, "You'll add ≈ $999.45", "Takes About a minute" (fast) / "About an hour" (realistic); typing 5000 shows "Over the $2,500 limit" and disables the CTA; clicking the CTA shows "Proving privately" then the sheet closes while the history row still reads "Releasing to Ethereum"; `grep -n "No fee\|instantly" packages/web-wallet/src/features/earn` returns nothing. Unit coverage in T19.

## T16 EarnMockPanel: on-page speed and script controls

- depends on: T9
- files: packages/web-wallet/src/features/earn/EarnMockPanel.tsx

Rendered by `EarnScreen` only when `earnMockRailEnabled` and the service exposes `setProfile`. Statement line: "Moves are simulated. Your Home balance doesn't change. Fees are placeholders." Speed segment Realistic / Fast / Instant; script toggles "Stall the relayer", "Stick the sweep", "Pause Sky", "Short capacity", "Fail the burn", "Freeze withdrawals", "Reorg last stake", "Design review (Include cents, Every month)"; buttons "Seed a $1,000 stake", "Reset mock". Writes through `writeEarnMockProfile` and `service.setProfile`. Plain `ww-earn-mock` classes, tokens only.

**Acceptance:** Manual staging check: toggling "Stall the relayer" on Fast makes the next stake show "Taking longer than usual" within a minute with "Check again"; "Reset mock" returns the page to the empty state; the panel is absent when the flag is off (unit: render `EarnScreen` with `earnMockRailEnabled: false` mocked and assert no `.ww-earn-mock`).

## T17 EarnScreen composition, calculator/preview apy props, CSS and Home banner

- depends on: T13, T14, T15, T16, T11
- files: packages/web-wallet/src/features/earn/EarnScreen.tsx, packages/web-wallet/src/features/earn/EarnPreviewCard.tsx, packages/web-wallet/src/features/earn/EarningsCalculator.tsx, packages/web-wallet/src/features/earn/earn.css, packages/web-wallet/src/ui/shell.css, packages/web-wallet/src/ui/screens/HomeScreen.tsx

`EarnScreen`: `const service = useEarnService()`; null → `<EarnUnavailableCard/>`; else `useEarn()`, `useBalance()`, `useEarnPreferences()`; `funded = summary.funded` (one predicate); `fireEvent("earn_opened")` on mount; order banner → history (when `funded || moves.length > 0`) → calculator → preview (only when no move has ever happened) → sheets → mock panel. `EarnPreviewCard` gains `apy: number | null` (head "What $1,000 earns at 5.5% APY", "First $1.00 in growth", hides tiles with "Rate unavailable" when null). `EarningsCalculator` gains `apy`, `centsEnabled`, optional `includeCents/onIncludeCents`, caption "in 10 years · $3,686.80 from earnings · at today's rate"; the note button is disabled with `ComingSoonPill` when `!centsEnabled`. `earn.css`: add `.ww-earn-row[data-pending]`, `.ww-earn-row__ladder`, `.ww-earn-hero__transit`, `.ww-earn-hero__status`, `.ww-earn-pill--mock`, `.ww-earn-mock`, `.ww-earn-sheet__facts`; remove lines 852-900 (`.ww-shell .ww-banner--earn`) and swap touched hex literals for tokens (`--accent-green`, `--gradient-brand`, `--surface-sheet`, `--radius-32`). `shell.css`: receive the `.ww-shell .ww-banner--earn` rules beside `.ww-banner--paylink` (:597). `HomeScreen.tsx`: drop the `APY_LABEL` import (:33); banner reads `useEarnService()` + `useEarn` summary; hidden when the service is null; title `Earn ${summary.apyLabel} on your savings` ("Earn Sky's savings rate on your savings" when null); body "Move funds from your balance and watch them grow at Sky's savings rate."

**Acceptance:** Manual staging check at 1280px against frames 2, 4, 4b: card order banner → history → calculator when funded, banner → calculator → preview when empty; Home banner shows "Earn 5.5% APY on your savings" with the flag and is absent without it; `grep -n "ww-banner--earn" packages/web-wallet/src/features/earn/earn.css` returns nothing; web-wallet typecheck passes.

## T18 Rewrite earnScreen.test.tsx against the provider and the instant mock

- depends on: T17, T6
- files: packages/web-wallet/test/earnScreen.test.tsx

Render `<MemoryRouter><EarnServiceProvider service={createMockEarnService(new InMemoryStorageAdapter(), { profile: { speed: "instant", scripts: new Set() }, homeBalanceAtomic: () => 1250_02n * 10n**16n })}><EarnScreen/></EarnServiceProvider></MemoryRouter>` with `vi.mock("@obsidion/web-ds")` stubs, `vi.mock("../src/config/features", () => ({ earnEnabled: true, earnMockRailEnabled: true }))`, `vi.mock("../src/config/env")`, `test/support/fakeOperations.ts` for `runOperation`, fake timers at `2026-09-29T11:58:00Z`. Keep `useBalance` mocked to `{ walletBalance: "1250.02", balanceKnown: true }` but load the real front-core earn module (partial mock via `importOriginal`). Cases: (1) empty: `[data-testid=earn-balance]` `$0.00`, "What $1,000 earns at 5.5% APY", "No transactions yet", "Home balance · $1,250.02", "doesn't change on the mock rail", Withdraw disabled, `Mock rail` present; (2) add: click "Add funds" → dialog "Add funds to Earn", "Leaving Home fee", "You'll add", click `[data-testid=earn-stake-confirm]` → dialog gone, pending row "Balance transfer" / "Home → Earn" / "+$1,000.00", "On the way to Earn · $1,000.00", headline still `$0.00`, "Home balance · $1,250.02" unchanged; `advanceTimersByTime(1)` → "Added to Earn" no longer pending, balance matches `/^\$999\.45/`; (3) over Home: type 5000 → "Home balance not enough" and CTA disabled; over limit: 2600 with a larger Home mock → "Over the $2,500 limit"; (4) withdraw: "Withdraw to Home", "Growth since you added funds", Token row contains "zk-sUSDS", confirm → pending "Earn → Home" row, advance → "Back in Home", balance `$0.00`; (5) Include cents is disabled and shows "Coming soon"; (6) `getSnapshot()` of the service has no `homeDebitAtomic` (guards the two-token rule).

**Acceptance:** `pnpm --filter @obsidion/web-wallet test -- earnScreen` passes all six cases; no `localStorage` or `"webwallet.earn"` assertion remains.

## T19 Staging acceptance walk and PR body

- depends on: T18, T8
- files: packages/web-wallet/src/features/earn/README-earn-scaffold.md

Not a code task: open `wallet-pr-N.staging.zk.money/earn` (label `preview-wallet`) and walk frames 2 → 3 → 4/4b → 5 → 6 on `?earnMock=fast`, then `realistic`, then each script from the panel. Write the PR body from the design doc sections (port, mock, honesty changes, switch-over checklist, Thursday cut) and a short README next to the feature naming `?earnMock=` words and the panel. Record any Figma divergence product notices.

**Acceptance:** A product tester can, without help, add $1,000, watch the pending row reach "Added to Earn" in about a minute on Fast, withdraw it, and see the `Mock rail` pill and the unchanged Home figure; the PR body lists the switch-over checklist for Leila.

## T20 P1: Earn moves in Home Transactions and Activity

- depends on: T12, T17
- files: packages/web-wallet/src/features/earn/earnActivity.tsx, packages/web-wallet/src/ui/screens/useActivityEntries.tsx

`earnActivityEntries(moves, now, health)` → `ActivityEntry[]` (`{ id: move.id, ts: startTime, direction: kind === "stake" ? "out" : "in", pending: !terminal, node: <EarnMoveRow view=.../> }`, matching `useActivityEntries.tsx:412`). Home-side sign: stake `−$1,000.00`, exit `+$…` (frame 6). Union into the feed in `useActivityEntries.tsx` when `useEarnService()` is non-null. Only after this lands may the sheet helper say "shows in Activity".

**Acceptance:** Manual staging check: after a mock stake, Home's Transactions shows `Balance transfer / Home → Earn / −$1,000.00` pending then done; unit: `earnActivity.test.tsx` asserts direction and pending per phase.

## T21 P1: EarnExitModal for finalize / sweep / recover / raw-susds

- depends on: T12, T17
- files: packages/web-wallet/src/features/earn/EarnExitModal.tsx

One sheet over `service.runExit(moveId, exit, { destination, onStage })` with `EarnExitStage` labels (signing / awaiting-browser / confirming) modelled on `WithdrawalExitModal`/`DepositExitModal`; recover asks for an address and shows `EARN_RECOVER_NOTE`; raw-susds note "Sky is paused. You can settle in sUSDS yourself with an Ethereum wallet; the fee is taken in sUSDS." Enables the buttons T12 shipped disabled.

**Acceptance:** On `?earnMock=fast,stalled`, "Finalize manually" walks the three stages and the move completes; on `stuck-sweep`, "Recover" with an address ends in "Recovered" with the address shown.

## T22 P1: earnFunnel phase reporter

- depends on: T10, T17
- files: packages/web-wallet/src/features/earn/earnFunnel.ts, packages/web-wallet/src/features/earn/EarnScreen.tsx

Phase-driven funnel like `withdraw/withdrawFunnel.ts`: persisted reported map under `"analytics.earnFunnel"` via `webStorage` and a Web Lock; emits `earn_stake_settled` / `earn_exit_settled` with `flow` and duration only, never amounts beyond `amount_bucket`. Hooked from `EarnScreen` once `hydrated`.

**Acceptance:** `earnFunnel.test.ts` mirrors `withdrawFunnel.test.ts`: each move settles exactly once across reloads; `analyticsExportContract` still passes.

