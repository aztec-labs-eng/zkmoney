---
title: Reorg Verification Recipe
---

# Reorg Verification Recipe

Scripted, repeatable procedure for validating the wallet's reorg handling (`ReorgMonitor`,
epoch-guarded store demotions, and `ReorgBootMount` initialization) against forced reorgs on a local network.
The automated harness below has a CI shard (`ci-reorg-e2e.yml` → `reorg-e2e` job, manual dispatch —
see "Harness status on v5.1.0" under Limitations); the manual scenarios further down remain
app-in-the-loop and are not CI-runnable.

## Automated harness

`packages/front-core/test/e2e/reorgSandbox.e2e.ts` (`pnpm test:e2e:reorg` from
`packages/front-core`; own vitest config, never picked up by `pnpm test`) runs the four
sender/recipient × recover/no-recover scenarios against a local network with real Anvil
rollbacks. Start the network with the prover delayed so recent blocks stay unproven and unwindable:

```shell
PROVER_TEST_DELAY_MS=120000 aztec start --local-network
```

The harness encodes these constraints, which were identified during testing:

- **Checkpoint ≠ proposal**: a `proposed` receipt only means the gossiped L2 block; the tx is not on
  L1 and is not subject to an L1 reorg until its block is **checkpointed**. The harness synchronizes every rollback on
  the checkpointed tier.
- **Nonce healing**: an L1 rollback rewinds the sequencer publisher's account nonce while its cached
  nonce manager keeps counting. The next checkpoint waits behind the nonce gap, which stops
  checkpoint publication. The suite runs `healNonceGaps` in `scripts/reorg-l1.mjs` on an interval
  to close the gap and submits a transaction so the sequencer builds a block. Without it,
  checkpoint publication stops after every rollback.
- **Same-height re-inclusion**: the automine sequencer rebuilds the restored transaction's block at the same
  height on the new chain — only the block hash reveals the reorg (this is what made `hasBlockMoved`
  hash-aware).
- **Deep rollback ⇒ eviction**: rolling back past the tx's proof anchor makes the pool evict it
  (`dropped` → terminal failed); a shallower rollback leaves it pending, re-includable until grace
  expiry. Both are designed alert paths and both are exercised — which is why rollback depth has to
  be deliberate, see below.
- **Depth is measured from the checkpoint, not from before the send**: the rollback unwinds back to
  the last L1 tip that still saw the tx un-checkpointed, so a "shallow" rollback stays shallow no
  matter how long checkpoint publication took. Deriving it from a pre-send tip instead makes depth a
  function of elapsed time. On a slow or recently started chain, the send-to-checkpoint interval can
  pass the proof anchor and cause every recovery scenario to evict the transaction. Only
  `extraDepth` should deliberately pass the proof anchor in the no-recovery scenarios.
- **Reorg-restored txs ARE re-selected and re-included** (verified in CI: three demote →
  quiet-re-confirm cycles, zero fallbacks). An earlier note here claimed the sandbox block builder
  never re-proposes restored pool txs; that was wrong — it was this harness's over-deep rollback
  evicting the transaction and leaving nothing in the pool to select again. This is not an upstream
  defect.

### Reorg detection requires block production

**The node notices an L1 unwind only when it builds a block, and it only builds on new tx
activity.** Waiting without submitting a transaction cannot complete because the node has not
processed the L1 unwind. In one CI sandbox log, between `13:00:55` and `13:04:57` the node
emitted five log lines and did nothing at all; the next tx arrived at `13:04:57`, and the chain
built a block at `13:04:59`, published it at `13:05:00`, and pruned it at `13:05:01`. The node
remained idle for four minutes and resumed four seconds after a new transaction. The test had
already timed out.

So `waitUntilWithActivity` / `waitForWithActivity` back every post-reorg wait, sending a throwaway
account deployment every `NUDGE_INTERVAL_MS`. Errors from these trigger transactions are ignored
because post-reorg sends can fail and their only purpose is to make the builder run.
`REORG_DETECT_MS` (240 seconds) is a timeout for a chain that is receiving transactions, not a
measured delay. The recovery scenario's grace window must exceed detection plus the re-confirmation
wait. Otherwise it expires during observation and creates the alert that the scenario expects not
to receive.

The reorg layer reacts within one poll interval after pruning.

`ReorgMonitor` re-reads receipts on a fixed 30 s tick — chain state only changes when a block is
built, so faster production polling provides no benefit. The end-to-end harness sets
`pollIntervalMs: 400` for faster detection while it submits transactions to the sandbox.

