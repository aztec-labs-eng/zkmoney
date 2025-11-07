# ACVM React Native Performance Analysis and Option B Migration Plan

Date: October 28, 2025  
Status: Actively implementing  
Priority: High

---

## Executive Summary

End-to-end private execution on mobile is significantly slower than the original WASM flow due to
architectural overhead: we currently pause on every oracle, cross the React Native bridge many
times, and serialize large payloads as JSON repeatedly. The core ACVM compute itself is not the
bottleneck.

This document identifies the root problems, quantifies their impact, and proposes a detailed
solution (Option B) that restores the single-call execution model by running the ACVM solve loop
entirely in native code and invoking the existing JS oracle synchronously via a minimal JSI adapter.
No state tokens, no pause/resume, and no JSON.

---

## Problems and Bottlenecks

- Multiple RN bridge crossings per circuit execution
  - Current flow pauses on the first foreign call, returns to JS, resolves an oracle, resumes, and
    repeats. Complex transactions routinely incur 40–60+ crossings.
  - Measured overhead per crossing: 200–400 ms (bridge + (de)serialization work on both sides).

- JSON serialization of large payloads
  - Witness maps and oracle arguments are repeatedly JSON-encoded/decoded.
  - Large circuits (e.g., ~5.7K witnesses) produce ~366 KB JSON per crossing, leading to multi‑MB
    cumulative payloads.
  - JSON stringify/parse costs: ~80–160 ms per round-trip for large payloads.

- Artificial state management and unsafe lifetimes
  - Pause/resume forces tokenized execution and global state with leaked references to satisfy
    lifetimes, increasing risk and complexity.
  - While raw CPU overhead is small, memory risk and complexity are high.

- Outcome
  - Example (Token:mint_to_private): ~24.5 s total where ACVM compute is only ~8–10 s. The delta is
    almost entirely bridge/JSON/oracle plumbing.

---

## Root Cause

- WASM model (original): single synchronous call from JS into WASM. ACVM internally loops; when a
  foreign call is needed, it calls back into JS in-process (low overhead), then continues until
  solved.
- Mobile native model (current): RN module cannot synchronously invoke JS via the standard bridge,
  so we invented pause/resume with tokens and JSON to carry state. This multiplies crossings and
  payloads.

---

## Option B: Single-call JSI Execution (Keep JS Oracle)

Goal: Eliminate pause/resume and JSON by running ACVM entirely in native code and invoking the JS
oracle synchronously using a tiny JSI adapter. Maintain all oracle business logic in TypeScript;
only execution control moves to native.

### Objectives

- One JS→native call per circuit execution; no tokens, no global execution state storage.
- No JSON on the hot path; use typed arrays (binary) for field elements.
- Reuse existing PXE oracle logic without duplicating it in native.

### High-level Architecture

- TypeScript calls a new TurboModule/JSI method `executeUserCircuit(acir, witness, oracle)`.
- Native (Rust) deserializes ACIR, creates ACVM, and enters the solve loop on a background thread.
- When ACVM requires a foreign call, native invokes the provided JS oracle via a minimal C++/ObjC++
  JSI shim and blocks the native thread until the result is available. Then native continues the
  loop.
- On `Solved`, native returns `{ partialWitness, returnWitness }` in binary form and resolves the
  original Promise.

### TypeScript API

```ts
type FieldBytes = Uint8Array // 32 bytes, big-endian
type Param = FieldBytes[] // Single => length 1; Array => length N
type Oracle = (name: string, args: Param[]) => Param[] | Promise<Param[]>

export function executeUserCircuit(
  acir: Uint8Array,
  witness: Array<[number, FieldBytes]>,
  oracle: Oracle,
): Promise<{ partialWitness: Array<[number, FieldBytes]>; returnWitness: number[] }>
```

### Rust entrypoint and responsibilities

