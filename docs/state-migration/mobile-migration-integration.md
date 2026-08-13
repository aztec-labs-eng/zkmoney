---
title: "How v4→v5 migration works in the mobile app"
status: PoC green end-to-end 2026-07-07; on-device integration design
---

# How v4→v5 migration works in the mobile app

When the network cuts over to a new rollup generation, the old rollup is frozen and a user's
private token notes are locked inside its L1 portal. This is how the mobile wallet walks those
funds out and re-establishes them on the new rollup — as one guided action, with the proof
generated on the user's own device.

This doc is the mobile view: the user experience, how each phase runs on-device, and the one piece
still open. The related paylink-escrow variant is in
[the paylink escrow exit doc](./2026-07-06-paylink-escrow-exit-implementation.md).

The flow is proven end-to-end — `run-migration-tests.sh` migrates a seeded v4 balance to a v5
private balance (seed → cutover → freeze + real escape-door proof → L1 withdrawal → reclaim) on the
dual-rollup harness, all green. The v4 side now runs against a **committed-reproduced snapshot** of
the frozen v4 stack (`packages/mobile/generations/v4/`, cut by `scripts/snapshot-v4.sh`) rather than
a live worktree build, so the v4 and v5 suites run concurrently from one checkout with no sibling
worktree. What the harness runs as a Node subprocess, the phone runs on-device; that difference is
the open piece, covered below.

## The versioning model

Two facts drive the whole shape, and they line up with a simple mental model: a **constants file
that names the current protocol version and each frozen generation**, plus a single service that
is the *only* code allowed to touch an old generation.

1. **The exit proof is pinned to the old generation, permanently.** Each portal's proof verifier
   is baked in at deployment and never changes, and exits must serve migrations to *future*
   generations that don't exist yet — so a v4 portal can only ever carry a v4-toolchain verifier.
   Exiting it *requires* the v4 proving toolchain.
2. **Two Aztec versions can't share one install.** The old-generation code (its PXE, its proving)
   can't be imported into the same runtime as the current one. So the old generation runs in an
   **isolated, version-pinned runner** — not merely "MigrationService calling an old PXE," but a
   separate process/context the service talks to across a boundary.

