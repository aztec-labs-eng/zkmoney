---
title: "How v4→v5 migration works in the mobile app"
status: PoC passed end-to-end 2026-07-07; on-device integration design
---

# v4→v5 mobile migration

When the network cuts over to a new rollup generation, the old rollup is frozen and a user's
private token notes are locked inside its L1 portal. The mobile wallet withdraws those notes and
deposits them on the new rollup in one guided action. It generates the proof
generated on the user's own device.

This document describes the user experience, each on-device phase, and the remaining implementation
work. The related paylink-escrow variant is in
[the mobile architecture section of the system design](../../DESIGN.md#34-mobile).

`run-migration-tests.sh` passes end-to-end. It migrates a seeded v4 balance to a v5 private balance
(seed → cutover → freeze and refund proof → L1 withdrawal → reclaim) on the dual-rollup harness.
The v4 side uses a **committed snapshot** of
the frozen v4 stack (`packages/mobile/generations/v4/`, cut by `scripts/snapshot-v4.sh`) rather than
a live worktree build, so the v4 and v5 suites run concurrently from one checkout with no sibling
worktree. What the harness runs as a Node subprocess, the phone runs on-device; that difference is
the open piece, covered below.

## The versioning model

Two constraints define the structure: a **constants file that names the current protocol version
and each frozen generation**, and one service that is the *only* code allowed to access an old
generation.

1. **The exit proof is pinned to the old generation permanently.** Each portal's proof verifier
   is set at deployment and never changes, and exits must support migrations to *future*
   generations that have not been deployed yet. A v4 portal can use only a v4-toolchain verifier.
   Exiting it *requires* the v4 proving toolchain.
2. **Two Aztec versions cannot share one installation.** The old-generation code (its PXE and prover)
   cannot be imported into the same runtime as the current one. The old generation therefore runs in an
   **isolated, version-pinned runner**. This is a separate process or context that communicates with
   the service across a boundary; `MigrationService` does not call an old PXE in the current runtime.

The manifest is `GENERATIONS` in `@obsidion/core/constants` — keyed by on-chain rollup version,
with the canonical current entry plus a frozen entry per old rollup (node URL, portal, L1 asset,
and which runner asset handles it). Only `MigrationService` reads this manifest. The old runner
uses a **versioned envelope** defined by the exit-bundle codec's wire version, so every exit request
and result includes a version. No other app component handles protocol generations.

## Migration user interface

One screen, one tap: **"Move your funds to the new network."** Behind it:

- The app detects the user still holds a balance on a frozen generation and offers to migrate.
- The user confirms; the app shows a progress sequence (enumerating → proving → withdrawing →
  reclaiming) and, at the end, the same balance is spendable on the new rollup.
- **Key continuity, not address continuity.** The user keeps their keys; the v5 account derives a
  *different* address from the same secret. The user does not back up or import data; the app derives
  the v5 account and the funds appear.
- If the user skipped a generation and holds funds on more than one frozen rollup, it's **still one
  action**. Every exit produces the same L1 asset, which one reclaim operation deposits.

It is a **resumable** action, not an atomic one: the L1 legs take minutes, so the flow is a state
machine that survives the app being backgrounded or killed and resumes from its persisted phase. Deposit
exits carry a bounded retry budget: a transient per-deposit failure counts an attempt on the
persisted record, and at `MAX_DEPOSIT_ATTEMPTS` the deposit converts to a named residual on the
record. The run completes as `done-with-residual` instead of remaining incomplete, and the residual is visible on the
record, never log-only.

## On-device migration phases

The wallet already runs a full v5 PXE on-device with native JSI proving. Migration composes
existing packages — nothing new in the layering:

```
wallet-mobile   ── the migrate screen + resumable progress state machine
   │
   ├─ front-core-mobile → @obsidion/front-core   validate the exit runner's output (fail-closed)
   ├─ sdk-mobile        → @obsidion/sdk           MigrationService: enumerate / prove / submit / reclaim
   └─ @obsidion/core                              which generations exist, and the wire types
```

The migration runs in four phases. Phase 2 uses the **old** v4 stack. Phases 1 and 4 use the current
v5 stack, and phase 3 uses the app's L1 viem client.

| Phase | What happens on-device | Which stack |
|---|---|---|
| 1. Discover | Read the generation manifest, cross-check the L1 registry, find frozen rollups the user still holds funds on | v5 (have it) |
| 2. Exit | Freeze the old portal, enumerate the locked notes and swept-but-unclaimed deposits (the host enumerates deposit candidates from SIPA records and L1 sweep logs), build the refund proofs and TEE co-signatures in the v4 runtime | **v4 (old)** |
| 3. Withdraw | Submit the L1 withdrawal from the proof; the portal releases the ERC-20 | L1 / viem (have it) |
| 4. Reclaim | Deposit the ERC-20 into the v5 portal, materialise the private balance | v5 (have it) |

Phases 1, 3, and 4 use **existing components**. Discovery uses manifest and registry reads, the
withdrawal is a plain L1 transaction, and reclaim uses the v5 rollup already configured in the app. The
`MigrationService` methods for them (`ensurePortalFrozen`, `getExitableNotes` for the read side,
`submitExitToL1`, `reclaimDeposit`) are already available through `sdk-mobile`.

## Running a v4 exit on a v5 device

Phase 2 requires the old proving toolchain. The L1 verifier was set when the v4 portal was deployed,
so every refund proof for that portal must use the **v4 proving toolchain**. A phone cannot load two
Aztec proving implementations without additional packaging: the app's native JSI modules
(`bb`, `acvm`) are pinned to one version, and two Barretenberg builds in one binary means symbol
collisions, larger app size, and a second CRS.

Phase 2 therefore runs in a **version-pinned exit runner** that is isolated from the rest of the
app. The PoC runs the runner as a Node subprocess against the committed v4 snapshot in
`generations/v4/`. The snapshot has its own installation of the frozen v4
`@aztec`, `@obsidion`, and `@oxide` packages.

On the device, v4-pinned native JSI modules for `bb` and `acvm` run alongside the v5 modules. Each
generation's toolchain is packaged as its own
versioned dynamic framework (`BBRNv4.framework`, `BBRNv5.framework`, …) so both can export the same C
ABI without symbol collision; dyld's two-level namespace binds each client to its own image, and the
operating system loads the frozen framework only when a migration runs. See the
[on-device PXE bootstrap section](../../DESIGN.md#341-on-device-pxe-bootstrap) for details on the
dual-runtime packaging. (Static symbol namespacing was the first candidate and is not compatible with the
current toolchain; dynamic frameworks are the shipped approach.)

The interface keeps the runner **isolated**. The app receives only proof requests and results:

- The host↔runner boundary is a **versioned JSON envelope** (`ExitBundleRequest` in, `ExitBundleResult`
  out; types are in `@obsidion/core`), validated fail-closed. The app does not import runner
  implementation types. The same envelope includes deposit exit candidates as hexadecimal
  descriptors, and deposit units use the existing result structure, so the envelope version did
  not change.
- The host **validates every runner message fail-closed** (`parseExitBundleMessage` in
  `front-core-mobile`) — the runner is old, frozen code and is treated as untrusted input.
- `MigrationService` **separates proof generation from submission**: the runner calls only
  `buildExitProof`, which performs L1 reads, generates the proof, and obtains a TEE co-signature.
  It returns the proof material. The app calls
  `submitExitToL1` itself, taking the recipient and portal from **its own state**, never from the
  runner's output. The runner can prove but cannot move funds.

The runner communicates through that envelope. The migration screen and state machine do not
change.

## Current implementation and mobile build order

**Can be integrated without the v4 runner:**

- Discovery — the `GENERATIONS` manifest + L1-registry cross-check.
- The reclaim path — `reclaimDeposit` on the v5 stack the app already runs. Building this first
  allows the progress UI and resumable state machine to be tested against a real rollup.
- The L1 withdrawal — `submitExitToL1` via viem.
- The frozen v4 stack itself — reproduced in-repo as a committed snapshot
  (`generations/v4/`, `scripts/snapshot-v4.sh`) that `sdk-mobile-v4` links against and the migration
  suite runs against with no worktree. This is what the on-device native-JSI runner packages per
  generation; the snapshot is the JS layer it wraps.

**Requires the reclaim integration first:**

- Integrate the v4 native-JSI runner (per-generation dynamic-framework toolchains, per the U1 spike) behind
  the envelope: the per-version Nitro/ObjC/podspec renames, Podfile framework embedding, and the v5
  native version-pin update.
- Pass its `ExitBundleResult` to the existing `submitExitToL1` and `reclaimDeposit` phases.

**Before any real cutover:**

- Populate the testnet `GENERATIONS` values (the PoC configures only the sandbox harness).
- Decide the multi-generation UX if users can be more than one generation behind.

**Current status:** the migration operations pass the harness, and the host side is ready for
mobile integration. The remaining work is the on-device transport and prover for the v4 exit proof.
The versioned interface isolates that implementation from the rest of the app.

## Install-over verification runbook (two-build emulation)

Until the dual-version binary is available, two builds with the same bundle ID (`xyz.obsidion.mobile`)
emulate an upgrade from a working v4 app to v5 after cutover. Installing over the previous build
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
6. Install this branch's build over the alpha app. Run both builds in the same account mode
   (`EXPO_PUBLIC_IS_TEST_ACCOUNT`). The release-mode check intentionally rejects leftover test keys
   at startup, which can be mistaken for an installation-overwrite failure.

Checklist:

- [ ] v5 build boots to Home on inherited state — no crash, no Reset-App screen.
- [ ] Frozen v4 store present under the frozen prefix after first boot (adoption ran).
- [ ] Migrate CTA appears (`MigrationMount` detection).
- [ ] Inherited tag state resolves without preventing startup. Registry-registered tags render, and a wallet without a tag shows the profile re-entry action.
- [ ] Second boot: adoption no-ops, CTA still appears.
