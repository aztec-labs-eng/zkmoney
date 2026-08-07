---
title: Reorg Verification Recipe
---

# Reorg Verification Recipe

Scripted, repeatable recipe for proving the wallet's reorg-handling layer (ReorgMonitor,
epoch-guarded store demotes, ReorgBootMount wiring) against real forced reorgs on a local network.
The automated harness below has a CI shard (`ci-reorg-e2e.yml` → `reorg-e2e` job, manual dispatch —
see "Harness status on v5.1.0" under Limitations); the manual scenarios further down remain
app-in-the-loop and are not CI-runnable.

## Automated harness

`packages/front-core/test/e2e/reorgSandbox.e2e.ts` (`pnpm test:e2e:reorg` from
`packages/front-core`; own vitest config, never picked up by `pnpm test`) runs the four
sender/recipient × recover/no-recover journeys against a live local network with real anvil
rollbacks. Start the network with the prover delayed so recent blocks stay unproven and unwindable:

```shell
PROVER_TEST_DELAY_MS=120000 aztec start --local-network
```

Hard-won mechanics baked into the harness (each was a live failure first):

- **Checkpoint ≠ proposal**: a `proposed` receipt only means the gossiped L2 block; the tx is not on
  L1 (and not reorg-able) until its block is **checkpointed**. The harness syncs every rollback on
  the checkpointed tier.
- **Nonce healing**: an L1 rollback rewinds the sequencer publisher's account nonce while its cached
  nonce manager keeps counting — the next checkpoint parks behind the gap and the rollup freezes.
  `healNonceGaps` in `scripts/reorg-l1.mjs` (run on an interval by the suite) closes the gap and
  kicks a block; without it every post-rollback chain stalls.
- **Same-height re-inclusion**: the automine sequencer rebuilds the restored tx's block at the SAME
  height on the new chain — only the block hash reveals the reorg (this is what made `hasBlockMoved`
  hash-aware).
- **Deep rollback ⇒ eviction**: rolling back past the tx's proof anchor makes the pool evict it
  (`dropped` → terminal failed); a shallower rollback leaves it pending, re-includable until grace
  expiry. Both are designed alert paths and both are exercised — which is why rollback depth has to
  be deliberate, see below.
- **Depth is measured from the checkpoint, not from before the send**: the rollback unwinds back to
  the last L1 tip that still saw the tx un-checkpointed, so a "shallow" rollback stays shallow no
  matter how long the checkpoint took to land. Deriving it from a pre-send tip instead makes depth a
  function of wall-clock — on a slow or cold chain the send→checkpoint span alone overshoots the
  proof anchor, silently turning every recover leg into an eviction. `extraDepth` is then the only
  thing that deliberately overshoots, for the no-recover legs.
- **Reorg-restored txs ARE re-selected and re-included** (verified in CI: three demote →
  quiet-re-confirm cycles, zero fallbacks). An earlier note here claimed the sandbox block builder
  never re-proposes restored pool txs; that was wrong — it was this harness's over-deep rollback
  evicting the tx, leaving nothing in the pool to re-select. Do not file it upstream.

### Reorg detection is activity-gated — every post-reorg wait must drive the chain

**The node notices an L1 unwind only when it builds a block, and it only builds on new tx
activity.** Waiting passively for a demote therefore deadlocks: the observation you are waiting for
cannot happen until you cause it. From a CI sandbox log — between `13:00:55` and `13:04:57` the node
emitted five log lines and did nothing at all; the next tx arrived at `13:04:57`, and the chain
built a block at `13:04:59`, published at `13:05:00`, and pruned at `13:05:01`. Four minutes of dead
air ended four seconds after something poked it. The test had already given up.

So `waitUntilWithActivity` / `waitForWithActivity` back every post-reorg wait, sending a throwaway
account deploy every `NUDGE_INTERVAL_MS` (nudge failures ignored — post-reorg sends legitimately
bounce, and the nudge is only there to make the builder run). `REORG_DETECT_MS` (240 s) is then just
a ceiling on a chain being actively driven, not a measured delay. The recover leg's grace window
must still outlast detection _plus_ the re-confirm wait, or it expires mid-observation and mints the
exact alert that leg asserts never fires.

The reorg layer itself is never the slow part: it reacts within one poll tick of the prune.

`ReorgMonitor` re-reads receipts on a fixed 30 s tick — chain state only changes when a block is
built, so polling faster buys nothing in production. The e2e harness overrides it with
`pollIntervalMs: 400` to keep detection tight against a sandbox it is actively driving.

This is what the "virgin-chain instability" always was, and it was misread as chain flakiness across
several sessions. Every one of the symptoms — `Existing nullifier` on the re-gossip, "no demote
within 60 s", and a scenario timing out waiting for a checkpoint — traced back to this harness: the
re-gossip throwing on an already-re-included tx, rollback depth scaling with wall-clock (above), and
passive waits on an idle chain. Read the sandbox log and the emitted outcomes before attributing a
failure to the platform; on failure the run uploads the sequencer's log as the `aztec-sandbox-log`
artifact.

## Toolchain reality at the pin

Verified in **this repo's installed dependencies** (`@aztec/ethereum@5.1.0`, exported via the
`@aztec/ethereum/test` subpath):