These failures were caused by idle-chain detection and were previously attributed to chain
instability. The symptoms included `Existing nullifier` during resubmission, no demotion within 60
seconds, and a timeout while waiting for a checkpoint. Their causes were resubmitting a transaction
that was already included again, deriving rollback depth from elapsed time, and waiting on an idle
chain. Check the sandbox log and emitted outcomes before attributing a failure to the platform. On
failure, the run uploads the sequencer log as the `aztec-sandbox-log` artifact.

## Reorg tools available at the pinned version

Verified in **this repo's installed dependencies** (`@aztec/ethereum@5.1.0`, exported via the
`@aztec/ethereum/test` subpath):

- `src/test/eth_cheat_codes.ts` — `EthCheatCodes.reorg(depth)` (~:430; `anvil_rollback` wrapped in
  `execWithPausedAnvil`, which pauses interval-mining + automine and restores them), `reorgTo(n)`
  (~:440), `reorgWithReplacement(depth, txs)` (~:466; `anvil_reorg`).
- `src/test/rollup_cheat_codes.ts` — `RollupCheatCodes` (`advanceToEpoch` ~:140,
  `advanceToNextEpoch` ~:160, `advanceSlots`, all via `EthCheatCodes.warp`; `markAsProven` ~:215
  writes the proven checkpoint tip directly and therefore **prevents** pruning).

**Not in the vendored fork**: `vendor/oxide/yarn-project` contains no cheat-codes source or reorg
e2e suites (its `end-to-end/src` contains only Oxide-specific tests). The reference suites —
`end-to-end/src/single-node/l1-reorgs/{blocks,messages}.parallel.test.ts`,
`end-to-end/src/single-node/recovery/sync_after_reorg.test.ts`, `prune_when_cannot_build.test.ts` —
and the `canPruneAtTime` rollup read exist **upstream in aztec-packages only**; they are cited here
as upstream recipes, not as things runnable from this checkout.

Local network: `aztec start --local-network` (30–45 seconds to become available; check it with the
`node_getNodeInfo` JSON-RPC call in CLAUDE.md). Anvil listens on `http://localhost:8545`, the L2
node on `http://localhost:8080` (adjust the script's `rpcUrl` arg if yours differ).

Driver script: [`scripts/reorg-l1.mjs`](../scripts/reorg-l1.mjs) — zero-dep Node ≥20, mirrors the
pinned `EthCheatCodes.reorg()` RPC sequence exactly. Also importable:
`reorgL1(rpcUrl, depth, {holdMining})` and `healNonceGaps(rpcUrl)` (see the automated harness
above). `reorgWithReplacement` is not scripted (it needs per-tx payloads; use it from a Node REPL
against the installed package if required).

## Scenario A — L1 reorg (sandbox-runnable)

Validates demotion after receipt regression, restoration during the grace window, no alert after
re-confirmation, and best-effort drop handling.

1. `aztec start --local-network`; wait for the health check to pass.
2. Backend services up per `packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh` (or the
   sandbox subset you normally run). Launch the app (simulator; `IS_TEST_ACCOUNT = true` in
   `src/config.ts` avoids biometric prompts) with a funded account.
3. Send a payment. Wait for the row to reach **confirmed** — the ReorgMonitor is now polling the
   `txHash` receipt with its block anchor stored on the row.
4. Force the reorg: `node scripts/reorg-l1.mjs 3`. Expected: script prints
   `L1 reorg done: tip N -> N-3 (depth 3)`; the L2 node's archiver sees the L1 unwind and drops the
   L2 blocks whose proposals were reorged out.
5. Watch the wallet. The monitor's next pass re-reads the receipt. The receipt regresses (status
   `pending`, or an included status at a different block) → the row demotes to **in-progress**. The
   grace window (default 90 s) starts; no alert yet.
6. If the tx re-includes, the row returns to **confirmed** with no alert — the sequencer does
   re-select restored pool txs, usually within seconds and at the same block height. If the rollback
   depth passes the transaction's proof anchor, the pool evicts it and the row is marked
   **failed**. (If the app was backgrounded through the grace window, on foreground the receipt is
   re-fetched before any deferred alert is sent.)
7. Drop variant (best-effort): a deterministic DROPPED receipt requires delaying the sequencer's
   republish. The upstream l1-reorgs suites do this with in-process delayers, which are unavailable
   against an external sandbox. If the receipt becomes `dropped`, expect the row to
   be marked **failed** with an immediate alert. Deterministic drop coverage is in the front-core unit
   tests.

## Scenario B — deep unwind / epoch prune

Validates a deep unwind, reconciliation and alerting when the app opens, and PXE state restoration.

### B.1 True epoch prune (requires a prover-configured network — not the default sandbox)

