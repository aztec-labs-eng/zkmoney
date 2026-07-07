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
dual-rollup harness. What the harness runs as a Node subprocess, the phone runs on-device; that
difference is the open piece, covered below.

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
because the boundary to the old runner is a **versioned envelope** (`EXIT_BUNDLE_PROTOCOL_VERSION`),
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
machine that survives the app being backgrounded or killed and picks up where it left off.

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
| 2. Exit | Freeze the old portal, enumerate the locked notes, build the escape-door proof + TEE co-signature | **v4 (old)** |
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
PoC runs that runner as a pure-Node subprocess in a v4-pinned worktree (which is why the harness is
Node, not a phone). On-device, the runner is the one remaining architectural decision, with two
candidates:

- **A frozen WASM bundle in a hidden WebView** — each old generation ships as one self-contained
  web asset that does discovery + proof under its own toolchain; the app hosts it in an offscreen
  WebView and talks to it over messages. No native coexistence.
- **v4-pinned native JSI modules** alongside the v5 ones — heavier (a second `bb`/`acvm` build per
  generation), but native proving speed.

The contract is deliberately shaped so this decision is **isolated** — the app never learns which
runner it's talking to:

- The host↔runner boundary is a **versioned JSON envelope** (`ExitBundleRequest` in, `ExitBundleResult`
  out — types in `@obsidion/core`). Whether that JSON crosses a WebView `postMessage` or an
  in-process bridge, the shapes are identical.
- The host **validates every runner message fail-closed** (`parseExitBundleMessage` in
  `front-core-mobile`) — the runner is old, frozen code and is treated as untrusted input.
- `MigrationService` **splits proof-build from submission**: the runner only calls `buildExitProof`
  (read-only L1 + proof + TEE co-signature) and hands back proof material; the app calls
  `submitExitToL1` itself, taking the recipient and portal from **its own state**, never from the
  runner's output. The runner can prove but cannot move funds.

Whichever runner wins plugs in behind that envelope; the migrate screen and the state machine don't
change.

## What's ready, and the build order for mobile

**Ready to wire now** (no v4 runner needed):

- Discovery — the `GENERATIONS` manifest + L1-registry cross-check.
- The reclaim path — `reclaimDeposit` on the v5 stack the app already runs. Building this first
  de-risks the progress UI and the resumable state machine against a real rollup.
- The L1 withdrawal — `submitExitToL1` via viem.

**Sequenced after the runner decision:**

- Pick the on-device v4 runner (WebView WASM vs native JSI) and implement it behind the envelope.
- Feed its `ExitBundleResult` into the same `submitExitToL1` → `reclaimDeposit` tail the reclaim-first
  work already built.

**Before any real cutover:**

- Populate the testnet `GENERATIONS` values (the PoC wires sandbox/harness only).
- Decide the multi-generation UX if users can be more than one generation behind.

The net: the migration *mechanics* are proven and the *host* side is mobile-ready; the single
open question is the transport/prover for the v4 exit proof on-device, and the contract is built so
answering it doesn't disturb anything above it.
