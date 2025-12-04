## Mobile Simulator Fork vs Upstream

This note summarizes the intentional differences between our mobile-specific `@aztec/simulator` fork
(`packages/mobile/aztec/simulator`) and the upstream Aztec package (v3.0.0-devnet.2). The changes
enable React Native compatibility by adding a native ACVM simulator implementation.

| Subpath                | Upstream behaviour                                                                                                                                                                                            | Mobile fork changes                                                                                                                            | Why it exists                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `client.ts`            | Exports `WASMSimulator` and related types from `./private/acvm_wasm.js`.                                                                                                                                      | 1) Adds export for `ACVMRNSimulator` from `./private/acvm_rn.js`. 2) Adds `export type {}` at the end.                                         | Exposes the React Native native simulator alongside WASM. The `export type {}` forces TypeScript to emit `.d.ts` files for re-export-only modules with `verbatimModuleSyntax`. |
| `server.ts`            | Standard re-exports.                                                                                                                                                                                          | Adds `export type {}` at the end.                                                                                                              | Same TypeScript `.d.ts` emission fix for `verbatimModuleSyntax`.                                                                                                               |
| `testing.ts`           | Standard re-exports.                                                                                                                                                                                          | Adds `export type {}` at the end.                                                                                                              | Same TypeScript `.d.ts` emission fix for `verbatimModuleSyntax`.                                                                                                               |
| `private/acvm_wasm.ts` | 1) Imports `initACVM` default export and `initAbi` for WASM initialization. 2) Has `init()` method that calls these functions. 3) `executeProtocolCircuit` and `executeUserCircuit` call `await this.init()`. | 1) Removes `initACVM` and `initAbi` imports. 2) Removes `init()` method entirely. 3) Removes `await this.init()` calls from execution methods. | React Native uses native modules that are always available - no WASM initialization needed. Removing init calls avoids importing WASM-specific modules that would fail in RN.  |
| `private/acvm_rn.ts`   | Does not exist in upstream.                                                                                                                                                                                   | New file implementing `ACVMRNSimulator` class that uses native ACVM via `@aztec/noir-acvm_js` bindings.                                        | Core mobile functionality - provides native circuit simulation using React Native JSI bindings instead of WASM.                                                                |

### `ACVMRNSimulator` Implementation Details

The `ACVMRNSimulator` class (`private/acvm_rn.ts`) is the key mobile addition:

```typescript
export class ACVMRNSimulator implements CircuitSimulator {
  private bytecodeCache = new Map<string, Uint8Array>()

  async executeProtocolCircuit(
    input: ACVMWitness,
    artifact: NoirCompiledCircuitWithName,
    callback: ForeignCallHandler | undefined,
  ): Promise<{
    status: number
    witness: Map<number, Fr>
    duration: number
    witnessBinary: Uint8Array
  }>

  async executeUserCircuit(
    input: ACVMWitness,
    artifact: FunctionArtifactWithContractName,
    callback: ACIRCallback,
  ): Promise<ACIRExecutionResult>
}
```

**Key features:**

1. **Bytecode caching:** Protocol circuit bytecode is cached by artifact name to avoid repeated
   base64 decoding (saves ~50ms per call).

2. **Binary witness path:** For protocol circuits, returns `witnessBinary` alongside the
   `Map<number, Fr>` witness. This enables downstream `abiDecodeBinary` optimization (~130ms saved).

3. **Witness conversion:**
   - Input: Converts `ACVMWitness` (Map) to array of `[index, hexValue]` tuples
   - Output: Parses binary witness format (4-byte index + 32-byte field) directly to
     `Map<number, Fr>`

4. **Oracle callback loop:** For user circuits, implements the pause/resume pattern:

   ```typescript
   let res = await beginExecuteUserCircuit(acirBytes, witnessPairs)
   while (!res.done) {
     const responses: ForeignCallOutput[] = []
     for (const request of res.requests) {
       const result = await callback[request.name](...request.args)
       responses.push(...result)
     }
     res = await resumeExecuteUserCircuit(res.token, responses)
   }
   ```

5. **Return witness mapping:** Maps `returnWitness` indices to their values from `partialWitness` to
   match upstream API.

### Native Module Dependencies

The simulator depends on `@aztec/noir-acvm_js` which provides:

```typescript
import {
  type ForeignCallHandler,
  beginExecuteUserCircuit,
  executeProtocolCircuit,
  resumeExecuteUserCircuit,
  type ForeignCallOutput,
} from "@aztec/noir-acvm_js"
```

In the mobile workspace, `@aztec/noir-acvm_js` is aliased to the `acvm_rn_js` native module package.

### TypeScript `.d.ts` Emission Fix

The `export type {}` additions to entry point files solve a TypeScript limitation:

```typescript
// Before (upstream)
export * from "./private/acvm/index.js"
// TypeScript with verbatimModuleSyntax won't emit .d.ts for re-export-only files

// After (fork)
export * from "./private/acvm/index.js"
export type {} // Forces .d.ts generation
```

Without this fix, consumers cannot import from `@aztec/simulator/client` because no type
declarations are generated.

### Additional notes

- **Test files:** The fork includes additional `.test.ts` files and `apps_tests` directories not
  present in upstream for local testing.
- **Dependency changes:** `package.json` uses `workspace:*` for:
  - `@aztec/foundation` - mobile foundation fork
  - `@aztec/noir-acvm_js` - aliased to `acvm_rn_js` native module
  - `@aztec/noir-noirc_abi` - aliased to `noirc_abi_rn` native module
- **Performance logging:** `ACVMRNSimulator` includes console.log timing for witness generation.
  Currently enabled with `[Perf]` prefix.
- **No WASM fallback:** Unlike upstream which can fall back to WASM, the mobile fork exclusively
  uses native modules. Any code path attempting WASM will fail.

### Performance Characteristics

| Metric                     | WASM (upstream) | Native (mobile fork) |
| -------------------------- | --------------- | -------------------- |
| Protocol circuit execution | ~1-2s           | ~0.5-1s              |
| User circuit with oracles  | ~2-5s           | ~1-3s                |
| Bytecode decode (cached)   | N/A             | <1ms                 |
| Witness binary decode      | N/A             | ~10-30ms             |

The native implementation is approximately 2x faster than WASM on mobile devices, primarily due to:

1. No WASM instantiation overhead
2. Direct JSI calls instead of JS↔WASM bridge
3. Binary witness path avoiding hex string conversions

This document can be shared with the upstream Simulator maintainers so they understand exactly how
and why the mobile fork diverges.