```rust
pub trait OracleProvider {
    fn call(&self, name: &str, args: Vec<Vec<[u8; 32]>>)
        -> Result<Vec<Vec<[u8; 32]>>, String>;
}

pub fn execute_user_circuit_with_js_oracle<O: OracleProvider>(
    acir_bytes: &[u8],
    initial_witness: WitnessMap<FieldElement>,
    oracle: &O,
) -> Result<(WitnessMap<FieldElement>, Vec<u32>), String> {
    // 1) Deserialize Program<FieldElement> from acir_bytes
    // 2) Create ACVM with Bn254BlackBoxSolver(false)
    // 3) Loop solve():
    //    - Solved    => finalize witness, extract return indices, return
    //    - Requires  => convert ForeignCallParam -> Vec<Vec<[u8;32]>>, call oracle, resolve
    //    - Failure   => return detailed error message
}
```

### JSI shim (C++/ObjC++) responsibilities

- Capture a JS `oracle` function (a property map of `Oracle` methods from `oracle.ts`).
- Expose a single native call `oracle_call(name, args)` to Rust via `cxx` or C ABI.
- Marshal `args` as `Uint8Array[][]` into JS on the JS thread using `CallInvoker`.
- If the JS oracle returns a Promise, synchronously wait in native using a local
  `std::promise/std::future` before returning to Rust.
- Validate each field is exactly 32 bytes; enforce per-call timeout; convert JS exceptions to
  structured native errors.

### Data Contracts (binary only)

- Field element: `Uint8Array(32)` big-endian.
- Witness: `Array<[u32, Uint8Array(32)]>`.
- Oracle args/returns: `Uint8Array[][]` where each inner element is a 32-byte field
  (arrays-of-arrays map directly to ACVM `ForeignCallParam::Array`).

### Threading Model

- ACVM loop runs on a native worker thread to avoid blocking the JS thread.
- On foreign calls, the worker dispatches to the JS thread via the `CallInvoker`, waits for
  completion, and then resumes ACVM on the worker thread.
- The outer JS Promise resolves only once ACVM completes or fails.

### Error/Timeout/Cancellation

- Any JS error becomes an ACVM execution failure with clear context (oracle name, argument lengths).
- Enforce a per-oracle timeout (configurable) to avoid indefinite hangs.
- Provide a cancellation token to abort long-running executions gracefully.

---

## Performance Impact (Expected)

Assumptions: same circuits and oracle logic; binary typed arrays; single-call model; JSI per‑oracle
overhead low.

- DevModule (~797 witnesses): ~2.8 s → ~1.4–1.8 s
- Token:mint_to_private (~5,731 witnesses): ~24.5 s → ~11–14 s
- Full nested transaction (current ~73.7 s): ~35–45 s

Where the savings come from:

- Remove 40–60 bridge crossings → −8–20 s
- Remove JSON stringify/parse on hot path → −3–5 s
- Keep ACVM compute (~8–10 s for Token) and real oracle work (~2–3 s) intact
- Add small JSI overhead (≈0.5–2 s total across all oracles)

---

## Detailed Migration Plan

1. Feature flag and scaffolding

- Add `MOBILE_ACVM_JSI_SINGLECALL` to toggle the new path.
- Keep existing pause/resume as a fallback during rollout.

2. Define and enforce binary data contract

- Replace all JSON payloads with 32‑byte `Uint8Array` field elements.
- Witness `Array<[u32, Uint8Array(32)]>` in and out.
- Oracle args/returns as `Uint8Array[][]`.

3. TurboModule/JSI surface

- Implement `executeUserCircuit(acir, witness, oracle)`.
- iOS: ObjC++ backing that stores a `jsi::Function` for the oracle and a `CallInvoker`.
- Android: C++/JNI parallel.

4. Rust ACVM single-loop entrypoint

- Implement `execute_user_circuit_with_js_oracle` as the single native entrypoint.
- No global state, no leaked lifetimes, no tokens.

5. JSI oracle adapter (minimal shim)

- Implement `OracleProviderJs` in C++/ObjC++ and bind to Rust via `cxx`.
- Synchronously invoke the JS oracle on the JS thread; support Promise or sync return.
- Validate payload sizes; map exceptions; enforce timeouts.

6. Simulator integration

- In the mobile simulator (`NativeACVMSimulator`), under the feature flag, replace the pause/resume
  loop with a single call.