The real prune path: run a network with a prover configured (upstream `setupWithProver`-style
harness), **withhold proofs**, then `RollupCheatCodes.advanceToNextEpoch()` or `advanceToEpoch(n)` to
advance L1 time past the proof deadline. Once the rollup allows pruning (upstream reads
`canPruneAtTime`), the node prunes and unwinds the L2 chain below the proven tip. Calling
`markAsProven` prevents pruning. The default sandbox bypasses proving (single sequencer, no
unproven window to prune), so this sub-scenario is **manual and deferred to the upstream harness**.
The steps are recorded here so they can be repeated when such a network is available:

1. Start the prover-configured network and configure the app to use it.
2. Send and confirm a payment as in A.1–A.3. Do **not** publish proofs.
3. `advanceToNextEpoch()` repeatedly until the rollup's prune condition is met and the node unwinds.
4. Observe the wallet as in B.2 steps 4–6 below (the wallet-side path is identical).

### B.2 Sandbox-runnable proxy: deep L1 rollback

A deep L1 rollback unwinds a long stretch of L2 blocks at once — the wallet-side path is the same
receipt check as any reorg, exercised here at a depth similar to pruning.

1. Sandbox + app up, payment sent and **confirmed**, and enough chain history: the L1 tip must
   exceed the rollback depth (let the sandbox run, or send a few txs — the sandbox mines on
   activity).
2. Foreground variant: `node scripts/reorg-l1.mjs 70`. Expected: the monitor's next pass re-reads
   every non-finalized receipt and reconciles the rows.
3. App-closed variant: kill the app first, then run the rollback, then reopen. Expected: the on-open
   reconciliation checks receipts by `txHash` before any other action.
4. Reconcile outcome per record: if the transaction is included again by the time the receipt is
   checked (the sandbox sequencer republishes quickly), the record returns to **confirmed** with no false alert.
   If the receipt is `dropped`, the record is marked **failed** and the alert appears when the app
   opens.
5. PXE: fact retraction during unwind produces no event. Demand-driven checks trigger a PXE sync
   last, after which balances are synchronized.
6. All stores consistent afterward: no record left in a state its receipt contradicts.

## Wallet-side observation points

- **Tx row status transitions** (the primary signal): confirmed → in-progress (demote) → confirmed
  (re-confirm, no alert) or failed (alert). Anchors (`blockNumber`/`blockHash`/`tier`) rewrite on
  re-confirm at the new block.
- **Monitor outcome events** (`ConfirmationOutcome` union): `demoted`, `re-confirmed` (includes
  `hadAlerted` for the corrective notice), `failed`, `grace-expired`, `finalized`. The notification
  producer consumes these; entries dedupe via `createIfAbsent`, so re-running a scenario must not
  duplicate alerts.
- **Notification center**: alert only on `failed` or `grace-expired`; corrective notice after a
  re-confirmation that produced an alert; a freeze notification opens the exit flow instead of a
  retry alert.
- **Logs**: successful processing produces no logs. The services use `console.warn` only for
  errors. Searchable tags are `[ReorgMonitor]` (pass, record, listener, L1 recheck, and PXE sync
  failures), `[runFreezeSweep]`, and `[ReorgBootMount]` in the initialization code. They are visible in the Metro console in Debug
  builds.
- **Coverage split**: Scenario A covers demotion and restoration with no false alert, including the
  backgrounded variant, and provides best-effort drop coverage. Scenario B covers reconciliation
  while the app is closed and the deep unwind.
  Deterministic drops and the remaining cases (recipient rows, migrated rows, foreign networks,
  freeze) are covered by the front-core unit suites, not this recipe.

## Limitations

- **Harness status on v5.1.0**: every scenario has passed individually, but one run does not yet pass
  all four scenarios. Two chain behaviors occur after rollback. The sequencer publisher can enter a
  repeated checkpoint rebuild and prune cycle because the rebuilt checkpoint is not published on
  L1 and `healNonceGaps` no longer resolves the condition. Later scenarios then receive no
  checkpoints. The recovery scenario's minimum rollback can also end below the immediately rebuilt
  chain, so the watched receipt never changes and there is no demote to observe (the wallet
  staying silent is correct). Both need harness work (depth calculation and publisher recovery), not wallet
  work — the suite stays manual-dispatch until then.

- **The manual scenarios are not CI-runnable**: scenario B.1 needs a prover-configured network the
  default sandbox does not provide, and both scenarios need a running app to observe. CI coverage is
  the front-core unit suites plus the automated harness (`reorg-e2e` job).
- **The default sandbox cannot prune**: proving is bypassed, so B.1 is manual against an upstream
  harness; B.2 is the runnable proxy.
- **Deterministic `DROPPED` cannot be produced** without the upstream in-process delayer harness. The
  sandbox sequencer republishes reorged-out txs within seconds.
- **TXE has no reorgs** — nothing is asserted from Noir tests.
- **iOS steps are manual**: launching the app, sending the payment, and observing rows/alerts happen
  by hand in the simulator or on device.
