---
title: Reorg Verification Recipe
---

# Reorg Verification Recipe

Scripted, repeatable recipe for proving the wallet's reorg-handling layer (ChainTipWatcher,
ConfirmationTracker, ReorgReconcilePass, epoch-guarded store demotes, ReorgBoot wiring) against
real forced reorgs on a local network. This is **not a CI gate** — see
[KTD8 in the plan](plans/2026-07-20-001-feat-reorg-handling-plan.md#key-technical-decisions);
CI-grade coverage is the front-core unit suites driven by fabricated block streams and reorg
events. Unit context:
[plan §U8](plans/2026-07-20-001-feat-reorg-handling-plan.md#u8-cheat-code-verification-recipe).

## Toolchain reality at the pin

Verified in **this repo's installed dependencies** (`@aztec/ethereum@5.0.1`, exported via the
`@aztec/ethereum/test` subpath):

- `src/test/eth_cheat_codes.ts` — `EthCheatCodes.reorg(depth)` (~:430; `anvil_rollback` wrapped in
  `execWithPausedAnvil`, which pauses interval-mining + automine and restores them), `reorgTo(n)`
  (~:440), `reorgWithReplacement(depth, txs)` (~:466; `anvil_reorg`).
- `src/test/rollup_cheat_codes.ts` — `RollupCheatCodes` (`advanceToEpoch` ~:140,
  `advanceToNextEpoch` ~:160, `advanceSlots`, all via `EthCheatCodes.warp`; `markAsProven` ~:215
  storage-pokes the proven checkpoint tip — it is the control that **prevents** pruning).

**Not in the vendored fork**: `vendor/oxide/yarn-project` carries no cheat-codes source and no
reorg e2e suites (its `end-to-end/src` holds oxide-specific tests only). The reference suites —
`end-to-end/src/single-node/l1-reorgs/{blocks,messages}.parallel.test.ts`,
`end-to-end/src/single-node/recovery/sync_after_reorg.test.ts`, `prune_when_cannot_build.test.ts` —
and the `canPruneAtTime` rollup read exist **upstream in aztec-packages only**; they are cited here
as upstream recipes, not as things runnable from this checkout.

Local network: `aztec start --local-network` (30–45 s to come up; health-check via the
`node_getNodeInfo` JSON-RPC call in CLAUDE.md). Anvil listens on `http://localhost:8545`, the
L2 node on `http://localhost:8080` (adjust the script's `rpcUrl` arg if yours differ).

Driver script: [`scripts/reorg-l1.mjs`](../scripts/reorg-l1.mjs) — zero-dep Node ≥20, mirrors the
pinned `EthCheatCodes.reorg()` RPC sequence exactly. `reorgWithReplacement` is not scripted (it
needs per-tx payloads; use it from a Node REPL against the installed package if required).

## Scenario A — L1 reorg (sandbox-runnable)

Exercises: demote on receipt regression, grace-window self-heal, no alert on re-confirm
([AE1](plans/2026-07-20-001-feat-reorg-handling-plan.md#acceptance-examples)); best-effort drop
(AE2).

1. `aztec start --local-network`; wait for the health check to pass.
2. Backend services up per `packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh` (or the
   sandbox subset you normally run). Launch the app (simulator; `IS_TEST_ACCOUNT = true` in
   `src/config.ts` avoids biometric prompts) with a funded account.
3. Send a payment. Wait for the row to reach **confirmed** — the ConfirmationTracker is now
   watching the txHash with its block anchor.
4. Force the reorg: `node scripts/reorg-l1.mjs 3`. Expected: script prints
   `L1 reorg done: tip N -> N-3 (depth 3)`; the L2 node's archiver sees the L1 unwind and drops the
   L2 blocks whose proposals were reorged out.
5. Watch the wallet. Within one tracker poll the receipt regresses (status `pending`, or an
   included status at a different block) → the row demotes to **in-progress**. The grace window
   (default 90 s) starts; no alert yet.
6. The sandbox sequencer re-proposes within seconds → the receipt re-includes → the row returns to
   **confirmed** with no alert. This is AE1. (If the app was backgrounded through the grace window,
   AE7 applies: on foreground the receipt is re-fetched before any deferred alert fires.)
7. Drop variant (best-effort): a deterministic DROPPED receipt requires holding back the
   sequencer's republish, which the upstream l1-reorgs suites do with in-process delayers — not
   reachable against an external sandbox. If a drop does materialize (receipt `dropped`), expect
   the row to land **failed** with an immediate alert (AE2). Deterministic AE2 coverage lives in
   the front-core unit tests.

## Scenario B — deep unwind / epoch prune

Exercises: deep-reorg event (window can't answer), full reconcile, app-open reconcile + alert
(AE3), PXE self-heal.

### B.1 True epoch prune (requires a prover-configured network — not the default sandbox)

The real prune path: run a network with a prover configured (upstream `setupWithProver`-style
harness), **withhold proofs**, then `RollupCheatCodes.advanceToNextEpoch()` /
`advanceToEpoch(n)` to warp L1 time past the proof deadline. Once the rollup allows pruning
(upstream reads `canPruneAtTime`), the node prunes and unwinds the L2 chain below the proven tip;
`markAsProven` is the counter-control that prevents it. The default sandbox bypasses proving
(single sequencer, no unproven window to prune), so this sub-scenario is **manual and deferred to
the upstream harness** — the steps are recorded here so the run is mechanical once such a network
is available:

1. Stand up the prover-configured network; point the app at it.
2. Send + confirm a payment as in A.1–A.3. Do **not** let proofs land.
3. `advanceToNextEpoch()` repeatedly until the rollup's prune condition is met and the node
   unwinds.
4. Observe the wallet as in B.2 steps 4–6 below (the wallet-side path is identical).

### B.2 Sandbox-runnable proxy: deep L1 rollback past the watcher window

A deep L1 rollback unwinds more L2 blocks than the ChainTipWatcher's rolling header window
(default depth 64) can answer, which forces the same wallet-side path as a prune: a `deep-reorg`
event → full reconcile.

1. Sandbox + app up, payment sent and **confirmed**, and enough chain history: the L1 tip must
   exceed the rollback depth (let the sandbox run, or send a few txs — the sandbox mines on
   activity).
2. Foreground variant: `node scripts/reorg-l1.mjs 70` (anything > the 64-block window). Expected:
   the watcher's window cannot locate the divergence point → it emits `deep-reorg` → the boot
   wiring (`app/_layout.tsx`) runs the full reconcile pass.
3. App-closed variant (AE3): kill the app first, then run the rollback, then reopen. Expected: the
   on-open reconcile walks receipts per txHash before anything else.
4. Reconcile outcome per record: if the tx re-included by the time the receipt is walked (the
   sandbox sequencer republishes fast), the record heals to **confirmed** with no false alert; if
   the receipt reads dropped, the record lands **failed** and the alert fires on open (AE3).
5. PXE: fact retraction on unwind is silent; the reconcile pass kicks a PXE sync last, after which
   balances self-heal. A regressed PXE anchor across `sync()` also feeds the watcher via
   `reportAnchorRegression` — treated as a reorg signal.
6. All stores consistent afterward: no record left in a state its receipt contradicts.

## Wallet-side observation points

- **Tx row status transitions** (the primary signal): confirmed → in-progress (demote) →
  confirmed (re-confirm, no alert) or failed (alert). Anchors (`blockNumber`/`blockHash`/`tier`)
  rewrite on re-confirm at the new block.
- **Tracker outcome events** (`ConfirmationTracker` outcome union): `demoted`, `re-confirmed`
  (carries `hadAlerted` for the corrective notice), `failed`, `grace-expired`, `finalized`. The
  notification producer consumes these; entries dedupe via `createIfAbsent`, so re-running a
  scenario must not duplicate alerts.
- **Notification center**: alert only on `failed` / `grace-expired`; corrective notice after a
  re-confirm that had alerted; freeze (R20) routes to the exit flow instead of a retry alert.
- **Logs**: the happy path is silent by design — the services log via `console.warn` on error
  paths only. Grep-able tags: `[ChainTipWatcher]` (tick/listener failures), `[ConfirmationTracker]`
  (tick/re-check/freeze-demote failures), `[ReorgReconcilePass]` (record/L1-re-check/PXE-kick
  failures), and `[_layout.tsx] reorg reconcile failed` in the boot wiring. Visible in the Metro
  console (Debug builds).
- **AE coverage**: Scenario A → AE1 (and AE7 via the background variant), AE2 best-effort;
  Scenario B → AE3 plus the deep-reorg/full-reconcile path (R19). AE2 deterministically, and
  AE4–AE8, are covered by the front-core unit suites, not this recipe.

## Limitations

- **Not a CI gate** (KTD8): scenario B needs a prover-configured network the default sandbox does
  not provide, and both scenarios need a running app to observe. CI coverage is front-core unit
  tests with fabricated block streams and reorg events.
- **The default sandbox cannot prune**: proving is bypassed, so B.1 is manual against an upstream
  harness; B.2 is the runnable proxy.
- **Deterministic DROPPED is out of reach** without the upstream in-process delayer harness — the
  sandbox sequencer republishes reorged-out txs within seconds.
- **TXE has no reorgs** — nothing is asserted from Noir tests.
- **iOS steps are manual**: launching the app, sending the payment, and observing rows/alerts
  happen by hand in the simulator or on device.
