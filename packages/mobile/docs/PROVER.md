# aztec-react-native-prover

Standalone React Native prover for Aztec Protocol, implementing the `PrivateKernelProver` interface
using native Barretenberg bindings via `bb-rn.js`.

---

## Overview

This is **not a fork** of `@aztec/bb-prover`. It's a standalone package that implements the
`PrivateKernelProver` interface from `@aztec/stdlib/interfaces/client`, designed specifically for
React Native mobile applications.

---

## Usage

```typescript
import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"

const simulator = new ACVMRNSimulator()
const prover = new BBRNPrivateKernelProver(simulator)

// Pass to PXE creation options
const pxe = await createPXE(node, config, { prover })
```

---

## API

`BBRNPrivateKernelProver` implements `PrivateKernelProver`:

```typescript
class BBRNPrivateKernelProver implements PrivateKernelProver {
  constructor(simulator: CircuitSimulator, log?: Logger)

  // Kernel circuit simulation (simulate-only, no witness/bytecode output)
  async simulateInit(inputs): Promise<PrivateKernelSimulateOutput>
  async simulateInner(inputs): Promise<PrivateKernelSimulateOutput>
  async simulateReset(inputs): Promise<PrivateKernelSimulateOutput>
  async simulateTail(inputs): Promise<PrivateKernelSimulateOutput>

  // Kernel circuit witness generation (for proving)
  async generateInitOutput(inputs): Promise<PrivateKernelSimulateOutput>
  async generateInnerOutput(inputs): Promise<PrivateKernelSimulateOutput>
  async generateResetOutput(inputs): Promise<PrivateKernelSimulateOutput>
  async generateTailOutput(inputs): Promise<PrivateKernelSimulateOutput>
  async generateHidingToRollupOutput(inputs): Promise<PrivateKernelSimulateOutput>
  async generateHidingToPublicOutput(inputs): Promise<PrivateKernelSimulateOutput>

  // Chonk proof generation
  async createChonkProof(steps: PrivateExecutionStep[]): Promise<ChonkProofWithPublicInputs>

  // Gate count estimation
  async computeGateCountForCircuit(bytecode: Buffer, circuitName?: string): Promise<number>
}
```

---

## Architecture

The prover uses a single monolithic native call for proof generation:

```typescript
async createChonkProof(executionSteps: PrivateExecutionStep[]) {
  await this.ensureCRSInitialized()

  // Prepare all steps as msgpack (done in JS)
  // Note: msgpackr reuses a global target buffer, so we copy into a dedicated
  // Uint8Array to guarantee byteOffset=0 for Nitro/JSI consumers.
  const rawStepsMsgpack = prepareStepsForNative(executionSteps)

  // Single native call does everything:
  // - Decompress bytecode (native gzip)
  // - Parse witnesses (native)
  // - Run proving (native)
  const [proofBuf] = await this.api.acirProveAztecClient(rawStepsMsgpack)

  return ChonkProofWithPublicInputs.fromBufferArray(fields)
}
```

This approach minimizes JSI bridge crossings and moves expensive operations (gzip decompression, hex
parsing) to native Rust code.

### Differences from upstream `@aztec/bb-prover`

Upstream `@aztec/bb-prover` creates a `AztecClientBackend` (WASM/Node) and proves by:

- `ungzip(step.bytecode)` for every step
- `serializeWitness(step.witness)` (then `ungzip(...)`) for every step
- `backend.prove(witnesses, vks)`

Mobile diverges for React Native constraints and performance:

- **Single JSI call** (`acirProveAztecClient`) instead of multiple backend calls.
- **Native bytecode decompression and witness processing** in Rust, avoiding JS `pako` hot paths.
- **`msgpackr` buffer offset safety**: `prepareStepsForNative` copies the packed payload into a fresh `Uint8Array`
  so the bridge never sees a non-zero `byteOffset`.

### Phase 1 Optimization: witnessBinary threading

The native ACVM simulator (`ACVMRNSimulator`) already produces a compact binary witness
(`witnessBinary`) alongside the `WitnessMap`. Previously, `generateCircuitOutput` discarded it and
`prepareStepsForNative` re-serialized the Map via `witnessMapToBytes()`.

Now `generateCircuitOutput` stashes `witnessBinary` as a hidden property (`__witnessBinary`) on the
WitnessMap object. It flows through the PXE into `PrivateExecutionStep.witness` without upstream
type changes. `prepareStepsForNative` picks it up and skips `witnessMapToBytes` when present,
falling back for steps that don't have it (e.g. user circuit steps).

