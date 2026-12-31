---
title: Reorg Verification Recipe
---

# Reorg Verification Recipe

Scripted, repeatable recipe for proving the wallet's reorg-handling layer (the reorg pass, epoch-guarded store demotes, the bell's reorg Selector) against forced reorgs. The automated harness below runs in CI on the light node; the manual scenarios further down run against a local network, app in the loop, and are not CI-runnable.

## Automated harness

`packages/front-core/test/e2e/reorg.e2e.ts` (`pnpm test:e2e:reorg` from `packages/front-core`, or `scripts/run_test.sh packages/front-core test/e2e/reorg.e2e.ts` from the repository root) runs four exact journeys on the light node: sender and recipient rows that recover before grace, and sender and recipient rows that a pass finds overdue past the grace window and that then recover with a corrective notice. It needs no network.

Each journey sends a real tx, seeds its row, and waits for the pass to stamp the block anchor. It then pauses the light node's sequencer and rolls the chain back to the block before the tx's (`unwindTo`). That is what a node does when L1 drops a checkpoint: the archiver's own prune of its stores (`removeCheckpointsAfter`), the world state unwound, the rollup's tips on L1 set back, and the tx returned to the pool. So the receipt regresses to `pending` as a real node's does, through Aztec's own receipt builder. While the tx is held, the pass must demote its row to pending and stamp `demotedAt`. Quiet legs then resume the sequencer and require the row to re-confirm with nothing filed in the bell. Alerted legs move the passes' clock past the 90 s grace window while the tx is still held, and require the row's `overdueAt` and the failed event. They then resume and require the reconfirmed event. The re-included block has a new hash, and the persisted `reorgEpoch` must equal the number of demotions.

What the light node does not exercise is the node's own detection of an L1 reorg: the archiver noticing that L1 dropped its checkpoint. That is Aztec's, covered upstream (the suites cited below); the wallet only reads receipts.

The session's reorg task (`front-core/src/engine/runtime/reorg.ts`) runs the reorg pass (`front-core/src/engine/runtime/reorgPass.ts`) every 30 s while the page is visible: chain state only changes when a block is built, so polling faster buys nothing in production. The harness runs its passes every 400 ms itself to keep detection tight against the chain it drives.

A pass reads every record from the last `MAX_TX_LIFETIME` (24 h), every pending one, and at most 32 older rows and 32 older operations, oldest first and resuming where the last pass stopped. A record is read again at any age until the chain fixes its fate: its receipt reads finalized, or, for a failed one, it reads dropped 5 minutes after both its lifetime ended and it failed, so a replica that trails by blocks can't retire a payment that landed just before its deadline.

A deposit address's landed broadcast reopens with its Operation, in one write (`reopenBroadcast`). The `sipaBroadcasts` task decides it from there: included again, it lands again, and dropped for good, it is owed again. A registration's next broadcast then posts the recovery entries again, because the chain no longer holds the address's `SIPA` event.

## Toolchain reality at the pin

Verified in **this repo's installed dependencies** at `6.0.0-nightly.20261013`:

- `@aztec-labs/ethereum/test` → `src/test/eth_cheat_codes.ts` — `EthCheatCodes.reorg(depth)` (`anvil_rollback` wrapped in `execWithPausedAnvil`, which pauses interval mining and automine and restores them), `reorgWithReplacement(depth, txs)` (`anvil_reorg`), and `mineEmptyBlock(n)`, which preserves pending transactions while producing a same-height empty replacement chain.
- `@aztec-labs/stdlib/interfaces/client` → `src/interfaces/aztec-node-admin.ts` — `pauseSequencer()` prevents new blocks while leaving archiver sync alive, but does not wait for in-flight block production; `resumeSequencer()` restores production. The admin RPC requires `AZTEC_ADMIN_API_KEY` or a sandbox started with `AZTEC_DISABLE_ADMIN_API_KEY=1`. `src/interfaces/aztec-node-debug.ts` — local-network `prove()` runs on the automine sequencer's serial queue, so awaiting it after a pause drains in-flight block production.
- `src/test/rollup_cheat_codes.ts` — `RollupCheatCodes` (`advanceToEpoch`, `advanceToNextEpoch`, `advanceSlots`, all via `EthCheatCodes.warp`; `markAsProven` storage-pokes the proven checkpoint tip — it is the control that **prevents** pruning).