- Adapt existing PXE `Oracle` instance by passing a consolidated `oracle(name, args)` function into
  the TurboModule.

7. Instrumentation

- Add timers: native total time, oracle call count, total oracle time, per-oracle breakdown.
- Log (debug-only) sizes of marshaled buffers for sanity.

8. Testing

- Unit: encode/decode field bytes; oracle array shape; error/timeout propagation; cancellation.
- Integration: DevModule, ObsidionDeployerFPC, Token; nested execution path.
- Regression: witness parity against current implementation; long-run memory/leak checks.

9. Rollout

- Phase 1: iOS behind flag for internal dev.
- Phase 2: Enable by default in Debug; measure and compare.
- Phase 3: Android parity; enable by default in Release; remove fallback after bake‑in.

10. Cleanup

- Remove `beginExecuteUserCircuit`/`resumeExecuteUserCircuit` and token/state code.
- Delete JSON serializers for witness/oracle payloads.
- Remove unsafe lifetime hacks and global execution map.

---

## Risks and Mitigations

- Synchronous JS invocation risks blocking the JS thread
  - Mitigation: ACVM runs on a worker thread; only short oracle dispatch runs on JS thread. Enforce
    timeouts; document best practices for oracle implementations.

- Promise handling correctness in JSI
  - Mitigation: Wrap Promise resolution into a blocking native future with clear error/timeout
    paths; add unit tests for both sync and async oracles.

- Data contract drift
  - Mitigation: Centralize encode/decode helpers for 32‑byte fields on both sides; add round‑trip
    tests.

- Platform parity (Android/iOS)
  - Mitigation: Implement shared C++ core for the JSI shim; thin platform glue only.

---

## Acceptance Criteria

- One native call per circuit execution; no tokens or global execution state.
- No JSON on the hot path; all payloads are typed arrays.
- Witness parity versus current implementation across all test circuits.
- Stable under nested private calls; no deadlocks; deterministic timeouts and errors.
- Documented API and migration notes for PXE/simulator consumers.

---

## Appendix A: Oracle Dispatch Surface

The JSI shim calls into the existing PXE `Oracle` instance (from `oracle.ts`) by name; the method
set includes, but is not limited to:

- privateCallPrivateFunction
- privateStoreInExecutionCache / privateLoadFromExecutionCache
- privateNotifyCreatedNote / privateNotifyNullifiedNote / privateNotifyCreatedNullifier
- privateNotifyEnqueuedPublicFunctionCall / privateNotifySetPublicTeardownFunctionCall /
  privateNotifySetMinRevertibleSideEffectCounter
- privateGetSenderForTags / privateSetSenderForTags / privateIncrementAppTaggingSecretIndexAsSender
- utilityGetRandomField / utilityGetBlockNumber / utilityGetTimestamp / utilityGetVersion /
  utilityGetChainId / utilityGetContractAddress
- utilityGetMembershipWitness / utilityGetNullifierMembershipWitness /
  utilityGetLowNullifierMembershipWitness / utilityGetPublicDataWitness / utilityGetBlockHeader
- utilityGetAuthWitness / utilityGetPublicKeysAndPartialAddress / utilityGetNotes /
  utilityCheckNullifierExists
- utilityGetL1ToL2MembershipWitness / utilityStorageRead / utilityDebugLog
- utilityFetchTaggedLogs / utilityValidateEnqueuedNotesAndEvents / utilityBulkRetrieveLogs
- utilityStoreCapsule / utilityLoadCapsule / utilityDeleteCapsule / utilityCopyCapsule
- utilityAes128Decrypt / utilityGetSharedSecret / utilityEmitOffchainEffect

The shim signature is effectively:

```ts
type Oracle = (name: string, args: Uint8Array[][]) => Uint8Array[][] | Promise<Uint8Array[][]>
```

Mapping to ACVM’s `ForeignCallParam` is 1:1 when using a `Param = FieldBytes[]` model.

---

## Appendix B: Comparison with Option A (All-native Oracles)

- Option A removes even the JSI oracle invocations by porting PXE oracle logic to native
  (Rust/Swift/Kotlin). It can shave an extra ~5–15% off wall‑clock vs. Option B but at a
  substantially higher engineering cost and complexity.
