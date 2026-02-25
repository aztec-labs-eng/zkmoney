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
import { ACVMRNSimulator } from "@aztec/simulator/client"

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
- `@aztec/simulator` - For `CircuitSimulator` interface
- `@aztec/noir-protocol-circuits-types` - For circuit artifacts and artifact provider
- `@aztec/stdlib` - For kernel types, prover interface, and proof types
- `msgpackr` - For efficient data serialization to/from native
- `pako` - For bytecode decompression (in JS, before native call)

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

### Upgrade procedure

1. Copy `types/index.ts` from the installed `@aztec/noir-protocol-circuits-types` package into
   `conversion/types.ts`. Adjust the top-level import to `@aztec/noir-noir_js`.
2. Copy `conversion/client.ts` and `conversion/common.ts` from the same package. Adjust the
   relative import for `types.js`.
3. Diff `execution/client.ts` against upstream `execution/client.ts` for any new fields or renamed
   properties in the `mapped` objects. Apply changes manually, preserving the async `abiEncode` /
   `abiDecode` wrappers.

---

## Performance

| Operation               | Time      |
| ----------------------- | --------- |
| CRS initialization      | ~200ms    |
| Step preparation        | ~300ms    |
| Native proving          | ~10-11s   |
| Proof parsing           | ~50ms     |
| **Total**               | ~11-12s   |

The native proving path saves ~4 seconds compared to JavaScript-based witness processing.

---

## File Structure

```
aztec-react-native-prover/
├── src/
│   ├── index.ts                      # Package entry point
│   ├── bb-react-native-prover.ts     # BBRNPrivateKernelProver class
│   ├── utils.ts                      # Helper functions (prepareStepsForNative, witnessMapToBytes, etc.)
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
