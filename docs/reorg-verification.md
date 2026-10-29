---
title: Reorg Verification Recipe
---

# Reorg Verification Recipe

Scripted, repeatable recipe for proving the wallet's reorg-handling layer (ReorgMonitor, epoch-guarded store demotes, the session's reorg task) against real forced reorgs on a local network. The automated harness below has a CI shard (`ci-reorg-e2e.yml` → `reorg-e2e` job); the manual scenarios further down remain app-in-the-loop and are not CI-runnable.

## Automated harness

`packages/front-core/test/e2e/reorgSandbox.e2e.ts` (`pnpm test:e2e:reorg` from `packages/front-core`; own vitest config, never picked up by `pnpm test`) runs four exact journeys against a live local network with real anvil rollbacks: sender and recipient rows that recover before grace, plus sender and recipient rows whose sequencer remains paused until grace expires and then recover with a corrective notice. Start the network with the admin API available to the test and the prover delayed so recent blocks stay unproven and unwindable:

```shell
AZTEC_DISABLE_ADMIN_API_KEY=1 PROVER_TEST_DELAY_MS=120000 aztec start --local-network
# In a second terminal, from the repo root: waits for the node, then removes anvil's block timestamp interval
# (packages/tooling/sandbox-env/README.md)
.github/scripts/wait-for-sandbox.sh
```

Hard-won mechanics baked into the harness (each was a live failure first):

- **Checkpoint ≠ proposal**: a `proposed` receipt only means the gossiped L2 block; the tx is not on L1 (and not reorg-able) until its block is **checkpointed**. The harness waits for the checkpointed tier, then resolves that checkpoint's exact canonical L1 block from its `CheckpointProposed` log.
- **Checkpoint publication and nonce healing are both drained**: an L1 rollback rewinds the sequencer publisher's account nonce while its cached nonce manager keeps counting, so the next checkpoint can park behind a gap and freeze the rollup. Pausing the sequencer only stops new blocks; a block already queued still publishes its checkpoint. If L1 is held and rolled back under that publish, the tx drops out of anvil's pool and the publisher waits on its nonce forever, because its stall and timeout clocks run on L1 time, which then stops. So before every rollback the suite pauses the sequencer and drains in-flight block production, then drains the serialized `healNonceGaps` task. After the rollback it restores those writers in reverse order: the first nonce-healing pass runs before checkpoint publication resumes.
- **Same-height re-inclusion is hash-sensitive and may be transient**: the automine sequencer can rebuild the restored tx's block at the same height on the new chain, so only the block hash reveals the reorg. A restored tx may also be proposed, pruned before that proposal is checkpointed, and proposed again. The harness accepts recovery only after a replacement-chain checkpoint and requires the persisted `reorgEpoch` to equal the number of observed demotions.
- **The rollback target is chosen after mining stops**: the harness enters upstream `EthCheatCodes.execWithPausedAnvil()`, reads the now-stable L1 tip, calculates the exact live depth to `checkpointL1Block - 1`, and calls `reorg(depth)`. It never carries depth arithmetic sampled from a moving chain into the rollback.
- **The replacement chain is proven before wallet state is accepted**: upstream `EthCheatCodes.mineEmptyBlock()` replaces the removed L1 range while pending publisher transactions remain unmineable. The harness then requires the checkpoint-height block hash to change and the old checkpoint's canonical `CheckpointProposed` log to be absent before it drives the node and waits specifically for `demoted`.
- **Alert timing is controlled, not inferred from whichever sandbox outcome happens**: every leg uses the public node-admin `pauseSequencer()` seam to suspend block production before the rollback. Quiet legs resume publication immediately after demotion and require `re-confirmed` with `hadAlerted: false`. Alerted legs keep the sequencer and L1 mining held until `grace-expired`, then resume and require `re-confirmed` with `hadAlerted: true`. A stale `finalized` receipt, an early failure, or a missing re-confirmation fails the leg.
- **Reorg-restored txs are re-selected and re-included**. An earlier note here claimed the sandbox block builder never re-proposes restored pool txs; that was wrong — the harness had over-deep rollbacks that could evict the tx, leaving nothing in the pool to re-select. Deterministic eviction is not claimed by this external-sandbox suite.