- Option B is a high‑impact, moderate‑effort path that preserves existing TS oracle code and data
  sources while achieving ~40–60% reduction in wall‑clock time for complex transactions.

---

## Next Steps

1. Implement the single-call TurboModule/JSI surface (iOS first).
2. Add Rust entrypoint and the minimal JSI oracle adapter.
3. Enable behind feature flag and integrate in the simulator path.
4. Add instrumentation, benchmark on key circuits, iterate.
5. Deliver Android parity, then deprecate pause/resume and JSON path.

# Protocol Witness Generation (Kernel) – Problems and Remedies

Witness generation for protocol/kernel circuits (init/inner/reset/tail/hiding) runs multiple ACIR
circuits sequentially. Even without oracles, total time can dominate end‑to‑end latency when each
step pays extra overhead.

### Problems

- Per‑circuit bridge and (de)serialization
  - Before: used pause/resume JSON path; after switch: still base64 (ACIR) + JSON witness I/O per
    circuit.
- Repeated ACIR parsing
  - `Program::deserialize_program` is invoked on every call.
- Witness conversions and cloning
  - `witness_map_to_json` consumes a cloned map; repeated Map↔Array transforms.
- Sporadic debug oracles
  - Some builds emit `noOp`; direct native path aborted. We now resolve `noOp` locally in native.

### Remedies (incremental)

- Binary protocol path
  - Change `executeProtocolCircuit` to accept `Uint8Array` ACIR and `Array<[u32, Uint8Array(32)]>`
    witness, returning the same. Remove base64/JSON.
- Native program cache
  - Cache `Program<FieldElement>` per circuit hash in native; reuse between calls to avoid repeated
    deserialize.
- Avoid witness cloning in protocol mode
  - Provide a non‑cloning serializer or consume the map directly when forming the return payload.
- Keep a tiny allowlist for debug oracles
  - Already enabled for `noOp`; keep erroring on anything else.

### What to measure

- Sum of `durationMs` from each `executeProtocolCircuit` vs. total witgen wall‑clock (gap =
  conversions/overheads outside ACVM).
- Count of protocol circuit invocations per transaction.
- Bytes moved per invocation (pre/post binary change).

### Expected impact

- Switching to binary and caching programs should bring mobile protocol witgen much closer to
  browser WASM (<20s for comparable workloads), assuming similar device performance.

# ACVM React Native Performance Analysis

**Date:** October 28, 2025  
**Status:** Active Investigation  
**Priority:** High - Affects all circuit execution

---

## Executive Summary

The current ACVM React Native implementation has significant performance bottlenecks compared to the
original WASM implementation. A transaction with nested circuit calls (e.g., ObsidionAccount →
Dripper → Token) takes **73.7 seconds** where the actual ACVM execution should only take **~25-30
seconds**.

**Root Cause:** The pause/resume architecture required for React Native's async model introduces
**40-60+ bridge crossings** per transaction, each with JSON serialization overhead.

---

## 🔴 Critical Bottlenecks

### 1. **Multiple Bridge Crossings (40-50% of execution time)**

**Problem:**

- Original WASM: Single function call with internal async loop
- Mobile Native: Pause/resume pattern requiring multiple bridge crossings

**Flow Comparison:**

```typescript
// WASM (Original) - Single bridge crossing
executeCircuitWithReturnWitness(acir, witness, foreignCallHandler)
// Internal loop handles all foreign calls asynchronously
// Returns complete solved witness

// Native (Mobile) - Multiple bridge crossings
let res = await beginExecuteUserCircuit(acirBytes, witness) // ✅ Bridge #1
while (!res.done) {
  const responses = await handleOracleCalls() // JS-side work
  res = await resumeExecuteUserCircuit(token, responses) // ❌ Bridge #2, #3, #4...
}
```

**Measured Impact:**

- Small circuit (DevModule, 797 witnesses): 2.8s → 2-3 foreign calls → ~6 bridge crossings
- Large circuit (Token, 5731 witnesses): 24.5s → 20-30 foreign calls → ~40-60 bridge crossings
- Each bridge crossing: **200-400ms overhead**
- Total overhead: **8-20 seconds per transaction**

