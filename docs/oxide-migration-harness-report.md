# Running two Aztec protocol versions concurrently: the oxide v4→v5 migration harness

A deep reference on how `oxide/migration/` runs two different Aztec protocol versions (two rollups, two nodes, two client-side PXEs) against one local anvil L1 at the same time — written so the same substrate can be reproduced in the obsidion-wallet SDK e2e tests.

Source of truth (all paths relative to the oxide repo):

| Piece | Path |
|---|---|
| Orchestrator | `migration/run.sh`, `migration/lib.sh` |
| Harness (self-contained, oxide-independent) | `migration/harness/` (`scripts/up.sh`, `scripts/lib.sh`, `scripts/upgrade.sh`, `scripts/driver.sh`, `driver/driver.mjs`) |
| Setup notes | `migration/SETUP.md`, `migration/README.md` |
| Embedded-PXE client setup | `yarn-project/scripts/src/lib/setup.ts` |

**The harness is the reusable part.** It is a frozen snapshot of `just-mitch/migration-test-infra` with zero oxide dependencies: it only needs docker, foundry (`anvil`/`cast`), `jq`, `python3`, `node`, and the two Aztec toolchains installed under `~/.aztec/versions/`. Everything oxide-specific (TEE portals, refund flows, AWS/SSM) lives in the orchestrator layer above it and can be ignored for a wallet-SDK test.

---

## 1. What the harness produces

After `make up` (in `migration/harness/`):

```
anvil :8545 (chain-id 31337, sole miner = the chain driver, automine OFF)
 ├─ shared L1: Registry, Governance, GSE, FeeAsset(+Handler), FeeJuicePortal, RewardDistributor
 ├─ rollup v4  (deployed by aztecprotocol/aztec:4.3.0)              ← CANONICAL
 └─ rollup v5  (deployed by aztecprotocol/aztec:5.0.0-nightly.*)    ← registered, NOT canonical

node-v4  docker container, image 4.3.0,   :8080, pinned ROLLUP_VERSION=<v4 version>
node-v5  docker container, image 5.0.0-*, :8081, pinned ROLLUP_VERSION=<v5 version>

chain driver  (single node process on the host): mines L1, proves both rollups,
              populates both rollups' L1 Outbox every ~300ms

state/addresses.json  — every deployed address + per-rollup version + genesis SponsoredFPC
```

Both L2 chains produce and prove blocks simultaneously. `make upgrade` later flips the canonical pointer to v5; both nodes keep serving their own rollup throughout (a node never migrates).

## 2. The L1 substrate: one anvil, one registry, two rollups

### 2.1 Anvil

```
anvil --host 0.0.0.0 --port 8545 --chain-id 31337 --gas-limit 1000000000 --accounts 20
```

Started once, with automine ON initially. The driver turns automine off later — ordering matters (§3).

### 2.2 Deploy order and which image deploys what

1. **v4 image deploys the shared layer + the v4 rollup** in one shot:
   `docker run aztecprotocol/aztec:4.3.0 deploy-l1-contracts --l1-rpc-urls http://host.docker.internal:8545 --private-key <acct0> --test-accounts --sponsored-fpc --json`
   Genesis fidelity: the v4 node must run against contracts deployed by its own version's bytecode.
2. **v5 image deploys ONLY a second rollup into the same registry**:
   `docker run aztecprotocol/aztec:5.0.0-* deploy-new-rollup --registry-address <registry> ...`
   `deploy-new-rollup` deploys the rollup contract but does **not** register it.

Both deploys run while anvil still automines. A forge broadcast against a non-automining anvil races on nonce/gas ("replacement transaction underpriced"), so all forge-driven deploys must finish before the driver takes over mining.

Both images are passed `AZTEC_TARGET_COMMITTEE_SIZE=0` (no staking/committee — the single validator key is enough) and the same `AZTEC_SLOT_DURATION=24` (§3.2 explains why they must match).

### 2.3 Registered vs canonical — the trick that lets both nodes boot

The Aztec `Registry` tracks two distinct notions:

- **Registered** — present in the `versionToRollup` mapping. `getRollup(version)` resolves it. A sequencer node **refuses to boot** against an unregistered rollup ("Rollup address is undefined"). Registration is forever.
- **Canonical** — `getCanonicalRollup()` returns the rollup whose version sits in the **last element of the `versions[]` array**. Exactly one at a time. (In oxide this gates permissionless portal freezing; in a wallet test it is simply "which chain is current".)

`Registry.addRollup(address)` does **both at once** (mapping insert + array push). To have v5 registered-but-not-canonical, the harness:

1. Impersonates the governance contract and calls `addRollup(v5)`:
   ```bash
   cast rpc anvil_impersonateAccount $GOV
   cast rpc anvil_setBalance $GOV 0xde0b6b3a7640000
   cast send $REGISTRY "addRollup(address)" $V5 --from $GOV --unlocked
   # mirrored on the GSE for staking fidelity (no-op at committee size 0)
   cast rpc anvil_stopImpersonatingAccount $GOV
   ```
2. Points canonical **back at v4** by overwriting the last `versions[]` element directly in storage:
   ```bash
   # versions[] length at slot 2; elements at keccak256(slot2)+i
   base=$(cast keccak 0x…02)
   last_slot=$(python3 -c "print(hex(int('$base',16)+$LEN-1))")
   cast rpc anvil_setStorageAt $REGISTRY $last_slot $(cast to-uint256 $V4_VERSION)
   ```

The later governance cutover (`make upgrade`) is the same storage write pointing canonical at v5. Both operations are idempotent and verified with a `getCanonicalRollup()` read-back.

> **Warning:** the `versions[]`-length-at-slot-2 layout was verified empirically (via `cast storage`) against the 4.3.0-deployed Registry. Re-verify if your base version differs — a silent layout change makes `set_canonical_rollup` corrupt an unrelated slot.

## 3. The chain driver: why two sequencers can share one anvil

`driver/driver.mjs` — a single host-side node process, the linchpin of the whole design.

### 3.1 Sole miner, clock held ahead of wall

A sequencer's publisher submits each `propose` tx `ethereumSlotDuration` (12s) **before** its target L2 slot begins, expecting real-network mempool latency. The rollup's `propose` requires `header.slot == getCurrentSlot()`, derived from the L1 block timestamp at execution. Anvil has no mempool latency, so the driver recreates the timing:

- `setAutomine(false)` + `setIntervalMining(0)` — the driver is the **only** block producer.
- Every tick (300ms): mine one block with timestamp = `wallclock + LEAD_SEC` (12s = ethereumSlotDuration). A propose submitted at `slotStart − 12s` is therefore mined at ~`slotStart`, inside its slot.

### 3.2 One driver, N rollups

Two "sole miner" drivers would fight over block production, and the time warp is global to the anvil — so **one driver serves both rollups**, applying per-rollup work in turn each tick:

- **`markAsProven`** (the AnvilTestWatcher cheat): marks pending checkpoints proven so the pending chain finalizes instead of being pruned past the proof window.
- **Outbox settlement** (`insertOutbox`): reads each epoch's L2→L1 messages from that rollup's **node** (`node.getL2ToL1Messages(epoch)` returns the `Fr[][][][]` shape `computeEpochOutHash` consumes), computes the epoch out-hash, and writes it into the L1 Outbox's per-epoch storage slot. Without this, `Outbox.consume` reverts — `markAsProven` alone suffices for account smokes but **not** for any L2→L1 message (withdrawals, bridge exits). Past epochs are settled once; the **current** epoch is re-settled every tick so a message can finalize on L1 without waiting for the epoch to close.

Both rollups share `AZTEC_SLOT_DURATION=24`, so the single 12s-ahead clock serves both sequencers. Cross-version caveat: 4.3.0 and the 5.0.0 nightly happen to share the cheat-code storage layout (`stfStorageSlot`, 1-arg outbox epoch-root slot), so one toolchain (`DRIVER_VERSION` = the v5 one) drives both. **Check this holds for your version pair** — if the layouts diverge the driver must import version-matched `RollupCheatCodes` per rollup.

### 3.3 Startup ordering (subtle, load-bearing)

The driver runs its per-rollup work **inline in the mining loop**. Pointing it at a rollup whose node is not yet serving makes that rollup's outbox settlement block the loop on a retrying RPC, starving the *other* rollup's block production. So:

1. Start driver with **v4 only** → boot node-v4 → wait healthy → smoke v4.
2. Register v5, reassert v4 canonical → boot node-v5 → wait healthy.
3. **Restart** driver with `v4=<addr> v5=<addr>` → smoke v5.