### Reorg detection and recovery are activity-gated; grace expiry is not

**With the sequencer running, the node notices an L1 unwind when it builds a block, and it only builds on new tx activity.** Waiting passively for a demote can therefore deadlock. The automated harness avoids that race by pausing the sequencer before the rollback: its archiver continues syncing L1 and reports the unwind without allowing another checkpoint submission. After demotion, the sequencer resumes and recovery becomes activity-gated again. From an earlier CI sandbox log — between `13:00:55` and `13:04:57` the node emitted five log lines and did nothing at all; the next tx arrived at `13:04:57`, and the chain built a block at `13:04:59`, published at `13:05:00`, and pruned at `13:05:01`. Four minutes of dead air ended four seconds after something poked it. The test had already given up.

`waitUntilWithActivity` / `waitForWithActivity` therefore back checkpoint and post-demotion recovery waits, sending a throwaway account deploy before the first predicate read and then every `NUDGE_INTERVAL_MS` (nudge failures are ignored because post-reorg sends legitimately bounce and the nudge is only there to make the builder run). Demotion itself is observed passively while the sequencer is paused. `REORG_DETECT_MS` (240 s) is a ceiling, not a measured delay. Grace expiry also remains passive while the alerted legs deliberately hold publication.

The reorg layer itself is never the slow part: it reacts within one poll tick of the prune.

The session's reorg task (`front-core/src/engine/reorg.ts`) runs a `ReorgMonitor` pass every 30 s while the page is visible — chain state only changes when a block is built, so polling faster buys nothing in production. The e2e harness runs the monitor's passes every 400 ms itself to keep detection tight against a sandbox it is actively driving.

The earlier "virgin-chain instability" was harness behavior, not chain flakiness. Its symptoms — `Existing nullifier` on the re-gossip, no demotion within the timeout, and later scenarios starving for checkpoints — traced to re-gossiping an already-re-included tx, calculating rollback depth from a racy adjacent L1-tip sample, allowing anvil to re-mine before the unwind was observed, and passive waits on an idle chain. Read the sandbox log and emitted outcomes before attributing a new failure to the platform; on failure the run uploads the sequencer's log as the `aztec-sandbox-log` artifact.

## Toolchain reality at the pin

Verified in **this repo's installed dependencies** at `6.0.0-nightly.20261013`:

- `@aztec-labs/ethereum/test` → `src/test/eth_cheat_codes.ts` — `EthCheatCodes.reorg(depth)` (`anvil_rollback` wrapped in `execWithPausedAnvil`, which pauses interval mining and automine and restores them), `reorgWithReplacement(depth, txs)` (`anvil_reorg`), and `mineEmptyBlock(n)`, which preserves pending transactions while producing a same-height empty replacement chain.
- `@aztec-labs/stdlib/interfaces/client` → `src/interfaces/aztec-node-admin.ts` — `pauseSequencer()` prevents new blocks while leaving archiver sync alive, but does not wait for in-flight block production; `resumeSequencer()` restores production. The admin RPC requires `AZTEC_ADMIN_API_KEY` or a sandbox started with `AZTEC_DISABLE_ADMIN_API_KEY=1`. `src/interfaces/aztec-node-debug.ts` — local-network `prove()` runs on the automine sequencer's serial queue, so awaiting it after a pause drains in-flight block production.
- `src/test/rollup_cheat_codes.ts` — `RollupCheatCodes` (`advanceToEpoch`, `advanceToNextEpoch`, `advanceSlots`, all via `EthCheatCodes.warp`; `markAsProven` storage-pokes the proven checkpoint tip — it is the control that **prevents** pruning).