---

### 2. **JSON Serialization Overhead (20-30% of execution time)**

**Problem:** Every bridge crossing serializes/deserializes the entire state:

```typescript
// acvm_rn_js/src/index.ts:69-71
const witnessJson = JSON.stringify(witness)               // ❌ Serialize input
const resJson = await getNative().beginExecuteUserCircuit(...)
const result = JSON.parse(resJson)                        // ❌ Deserialize output

// Each resume (lines 88-89)
const resJson = await getNative().resumeExecuteUserCircuit(
    token,
    JSON.stringify(responses)                             // ❌ Serialize oracle responses
)
const result = JSON.parse(resJson)                        // ❌ Deserialize partial witness
```

**Size Analysis:**

- Small witness (797 entries): ~51KB JSON per crossing
- Large witness (5731 entries): ~366KB JSON per crossing
- With 20 foreign calls: **7.3MB total serialization** for one circuit

**Performance:**

- JSON.stringify: ~50-100ms for 366KB
- JSON.parse: ~30-60ms for 366KB
- React Native bridge overhead: ~100-200ms
- **Total per crossing: 200-400ms**

---

### 3. **State Management with Unsafe Lifetimes (Moderate impact)**

**Problem:** To support the pause/resume pattern, we use leaked references and unsafe pointer
operations:

```rust
// native/rust/src/lib.rs:321, 324
let program_box = Box::new(program);
let program_ref: &'static Program<FieldElement> = Box::leak(program_box);  // ❌ Memory leak

let state = ExecutionState {
    program: unsafe { std::ptr::read(program_ref as *const _) },           // ❌ Unsafe read
    acvm,
    // ...
};
```

**Issues:**

1. **Memory leaks by design**: Programs are never deallocated
2. **HashMap overhead**: Global state with Mutex locking
3. **No cleanup**: Abandoned executions stay in memory
4. **Unsafe operations**: Potential for memory corruption

**Measured Impact:**

- HashMap lookup: ~5-10μs (negligible)
- Mutex overhead: ~10-20μs (negligible)
- Memory growth: ~500KB per leaked program (moderate concern)

---

## 📊 Performance Breakdown

**For Token:mint_to_private (24.5 seconds total):**

| Component                | Time   | Percentage | Optimization Potential |
| ------------------------ | ------ | ---------- | ---------------------- |
| Actual ACVM execution    | 8-10s  | 33-41%     | ✅ Already optimized   |
| Bridge crossings (40×)   | 8-10s  | 33-41%     | 🔴 HIGH (batching)     |
| JSON serialization (40×) | 3-5s   | 12-20%     | 🟡 MEDIUM (binary)     |
| Oracle database queries  | 2-3s   | 8-12%      | 🟢 LOW                 |
| State management         | 0.5-1s | 2-4%       | 🟢 LOW                 |

---

## 💡 Proposed Solutions

### Solution 1: Batch Foreign Calls (HIGH IMPACT)

**Approach:** Instead of pausing on the first foreign call, collect ALL pending foreign calls and
return them together.

**Architecture Change:**

```rust
// Current: Pause on first foreign call
match acvm.solve() {
    ACVMStatus::RequiresForeignCall(fc) => {
        // ❌ Pause immediately, return single request
        return BeginOrResumeResult::Pending { token, requests: vec![fc] }
    }
}

// Proposed: Collect all foreign calls
let mut pending_calls = vec![];
loop {
    match acvm.solve() {
        ACVMStatus::RequiresForeignCall(fc) => {
            pending_calls.push(fc);
            // Continue to collect more
        }
        ACVMStatus::Solved => break,
        // ... other cases
    }
}
// ✅ Return ALL at once
return BeginOrResumeResult::Pending {
    token,
    requests: pending_calls  // Multiple requests
}
```

**Benefits:**

- **Reduces bridge crossings: 40 → 2-3**
- **Enables parallel oracle execution**
- **Estimated improvement: 40-50% (16-20 seconds faster)**

**Challenges:**

