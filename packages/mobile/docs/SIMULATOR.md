# Simulator

Mobile fork of `@aztec/simulator` with native ACVM circuit execution.

---

## Overview

This fork adds `ACVMRNSimulator`, a native circuit simulator that uses `acvm_rn_js` (JSI bindings to
Noir ACVM) instead of the upstream WASM-based `WASMSimulator`.

---

## Changes from Upstream

| File                 | Change                                        |
| -------------------- | --------------------------------------------- |
| `client.ts`          | Adds export for `ACVMRNSimulator`             |
| `private/acvm_rn.ts` | New file implementing `ACVMRNSimulator` class |

All other files remain identical to upstream.

---

## ACVMRNSimulator

The `ACVMRNSimulator` class implements the `CircuitSimulator` interface using native ACVM:

```typescript
import { ACVMRNSimulator } from "@aztec/simulator/client"

const simulator = new ACVMRNSimulator()

// Execute protocol circuit (no oracle calls)
const result = await simulator.executeProtocolCircuit(witness, artifact, callback)
// Returns: { status, witness, duration, witnessBinary }

// Execute user circuit (with oracle callbacks)
const result = await simulator.executeUserCircuit(witness, artifact, callback)
// Returns: { partialWitness, returnWitness }
```

### Key Features

1. **Bytecode caching**: Protocol circuit bytecode is cached by artifact name to avoid repeated
   base64 decoding (~50ms saved per call)

2. **Binary witness path**: Returns `witnessBinary` alongside `Map<number, Fr>` witness, enabling
   downstream `abiDecodeBinary` optimization (~130ms saved)

3. **Oracle callback loop**: For user circuits, implements pause/resume pattern:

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

---

## Native Module Dependencies

The simulator uses `@aztec/noir-acvm_js` which is aliased to `acvm_rn_js` in the mobile workspace:

```typescript
import {
  beginExecuteUserCircuit,
  executeProtocolCircuit,
  resumeExecuteUserCircuit,
  type ForeignCallHandler,
  type ForeignCallOutput,
} from "@aztec/noir-acvm_js"
```

See [ACVM_RN.md](./ACVM_RN.md) for native module details.

---

## Performance

| Metric                     | WASM (upstream) | Native (mobile) |
| -------------------------- | --------------- | --------------- |
| Protocol circuit execution | ~1-2s           | ~0.5-1s         |
| User circuit with oracles  | ~2-5s           | ~1-3s           |
| Bytecode decode (cached)   | N/A             | <1ms            |
| Witness binary decode      | N/A             | ~10-30ms        |

The native implementation is approximately 2x faster than WASM due to:

1. No WASM instantiation overhead
2. Direct JSI calls instead of JS↔WASM bridge
3. Binary witness path avoiding hex string conversions

---

## Standalone Package Potential

This fork could be extracted into a standalone `@aztec/simulator-rn` package **if PXE accepts a
simulator option**. Currently, the simulator is not injectable—PXE instantiates it internally—which
is why we need to fork the simulator package.

If upstream adds simulator injection (similar to how prover and store are injectable), all required
types are already importable from the published `@aztec/simulator` package:

```typescript
import type {
  ACIRCallback,
  ACIRExecutionResult,
  ACVMWitness,
  CircuitSimulator,
} from "@aztec/simulator/client"
```

This would make it possible to create a clean, standalone implementation that only depends on
`@aztec/simulator` for types, eliminating the need for this fork.