---

## Dependencies

- `@aztec/bb.js` - Resolves to `bb-rn.js` in mobile workspace (native Barretenberg)
- `@aztec/simulator` - For `CircuitSimulator` interface/types
- `@obsidion/aztec-react-native-simulator` - Native `ACVMRNSimulator` implementation
- `@aztec/noir-protocol-circuits-types` - For circuit artifacts and artifact provider
- `@aztec/stdlib` - For kernel types, prover interface, and proof types
- `msgpackr` - For efficient data serialization to/from native
- `pako` - Used only for small compatibility helpers (e.g. gate-count path), not for main proving

---

## Internalized `noir-protocol-circuits-types`

The `src/noir-protocol-circuits-types/` directory contains code copied and adapted from the upstream
`@aztec/noir-protocol-circuits-types` package. This is necessary because:

1. **Async ABI calls**: The upstream conversion functions use synchronous WASM-based `abiEncode` /
   `abiDecode`. Our JSI bridge (`noirc_abi_rn`) is async, so the execution wrappers in
   `execution/client.ts` use `await` for all ABI calls.
2. **Type definitions**: `conversion/types.ts` mirrors the upstream auto-generated Noir circuit
   types. Must be regenerated (copy from upstream `types/index.ts`) on each version bump.
3. **Conversion functions**: `conversion/client.ts` and `conversion/common.ts` are direct copies
   from upstream, with only import paths adjusted. Must be re-synced on each version bump to pick
   up field renames and structural changes.

This directory is a required checkpoint during every Aztec version bump. Do not assume it is still
compatible just because TypeScript builds or the obvious imports resolve. Upstream frequently ships
field renames, shape changes, and execution wrapper updates here, and missing one of those updates
can cause subtle runtime encoding/decoding failures in the prover flow.

### Upgrade procedure

Before marking bump work complete, always diff our internalized copy against the upstream
`@aztec/noir-protocol-circuits-types` package for the exact version being adopted. Treat this as a
mandatory review step, not an optional cleanup task.

1. Copy `types/index.ts` from the installed `@aztec/noir-protocol-circuits-types` package into
   `conversion/types.ts`. Adjust the top-level import to `@aztec/noir-noir_js`.
2. Copy `conversion/client.ts` and `conversion/common.ts` from the same package. Adjust the
   relative import for `types.js`.
3. Diff `execution/client.ts` against upstream `execution/client.ts` for any new fields or renamed
   properties in the `mapped` objects. Apply changes manually, preserving the async `abiEncode` /
   `abiDecode` wrappers.
4. If upstream changed any conversion logic, generated types, or execution mapping code, update our
   internalized files in the same bump PR and call it out explicitly in the bump notes / review
   summary so it does not get skipped.

---

## Performance

| Operation               | Time      |
| ----------------------- | --------- |
| CRS initialization      | ~180-220ms |
| Step preparation        | ~80-150ms  |
| Native proving          | ~8-9s      |
| Proof parsing           | <5ms       |
| **Total**               | ~8.5-9.5s  |

The native proving path saves ~4 seconds compared to JavaScript-based witness processing.

---

## File Structure

```
aztec-react-native-prover/
├── src/
│   ├── index.ts                      # Package entry point
│   ├── bb-react-native-prover.ts     # BBRNPrivateKernelProver class
│   ├── utils.ts                      # Helper functions (prepareStepsForNative, witnessMapToBytes, etc.)
│   ├── pako.d.ts                     # pako typing shim for RN bundlers
│   └── noir-protocol-circuits-types/
│       ├── conversion/               # Witness conversion functions (synced from upstream)
│       │   ├── client.ts             # map*ToNoir / map*FromNoir for client kernel types
│       │   ├── common.ts             # map*ToNoir / map*FromNoir for shared types
│       │   └── types.ts              # Auto-generated Noir circuit input/return types
│       └── execution/
│           └── client.ts             # Async ABI encode/decode wrappers (mobile-specific)
└── package.json
```

---

## Why Not a Fork?

This package is standalone rather than a fork because:

1. **Interface-based**: Implements `PrivateKernelProver` interface, doesn't modify upstream code
2. **Injection pattern**: Passed to PXE via options, not hardcoded
3. **Clean separation**: No dependencies on `@aztec/bb-prover` internals
4. **Easier maintenance**: Upstream changes to `@aztec/bb-prover` don't affect us
