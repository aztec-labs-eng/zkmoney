Thanks — here’s the refined, iOS-first, final design plan incorporating your feedback.

### Decisions confirmed

- Simulator API: TurboModule with resumable async (Option A) now; add JSI fast-path (Option B)
  later.
- Platforms: iOS only (15.1 min), iOS simulator 15.1; Android deferred.
- Parallelism: single in-flight execution for v1; tokenized state to enable multi-execution later.
- ACVM build: create a small Rust FFI crate that depends on the ACVM crates (via local path to your
  `acvm-repo`) and exposes a C ABI that implements begin/resume. We will not modify `acvm-repo`
  code; we’ll link to it. JSON through C ABI is OK.
- PXE: modify only the entrypoint to avoid wasm hard-load and to select the native simulator; other
  PXE parts unchanged for now.
- Simulator fork: drop the wasm path on mobile; only native simulator path is needed.
- Tooling: pnpm; iOS podspec modeled after `bb-rn.js`; iOS build scripts modeled after your
  `build-dev-cache.sh`.

### Directory layout (iOS-only now)

- `packages/mobile/acvm-rn-js/`
  - `package.json`, `tsconfig.json`, `react-native.config.js`, `acvm-rn.podspec`
  - `src/index.ts` (TS API wrapper + validation)
  - `ios/` (TurboModule + Swift wrapper; links XCFramework)
  - `native/rust/` (FFI crate exposing C ABI; depends on your `acvm-repo` crates via path)
  - `XCFrameworks/ACVMRN.xcframework` (built artifact; added to the podspec)
  - `Scripts/build-acvm-dev-cache.sh` (iOS+iOS-sim build, XCFramework creation; mirrors style of
    `bb-swift/Scripts/build-dev-cache.sh`)
- `packages/mobile/simulator/`
  - `src/native/NativeACVMSimulator.ts` (TS adapter implementing `CircuitSimulator` on top of the RN
    module)
  - `src/index.ts` (exports simulator; platform-selects native on RN)
  - `package.json` (remove wasm deps; add local dep on `acvm-rn-js`)
- `packages/mobile/pxe/`
  - Minimal entrypoint change to avoid importing the wasm simulator and to accept injection of
    `NativeACVMSimulator` when on RN; everything else untouched.

### Why we still need `native/rust/` (even if using `acvm-repo`)

- The `acvm` crates are pure Rust libraries with no C ABI and no resumable execution boundary. We
  need a tiny FFI “shim” crate to:
  - Own the ACVM state machine + tokenized execution contexts (for begin/resume).
  - Batch and serialize foreign-call requests/responses (JSON).
  - Export stable C functions for the iOS bridge.
- This FFI crate uses Cargo path dependencies to your local `packages/mobile/acvm-repo/*` crates
  pinned to commit `5b65f963…`, so you build from your reference copy without modifying it.

### Native module API (TS surface)

- Types
  - `acirBytes: Uint8Array`
  - `witness: Array<[index:number, valueHex:string]>`
  - `OracleRequest: { name: string; args: string[][] }`
- Functions
  - `executeProtocolCircuit(acirBytes, witness) → Promise<{ witness: Array<[number,string]>; durationMs: number }>`
  - `beginExecuteUserCircuit(acirBytes, witness) → Promise<BeginOrResumeResult>`
  - `resumeExecuteUserCircuit(token, responses:any[][]) → Promise<BeginOrResumeResult>`
- Results

```ts
// Example:
type BeginOrResumeResult =
  | { done: true; partialWitness: Array<[number, string]>; returnWitness: number[] }
  | { done: false; token: string; requests: OracleRequest[] }
```

### Rust FFI crate (inside `acvm-rn-js/native/rust`)

- Dependencies (path = your `packages/mobile/acvm-repo`):
  - `acvm`, `acir`, `bn254_blackbox_solver`, `blackbox_solver`, `brillig`, `brillig_vm`
  - `serde`, `serde_json`, `bincode`, `uuid`, `thiserror`
- State model
  - `HashMap<Uuid, ExecutionState>` keyed by `token` (supports future parallelism).
  - Each `ExecutionState` owns ACVM context and buffered pending oracle requests.
- C ABI (JSON in/out, heap-allocated return strings + `acvm_free_cstr`):
  - `acvm_exec_protocol(const uint8_t* acir_ptr, size_t acir_len, const char* witness_json) -> char*`
  - `acvm_begin_user(const uint8_t* acir_ptr, size_t acir_len, const char* witness_json) -> char*`
  - `acvm_resume_user(const char* token_cstr, const char* responses_json) -> char*`
  - `acvm_free_cstr(char* s) -> void`
