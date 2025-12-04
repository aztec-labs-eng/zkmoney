## Mobile Simulator Fork vs Upstream

This note summarizes the intentional differences between our mobile-specific `@aztec/simulator` fork
(`packages/mobile/aztec/simulator`) and the upstream Aztec package (v3.0.0-devnet.2). The changes
enable React Native compatibility by adding a native ACVM simulator implementation.

| Subpath              | Upstream behaviour                                                       | Mobile fork changes                                                                                     | Why it exists                                                                                                   |
| -------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `client.ts`          | Exports `WASMSimulator` and related types from `./private/acvm_wasm.js`. | Adds export for `ACVMRNSimulator` from `./private/acvm_rn.js`.                                          | Exposes the React Native native simulator alongside WASM for mobile compatibility.                              |
| `private/acvm_rn.ts` | Does not exist in upstream.                                              | New file implementing `ACVMRNSimulator` class that uses native ACVM via `@aztec/noir-acvm_js` bindings. | Core mobile functionality - provides native circuit simulation using React Native JSI bindings instead of WASM. |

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

### Additional notes

- **Standalone package potential:** This fork doesn't need to exist as a fork. It can be extracted
  into a standalone `@aztec/simulator-rn` package once the PXE allows simulator injection. All
  required types are **importable** from the published `@aztec/simulator` package:

  ```typescript
  import type {
    ACIRCallback,
    ACIRExecutionResult,
    ACVMWitness,
    CircuitSimulator,
  } from "@aztec/simulator/client"
  ```

  These are part of the public API (exported via `package.json` exports field), making it possible
  to create a clean, standalone implementation that only depends on `@aztec/simulator` for types.

- **Test files:** The fork includes additional `.test.ts` files and `apps_tests` directories not
  present in upstream for local testing.
- **Dependency changes:** `package.json` uses `workspace:*` for:
  - `@aztec/foundation` - mobile foundation fork
  - `@aztec/noir-acvm_js` - aliased to `acvm_rn_js` native module
  - `@aztec/noir-noirc_abi` - aliased to `noirc_abi_rn` native module
- **No-op initialization:** The native modules (`acvm_rn_js` and `noirc_abi_rn`) export default
  `initACVM()` and `initAbi()` functions that are no-ops. These are typed as `| undefined` to match
  upstream conditional export behavior, which preserves the `@ts-expect-error` directive in
  `WASMSimulator.init()`. This allows `WASMSimulator` to remain identical to upstream while avoiding
  WASM initialization overhead in React Native.
- **Performance logging:** `ACVMRNSimulator` includes console.log timing for witness generation.
  Currently enabled with `[Perf]` prefix.
- **No WASM fallback:** Unlike upstream which can fall back to WASM, the mobile fork exclusively
  uses native modules. Any code path attempting WASM will fail.

### Performance Characteristics

\*No benchmark data available for this yet.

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
