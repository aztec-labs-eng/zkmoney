---
title: Simulator (React Native)
---
# Simulator (React Native)

Standalone React Native circuit simulator for Aztec Protocol, providing a native ACVM-backed
`CircuitSimulator` implementation.

Upstream references:

- `aztec-packages/yarn-project/simulator/src/private/acvm_wasm.ts` (WASM execution path)
- `aztec-packages/yarn-project/simulator/src/private/acvm_native.ts` (Node/native-binary execution path)

---

## Overview

This is **not a fork** of `@aztec/simulator`. The mobile stack uses a standalone package:

- `@obsidion/aztec-react-native-simulator`

It implements the upstream `CircuitSimulator` interface (types from `@aztec/simulator/client`) but
executes circuits via the React Native JSI ACVM module (`@aztec/noir-acvm_js`, aliased to `acvm_rn_js`
in the mobile workspace).

---

## Usage

```typescript
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"

const simulator = new ACVMRNSimulator()
```

The simulator can then be injected into the mobile prover (`@obsidion/aztec-react-native-prover`)
and used transitively through the PXE.

---

## What differs from upstream

Upstream provides (at least) two execution strategies:

- **WASM simulator** (`WASMSimulator`): decodes base64 bytecode and runs `executeCircuit()` via WASM
  (see `acvm_wasm.ts`).
- **Native (Node) simulator**: shells out to an ACVM binary and parses witness TOML (see `acvm_native.ts`).

Mobile replaces both with:

- **JSI-native ACVM**: calls `executeProtocolCircuit`, `beginExecuteUserCircuit`, `resumeExecuteUserCircuit`
  directly over JSI (no filesystem, no subprocess, no WASM init).
- **Protocol bytecode caching** by `artifact.name` to avoid repeated base64 decoding.
- **Binary witness fast-path**: retains `witnessBinary` alongside the decoded `Map<number, Fr>`, enabling
  downstream fast ABI decode and avoiding repeated hex→binary conversions.

---

## ACVMRNSimulator API

`ACVMRNSimulator` implements the upstream `CircuitSimulator` interface:

- `executeProtocolCircuit(input, artifact, callback?)`
- `executeUserCircuit(input, artifact, callback)`

For protocol circuits it returns an object compatible with upstream expectations and additionally
attaches `witnessBinary` for performance.

For user circuits it implements the pause/resume foreign-call loop using:

- `beginExecuteUserCircuit(...)`
- `resumeExecuteUserCircuit(token, responses)`

---

## Performance notes

Exact timings are device- and circuit-dependent, but the native ACVM path is generally faster than
WASM on mobile due to:

- no WASM initialization/bridge overhead
- zero-copy JSI transfers of bytecode and witnesses
- avoiding repeated base64 decode and avoiding hex-string hot paths where possible

---

## File Structure

```
aztec-react-native-simulator/
├── src/
│   ├── index.ts   # exports ACVMRNSimulator
│   └── acvm.ts    # ACVMRNSimulator implementation
└── package.json
```