The manifest is `GENERATIONS` in `@obsidion/core/constants` — keyed by on-chain rollup version,
with the canonical current entry plus a frozen entry per old rollup (node URL, portal, L1 asset,
and which runner asset handles it). `MigrationService` is the single seam that consumes it. And
because the boundary to the old runner is a **versioned envelope** (the exit-bundle codec's wire version),
every exit request/result is version-tagged — nothing else in the app is generation-aware.

## What the user experiences

One screen, one tap: **"Move your funds to the new network."** Behind it:

- The app detects the user still holds a balance on a frozen generation and offers to migrate.
- The user confirms; the app shows a progress sequence (enumerating → proving → withdrawing →
  reclaiming) and, at the end, the same balance is spendable on the new rollup.
- **Key continuity, not address continuity.** The user keeps their keys; the v5 account derives a
  *different* address from the same secret. Nothing to back up or re-import — the app re-derives
  the v5 account and the funds appear.
- If the user skipped a generation and holds funds on more than one frozen rollup, it's **still one
  action** — every exit lands as the same L1 asset and funnels into a single reclaim.

It is a **resumable** action, not an atomic one: the L1 legs take minutes, so the flow is a state
machine that survives the app being backgrounded or killed and picks up where it left off. Deposit
exits carry a bounded retry budget: a transient per-deposit failure counts an attempt on the
persisted record, and at `MAX_DEPOSIT_ATTEMPTS` the deposit converts to a named residual on the
record — the run completes done-with-residual instead of wedging, and the residual is visible on the
record, never log-only.

## How each phase runs on-device

The wallet already runs a full v5 PXE on-device with native JSI proving. Migration composes
existing packages — nothing new in the layering:

```
wallet-mobile   ── the migrate screen + resumable progress state machine
   │
   ├─ front-core-mobile → @obsidion/front-core   validate the exit runner's output (fail-closed)
   ├─ sdk-mobile        → @obsidion/sdk           MigrationService: enumerate / prove / submit / reclaim
   └─ @obsidion/core                              which generations exist, and the wire types
```

The migration runs in four phases. Two of them use the v5 stack the app already has; two need the
**old** generation's stack — that split is the whole story.

| Phase | What happens on-device | Which stack |
|---|---|---|
| 1. Discover | Read the generation manifest, cross-check the L1 registry, find frozen rollups the user still holds funds on | v5 (have it) |
| 2. Exit | Freeze the old portal, enumerate the locked notes and swept-but-unclaimed deposits (deposit candidates enumerate **host-side** from SIPA records + L1 sweep logs), build the escape/refund proofs + TEE co-signatures **in-realm** | **v4 (old)** |
| 3. Withdraw | Submit the L1 withdrawal from the proof; the portal releases the ERC-20 | L1 / viem (have it) |
| 4. Reclaim | Deposit the ERC-20 into the v5 portal, materialise the private balance | v5 (have it) |

Phases 1, 3, and 4 are **drop-in today** — discovery is manifest + registry reads, the withdrawal
is a plain L1 transaction, and reclaim runs against the v5 rollup the app already speaks. The
`MigrationService` methods for them (`ensurePortalFrozen`, `getExitableNotes` for the read side,
`submitExitToL1`, `reclaimDeposit`) are already wired through `sdk-mobile`.

## The hard part: running a v4 exit on a v5 phone

Phase 2 is the crux. The escape-door proof must be verified by the L1 verifier that was baked into
the v4 portal *when it was deployed* — so it must be produced with the **v4 proving toolchain**,
forever. But a phone can't casually host two Aztec proving stacks: the app's native JSI modules
(`bb`, `acvm`) are pinned to one version, and two Barretenberg builds in one binary means symbol
collisions, larger app size, and a second CRS.

So phase 2 runs in a **version-pinned exit runner** that is isolated from the rest of the app. The
PoC runs that runner as a pure-Node subprocess against the committed-reproduced v4 snapshot
(`generations/v4/`) — its own npm install of the frozen v4 `@aztec`/`@obsidion`/`@oxide` stack —
which is why the harness is Node, not a phone.
On-device, the runner is **v4-pinned native JSI modules**
(`bb`, `acvm`) running
alongside the v5 ones — native proving speed. Each generation's toolchain is packaged as its own
versioned dynamic framework (`BBRNv4.framework`, `BBRNv5.framework`, …) so both can export the same C
ABI without symbol collision; dyld's two-level namespace binds each client to its own image, and the
frozen framework pages in lazily only when a migration runs. See the
[U1 coexistence spike](./2026-07-07-u1-toolchain-coexistence-spike.md) — GO, proven end-to-end with a
full UltraHonk proof per toolchain in one process. (Static symbol-namespacing was the first candidate
and is a no-go with the current toolchain; dynamic frameworks are the shipped approach.)

The contract is deliberately shaped so the runner stays **isolated** — the app treats it as an opaque
proof source:

- The host↔runner boundary is a **versioned JSON envelope** (`ExitBundleRequest` in, `ExitBundleResult`
  out — types in `@obsidion/core`), validated fail-closed, so the runner's internals never leak into
  the app. Deposit exit candidates ride the same boundary as hex descriptors and deposit units fold
  into the same result shape — the envelope needed no new version.
- The host **validates every runner message fail-closed** (`parseExitBundleMessage` in
  `front-core-mobile`) — the runner is old, frozen code and is treated as untrusted input.
- `MigrationService` **splits proof-build from submission**: the runner only calls `buildExitProof`
  (read-only L1 + proof + TEE co-signature) and hands back proof material; the app calls
  `submitExitToL1` itself, taking the recipient and portal from **its own state**, never from the
  runner's output. The runner can prove but cannot move funds.

The runner plugs in behind that envelope; the migrate screen and the state machine don't change.

## What's ready, and the build order for mobile

**Ready to wire now** (no v4 runner needed):

- Discovery — the `GENERATIONS` manifest + L1-registry cross-check.
- The reclaim path — `reclaimDeposit` on the v5 stack the app already runs. Building this first
  de-risks the progress UI and the resumable state machine against a real rollup.
- The L1 withdrawal — `submitExitToL1` via viem.
- The frozen v4 stack itself — reproduced in-repo as a committed snapshot
  (`generations/v4/`, `scripts/snapshot-v4.sh`) that `sdk-mobile-v4` links against and the migration
  suite runs against with no worktree. This is what the on-device native-JSI runner packages per
  generation; the snapshot is the JS layer it wraps.

**Sequenced after the reclaim-first work:**

- Wire the v4 native-JSI runner (per-generation dynamic-framework toolchains, per the U1 spike) behind
  the envelope: the per-version Nitro/ObjC/podspec renames, Podfile framework embedding, and the v5
  native pin flip.
- Feed its `ExitBundleResult` into the same `submitExitToL1` → `reclaimDeposit` tail the reclaim-first
  work already built.

**Before any real cutover:**

- Populate the testnet `GENERATIONS` values (the PoC wires sandbox/harness only).
- Decide the multi-generation UX if users can be more than one generation behind.

The net: the migration *mechanics* are proven and the *host* side is mobile-ready; the single
open question is the transport/prover for the v4 exit proof on-device, and the contract is built so
answering it doesn't disturb anything above it.

## Install-over verification runbook (two-build emulation)

Until the dual-stack binary ships, the real user journey — a working v4 app upgraded to v5 after the
cutover — is emulated with two builds sharing one bundle ID (`xyz.obsidion.mobile`): install-over
preserves the keychain, AsyncStorage, and sqlite stores. The alpha app writes its PXE store as
`${network}_pxe_data`; on the v5 build's first boot `adoptLegacyPxeStore` renames it to the frozen
generation's prefix (`prePrefixLineageVersion` — the oldest `GENERATIONS` entry) and detection's
`hasLocalState` probes both names, existence-checked so probing never creates DB files.

Run on ONE simulator:

1. Dual-rollup harness up: `make up` in `packages/sdk/test/migration/harness` (v4 canonical :8080, v5
   registered :8081, anvil :8545).
2. v4 backends + contracts: `start-servers-sandbox.sh --v4` (delegates to the alpha worktree's
   launcher against :8080).
3. Alpha app: build/run from the alpha worktree, onboard, fund the account on v4.
4. Cutover: `make upgrade`.
5. v5 backends + contracts: `start-servers-sandbox.sh --v5` (this tree against :8081). Refresh the
   `GENERATIONS` version pins for this harness run (`node_getNodeInfo` per node) — versions change
   per harness deploy.
6. Install this branch's build over the alpha app. Run BOTH builds in the same account mode
   (`EXPO_PUBLIC_IS_TEST_ACCOUNT`) — the test-residue guard intentionally hard-fails a release-mode
   boot on leftover test keys, which reads as a false install-over failure.

Checklist:

- [ ] v5 build boots to Home on inherited state — no crash, no Reset-App screen.
- [ ] Frozen v4 store present under the frozen prefix after first boot (adoption ran).
- [ ] Migrate CTA appears (`MigrationMount` detection).
- [ ] Inherited tag state resolves without wedging boot (Registry-registered tags render; a tag-less wallet lands on the profile re-enter affordance).
- [ ] Second boot: adoption no-ops, CTA still appears.