Once both nodes are up, transient `ECONNREFUSED` from either node is tolerated (the driver keeps proving from L1 and settles that rollup's outbox when its node answers).

### 3.4 Clock catch-up guard

The rollup deploys warp anvil's clock minutes into the future (genesis slot timing). The driver never rewinds — it idles until wall clock catches up, and no sequencer can produce a block in that window. Any liveness check started inside the window would falsely fail, so the harness gates every smoke on `wait_l1_caught_up`: poll until `latestL1Timestamp − wall − LEAD_SEC ≤ 0` (bounded at ~5min).

## 4. The nodes

Each node is a docker container from **its own version's image**, started via the version-generic `start_node <label>`:

```bash
docker run -d --name node-$label --add-host host.docker.internal:host-gateway -p $PORT:$PORT \
  -e ETHEREUM_HOSTS=http://host.docker.internal:8545 -e L1_CHAIN_ID=31337 \
  -e REGISTRY_CONTRACT_ADDRESS=$REGISTRY \
  -e ROLLUP_VERSION=$VERSION \            # ← pins the node to ITS rollup forever
  -e VALIDATOR_PRIVATE_KEYS=$ACCT0_KEY \
  -e TEST_ACCOUNTS=true -e SPONSORED_FPC=true -e P2P_ENABLED=false \
  -e AZTEC_PORT=$PORT \
  $IMAGE start --node --sequencer
```

Key points:

- **`ROLLUP_VERSION` pinning** is what keeps node-v4 serving the v4 rollup across the canonical cutover. Without it a node resolves the canonical rollup at boot, and the pre-cutover/post-cutover behavior becomes boot-order-dependent.
- Same registry, same L1, same validator key for both — only image, port, and `ROLLUP_VERSION` differ.
- Health = `GET /status` → 200 (polled up to 240s; a cold boot does a CRS fetch + archiver sync).
- Avoid needless restarts of a healthy node: a cold reboot's CRS fetch + full archiver resync can blow readiness budgets (the harness explicitly skips restarting node-v5 at cutover if it already answers).

## 5. The two PXEs

There is **no standalone PXE process** anywhere in this setup. Every client runs an embedded, ephemeral PXE in-process, built from the Aztec packages in the calling code's `node_modules`:

```ts
const node = createAztecNodeClient(nodeUrl);           // :8080 for v4, :8081 for v5
const wallet = await EmbeddedWallet.create(node, {
  ephemeral: true,
  pxe: { proverEnabled: info.realProofs },             // false on the local harness
});
```

The constraint that shapes everything: **two Aztec protocol versions cannot coexist in one `node_modules`.** Consequences and how oxide handles each:

| Problem | oxide's answer |
|---|---|
| v4 client code needs v4 `@aztec/*`, v5 needs v5 | Two separate git worktrees (`~/apps/oxide` @ 4.3.0 deps, `~/apps/oxide-v5` @ 5.0.0 deps), each with its own install. The orchestrator `cd`s between them per step. |
| A "version-neutral" wallet CLI | Per-version binaries from the toolchain installs: `~/.aztec/versions/<v>/node_modules/.bin/aztec-wallet` — the v4 wallet only ever talks to :8080, v5 to :8081. |
| PXE on-disk state colliding between versions | Ephemeral PXEs; where the CLI wallet needs a data dir, one per version (`state/wallet-v4`, `state/wallet-v5`). Account aliases/keys are also per-tree. |
| Compiling version-matched Noir artifacts | Explicit toolchain pins per side: the v4 build runs under the 4.3.0-matched standalone `nargo` + the 4.3.0 `aztec` CLI (whose bundled `bb` accepts that ACIR wire format); v5 builds with the current toolchain. Mismatched nargo/bb fails with "error converting into field Circuit::current_witness_index". |

The two PXEs are genuinely concurrent: after the cutover, the v4-tree client drives refund flows against :8080 while the v5 chain keeps producing blocks under the same driver.

## 6. Fees: SponsoredFPC + fee juice

Both deploys pass `--sponsored-fpc`, so each rollup has a **genesis SponsoredFPC** (address recorded per-slot in `addresses.json` via `aztec get-canonical-sponsored-fpc-address`, run with the matching version's CLI). Test flows pay with `method=fpc-sponsored,fpc=<addr>`.

Fee juice for an FPC is minted on L1 via the shared `FeeAssetHandler` faucet (`mint(address)` from acct0) and bridged; the node does not advertise the handler, so its address is read from `addresses.json`. (oxide additionally publishes + funds its *own* pinned FPC per version and binds its portal to it — irrelevant unless you have the same pinning requirement; the genesis FPC is enough for wallet tests.)

## 7. Block filling: making L1→L2 messages ripen

L1→L2 messages (deposits/bridge claims) only become consumable after the message's inbox leaf is absorbed into an L2 block — which requires **L2 blocks to be produced**. An idle chain produces none. The orchestrator's answer is the **filler**: a background loop submitting throwaway sponsored account deploys (`N=4` per iteration) against the target node, run only while a flow is waiting:

```
start_filler <tree> <nodeUrl> <genesisFpc>   # setsid'ed loop; pid recorded
... deposit / claim / withdraw flows ...
stop_filler                                   # kills the whole process group
```

Discipline around it (all learned the hard way):

- **Reap on every exit path**: `trap stop_filler EXIT INT TERM`. A leaked filler keeps driving blocks after the run dies and collides with the next run's deployer nonce.
- **Sweep strays at startup** (`pgrep -f` on the exact driver-script path, kill by process group) before bringing a fresh node up.
- The filler runs from committed source, not build output, because a concurrent `yarn build` wipes `dest/` out from under a running loop.
- **Deliberately DON'T run it** when a flow needs a message to stay *unabsorbed* (oxide's "unprocessed deposit" residual is created last, with no filler, precisely so its inbox leaf never enters L2).

If your SDK tests only need "the chain advances while I wait", the smoke-test alternative also works: submit a real tx and poll `node_getBlockNumber` until the tip advances — the harness treats tip-advance as the only trustworthy liveness signal, since a wallet CLI can time out on inclusion even when its tx lands a slot later.

## 8. L1 nonce discipline

One anvil, many actors, `set -e` everywhere — nonce collisions are the dominant flake source:

- **acct0** is deployer + both sequencers' publisher + the driver's implicit account. Its nonce space is permanently contended. Rules derived from that: the two version deploys run **serially**; anything that must not silently lose a tx uses a different account.
- oxide sends its five back-to-back refund txs from a **dedicated EOA (acct1)** — sharing acct0's nonce space silently dropped a tx mid-sequence (the submitting wrapper still printed a hash) while the sequencer raced the nonce.
- A third EOA (acct5) plays "random non-owner" where permissionlessness itself is under test.

Adopt the same rule in SDK e2e: any L1 tx your test asserts on should come from an account no sequencer/driver uses.

## 9. Idempotency and resumability

Every layer is safe to re-run, which is what makes a long multi-step e2e debuggable:

- `make up` skips a running anvil, skips `addRollup` if already registered, and `set_canonical_rollup`/`insertOutbox` are idempotent writes.
- The orchestrator supports `--from <step>` / `--only <step>` / `--to <step>` / `--dry-run`; each step is fail-fast and each underlying tool short-circuits when its work is done (publish checks on-chain class, fund checks a balance floor).
- **Stale-state detection compares against the live chain, not against config presence.** The recurring bug class: a prior run's recorded addresses survive a chain reset, and presence-based idempotency checks then short-circuit against addresses that are *codeless on the new anvil*. The fix pattern used throughout: an address is "live" only if `cast code <addr>` is non-empty **on this RPC**; otherwise wipe the recorded state and rebuild. If your e2e caches any deployed address between runs (env files, JSON state), gate reuse on a code check.

## 10. End-to-end sequence (condensed)

```
1. harness up      anvil → v4 image deploys shared L1 + v4 rollup → v5 image deploys v5 rollup
                   into the same registry (both under automine) → driver starts (v4 only, sole
                   miner) → node-v4 up + smoke → addRollup(v5) via governance impersonation →
                   canonical storage-written back to v4 → node-v5 up → driver restarted with
                   both → smoke v5.        ← both chains + both client stacks live from here
2..5 (oxide)       shared L1 trio → deploy v4 app (v4 tree, v4 PXE, :8080) → use v4 →
                   deploy v5 app (v5 tree, v5 PXE, :8081)
6. upgrade         register_rollup(v5) (no-op) + set_canonical_rollup(v5); driver already
                   proves both; smoke v5
7..9 (oxide)       freeze v4 → drain v4 via refund flows (v4 PXE, filler keeping the frozen
                   chain's node tip advancing) → use v5
10. teardown       (oxide: terminate TEE hosts)  harness: make down
```

## 11. Adapting this to obsidion-wallet SDK e2e tests

Current SDK reality (from `packages/sdk`): pinned to a single Aztec v5 nightly, tests run against one sandbox, vitest with `singleFork` + `fileParallelism: false` precisely because concurrent PXEs racing on shared on-disk state crash workers. That maps onto this design as follows.

### 11.1 Reuse the harness wholesale

Copy `oxide/migration/harness/` (or clone `just-mitch/migration-test-infra`) into the wallet repo, e.g. `packages/sdk/test-harness/`. It is bash + one `.mjs` file with no oxide imports. Set the version pair in `.env`:

```
AZTEC_IMAGE_V4=aztecprotocol/aztec:<old>        AZTEC_VERSION_V4=<old>
AZTEC_IMAGE_V5=aztecprotocol/aztec:<new>        AZTEC_VERSION_V5=<new>
```

Prerequisites per machine/CI runner: `docker pull` both images; `aztec-up install` both versions under `~/.aztec/versions/` (the harness resolves per-version `aztec`/`aztec-wallet` binaries and the driver's `node_modules` from there); foundry `anvil`/`cast` on PATH (the Aztec-bundled ones at `~/.aztec/current/internal-bin` work); `jq`, `python3`.

Then the lifecycle is exactly three commands, ideal for a vitest `globalSetup`/teardown or a wrapper script:

```
make -C test-harness up        # both chains live, v-old canonical
# ... run "before" tests ...
make -C test-harness upgrade   # v-new canonical
# ... run "after"/migration tests ...
make -C test-harness down
```

`state/addresses.json` is your discovery file: registry, per-slot rollup address + version + genesis SponsoredFPC, feeAssetHandler.

### 11.2 Decide how much of the dual-version problem you actually have

This is the fork in the road, because the SDK pins ONE Aztec version:

- **Option A — SDK-on-new only (recommended start).** The thing under test is the current SDK. Run all SDK/vitest code against the **new**-version node (:8081); exercise the **old** chain only through that version's `aztec-wallet` CLI (as the harness smokes do) or through pre-seeded state created before the cutover. No dependency conflict at all: the old side never enters your `node_modules`. This already covers the interesting wallet questions — "does the SDK behave correctly when its chain is/becomes canonical", "can it read balances while another rollup coexists in the registry", "does bridging finalize with a second rollup live".
- **Option B — true dual-SDK.** If the test must drive *old-SDK* flows programmatically (e.g. wallet-created accounts on v-old, then prove migration of those accounts to v-new), you need two dependency trees, like oxide: a second checkout/worktree of the wallet repo pinned to the old Aztec version, driven as a **subprocess** from the test (never imported). With pnpm you could alternatively make a tiny standalone package (own lockfile, outside the workspace) that pins the old `@aztec/*` and exposes a CLI the e2e shells out to. Either way the rule is absolute: one node process, one Aztec version.

### 11.3 PXE hygiene for two concurrent clients

- Prefer **ephemeral embedded PXEs** (`EmbeddedWallet.create(node, { ephemeral: true, ... })`) exactly as oxide does — no shared on-disk state, so the existing vitest crash mode (PXEs racing one data dir) disappears for these tests.
- If a persistent store is needed, one data dir **per (version, chain)**, never shared.
- Keep `singleFork`/sequential files for the migration suite: the harness state machine (canonical pointer, driver restarts) is global, so migration tests are inherently ordered — model them as one spec file with ordered steps, or as separate files gated on harness phase.

### 11.4 The test flow to mirror

The wallet-relevant skeleton of oxide's sequence, minus TEE/portal specifics:

1. `make up` → assert both `/status` healthy, both L2 tips advance (poll `node_getBlockNumber`).
2. On v-old: create accounts, deploy/mint token, transfer, start a bridge/withdraw whose L1 finalize you defer.
3. `make upgrade` → assert `getCanonicalRollup()` flipped and **both** tips still advance.
4. On v-old (now non-canonical): finish the deferred L2→L1 consumption — this specifically validates the driver's outbox settlement keeps working for a demoted rollup.
5. On v-new: full happy path with the SDK.

### 11.5 Pitfall checklist (each one cost a debugging session upstream)

- [ ] All forge/contract deploys finish **before** the driver takes over mining (automine race → "replacement transaction underpriced").
- [ ] Driver started with only-live nodes; restarted when a node set changes.
- [ ] Same `AZTEC_SLOT_DURATION` for both rollups; `LEAD_SEC` = ethereumSlotDuration.
- [ ] Liveness checks gated on `wait_l1_caught_up` (deploy-time clock warp) and judged by **tip advance**, not wallet exit codes.
- [ ] `ROLLUP_VERSION` pinned on every node container.
- [ ] Registry storage layout (`versions[]` length slot) re-verified for your base version before trusting `set_canonical_rollup`.
- [ ] Cheat-code storage layout compatibility across your version pair (else per-version driver toolchains).
- [ ] L1 txs your assertions depend on sent from an EOA no sequencer/driver uses.
- [ ] Any cached deployed address validated with `cast code` against the *current* anvil before reuse.
- [ ] Background block-fillers process-group-killed on every exit path, and never running when a test needs an L1→L2 message to stay unabsorbed.
- [ ] Never two Aztec versions in one node process/`node_modules`; old-version flows go through a subprocess or that version's CLI.
