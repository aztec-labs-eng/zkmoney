# bb-rn.js — Nitro Migration + Copy-Reduction Plan

This doc proposes a plan to:

1. **Migrate `bb-rn.js` to Nitro Modules + codegen** (Nitrogen), while keeping the current Rust/C ABI core.
2. **Reduce buffer copies (from 2 → 1) on hot paths**, and optionally reach **0-copy on native→JS returns** where safe.

This is designed to be incremental: ship improvements without “big bang” rewrites.

---

## Goals

- **Keep current performance characteristics** (or improve) while reducing maintenance cost.
- **Preserve the Rust core** (`native/Rust/src/lib.rs` + `native/Rust/include/bbrn.h`) and existing build artifact flow (`native/Frameworks/BBRN.xcframework`).
- **Make the JS↔native boundary more maintainable** using a generated interface.
- **Reduce unnecessary copies** on the JS↔native boundary, especially for large payloads (e.g. proving inputs/outputs).

## Non-goals (for this iteration)

- Android support.
- Replacing the Rust C ABI with a different Rust↔C++ bridge (e.g. `cxx`) unless needed later.
- Refactoring Barretenberg internals / changing cryptographic semantics.

---

## Current Architecture (today)

High-level:

```text
TypeScript (src/barretenberg_api/native.ts)
  -> calls globalThis.__bbnative.<fn>(ArrayBuffer, ...)
Objective-C++ (ios/BBRN.mm)
  -> creates JSI host functions, often dispatch_async + callInvoker->invokeAsync
Rust C ABI (native/Rust/include/bbrn.h)
  -> implemented by native/Rust/src/lib.rs (calls bb_rs + other Rust crates)
```

### Where copies happen today (important)

**Inputs (JS → native):**

- TS frequently does `buffer.slice(byteOffset, byteOffset + byteLength)` to create a “tight” `ArrayBuffer`.
  - `ArrayBuffer.prototype.slice` **copies**.
- In `ios/BBRN.mm`, most async methods copy again into `std::vector<uint8_t>` before `dispatch_async` (required for correctness).

➡️ Net: **often 2 copies** before the background thread begins work.

**Outputs (native → JS):**

- Rust often returns `uint8_t* ptr, size_t len` that is then copied into a new `ArrayBuffer` via `memcpy`.
  - plus intermediate `std::vector<uint8_t>` copies in some places.

➡️ Net: **often 1–2 copies** on the way back.

---

## Proposed End State

### A) Nitro Modules (+ codegen) owns the JS↔native module boundary

- A TS interface becomes the source-of-truth for the native module surface.
- Nitrogen generates the JS/TS-facing bindings and native scaffolding.
- The Nitro native implementation calls into the **existing Rust C ABI** (the current `bbrn.h` entrypoints).

### B) Copy reductions

We target two independent improvements:

1. **Inputs: reduce from 2 copies → 1**
   - Avoid the JS-side `ArrayBuffer.slice(...)` copy by passing **(buffer, offset, length)** or by accepting a `Uint8Array` directly and reading its view info on the native side.
   - Keep the one necessary copy to native-owned memory for async/background work.

2. **Outputs: reduce from copy → 0-copy (where possible)**
   - Wrap Rust-allocated buffers in a `jsi::MutableBuffer` that frees with `bb_free_buffer` when JS GC releases it.
   - This makes the returned `ArrayBuffer` _reference the Rust allocation_ instead of copying.

Optional (bigger win for pipelines):

3. **Native-owned buffer handles**
   - Copy big payloads into native once (`handle = bufferCreate(...)`), then pass handles between calls.
   - Great for multi-stage flows (prove → vk serialize → other transforms) or when JS would otherwise re-slice/re-copy many times.

---

## Migration Plan (Nitro + codegen)

### Phase 0 — Baseline + invariants (1–2 days)

- Identify the true hot paths:
  - proving (`acirProveAztecClient`)
  - gate counting (`acirGatesAztecClient`)
  - CRS init (`srsInitSrs`, `srsInitGrumpkinSrs`)
  - hashing / ECC primitives used in loops
- Add/confirm micro-benchmarks in JS (you already have `src/benchmark/`).
- Define a stable “public API surface” list for the module.

Acceptance:

- A benchmark suite that can be run on device/simulator to compare before/after.

### Phase 1 — Introduce Nitro module in parallel (do not delete current code) (2–5 days)

Goal: ship a Nitro-backed module _alongside_ the existing `BBRN.mm` module.

- Add a new Nitro module package or submodule under `bb-rn.js` (e.g. `ios/NitroBBRN.*`).
- Keep using the existing Rust XCFramework / static lib:
  - continue to link `native/Frameworks/BBRN.xcframework`
- Provide a feature flag in TS:
  - try Nitro module first, fall back to existing `globalThis.__bbnative`.

Acceptance:

- Same cryptographic results for a small smoke test matrix.
- No regressions in app startup / module initialization.