- JSON schemas
  - Witness in: `[[index, "0x..."], ...]`
  - Begin/Resume out:
    - Done: `{ done:true, partialWitness:[[i,"0x..."]...], returnWitness:number[] }`
    - Pending: `{ done:false, token:"...", requests:[{ name, args:[["0x...",...], ...] }, ...] }`
  - Error: `{ error:{ code, message, details? } }`
- Threading
  - Execute ACVM on a background thread; return JSON blob synchronously to Swift; TurboModule
    resolves the Promise.
- iOS 15.1 deployment target; device + simulator builds.

### iOS bridge (TurboModule + Swift)

- Swift wrapper marshals:
  - `NSData` for `acirBytes`, JSON `String`s for witness/requests/responses.
  - Calls FFI functions; frees return buffers with `acvm_free_cstr`.
- TurboModule methods (Promise-returning):
  - `beginExecuteUserCircuit(base64Acir, witnessJson)`
  - `resumeExecuteUserCircuit(token, responsesJson)`
  - `executeProtocolCircuit(base64Acir, witnessJson)`
- Concurrency
  - Run work on a background queue; resolve Promises on JS thread.
- Podspec: modeled after `bb-rn.js/bb-rn.podspec`
  - Declares `s.platform = :ios, '15.1'`
  - Adds `vendored_frameworks = 'XCFrameworks/ACVMRN.xcframework'`
  - Exposes headers generated by `cbindgen` if needed.

### Build and scripts (pnpm; iOS-only)

- `Scripts/build-acvm-dev-cache.sh` (mirrors your style)
  - Targets: `aarch64-apple-ios-sim` (debug) and `aarch64-apple-ios` (release)
  - Uses sccache if present; conservative parallel jobs; unsets problematic env vars
  - Builds Rust staticlibs, then:
    - `xcodebuild -create-xcframework` → `XCFrameworks/ACVMRN.xcframework`
  - Prints timing and “next steps”
- `package.json` scripts (pnpm)
  - `"build:ios:sim"`, `"build:ios"`, `"build:xcframework"`, `"build"` (runs both and TS build)
  - `"postinstall"` (optional) to assure the XCFramework exists (no-op if already built)
- Docs (README)
  - API, build steps (pnpm + script), iOS 15.1 targets, known skips (Android, JSI fast-path,
    parallel exec)
  - Future: Option B (JSI), multi-token parallelism

### Simulator adapter (`packages/mobile/simulator`)

- Remove wasm imports/paths for RN builds.
- Add `src/native/NativeACVMSimulator.ts`:
  - `executeProtocolCircuit` → calls native wrapper, converts witness pairs to `Map<number,string>`
  - `executeUserCircuit`:

```ts
// Example:
let res = await acvm.beginExecuteUserCircuit(acirBytes, witnessPairs)
while (!res.done) {
  const responses = await oracleCallback(res.requests)
  res = await acvm.resumeExecuteUserCircuit(res.token, responses)
}
return { partialWitness: res.partialWitness, returnWitness: res.returnWitness }
```

- `package.json` updates
  - Remove `@aztec/noir-acvm_js`
  - Add local dep: `@aztec/acvm-rn-js: "workspace:^"` (or your chosen name)

### PXE fork (`packages/mobile/pxe`)

- Only adjust the client entrypoint to avoid importing the wasm simulator and to select the native
  simulator when on RN. Everything else unchanged.
- Prover and kv-store are out-of-scope for this session and can be passed in later.

### Testing and validation (iOS)

- Unit (TS): witness mapping, handshake loop with a mocked native module.
- Smoke (device/simulator): one protocol circuit; one user circuit with at least one oracle yield.
- Telemetry: log yield counts and total runtime for perf sanity.
- Cleanup: state freed on completion; add `cancel(token)` later if needed.

### Future work (documented but deferred)

- Option B: JSI fast-path callback for in-VM oracle resolution; gated by a capability flag and
  falling back to Option A.
- Parallel executions: allow multiple tokens concurrently; JS will schedule oracle callbacks per
  token.
- Android parity: NDK + JNI bridge mirroring the iOS API.

If this looks good, I’ll proceed to scaffold `acvm-rn-js` (iOS only), add the simulator adapter, and
prep the minimal PXE entrypoint change.