**Not in the vendored fork**: `vendor/oxide/yarn-project` carries no cheat-codes source and no reorg e2e suites (its `end-to-end/src` holds oxide-specific tests only). The reference suites — `end-to-end/src/single-node/l1-reorgs/{blocks,messages}.parallel.test.ts`, `end-to-end/src/single-node/recovery/sync_after_reorg.test.ts`, `prune_when_cannot_build.test.ts` — and the `canPruneAtTime` rollup read exist **upstream in aztec-packages only**; they are cited here as upstream recipes, not as things runnable from this checkout.

Local network: `AZTEC_DISABLE_ADMIN_API_KEY=1 PROVER_TEST_DELAY_MS=120000 aztec start --local-network` (30–45 s to come up; health-check via the `node_getNodeInfo` JSON-RPC call in CLAUDE.md). Anvil listens on `http://localhost:8545`, the L2 node on `http://localhost:8080`, and the node-admin API on `http://localhost:8880` (override with `SANDBOX_L1_RPC_URL`, `SANDBOX_URL`, and `AZTEC_NODE_ADMIN_URL` respectively).

Driver script: [`packages/front-core/test/e2e/reorg-l1.mjs`](../packages/front-core/test/e2e/reorg-l1.mjs), zero-dep Node ≥20, for the manual fixed-depth rollbacks below and its `healNonceGaps(rpcUrl)` utility.

## Scenario A — L1 reorg (sandbox-runnable)

Exercises: demote on receipt regression, grace-window self-heal, no alert on re-confirm; best-effort
drop.