- `src/test/eth_cheat_codes.ts` — `EthCheatCodes.reorg(depth)` (~:430; `anvil_rollback` wrapped in
  `execWithPausedAnvil`, which pauses interval-mining + automine and restores them), `reorgTo(n)`
  (~:440), `reorgWithReplacement(depth, txs)` (~:466; `anvil_reorg`).
- `src/test/rollup_cheat_codes.ts` — `RollupCheatCodes` (`advanceToEpoch` ~:140,
  `advanceToNextEpoch` ~:160, `advanceSlots`, all via `EthCheatCodes.warp`; `markAsProven` ~:215
  storage-pokes the proven checkpoint tip — it is the control that **prevents** pruning).

**Not in the vendored fork**: `vendor/oxide/yarn-project` carries no cheat-codes source and no reorg
e2e suites (its `end-to-end/src` holds oxide-specific tests only). The reference suites —
`end-to-end/src/single-node/l1-reorgs/{blocks,messages}.parallel.test.ts`,
`end-to-end/src/single-node/recovery/sync_after_reorg.test.ts`, `prune_when_cannot_build.test.ts` —
and the `canPruneAtTime` rollup read exist **upstream in aztec-packages only**; they are cited here
as upstream recipes, not as things runnable from this checkout.

Local network: `aztec start --local-network` (30–45 s to come up; health-check via the
`node_getNodeInfo` JSON-RPC call in CLAUDE.md). Anvil listens on `http://localhost:8545`, the L2
node on `http://localhost:8080` (adjust the script's `rpcUrl` arg if yours differ).

Driver script: [`scripts/reorg-l1.mjs`](../scripts/reorg-l1.mjs) — zero-dep Node ≥20, mirrors the
pinned `EthCheatCodes.reorg()` RPC sequence exactly. Also importable:
`reorgL1(rpcUrl, depth, {holdMining})` and `healNonceGaps(rpcUrl)` (see the automated harness
above). `reorgWithReplacement` is not scripted (it needs per-tx payloads; use it from a Node REPL
against the installed package if required).

## Scenario A — L1 reorg (sandbox-runnable)

Exercises: demote on receipt regression, grace-window self-heal, no alert on re-confirm; best-effort
drop.

1. `aztec start --local-network`; wait for the health check to pass.
2. Backend services up per `packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh` (or the
   sandbox subset you normally run). Launch the app (simulator; `IS_TEST_ACCOUNT = true` in
   `src/config.ts` avoids biometric prompts) with a funded account.
3. Send a payment. Wait for the row to reach **confirmed** — the ReorgMonitor is now polling the
   txHash receipt with its block anchor stamped on the row.
4. Force the reorg: `node scripts/reorg-l1.mjs 3`. Expected: script prints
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
2. Foreground variant: `node scripts/reorg-l1.mjs 70`. Expected: the monitor's next pass re-reads
   every non-finalized receipt and reconciles the rows.
3. App-closed variant: kill the app first, then run the rollback, then reopen. Expected: the on-open
   reconcile walks receipts per txHash before anything else.
4. Reconcile outcome per record: if the tx re-included by the time the receipt is walked (the
   sandbox sequencer republishes fast), the record heals to **confirmed** with no false alert; if
   the receipt reads dropped, the record lands **failed** and the alert fires on open.
5. PXE: fact retraction on unwind is silent; demand passes kick a PXE sync last, after which
   balances self-heal.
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
  re-confirm that had alerted; freeze routes to the exit flow instead of a retry alert.
- **Logs**: the happy path is silent by design — the services log via `console.warn` on error paths
  only. Grep-able tags: `[ReorgMonitor]` (pass/record/listener/L1-re-check/PXE-kick failures),
  `[runFreezeSweep]`, and `[ReorgBootMount]` in the boot wiring. Visible in the Metro console (Debug
  builds).
- **Coverage split**: Scenario A covers demote/self-heal with no false alert (plus the backgrounded
  variant), drops best-effort; Scenario B covers the app-closed reconcile and the deep-unwind path.
  Deterministic drops and the remaining edges (recipient rows, migrated rows, foreign networks,
  freeze) are covered by the front-core unit suites, not this recipe.

## Limitations

- **Harness status on v5.1.0**: every journey has passed individually, but a full four-leg run does
  not go green in one shot. Two chain-side behaviors post-rollback: the sequencer publisher can
  wedge into a checkpoint-rebuild/prune loop (the rebuilt checkpoint never lands on L1, the
  archiver prunes it back, repeat — `healNonceGaps` no longer clears it), which starves later legs
  of checkpoints; and the recover leg's minimum rollback can land below the instantly rebuilt
  chain, so the watched receipt never changes and there is no demote to observe (the wallet
  staying silent is correct). Both need harness work (depth calc, publisher heal), not wallet
  work — the suite stays manual-dispatch until then.

- **The manual scenarios are not CI-runnable**: scenario B.1 needs a prover-configured network the
  default sandbox does not provide, and both scenarios need a running app to observe. CI coverage is
  the front-core unit suites plus the automated harness (`reorg-e2e` job).
- **The default sandbox cannot prune**: proving is bypassed, so B.1 is manual against an upstream
  harness; B.2 is the runnable proxy.
- **Deterministic DROPPED is out of reach** without the upstream in-process delayer harness — the
  sandbox sequencer republishes reorged-out txs within seconds.
- **TXE has no reorgs** — nothing is asserted from Noir tests.
- **iOS steps are manual**: launching the app, sending the payment, and observing rows/alerts happen
  by hand in the simulator or on device.