- ACVM state machine must be modified to collect calls
- Oracle responses must be matched to their requests
- More complex error handling

**Estimated Effort:** 1-2 days  
**Risk:** Medium (requires ACVM internals knowledge)

---

### Solution 2: Binary Serialization (MEDIUM IMPACT)

**Approach:** Replace JSON with efficient binary serialization (MessagePack or Protocol Buffers).

**Implementation:**

```typescript
// Instead of JSON
import msgpack from "@msgpack/msgpack"

// Encode
const witnessBuffer = msgpack.encode(Array.from(witness.entries()))

// Decode
const witnessArray = msgpack.decode(buffer)
const witness = new Map(witnessArray)
```

**Size Comparison:**

| Format           | Small (797) | Large (5731) | Compression |
| ---------------- | ----------- | ------------ | ----------- |
| JSON             | 51KB        | 366KB        | 1×          |
| MessagePack      | 18KB        | 120KB        | **3×**      |
| Protocol Buffers | 15KB        | 100KB        | **3.6×**    |

**Benefits:**

- **3-5× faster serialization**
- **3× smaller payload**
- **Estimated improvement: 20-30% (5-7 seconds faster)**

**Challenges:**

- Requires native MessagePack encoder/decoder on both sides
- Changes to FFI interface
- Must maintain type safety

**Estimated Effort:** 2-4 hours  
**Risk:** Low (well-tested libraries available)

---

### Solution 3: Streaming Architecture (HIGH IMPACT, COMPLEX)

**Approach:** Use shared memory or streaming for witness data instead of full serialization.

**Concept:**

```typescript
// Allocate shared buffer
const sharedWitness = new SharedArrayBuffer(witnessByteSize)

// Native writes directly to shared memory
native.executeInPlace(sharedWitness, acirBytes)

// JS reads from shared memory
const witness = readWitnessFromBuffer(sharedWitness)
```

**Benefits:**

- **Zero-copy witness transfer**
- **Near-WASM performance**
- **Estimated improvement: 50-60% (20-25 seconds faster)**

**Challenges:**

- React Native doesn't support SharedArrayBuffer
- Would require custom JSI module
- Complex lifetime management

**Estimated Effort:** 1-2 weeks  
**Risk:** High (requires deep React Native internals knowledge)

## 🎯 Recommended Implementation Order

### Phase 1: Quick Wins (1 hour total)

1. ✅ **Remove console.log statements** (5 min)
2. ✅ **Remove Rust debug_log! in release** (Already done)
3. 📊 **Add performance instrumentation** (30 min)

**Expected improvement:** 2-5 seconds

---

### Phase 2: Medium Effort (1-2 days)

1. 🔧 **Implement binary serialization** (4 hours)
   - Add MessagePack to both JS and Rust
   - Update FFI interface
   - Test with all circuit types

2. 🔧 **Batch foreign call collection** (1-2 days)
   - Modify ACVM loop to collect calls
   - Update response matching logic
   - Handle edge cases (errors mid-batch)

**Expected improvement:** 20-30 seconds (total: 45-50s → 25-30s)

---

### Phase 3: Advanced (1-2 weeks, optional)

1. 🚀 **Streaming architecture** (1-2 weeks)
   - Custom JSI module for shared memory
   - Zero-copy witness transfer
   - Requires React Native expertise

**Expected improvement:** 30-40 seconds (total: 45s → 10-15s)

---

## 📈 Expected Performance After Optimizations

| Circuit          | Current | After Phase 1 | After Phase 2 | After Phase 3 |
| ---------------- | ------- | ------------- | ------------- | ------------- |
| DevModule (797)  | 2.8s    | 2.6s          | **1.5s**      | **1.0s**      |
| Token (5731)     | 24.5s   | 23s           | **12s**       | **6s**        |
| Full Transaction | 73.7s   | 70s           | **40s**       | **20s**       |

---

## 🔬 Benchmarking & Verification

### How to Measure Impact

1. **Add timing instrumentation:**

```typescript
const bridgeStart = performance.now()
const result = await nativeCall()
const bridgeTime = performance.now() - bridgeStart
console.log(`Bridge crossing: ${bridgeTime}ms`)
```

