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

  // Kernel circuit simulation and witness generation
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

  // Client IVC proof generation
  async createClientIvcProof(steps: PrivateExecutionStep[]): Promise<ClientIvcProofWithPublicInputs>

  // Gate count estimation
  async computeGateCountForCircuit(bytecode: Buffer): Promise<number>
}
```

---

## Architecture

The prover uses a single monolithic native call for proof generation:

```typescript
async createClientIvcProof(executionSteps: PrivateExecutionStep[]) {
  await this.ensureCRSInitialized()

  // Prepare all steps as msgpack (done in JS)
  const rawStepsMsgpack = prepareStepsForNative(executionSteps)

  // Single native call does everything:
  // - Decompress bytecode (native gzip)
  // - Parse witnesses (native)
  // - Run IVC proving (native)
  const [proofMsgpack] = await this.api.acirProveAztecClient(rawStepsMsgpack)

  return parseClientIvcProof(proofMsgpack)
}
```

This approach minimizes JSI bridge crossings and moves expensive operations (gzip decompression, hex
parsing) to native Rust code.

---

## Dependencies

- `@aztec/bb.js` - Resolves to `bb-rn.js` in mobile workspace (native Barretenberg)
- `@aztec/simulator` - For `CircuitSimulator` interface
- `@aztec/noir-protocol-circuits-types` - For circuit artifacts and conversions
- `msgpackr` - For efficient data serialization
- `pako` - For bytecode decompression (in JS, before native call)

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
│   ├── utils.ts                      # Helper functions
│   └── noir-protocol-circuits-types/
│       ├── conversion/               # Witness conversion functions
│       │   ├── client.ts
│       │   ├── common.ts
│       │   └── types.ts
│       └── execution/
│           └── client.ts             # Async conversion wrappers
└── package.json
```

---

## Why Not a Fork?

This package is standalone rather than a fork because:

1. **Interface-based**: Implements `PrivateKernelProver` interface, doesn't modify upstream code
2. **Injection pattern**: Passed to PXE via options, not hardcoded
3. **Clean separation**: No dependencies on `@aztec/bb-prover` internals
4. **Easier maintenance**: Upstream changes to `@aztec/bb-prover` don't affect us

The internalized `noir-protocol-circuits-types/conversion/` code is needed because the upstream
conversion functions use synchronous WASM calls that don't work with our async JSI bridge.

