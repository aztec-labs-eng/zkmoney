---
title: "U1 spike: two native bb toolchains in one iOS binary — GO via dynamic frameworks"
date: 2026-07-07
status: complete — GO (dynamic frameworks); static symbol-namespacing NO-GO with current toolchain
plan: ../plans/2026-07-07-001-feat-mobile-generation-versioning-plan.md
---

# U1 spike: native toolchain coexistence — verdict and recipe

Gate for U6 in the
[generation-versioning plan](../plans/2026-07-07-001-feat-mobile-generation-versioning-plan.md#u1-spike-symbol-namespace-a-second-native-toolchain).
Question: can two full Barretenberg proving toolchains (e.g. v4 + v5) ship in one iOS binary?

## Verdict

**GO — package each generation's toolchain as a dynamic framework.** The plan's KTD1 primary
(static linking with symbol-namespacing) is a **no-go with the current toolchain**; its named
fallback (dynamic frameworks) is proven working, end-to-end, on a simulator, using the real shipped
`libBBRNLib.a` twice (identical content = worst-case 100% symbol overlap — strictly harder for the
linker than two different versions).

Runtime proof (iOS simulator, arm64):

- Both dylibs load in one process (`RTLD_LOCAL`), `bb_blake2s` resolves to **distinct code
  addresses** in each, both execute, outputs match.
- Both independently initialize the real 64MB `bn254.local` CRS (`bb_srs_init_srs`, 2^16 points)
  and compute matching `bb_poseidon2_hash` results — the primitives real proving sits on.
- Not exercised here: a full `bb_acir_prove_aztec_client` proof per toolchain (needs a real
  circuit + witness stack). That lands with U6's on-device verification, per the plan.

## Why static namespacing is a no-go

Measured on the shipped `BBRN.xcframework/ios-simulator-arm64/libBBRNLib.a`:

- **32,058 global defined symbols, 27,820 of them weak** (C++ template/inline instantiations — the
  silent-ODR-miscompile surface if two *different* versions statically link and the linker dedups
  same-name weak symbols with different bodies). The JS-facing C ABI is only **51 `bb_*` symbols**.
- **`ld -r` (single-object prelink) mangles this archive.** The modern linker collapses the
  LTO-mixed Rust archive: 32k globals in → 30 out, with the entire `bb_*` C ABI *absent* from the
  merged object (not even local). Both with and without `-exported_symbols_list`. The archive mixes
  Mach-O and LTO members and carries duplicate member names (545 listed, 368 extractable), which
  also breaks `ar`-based per-member surgery.
- **No first-party rename tool.** `llvm-objcopy` (the `--redefine-syms` route for prefixing 32k
  symbols) is not in the Xcode toolchain.

So object-level surgery is toolchain-hostile and fragile across Xcode upgrades. Not worth owning.

## Why dynamic frameworks work (and the recipe for U6)

`clang -dynamiclib -Wl,-all_load libBBRNLib.a -exported_symbols_list abi.txt` is a *final* link —
fully supported, no `-r` arcana — and produced a 22M dylib exporting **exactly the 51-symbol C
ABI**. Two-level namespacing then isolates everything:

1. **Per generation, per toolchain** (`bb-rn`, `acvm`, `noirc_abi`): wrap that generation's static
   lib into a versioned dynamic framework (`BBRNv4.framework`, `BBRNv5.framework`, …) exporting
   only its C ABI. **No symbol renaming needed** — each version's client pod links its own
   framework, and dyld's two-level namespace binds calls to the named image, so both frameworks
   can export the same `bb_*` names without collision.
2. **Rename the client-side names per generation** (these DO collide): Nitro module name
   (`BBRN` → `BBRNv4`), ObjC class (`HybridBBRN` → `HybridBBRNv4` — the ObjC runtime has a flat
   class namespace), `cxxNamespace` in `nitro.json`, podspec name, and the acvm/noirc JSI globals
   (`__acvmnative` → `__acvmnative_v4`, `__noircabinative` → `__noircabinative_v4`).
3. **Podfile:** the per-version pods embed their frameworks; the existing static force-load block
   applies only to whichever generation (if any) stays statically linked — simplest is both dynamic.
4. **CRS stays shared** (one `bn254.local`/`grumpkin.local`); both toolchains read the same files,
   as proven above. _Superseded 2026-07-14: BN254 only — the Grumpkin CRS is generation-versioned
   (v4 → `grumpkin-v1.local`, v5 → `grumpkin.local`); see DESIGN.md §3.4 CRS notes._
5. **Memory bonus:** dylibs page in lazily — the frozen generation's ~22M framework isn't loaded
   until migration actually runs, unlike static linking where both cost baseline footprint. The
   two-toolchain *peak* benchmark (exit→reclaim overlap) remains the pre-cutover gate per the plan.

## v5 toolchain buildability (U6 probe, same session)

The second toolchain's source exists and the port is small — both verified:

- `barretenberg-rs@5.0.0-nightly.20260701` is published on crates.io (exactly the repo's pinned
  aztec version), so the v5 native toolchain is buildable; the in-tree crate pins are still v4
  (`bbrn 4.3.0`, `barretenberg-rs =4.3.0`).
- The `bbrn` Rust glue compiles against the v5 crate after a **four-line-class port** (proven in a
  scratch copy, not applied to the tree): `mega_proof`→`merge_proof` and
  `goblin_proof`→`joint_proof` renames, `chonk_start` now takes `u32`, and `flatten_chonk_proof`
  rewritten for the de-nested v5 `ChonkProof` (five flat components in declared msgpack order:
  `hiding_oink_proof, merge_proof, eccvm_proof, ipa_proof, joint_proof`).
- Open on the port: the matching v5 noir rev for the `acir`/`acvm` git pins, and validating the
  flatten field order against a real proof round-trip — both land with the actual v5 native bump.
- **The v5 build is fast**: `barretenberg-rs` 5.x resolves prebuilt bb artifacts — the ported
  crate built the 57MB v5 staticlib in ~24s (no 30-60min C++ compile per generation).

## Cross-version coexistence (the real case) — VERIFIED

With the ported v5 lib built, the coexistence test was re-run with **two different versions** —
v4 (4.3.0) + real v5 (5.0.0-nightly.20260701) — each wrapped as an ABI-only dylib, loaded in one
iOS-simulator process: both load (`RTLD_LOCAL`), `bb_blake2s` resolves to distinct code in each
and outputs match across versions, both independently initialize the real 64MB `bn254.local` CRS,
and `bb_poseidon2_hash` matches across versions (BN254 params are protocol-stable). This is the
same-name/different-body symbol case the static path could never survive — dynamic frameworks
handle it cleanly. Remaining U6 verification is strictly the app-integration leg: per-version
Nitro/ObjC/podspec renames, Podfile embedding (+ set the iOS deployment target in the cargo env —
the scratch v5 lib was built against the host SDK default), and an Xcode app build completing one
full proof per toolchain.

## Full UltraHonk proof per toolchain — PASS

The plan's core U6 scenario ran literally: each generation's toolchain produced a **real UltraHonk
proof of its own generation's circuit**, sequentially in one simulator process — v4 proved a
nargo-4.3.0-compiled/solved circuit (`prove ok=1`, 24,670-byte proof) and v5 proved a
nargo-5.0.0-nightly-compiled/solved circuit (`prove ok=1`, 23,242 bytes) through the in-tree
`BBRN_v5.xcframework`, both via `bb_circuit_prove` after SRS init from the shared CRS.

`pnpm build:native` (bb-rn.js) now **builds both generations**: `build.sh` produces the current
static `BBRN.xcframework` as before, then `Scripts/build-generations.sh` wraps it as
`BBRN_v4.xcframework` and builds the vendored `native/Rust-v5` port (prebuilt bb → ~22s/target,
deployment target 15.1) into `BBRN_v5.xcframework`. Also runnable alone as `pnpm build:generations`.
Both output xcframeworks are gitignored build artifacts.

## Installed-app dual-toolchain verification (U6 app-integration leg) — PASS

A minimal but real iOS app (`U6App.app`: Info.plist + UIKit AppDelegate + ad-hoc codesign) was
built, installed, and launched on the simulator with **both toolchain dylibs embedded in its
`Frameworks/`** and the 64MB `bn254.local` bundled as a resource. On launch it dyld-loads both
from the bundle (`@rpath/Frameworks`, the production embedding path — not `simctl spawn`),
and both execute: `blake2s=1 srs=1 poseidon2=1 distinct_code=1 → PASS both toolchains live in
installed app`. This verifies the app-integration variables — framework embedding, codesigning,
bundle-relative dyld resolution, UIKit runtime present — on top of the cross-version coexistence
proof. The remaining U6 delta vs the plan's verification sentence is a **full in-app UltraHonk
proof per toolchain inside the production app** (needs the per-version client renames, the
production Podfile embedding, and the v5 pin flip — the user-owned legs).

## KTD4 live-send DTO spike (same session) — GO

The plan's other gate — can one full live send express as `GenerationStack` DTOs with no `@aztec`
types crossing? — resolved **GO** via compile-level + runtime proof
(`packages/front-core/test/migration/liveSendDtoSpike.test.ts`), grounded in the app's real send
surface: `useTokenAction.sendToken` already passes the recipient as a plain string (converted to
`AztecAddress` inside), amount/operationId are strings, cancellation is a plain callback, the
spend-metadata resolver is account-derived (`makeSpendMetadataResolver` — adapter-internal, the
exit-request reconstruction pattern), fee options are built inside `TokenService`, and the hook
consumes exactly `txHandle.txHash.toString()` — post-dispatch lifecycle is store-driven
(`pendingTxStore`/`TxLifecycleService`) and proving progress is already a serializable event
stream. Accordingly the R16 DTOs (`LiveSendRequest`/`LiveSendResult`/`LiveSendControl` + optional,
canonical-only `GenerationStack.liveSend`) landed in `@obsidion/core`. The boot-path rewire through
the factory remains with the device session — cold-launch regressions are only verifiable on
device, and the plan's fallback (app path single-version until then) stays in effect.

## Caveats carried forward

- Device slices (`ios-arm64`) use the identical dyld mechanism; embedded frameworks need standard
  Xcode embedding + codesigning — routine, but it is U6 work, not proven here.
- A full proof per toolchain in one process (the plan's U6 verification) is still owed; this spike
  proves load/execute/CRS isolation, not prover peak-memory coexistence.
- Artifacts + test programs: `scratchpad/u1-spike/` (session-local); the dylib build command and
  `abi.txt` derivation are one-liners reproducible from this doc.