1. `aztec start --local-network`, then `.github/scripts/wait-for-sandbox.sh` (waits for the node and removes anvil's block timestamp interval).
2. Backend services up per `packages/tooling/sandbox-env/scripts/dev-env/start-servers-sandbox.sh` (or the sandbox subset you
   normally run). Open the web wallet with a funded account.
3. Send a payment. Wait for the row to reach **confirmed** — the reorg pass is now polling the
   txHash receipt with its block anchor stamped on the row.
4. Force the reorg: `node packages/front-core/test/e2e/reorg-l1.mjs 3`. Expected: script prints
   `L1 reorg done: tip N -> N-3 (depth 3)`; the L2 node's archiver sees the L1 unwind and drops the
   L2 blocks whose proposals were reorged out.
5. Watch the wallet. The next reorg pass re-reads the receipt. The receipt regresses (status
   `pending`, or an included status at a different block) → the row demotes to **in-progress**. The
   row's `demotedAt` starts the 90 s grace window; no alert yet.
6. If the tx re-includes, the row returns to **confirmed** with no alert — the sequencer does
   re-select restored pool txs, usually within seconds and at the same block height. If the rollback
   went deep enough to pass the tx's proof anchor the pool evicts it instead, and the row lands
   **failed**. (The grace window is stored on the row, so a reload or a backgrounded app keeps it.)
7. Drop variant (best-effort): a deterministic DROPPED receipt requires holding back the sequencer's
   republish, which the upstream l1-reorgs suites do with in-process delayers — not reachable
   against an external sandbox. If a drop does materialize (receipt `dropped`), expect the row to
   land **failed** with an immediate alert. Deterministic drop coverage lives in the front-core unit
   tests.

## Scenario B — deep unwind / epoch prune

Exercises: deep unwind, app-open reconcile + alert, PXE self-heal.

### B.1 True epoch prune (requires a prover-configured network — not the default sandbox)

The real prune path: run a network with a prover configured (upstream `setupWithProver`-style
harness), **withhold proofs**, then `RollupCheatCodes.advanceToNextEpoch()` / `advanceToEpoch(n)` to
warp L1 time past the proof deadline. Once the rollup allows pruning (upstream reads
`canPruneAtTime`), the node prunes and unwinds the L2 chain below the proven tip; `markAsProven` is
the counter-control that prevents it. The default sandbox bypasses proving (single sequencer, no
unproven window to prune), so this sub-scenario is **manual and deferred to the upstream harness** —
the steps are recorded here so the run is mechanical once such a network is available:

1. Stand up the prover-configured network; point the app at it.
2. Send + confirm a payment as in A.1–A.3. Do **not** let proofs land.
3. `advanceToNextEpoch()` repeatedly until the rollup's prune condition is met and the node unwinds.
4. Observe the wallet as in B.2 steps 4–6 below (the wallet-side path is identical).

### B.2 Sandbox-runnable proxy: deep L1 rollback

A deep L1 rollback unwinds a long stretch of L2 blocks at once — the wallet-side path is the same
receipt walk as any reorg, exercised here at prune-like depth.

1. Sandbox + app up, payment sent and **confirmed**, and enough chain history: the L1 tip must
   exceed the rollback depth (let the sandbox run, or send a few txs — the sandbox mines on
   activity).
2. Foreground variant: `node packages/front-core/test/e2e/reorg-l1.mjs 70`. Expected: the next reorg pass re-reads
   every non-finalized receipt and reconciles the rows.
3. App-closed variant: kill the app first, then run the rollback, then reopen. Expected: the on-open
   reconcile walks receipts per txHash before anything else.
4. Reconcile outcome per record: if the tx re-included by the time the receipt is walked (the
   sandbox sequencer republishes fast), the record heals to **confirmed** with no false alert; if
   the receipt reads dropped, the record lands **failed** and the alert fires on open.
5. PXE: fact retraction on unwind is silent; a pass at start or on show syncs the PXE last, once
   the first balance is in, after which balances self-heal.
6. All stores consistent afterward: no record left in a state its receipt contradicts.

## Wallet-side observation points

- **Tx row status transitions** (the primary signal): confirmed → in-progress (demote) → confirmed
  (re-confirm, no alert) or failed (alert). Anchors (`blockNumber`/`blockHash`/`tier`) rewrite on
  re-confirm at the new block.
- **Reorg fields on the records**: a demoted transfer row carries `reorgEpoch` and `demotedAt`, and `overdueAt` once a pass finds it still out of the chain after its grace window. A revived withdrawal carries `revivedFrom` and `revivedAt`. The `reorgEvents` Selector reads them, and the `reorgReports` Task files its events in the bell. Each event's id names the tx hash and the epoch, so re-running a scenario must not duplicate alerts.
- **Notification center**: a failed event once a row fails, or once a pass finds it still out of the chain after the 90 s grace window; a reconfirmed event after a re-inclusion whose failure the bell reported. A dropped withdrawal burn is reported once, by the withdrawal's own entry, and the reorg Selector files only the reconfirmed event of a revived burn.
- **Logs**: the happy path is silent by design. Grep for `[runtime] reorg failed` (pass, tracker wake or PXE sync failures) in the browser console.
- **Coverage split**: Scenario A covers demote/self-heal with no false alert (plus the backgrounded
  variant), drops best-effort; Scenario B covers the app-closed reconcile and the deep-unwind path.
  Deterministic drops and the remaining edges (recipient rows, migrated rows, foreign networks) are covered by the front-core unit suites, not this recipe.

## Limitations

- **The manual scenarios are not CI-runnable**: scenario B.1 needs a prover-configured network the
  default sandbox does not provide, and both scenarios need a running app to observe. CI coverage is
  the front-core unit suites plus the automated harness (`reorg-e2e` job).
- **The default sandbox cannot prune**: proving is bypassed, so B.1 is manual against an upstream
  harness; B.2 is the runnable proxy.
- **Deterministic DROPPED is out of reach** without the upstream in-process delayer harness — the
  sandbox sequencer republishes reorged-out txs within seconds. The automated harness
  deterministically exercises the grace-expired alert path instead; dropped-to-failed remains
  covered by the front-core unit suite.
- **TXE has no reorgs** — nothing is asserted from Noir tests.
- **Wallet steps are manual**: opening the wallet, sending the payment, and observing rows/alerts
  happen by hand in the browser.