2. **Track metrics:**

- Bridge crossing count
- Average bridge crossing time
- Total serialization time
- ACVM execution time (from Rust logs)

3. **Test scenarios:**

- Small circuit: DevModule:validate_stateless (797 witnesses)
- Medium circuit: ObsidionDeployerFPC (798 witnesses)
- Large circuit: Token:mint_to_private (5731 witnesses)
- Nested execution: Full transaction (multiple circuits)

---

## 🚧 Implementation Notes

### Rust Considerations

- `acvm_rn_js/native/rust/src/lib.rs` contains the core pause/resume logic
- State is stored in `EXECUTIONS` HashMap (lines 71-72)
- Foreign call handling is in `json_to_foreign_call_result` (lines 139-216)

### TypeScript Considerations

- Bridge interface: `acvm_rn_js/src/index.ts`
- Simulator wrapper: `simulator/src/native/NativeACVMSimulator.ts`
- Oracle handling: `pxe/src/contract_function_simulator/oracle/oracle.ts`

### Testing Strategy

- Unit tests for serialization formats
- Integration tests with real circuits
- Performance regression tests
- Memory leak detection

---

## 📚 References

### Comparison Files

- **Original WASM:** `acvm-repo/acvm_js/src/execute.rs`
- **Mobile Native:** `acvm_rn_js/native/rust/src/lib.rs`
- **Original Simulator:** `aztec-packages/yarn-project/simulator/src/private/acvm/acvm.ts`
- **Mobile Simulator:** `simulator/src/native/NativeACVMSimulator.ts`

### Key Insights from Original Implementation

1. WASM uses synchronous loop with async foreign calls (lines 243-341 in execute.rs)
2. No state serialization between foreign calls
3. Direct memory access for witness data
4. Single return with complete solved witness

### Additional Resources

- React Native Performance: https://reactnative.dev/docs/performance
- MessagePack JS: https://github.com/msgpack/msgpack-javascript
- ACVM Architecture: https://github.com/noir-lang/noir/tree/master/acvm-repo

---

## 🏁 Conclusion

The current implementation works correctly but has significant performance overhead due to
architectural constraints. The most impactful optimizations are:

1. **Batching foreign calls** - 40-50% improvement
2. **Binary serialization** - 20-30% improvement
3. **Remove debug logging** - 2-5% improvement (easy win)

Together, these could reduce transaction time from **73.7s to ~30-40s**, a **45-60% improvement**.

For near-WASM performance (~20s), a streaming architecture would be needed, but this requires
significantly more engineering effort.

---

**Next Steps:**

1. ✅ Remove console.log statements (5 minutes)
2. 🔧 Prototype MessagePack serialization (4 hours)
3. 🔧 Implement batch foreign call collection (1-2 days)
4. 📊 Measure and iterate

**Last Updated:** October 28, 2025  
**Status:** Ready for implementation

---

## Migration Plan: Single-call JSI Migration Plan (Native ACVM with JS Oracle via JSI)

Goal: Remove `beginExecuteUserCircuit`/`resumeExecuteUserCircuit` and JSON serialization by running
the ACVM solve loop entirely in native code and invoking oracles synchronously via a JSI callback.
One JS→native call per circuit; no token/state.

### Target API (TypeScript)

```ts
// New single-call API (TurboModule/JSI)
executeUserCircuit(
  acir: Uint8Array,
  witness: Array<[number, Uint8Array]>, // 32-byte field elements
  oracle: (name: string, args: Uint8Array[]) => Uint8Array[] | Promise<Uint8Array[]>
): Promise<{ partialWitness: Array<[number, Uint8Array]>; returnWitness: number[] }>
```

### Step-by-step migration

1. Feature flag and scaffolding

- Add a runtime flag `MOBILE_ACVM_JSI_SINGLECALL` to toggle new path.
- Keep existing `beginExecuteUserCircuit`/`resumeExecuteUserCircuit` as fallback.

2. Define binary data contract

