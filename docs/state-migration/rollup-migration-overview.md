---
title: "How migration between rollup generations works"
status: end-to-end mechanism proven on the dual-rollup harness; on-device native dual-stack in progress
---

# How migration between rollup generations works

When the network cuts over to a new rollup generation (e.g. v4 → v5), the old rollup stops being
canonical and is eventually frozen. A user's private token notes live on that old rollup, backed by
ERC-20 held in that generation's L1 portal — so after a cutover their funds are locked behind a
chain nobody sequences anymore. Migration is how the wallet walks those funds out through the L1
escape hatch and re-establishes them as a private balance on the new rollup, as one guided,
resumable action, with every proof generated on the user's own device.

This is the system-wide view: the invariants that force the shape, the four-phase flow, the
exit/reclaim mechanics on both chains, and where each piece lives in the code. The mobile-specific
view (UX, native toolchain packaging, install-over runbook) is in
[mobile-migration-integration.md](./mobile-migration-integration.md); the paylink-escrow variant is
in [the paylink escrow exit doc](./2026-07-06-paylink-escrow-exit-implementation.md).

## The invariants that force the design

Four facts drive everything else:

1. **Exit proofs are pinned to the old generation's toolchain, permanently.** Each L1 portal's
   refund verifier (`FrozenNotesRefundVerifier` and siblings) is `immutable`, baked in at portal
   *deployment*. Exits must serve migrations to future generations whose toolchains don't exist yet
   when the portal deploys, so the verifier is necessarily deployment-era: a v4 portal can only
   ever verify v4-toolchain proofs. Exiting v4 therefore requires the v4 proving stack
   (nargo-compiled circuit + bb of that era) forever, no matter how new the destination is.

2. **Two Aztec versions can't share one install.** The old generation's JS stack (its PXE,
   `@aztec/*` packages, oxide client) can't be imported into the same runtime as the current one,
   and on mobile the native proving modules (bb, acvm, noirc_abi) are similarly version-pinned. So
   the frozen generation runs as an isolated, version-pinned stack: a reproduced snapshot + its own
   npm install in the test harness, and symbol-isolated per-generation dynamic frameworks on
   device.

3. **Key continuity, not address continuity.** The v5 account contract is a different class, so the
   same master keys derive a *different* address on v5. The user keeps their keys and nothing needs
   re-importing — the app re-derives the new-generation account — but nothing about the old address
   carries over on-chain. Funds move by value through L1, not by state transplant.

4. **Every exit lands as L1 ERC-20, and today that's the same ERC-20 on both sides.** The old
   portal's refund pays out plain ERC-20 to an L1 recipient, and the current design deploys the new
   portal bound to the *same* ERC-20 — so even if a user skipped generations and holds funds on
   several frozen rollups, N exits funnel into one L1 balance and **one** reclaim, and the one-tap
   UX holds regardless of how far behind the user is. This is a scope assumption, not a protocol
   guarantee: a portal migration (out of scope for now) or a new portal bound to a *different*
   ERC-20 would insert an L1 conversion/migration step between exit and reclaim.

## The four phases

Migration is a persisted phase machine, not an atomic transaction — the L1 legs take minutes and
the app can be killed at any point.

| Phase | What happens | Which stack |
|---|---|---|
| 1. Discover | Detect the cutover, find frozen generations the user still holds state on | current (v5) |
| 2. Exit | Freeze the old portal, enumerate the locked notes, build the refund/escape-door proof + TEE co-signature | **frozen (v4)** |
| 3. Withdraw | Submit the L1 refund transaction; the old portal releases the ERC-20 to an L1 recipient | L1 / viem |
| 4. Reclaim | Deposit that ERC-20 into the new portal and materialize the private balance on the new rollup | current (v5) |

Phases 1, 3, and 4 need only the stack the app already runs. Phase 2 is the crux — it needs the
frozen generation's toolchain (invariants 1 and 2) — and the whole architecture exists to contain
that requirement behind one seam.

### Phase 1 — discovery and cutover detection