### Phase 2 — Codegen surface definition (Nitrogen) (2–4 days)

- Define a TS interface that matches the desired surface:
  - Prefer `Uint8Array` (or `ArrayBuffer`) plus explicit lengths where needed.
  - Prefer batched APIs where upstream can call in loops.
- Generate bindings and implement the native functions by calling the existing C ABI exports.

Acceptance:

- Build succeeds for simulator + device.
- The generated API is callable from TS with correct types.

### Phase 3 — Switch callers + remove legacy module (optional later) (2–6 days)

- Migrate `src/barretenberg_api/native.ts` to call Nitro-generated methods.
- Deprecate/remove the custom JSI `install()` path once stable.

Acceptance:

- Old module removable without breaking any app flows.

---

## Copy-Reduction Plan (2 → 1 and beyond)

### Track 1 — Inputs: eliminate JS-side `ArrayBuffer.slice` copy (2 → 1)

Today, TS frequently does this pattern:

```ts
const { buffer, byteOffset, byteLength } = u8;
const inputAB = buffer.slice(byteOffset, byteOffset + byteLength); // COPY
await jsi.fn(inputAB);
```

Plan:

1. **Change native signatures to accept offset/length**:
   - Example: `fn(buffer: ArrayBuffer, offset: number, length: number, ...)`
2. On native side, compute `dataPtr = ab.data(rt) + offset` and `len = length`.
3. For async methods, copy **once** into native-owned memory (`std::vector<uint8_t>`) and run on background thread.

This avoids the JS-side copy and leaves only the required “async safety” copy.

Acceptance:

- For a `Uint8Array` view into a larger buffer, correctness is preserved.
- Benchmark shows reduced time/allocations for large inputs.

Notes:

- Nitro interfaces make this ergonomic: accept `Uint8Array` directly, or generate an `(ArrayBuffer, offset, length)` form.

### Track 2 — Outputs: zero-copy native→JS by transferring ownership (copy → 0-copy)

For Rust functions that return heap-allocated bytes (e.g. `bb_acir_prove_aztec_client`), avoid copying into a fresh JS `ArrayBuffer`.

Plan:

1. Implement a `jsi::MutableBuffer` backed by Rust allocation:
   - stores `(ptr, len)`
   - frees in destructor using `bb_free_buffer(ptr, len)`
2. Construct `jsi::ArrayBuffer(runtime, shared_ptr<MutableBuffer>)` and return it to JS.

Result:

- JS receives an `ArrayBuffer` whose backing store is the Rust allocation.
- No extra memcpy required.

Acceptance:

- Memory is freed (no leaks) once JS drops references.
- No use-after-free (free only happens on GC / buffer finalization).

### Track 3 (Optional) — Native-owned buffer handles for multi-step async pipelines

Use handles to avoid re-copying big payloads between multiple native calls.

Plan:

1. Add Rust C ABI functions:
   - `bufferCreate(ptr,len) -> handle`
   - `bufferFree(handle)`
   - `bufferLen(handle)`
   - `bufferToArrayBuffer(handle)` (copy-out only when needed)
2. Expose handle methods to JS:
   - `createHandle(u8)`, `freeHandle(handle)`
   - `proveFromHandle(handle) -> Promise<[proofHandle, vkHandle]>`
3. In TS, wrap handles with a small class + `FinalizationRegistry` for auto-free as a safety net.

Acceptance:

- Large workflows can run with one initial copy-in and no repeated re-slicing/re-copying.

---

## API Shaping Guidance (performance)

- Prefer **batched APIs** over per-element calls:
  - e.g. `poseidon2Hashes(...)`, `pedersenHashes(...)`, and any “batch mul” primitives.
- Keep “tight loops” in native/Rust, not in JS.
- For async methods, prefer returning either:
  - Rust-owned `ArrayBuffer` (0-copy return), or
  - native handles for pipelines (copy-in once, process many steps).

---

## Risks & Mitigations

- **GC-tied freeing (Rust-owned output buffers)**:
  - Mitigation: only use for outputs that JS consumes; add stress tests; ensure `bb_free_buffer` is correct.
- **Handle lifetime leaks**:
  - Mitigation: explicit `.free()` + `FinalizationRegistry` as best-effort backup; track outstanding handles in debug builds.
- **Nitro integration complexity in Expo/dev builds**:
  - Mitigation: land Nitro behind a feature flag first; keep the legacy JSI module until stable.

---

## Suggested Rollout Checklist

- [ ] Phase 0 benchmarks in place (before/after comparable)
- [ ] Nitro module added and callable behind a flag
- [ ] Nitrogen-generated surface covers core primitives
- [ ] Track 1 input copy reduction shipped (offset/length or `Uint8Array` acceptance)
- [ ] Track 2 Rust-owned output buffers for large returns (proof/vk/gates) shipped
- [ ] Optional: handle store for multi-step pipelines
- [ ] Remove legacy `install()` path only after sustained stability