- Field element representation: 32-byte `Uint8Array` in big-endian.
- Witness: `Array<[u32, Uint8Array(32)]>`.
- Oracle args/returns: `Uint8Array[]` (each 32 bytes). For arrays-of-arrays from ACVM, encode
  length-prefixing:
  - Flatten as `[len, item1, item2, ...]` where `len` is a 32-byte field; or use a simple 4-byte
    length prefix followed by items (both ends must match).
- No JSON in the new path.

3. TurboModule/JSI surface

- Create a TurboModule with a single method `executeUserCircuit`.
- Implementation detail:
  - iOS: ObjC++ bridging file holds a `jsi::Function` for `oracle`.
  - Android: C++/JNI equivalent.
  - The module starts a background task (native thread), runs ACVM, and resolves a JS Promise once
    done.

4. Rust ACVM single-loop entrypoint

- Add a Rust function
  `execute_user_circuit_with_js_oracle(program_bytes: &[u8], initial_witness, oracle: OracleProviderJs) -> Result<(WitnessMap, Vec<u32>)>`.
- Use the normal ACVM loop:
  - On `RequiresForeignCall`, call `oracle.call(name, inputs)` and block until it returns.
  - On `Solved`, finalize witness and compute `returnWitness` indices.
- No global state, no leaked lifetimes, no tokens.

5. JSI oracle adapter (sync bridge)

- Implement `OracleProviderJs` in native C++/ObjC++:
  - Marshal ACVM `ForeignCallParam` to `Uint8Array[]`.
  - Invoke the captured JS `oracle` function on the JS thread using the RN `CallInvoker`.
  - If `oracle` returns a Promise, wait for resolution (convert to blocking wait at native level via
    `std::promise`/`std::future` or equivalent).
  - Marshal returned `Uint8Array[]` back to ACVM `ForeignCallParam`.
- Guardrails:
  - Enforce a per-call timeout (configurable).
  - Validate lengths (each field is 32 bytes).
  - Map errors into ACVM failures with meaningful messages.

6. Update simulator integration

- In `packages/mobile/simulator/src/native/NativeACVMSimulator.ts`:
  - Under the feature flag, replace the begin/resume loop with a single `executeUserCircuit` call.
  - Convert Map witness to `Array<[number, Uint8Array]>` and back.
  - Provide the `oracle` function that forwards to existing PXE `ACIRCallback` (reusing current
    logic).

7. Preserve old path for rollback

- Keep the existing pause/resume functions and JSON path under a fallback flag.
- Add a runtime switch in the simulator to choose path per device/session.

8. Instrumentation

- Add timers around:
  - Native call total time.
  - Count of ACVM foreign calls.
  - Total JS oracle time and per-call breakdown.
- Log sizes of marshaled buffers for sanity checks (debug only).

9. Testing

- Unit tests:
  - Field encode/decode roundtrips.
  - Oracle array flattening/deflattening.
  - Error/timeout propagation.
- Integration tests:
  - Small (DevModule), medium (ObsidionDeployerFPC), large (Token) circuits.
  - Nested private calls path (e.g., Account → Dripper → Token).
- Regression:
  - Compare partial/return witness equality vs. current implementation.
  - Memory/leak checks on long runs.

10. Rollout

- Phase 1: iOS only, internal dev flag on.
- Phase 2: Enable by default in debug; measure.
- Phase 3: Android parity; enable by default in release; remove fallback after bake-in.

11. Cleanup (after bake-in)

- Remove `beginExecuteUserCircuit`/`resumeExecuteUserCircuit` and token/state machinery.
- Delete JSON witness/oracle serializers.
- Remove unsafe lifetime hacks (leaked program references).

### Estimates

- Effort: 4–7 days (iOS), +3–5 days (Android parity).
- Performance uplift:
  - DevModule: ~2.8s → ~1.4–1.8s
  - Token: ~24.5s → ~11–14s
  - Full transaction: ~73.7s → ~35–45s

### Acceptance criteria

- Single native call per circuit with no token/state.
- No JSON in the new path; all payloads are typed arrays.
- Witness parity with current implementation across all test circuits.
- Stable under nested private calls; no UI deadlocks; graceful timeouts.
- Documented API and migration notes for PXE/simulator consumers.