The build ships a **generation manifest**: `GENERATIONS` in `@obsidion/core/constants` (types in
`packages/core/src/types/exitBundle.ts`), keyed by on-chain `rollupVersion`. Each entry names the
generation's status (`canonical`/`frozen`), which stack serves it (`stack: "v4" | "v5"`), whether a
native proving runtime for it is packaged (`nativeRuntime`, plus `nativeHandles` when dual runtimes
coexist), its node URL, portal + ERC-20 addresses, its exit-bundle asset, and its per-generation
backend service URLs (the harness runs both generations' backends live on offset port bands).
Deprecating a generation = deleting its entry and asset.

Detection is `detectGenerations()` in `packages/front-core/src/core/migration/generationRegistry.ts`:

- **Canonicity is runtime-derived, not manifest-static.** The app asks its node for `rollupVersion`
  via `getNodeInfo()` and matches it against the manifest. A single binary ships *before* the
  cutover with v4 live and v5 dormant; when the canonical answer flips, that IS the cutover
  signal — the caller re-initializes onto the new stack with no store update in between. The L1
  registry's `getCanonicalRollup()` stays the ultimate source of truth.
- **Spoof guard:** an optional `verifyCanonical` cross-checks the node's claim against the
  trustless on-chain rollup registry, so a malicious node can't fake a cutover (rejection yields
  `canonical: null, spoofRejected: true`).
- **Local-state probe:** a platform-supplied `hasLocalState(gen)` (mobile checks the per-generation
  SQLite PXE store) partitions frozen generations into `migratable` vs `probeFailed` — a probe
  throw is reported as "unknown," never silently treated as "no funds."
- `manifestCanonicalVersion()` provides the boot-time default so an offline boot doesn't block on
  node detection.

`migrationCtaState()` turns the detection into the UI decision: show the migrate CTA, show
nothing, or show "couldn't check."

### The flow state machine

`advanceMigration()` in `packages/front-core/src/core/migration/migrationFlow.ts` drives a
persisted `MigrationRecord` through `discovering → exiting → withdrawing → reclaiming → done |
failed`, persisting after every transition so a killed app resumes at the stored phase. Two safety
rules are load-bearing:

- **The record never stores chain-critical addresses.** Portal, recipient, and L1 asset are
  re-derived from chain + manifest on every run — a tampered persisted record can't redirect funds
  (the KTD3 rule).
- **The L1 legs reconcile against chain, not against the record.** `withdrawalLanded` /
  `reclaimed` checks guard the non-idempotent L1 submits, so a kill mid-broadcast can't
  double-submit or double-spend on resume.

### Phase 2 — the exit

Once the old rollup is demoted, its portal can be frozen: `portal.freeze()` snapshots the final
archive root into `$freezeArchive` (owner can freeze pre-demotion; it's permissionless once the
registry says the rollup is no longer canonical). Everything after that is offline-provable against
that frozen archive.