**Not in the vendored fork**: `vendor/oxide/yarn-project` carries no cheat-codes source and no reorg e2e suites (its `end-to-end/src` holds oxide-specific tests only). The reference suites — `end-to-end/src/single-node/l1-reorgs/{blocks,messages}.parallel.test.ts`, `end-to-end/src/single-node/recovery/sync_after_reorg.test.ts`, `prune_when_cannot_build.test.ts` — and the `canPruneAtTime` rollup read exist **upstream in aztec-packages only**; they are cited here as upstream recipes, not as things runnable from this checkout.

Local network: `AZTEC_DISABLE_ADMIN_API_KEY=1 PROVER_TEST_DELAY_MS=120000 aztec start --local-network` (30–45 s to come up; health-check via the `node_getNodeInfo` JSON-RPC call in AGENTS.md). Anvil listens on `http://localhost:8545`, the L2 node on `http://localhost:8080`, and the node-admin API on `http://localhost:8880` (override with `SANDBOX_L1_RPC_URL`, `SANDBOX_URL`, and `AZTEC_NODE_ADMIN_URL` respectively).

Driver script: [`packages/front-core/test/e2e/reorg-l1.mjs`](../packages/front-core/test/e2e/reorg-l1.mjs) — zero-dep Node ≥20 for manual fixed-depth rollbacks and the shared `healNonceGaps(rpcUrl)` utility. The automated harness uses the public `@aztec-labs/ethereum/test` `execWithPausedAnvil`, `reorg`, and `mineEmptyBlock` seams directly so target selection, rollback, replacement, and observation share one mining hold; it uses the public node-admin pause/resume seam to control every rollback.

## Scenario A — L1 reorg (sandbox-runnable)

Exercises: demote on receipt regression, grace-window self-heal, no alert on re-confirm; best-effort
drop.

1. `aztec start --local-network`, then `.github/scripts/wait-for-sandbox.sh` (waits for the node and removes anvil's block timestamp interval).
2. Backend services up per `packages/tooling/sandbox-env/scripts/dev-env/start-servers-sandbox.sh` (or the sandbox subset you
   normally run). Open the web wallet with a funded account.
3. Send a payment. Wait for the row to reach **confirmed** — the ReorgMonitor is now polling the
   txHash receipt with its block anchor stamped on the row.
4. Force the reorg: `node packages/front-core/test/e2e/reorg-l1.mjs 3`. Expected: script prints
   `L1 reorg done: tip N -> N-3 (depth 3)`; the L2 node's archiver sees the L1 unwind and drops the
   L2 blocks whose proposals were reorged out.
5. Watch the wallet. The monitor's next pass re-reads the receipt. The receipt regresses (status
   `pending`, or an included status at a different block) → the row demotes to **in-progress**. The
   grace window (default 90 s) starts; no alert yet.
6. If the tx re-includes, the row returns to **confirmed** with no alert — the sequencer does
   re-select restored pool txs, usually within seconds and at the same block height. If the rollback
   went deep enough to pass the tx's proof anchor the pool evicts it instead, and the row lands
   **failed**. (If the app was backgrounded through the grace window, on foreground the receipt is
   re-fetched before any deferred alert fires.)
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
2. Foreground variant: `node packages/front-core/test/e2e/reorg-l1.mjs 70`. Expected: the monitor's next pass re-reads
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
- **Monitor outcome events** (`ConfirmationOutcome` union): `demoted`, `re-confirmed` (carries
  `hadAlerted` for the corrective notice), `failed`, `grace-expired`, `finalized`. The notification
  producer consumes these; entries dedupe via `createIfAbsent`, so re-running a scenario must not
  duplicate alerts.
- **Notification center**: alert only on `failed` / `grace-expired`; corrective notice after a
  re-confirm that had alerted. A domain record's own producer owns its outcome: a dropped withdrawal burn is reported once, as "Withdrawal failed" by the bridge producer, and the reorg producer stays silent for `source: "withdrawal"`; the corrective for a re-confirmed burn reads "Withdrawal resumed".
- **Logs**: the happy path is silent by design — the services log via `console.warn` on error paths
  only. Grep-able tags: `[ReorgMonitor]` (record/listener failures) and `[runtime] reorg failed` (pass, tracker wake or PXE sync failures).
  Visible in the browser console.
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
