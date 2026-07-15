---
title: v5 on-device ClientIVC IPA G_0 — root cause (stale Grumpkin CRS, not an arm64 prover bug)
---
# v5 on-device proving: the IPA `G_0` failure is a stale Grumpkin CRS, not an arm64 prover bug

Root-cause analysis for the Aztec **v5** (`v5.0.0-nightly.20260701`, Barretenberg `20260701`)
migration on branch `ch/v5PaylinkMigration`.

**Verdict:** on-device ClientIVC ("chonk") proving fails at `IPA verification failed: G_0 mismatch`
because the mobile CRS downloader bundles the **v1** Grumpkin SRS (`grumpkin_g1.dat`) while
Barretenberg `5.0.0-nightly.20260701` has the **v2** ECCVM verification key compiled in. The native
arm64 prover is **correct**: given the v2 Grumpkin SRS, the *same* arm64 binary produces a proof
that both its own verifier and the trusted bb.js WASM verifier accept. Proven by running the
identical arm64 binary on the same inputs with only the Grumpkin CRS swapped — v1 fails `G_0`, v2
verifies.

**Fix:** point `packages/mobile/scripts/srs_downloader/src/main.rs` at `grumpkin_g1_v2.dat` (from
the v1 `grumpkin_g1.dat`), regenerate the bundled `grumpkin.local`, and force-refresh any on-device
CRS cache. BN254 (`g1.dat`) is unaffected.

**Follow-up (dual-generation runtime):** the frozen v4 bb fork has the **v1** ECCVM VK compiled in,
so the v1 set stays bundled as `grumpkin-v1.local` and `cached_net_crs.ts` picks the file per
generation from the api's Nitro handle (`BBRNV4` → v1, otherwise v2). See DESIGN.md §3.4 CRS
notes.

---

## TL;DR

- Symptom: the native prover's own sanity check fails every run with
  `IPA verification failed: G_0 mismatch` (`ChonkVerifier: Chonk verification failed at IPA check`).
- The IPA (inner-product argument) runs over the **Grumpkin** curve inside ECCVM/Goblin.
  Barretenberg hardcodes the ECCVM verification key (lagrange commitments + `vk_hash`) as literal
  Grumpkin points — MSMs over the Grumpkin SRS. Upstream regenerated that SRS ("v2") and bumped the
  hardcoded VK to match; a prover running against the old **v1** SRS produces a transcript the
  compiled-in **v2** VK can't reconcile → `G_0` mismatch.
- Our mobile CRS downloader still fetches the pre-fix **v1** `grumpkin_g1.dat` and bundles it as
  `grumpkin.local`. bb.js/Node verifies only because upstream bumped its CRS URLs to v2.
- Confirmed off-device: the same prebuilt arm64 Barretenberg proves the exact device inputs —
  invalid with v1 Grumpkin, **valid** with v2 Grumpkin. So the arm64 build is fine; the CRS is the
  bug.
- The tx still "landed" on the local sandbox only because it runs `realProofs: false` and does not
  cryptographically verify client proofs.

---

## Background: what the on-device prover does

A private transfer is proven on-device as a ClientIVC ("chonk") proof — a folded accumulation of the
whole call stack. For the smoke transfer the stack is **7 circuits**, in order:

```
ObsidionAccountAlpha:entrypoint
SponsoredFPC:sponsor_unconditionally
Token:transfer_private_to_private
private_kernel_init_3
private_kernel_reset
private_kernel_tail
hiding_kernel        ← the final circuit; its VK verifies the whole IVC
```

The on-device pipeline, with the code that owns each stage:

```
ACVMRNSimulator (witgen)      packages/mobile/obsidion/aztec-react-native-simulator/src/acvm.ts
   → per-circuit witness (Map<idx, Fr>, emitted as 4-byte-BE index + 32-byte-BE field)
prepareStepsForNative         packages/mobile/obsidion/aztec-react-native-prover/src/utils.ts
   → msgpack { functionName, bytecode(gzip), witness, vk } per circuit
native BBRN prover (arm64)    packages/mobile/aztec/bb-rn.js/native/Rust-v5/src/lib.rs (chonk_prove)
   → ClientIVC proof (2630 fields: 1632 proof + 998 public inputs folded into hiding_oink_proof)
```

Two SRS/CRS files are loaded on-device before proving (num_points from
`packages/mobile/obsidion/aztec-react-native-prover/src/bb-react-native-prover.ts`):

- BN254: `2**20` points, from `wallet-mobile/ios/bn254.local`.
- Grumpkin: `2**16 + 1` points, from `wallet-mobile/ios/grumpkin.local` — used by the ECCVM/IPA
  step.

Barretenberg is a single C++ codebase compiled to two targets that both appear here:

- **WASM** — upstream `@aztec/bb.js`, the reference implementation used on our Node proving proxy.
- **native arm64** — the mobile `bb-rn.js` fork links a **prebuilt** Barretenberg static library
  (`barretenberg-rs` downloads `barretenberg-static-arm64-ios.tar.gz` from the GitHub release for
  the same tag; we do not compile it). This is what runs on the phone.

The investigation strategy: feed each layer of the WASM implementation the exact bytes the native
implementation used, and find where the two diverge.

---

## Experiments

All experiments ran against a real proof captured from a physical-device Release build talking to a
local v5 sandbox; the capture/analysis harness was a throwaway on `ch/v5PaylinkMigration` and is not
committed.

### E1 — Verify the device proof with the trusted WASM verifier

Rules out "verifier false-negative". We verified the device-generated proof in Node with WASM
Barretenberg, using the exact call and key the sequencer's client-proof verifier uses:

```
chonkVerifyFromFields(deviceProofFields, ProtocolCircuitVks["HidingKernelToRollup"].keyAsBytes)
  →  valid = false
```

The trusted WASM verifier **also rejects** the device proof — the native `G_0` rejection is not a
false-negative. The tx landed anyway because the local sandbox runs `realProofs: false`.

### E2 — Control: verify a WASM-generated proof through the same harness

Proves the harness is correct. A proof generated entirely in Node with WASM Barretenberg for the
same transfer verifies `true` through the **identical** harness (2630 fields, same VK, ~90 ms). So
E1's `false` is a real cryptographic rejection, not a malformed call.

### E3 — Compare the device's own circuit VK to the shipped one

Rules out circuit / bundle / noir-version mismatch. The device's `hiding_kernel` VK, computed in
WASM from the device's **own** bytecode, is byte-identical (4576 B) to the shipped
`ProtocolCircuitVks["HidingKernelToRollup"]`. Corroborated by field count: 2630 fields is exactly
`HidingKernelToRollup`'s expected count. Circuits, artifacts, and the noir bump are not the cause.

### E4 — Re-prove the device's exact inputs in WASM

Isolates the prover+SRS from witgen and glue. We fed the WASM prover the exact bytes the native
prover consumed — gzipped bytecode, the `4-byte index + 32-byte field` witness, and the VK for all 7
circuits — and it proved *and* internally verified successfully (2630-field proof, verifies against
the shipped VK). Witgen, the serialization glue, and the circuits all handed the prover correct
data. The divergence is entirely on the prover side — specifically the prover's own SRS (WASM
auto-loads the v2 Grumpkin CRS; see E5).

Witness reconstruction was validated byte-identical via an independent round-trip before trusting
E4.

### E5 — Decisive: re-prove on arm64 desktop, swapping only the Grumpkin CRS

This isolates the CRS from the arch. We built a standalone arm64 (`aarch64-apple-darwin`) harness
that links the **same** prebuilt Barretenberg (`barretenberg-rs = 5.0.0-nightly.20260701`, ffi →
`barretenberg-static-arm64-darwin.tar.gz`) and replays the device's exact 7-step inputs through the
identical `chonk_start → chonk_load → chonk_accumulate → chonk_prove` path, then self-verifies. Two
runs, same binary, same inputs, only the Grumpkin SRS differs:

```
Run A — Grumpkin = wallet-mobile/ios/grumpkin.local  (v1, the bundled file)
   ChonkProve - verifying the generated proof as a sanity check
   IPA verification failed: G_0 mismatch
   ChonkVerifier: Chonk verification failed at IPA check
   → native chonk_prove ERRORED ("Failed to verify the generated proof!")   ← reproduces the device

Run B — Grumpkin = first 65537 points of grumpkin_g1_v2.dat  (v2)
   ChonkProve - verifying the generated proof as a sanity check
   → native chonk_prove OK: 2630 fields
   → native self-verify (device step-6 vk):      valid = true
   → native-computed hiding vk == device step-6 vk: true (4576 B)
   → native self-verify (native-computed vk):     valid = true
```

The v2 proof was then cross-verified with the **independent bb.js WASM verifier** against the
shipped protocol VK: `valid = true` (while the original device proof stays `valid = false`). BN254
was held
fixed across both runs; only the Grumpkin g1 bytes changed (fingerprints `2b7d2890…` v1 vs
`7272ec51…` v2).

Conclusion: the prebuilt arm64 Barretenberg is correct. The `G_0` failure is caused entirely by the
**Grumpkin SRS version** the prover loads.

Note on why the pristine binary *errored* here while the phone still emitted an invalid proof: the
device build carries a local `bbapi_chonk.cpp` edit that downgrades the native sanity-verify from
throw to log-and-continue, so the phone returned the proof anyway. The pristine prebuilt throws —
same `G_0`, it just refuses to hand back the bad proof.

---

## Root cause: v1 vs v2 Grumpkin SRS

Barretenberg's ECCVM fixed verification key (`eccvm/eccvm_fixed_vk.hpp`: `lagrange_*` commitments)
plus its `vk_hash` are hardcoded as literal Grumpkin points — MSMs over the Grumpkin SRS — compiled
into the binary. Two upstream commits, both ancestors of tag `v5.0.0-nightly.20260701`:

- **`850d4f3eb33`** "chore: update hardcoded ECCVM VK for grumpkin SRS v2" — its message states the
  failure verbatim: *"The fixed ECCVM VK commitments (lagrange_first/lagrange_last) and vk_hash are
  MSMs over the grumpkin SRS, so the v2 SRS changes them. Stale values made the verifier transcript
  diverge from the prover, failing fresh prove+verify at the IPA G_0 check."*
- **`3607d5d8ab8`** "chore: point grumpkin CRS at regenerated grumpkin_g1_v2.dat" — a
  `from_compressed` non-canonical-x fix changed ~62% of the derived Grumpkin points, so the
  regenerated SRS is published as `grumpkin_g1_v2.dat`, and every node/browser download URL + cache
  key was bumped so stale caches aren't reused.

So at this tag the binary's hardcoded ECCVM VK is **v2**. A prover that loads **v1** Grumpkin points
computes ECCVM commitments the compiled-in v2 VK can't reconcile → the IPA folding endpoint the
verifier reconstructs (`G_0`) doesn't match → `G_0 mismatch`. Both prover and verifier run in the
same process, so the mismatch is between *loaded SRS bytes* and *compiled VK constants*, not between
two machines.

Why the phone loads v1: `packages/mobile/scripts/srs_downloader/src/main.rs:91` downloads Grumpkin
from `https://crs.aztec.network/grumpkin_g1.dat` — the pre-fix **v1** URL — and bundles it as
`grumpkin.local`. The downloader was never updated to `grumpkin_g1_v2.dat`. bb.js/Node verifies (E2,
E4) because upstream bumped `barretenberg/ts`'s CRS URLs to v2, so the WASM path is v1-free. Hence
"same inputs: WASM passes, native fails at IPA G_0" — it was never about the arch.