**Enumeration.** The frozen generation's oxide client enumerates the owner's still-refundable
AssertedToken notes (`getRefundableFrozenNotes`, or on the older escape-door API,
`getFrozenNotesEscapeDoorCandidates` filtered by the portal's already-withdrawn check). Each note
becomes a `NullificationEffectData`: amount, owner, randomness, storage slot, proven (unique) note
hash, and the TEE `K1NoteSignature` — which rides *inside* the packed AssertedNote, so it's
recoverable from stored note data alone. Spent notes are filtered by computing each nullifier and
checking both the demoted node's nullifier tree and the portal's L1 `$isRefundNullifierSpent` map.

**Proof.** `buildFrozenNotesRefundProof` (oxide client) is deliberately PXE-free — it needs only
node RPC plus the supplied note data and a `resolveSpendMetadata` callback returning pure key
material (owner address preimage, master nullifier-hiding key, master tagging secret key; the
latter signs the refund's second auth factor). It fetches all membership witnesses (note-hash tree,
low-nullifier, block-hash against the freeze archive) from the demoted node and produces an
UltraHonk proof (`verifierTarget: evm-no-zk`) plus a TEE co-signature over the withdrawal. This is
what runs on the frozen toolchain: circuit compiled with that generation's nargo, proven with that
generation's bb.

**Prove ≠ move.** `MigrationService` splits `buildExitProof` (read-only) from `submitExitToL1`. The
frozen stack only ever produces proof material; the host app submits the L1 transaction itself,
taking recipient and portal from *its own* manifest-derived state, never from the frozen stack's
output. The frozen code is treated as untrusted input — its messages cross a versioned JSON
envelope (`ExitBundleRequest` / `ExitBundleResult`, `EXIT_BUNDLE_PROTOCOL_VERSION` in
`@obsidion/core`) validated fail-closed by `parseExitBundleMessage`.

**Paylink escrows ride along.** Unclaimed paylink escrows are notes owned by the paylink
*contract*, not the account, so they're invisible to the account enumeration — but the proof
builder is purely note-data + keys driven, so they're exitable with the paylink's own derived keys.
The wallet discovers the escrow note straight from the PXE note store (the `syncContractNotes` PXE
patch), reconstructs its `NullificationEffectData` from the stored AssertedNote
(`paylinkEscrowNotes.ts`), and runs it through the same proof-and-withdraw tail via
`MigrationService.exitPaylinkEscrow` with a paylink-keyed `resolveSpendMetadata`. Links die at
migration; the value exits to the creator's L1 recipient and reclaims into the creator's
new-generation account. Full detail in
[the paylink escrow doc](./2026-07-06-paylink-escrow-exit-implementation.md#the-core-idea).

### Phase 3 — the L1 withdrawal

`portal.refundFrozenNotes(...)` on the frozen generation's portal
(`vendor/oxide/l1-contracts/src/core/OxidePortal.sol`) verifies the UltraHonk proof against the
deployment-baked verifier. The public inputs pin the claim to exactly this portal and this freeze:
the portal's `ROLLUP_VERSION` (immutable, bound at construction via the registry) and the
`$freezeArchive` root, followed by the per-note nullifiers. Each nullifier must be non-zero and
unspent in `$isRefundNullifierSpent`, is marked spent, and the portal transfers the summed ERC-20
to the L1 recipient. The TEE co-signature over the withdrawal is validated on-chain as the second
factor. The nullifier map is the **one-reclaim guard**: a frozen note can be refunded exactly once,
ever.

### Phase 4 — the reclaim

`MigrationService.reclaimDeposit` runs entirely on the current stack:

1. ERC-20 `approve` + `l1_operations.deposit(recipientHash, amount)` on the **new** portal (a plain
   deposit of existing tokens — no mint), which emits the L1→L2 message addressed to the new
   generation's L2 bridge.
2. Wait for the message to become consumable on L2 (`isL1ToL2MessageReady`, driving the chain
   forward as needed — L1→L2 messages have an inbox lag).
3. `token.store_unclaimed_deposit(leafIndex, amount, recipient, { message_secret }).simulate()`
   materializes the private balance in the user's PXE. Claiming is **lazy by design**: there is no
   eager on-chain claim transaction; the claim is consumed by the next spend. The balance is
   visible and spendable immediately after `store_unclaimed_deposit`.

The final invariant checked end-to-end: the user's private balance on the new generation equals
everything that left the old one (account remainder + any paylink escrows).

## Where the code lives

The layering keeps generation-awareness confined to a few seams; nothing else in the app knows more
than "which generation am I on."

**`@obsidion/core`** — the manifest (`GENERATIONS`) and the wire types (`exitBundle.ts`:
`GenerationManifestEntry`, `ExitBundleRequest`/`Result`, `EXIT_BUNDLE_PROTOCOL_VERSION`). Pure
constants/types, imported by everyone.

**`@obsidion/sdk` — `MigrationService`** (`packages/sdk/src/services/MigrationService.ts`). The
single class allowed to touch an old generation. Constructed with `{ node, token, exit? }` (the
exit context — portal, TEE signer, owner, spend-metadata resolver — is omitted on the reclaim-only
side). Methods: `ensurePortalFrozen`, `getExitableNotes`, `exitFrozenNotesToL1`,
`exitPaylinkEscrow`, `buildExitProof`, `submitExitToL1`, `reclaimDeposit`, and
`exitFrozenGeneration(stack, request)` — the DTO-driven entry that drives a non-canonical
`GenerationStack` through sync → enumerate → prove. The file is **dual-tree source-compatible**:
it's typed against the current oxide but feature-detects the older API at runtime
(`getRefundableFrozenNotes ?? getFrozenNotesEscapeDoorCandidates`,
`refundFrozenNotes ?? withdrawFrozenNotes`,
`buildFrozenNotesRefundProof ?? buildFrozenNotesEscapeDoorProof`), so the identical file runs
unmodified inside the frozen v4 install.

**`@obsidion/front-core` — `core/migration/`** — the host-side orchestration:
`generationRegistry.ts` (detection, spoof guard, CTA state), `migrationFlow.ts` (the resumable
phase machine), `exitBundleCodec.ts` (fail-closed envelope validation), `generationStackFactory.ts`
+ `v4GenerationStack.ts` / `v5GenerationStack.ts` (the per-generation stack adapters
`exitFrozenGeneration` consumes), `storeNames.ts` (per-generation store prefixes so v4/v5 state
never stomp each other).

**`wallet-mobile/src/migration/`** — the UI and device wiring: `MigrationMount` /
`useMigrationDetection` (CTA), `MigrationFlowProvider` / `useMigrationFlow` /
`MigrationProgressOverlay` (the guided flow), `createMigrationSteps` (binds the phase machine's
steps to real services), `buildExitRequest`, `hasLocalState`, and the v4 prover runtime
(`v4ProverRuntime.ts`, `mobileV4Prover.ts`, `v4StackDeps.ts`).

**The frozen v4 snapshot** — `packages/mobile/generations/v4/`, cut by `scripts/snapshot-v4.sh`.
The snapshot is **reproduced, not committed**: only the reproduction inputs are tracked
(package.json with `file:` deps, the PXE-patch applier, README, the v4 test specs); the vendored
dists (`@obsidion/sdk-impl-v4` + contracts/core/proving-progress + the `@oxide` closure),
refund-circuit artifacts, PXE patch, and provenance stamp (`SNAPSHOT.json`: source commit, oxide
commit, aztec version) are all gitignored and regenerated by running the cut (needs the v4 aztec
toolchain + oxide bootstrap; the v4 worktree is the snapshot *factory* only, never a build-time
dependency). `sdk-mobile-v4` links against this snapshot, mirroring how `sdk-mobile` wraps the live
`@obsidion/sdk`.

**The dual native toolchain (mobile)** — a phone can't casually host two Barretenberg builds, so
each generation's native proving modules ship as **per-generation dynamic frameworks** (e.g.
`BBRNv4.framework` beside the current one — the
[U1 spike verdict](./2026-07-07-u1-toolchain-coexistence-spike.md#verdict) proved two full
UltraHonk toolchains coexist in one process this way; static symbol-namespacing was a no-go).
`wallet-mobile/src/platform/generationToolchain.ts` is the selection seam:
`registerToolchains(GENERATIONS)` registers a real `{simulator, prover}` factory for each
generation with a packaged `nativeRuntime` (binding its `nativeHandles` — the per-generation bb
HybridObject name, acvm JSI handle, and noirc generation selector) and a fail-loud stub for the
rest. The second proving surface, `modules/noir-prover` (UltraHonk for App-Attest and zkJWT
circuits), tracks the same selection via `setHonkGeneration`. The v4 native forks are genuinely
v4-pinned, not just renamed v5: the v4 artifacts carry a different VK format and v4 foundation
needs synchronous crypto bindings the async v5 modules dropped.

## The multi-generation model

Migration is not hardwired v4→v5. The model is N frozen generations + 1 live one:

- Each frozen generation needs its era's **exit toolchain** kept alive (invariant 1) — a manifest
  entry, a snapshot/bundle asset, and (while its live/support window lasts) a native proving
  runtime.
- Reclaim never needs old toolchains — it always runs on the current stack.
- As long as every generation's portal is bound to the same L1 ERC-20 (the current assumption —
  see invariant 4), N exits still collapse into one L1 balance and one reclaim.
- Old-generation support has a **deprecation window**: after it, the app deletes the manifest entry
  and asset. That strands no funds — the L1 escape hatch is permissionless forever — but a
  post-window exit needs an out-of-app tool built from the archived source, which is a stated
  user-facing policy, not a hidden cliff.

## How it's tested

`packages/sdk/test/migration/` (see
[its README](../../packages/sdk/test/migration/README.md#how-it-works)) runs the whole story
against the dual-rollup harness (`vendor/oxide/migration/harness`: one anvil L1, one registry, v4
canonical on `:8080`, v5 registered on `:8081`). `run-migration-tests.sh` orchestrates: harness up
→ ensure the v4 snapshot exists (cuts it if absent) → **seed** a funded v4 account plus unclaimed
paylink escrows (`v4-asserted-seed.test.ts`, run inside the snapshot's own npm install) → `make
upgrade` **cutover** → **exit** on the demoted v4 (`v4-exit.test.ts`: freeze, enumerate account +
paylink notes, real proof, real L1 withdrawal) → the v5 suite (`migration.test.ts`: canonical flip
asserted via the registry, demoted chain still serves finalized receipts, same keys → different v5
address; `reclaim.test.ts`: deposit + lazy claim, final balance equals everything that left v4).
`generationSeam.test.ts` unit-tests the `exitFrozenGeneration` DTO seam and the cross-era submit.
State handed between phases lives in a gitignored `state/` handoff file — the same shape the app's
resumable flow uses internally.

## What's proven vs. still open

**Proven end-to-end (harness):** seed → cutover → freeze → real exit proof → L1 withdrawal → v5
reclaim, including unclaimed paylink escrows, with balances conserved. The host-side mobile flow
(detection, CTA, phase machine, reclaim leg) is wired.

**Still open:** the packaged per-generation native dynamic frameworks (v4-pinned bb/acvm forks with
the sync-crypto and VK-format fixes; the `noir-prover` singleton needs to become generation-aware
in the same change); real testnet values for the `GENERATIONS` manifest (the current entries are
sandbox/harness pins — a real cutover sources portal/ERC-20 from the on-chain registry); the
manifest↔registry cross-check noted as deferred in the manifest comment.