This is a v5-era regression: v4 had no v1/v2 split, so the on-device v4 SRS and VK matched and real
transfers verified on public testnet. The v2 SRS regeneration is new to the v5 line.

---

## Elimination table

| Suspect | Ruled out by | Evidence |
| --- | --- | --- |
| Native verifier false-negative | E1 + E2 | Trusted WASM verifier also rejects the device proof; a WASM proof passes the same harness |
| Witgen / simulator (`ACVMRNSimulator`) | E4 + E5 | The device's witnesses prove to a **valid** proof once the SRS is v2 |
| Fork glue (`prepareStepsForNative` / `witnessMapToBytes`) | E4 + E5 | The exact bytes it produces prove fine; the arm64 harness replays them and verifies with v2 |
| Circuits / VKs / artifact bundle | E3 + E5 | Device `hiding_kernel` VK byte-identical to shipped (4576 B); native-computed VK matches too |
| **Native arm64 Barretenberg build** | **E5** | Same arm64 binary + inputs, v2 Grumpkin → valid proof (native self-verify AND WASM verify) |
| **Stale v1 Grumpkin SRS bundled on device** | **remains — the cause** | v1 → `G_0`; v2 → valid, sole changed variable; our downloader fetches the v1 URL |

---

## Build provenance (verified — why parity holds)

We do **not** compile Barretenberg. `native/Scripts/build.sh` links a **prebuilt** static archive
that `barretenberg-rs`'s build script `curl`s from
`github.com/AztecProtocol/barretenberg/releases/download/v{VERSION}/barretenberg-static-{arch}.tar.gz`.
`BARRETENBERG_VERSION` resolves to `5.0.0-nightly.20260701` (from the `alpha_account/Nargo.toml` tag
and the crate-version fallback), the linked device slice
(`BBRN.xcframework/ios-arm64/libBBRNLib.a`, vended by `bb-rn.podspec`) embeds that version string,
and the WASM used in E1/E2/E4 is the same tag. So native and WASM share the same Barretenberg source
and the same **v2** hardcoded ECCVM VK; the only thing that differs on device is the loaded Grumpkin
CRS bytes. That is exactly why the fault is the CRS, not the build.

---

## Fix

1. `packages/mobile/scripts/srs_downloader/src/main.rs`: change the Grumpkin URL from
   `https://crs.aztec.network/grumpkin_g1.dat` to `https://crs.aztec.network/grumpkin_g1_v2.dat`.
   Keep BN254 (`g1.dat`) as-is.
2. Regenerate `packages/mobile/wallet-mobile/ios/grumpkin.local` (and the `bb-rn-tester` copy) via
   the downloader, and re-add it to the Xcode bundle.
3. Force-refresh any on-device / cached Grumpkin CRS so a stale v1 copy isn't reused.
4. Verify on-device: a fresh chonk proof passes the native sanity verify and the tx's proof verifies
   against `HidingKernelToRollup`.

No change to Barretenberg, the mobile forks, the circuits, or the witgen path is needed.

---

## Reproduction (desktop, no phone)

1. Capture (or regenerate) the 7-circuit ClientIVC input dump — per circuit: gzipped ACIR bytecode,
   `4B index + 32B field` witness, and VK.
2. Link `barretenberg-rs = "=5.0.0-nightly.20260701"` (ffi) for `aarch64-apple-darwin`, load BN254 +
   Grumpkin SRS, run `chonk_start/load/accumulate/prove`, then `chonk_verify_from_fields`.
3. With v1 Grumpkin (`grumpkin_g1.dat` / bundled `grumpkin.local`): `IPA G_0 mismatch`.
4. With v2 Grumpkin (`grumpkin_g1_v2.dat`): valid proof; cross-verifies in bb.js WASM against
   `HidingKernelToRollup`.
