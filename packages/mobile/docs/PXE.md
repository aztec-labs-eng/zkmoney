# PXE

Mobile fork of `@aztec/pxe` (Private Execution Environment).

---

## Overview

This fork has minimal changes from upstream. The primary modification is importing `ACVMRNSimulator`
instead of `WASMSimulator` in the client entrypoints to enable mobile compatibility.

---

## Changes from Upstream

| File                                   | Change                                              |
| -------------------------------------- | --------------------------------------------------- |
| `entrypoints/client/bundle/utils.ts`   | Imports `ACVMRNSimulator` instead of `WASMSimulator` |
| `entrypoints/client/lazy/utils.ts`     | Imports `ACVMRNSimulator` instead of `WASMSimulator` |

All other files remain identical to upstream.

---

## Usage

The PXE accepts injectable prover and store implementations via `PXECreationOptions`:

```typescript
import { createPXE } from "@aztec/pxe/client/bundle"
import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@aztec/simulator/client"
import { createStore } from "@obsidion/aztec-sqlite-store"

const simulator = new ACVMRNSimulator()
const prover = new BBRNPrivateKernelProver(simulator)
const store = await createStore("pxe_data", config, logger)

const pxe = await createPXE(aztecNode, pxeConfig, {
  prover,
  store,
})
```

This injection pattern allows the PXE fork to remain minimal—it only needs to import
`ACVMRNSimulator` for the default simulator. The prover and store are injected at runtime from
standalone packages.

---

## Related Documentation

- [PROVER.md](./PROVER.md) - React Native prover implementation
- [STORE.md](./STORE.md) - SQLite store implementation
- [SIMULATOR.md](./SIMULATOR.md) - ACVMRNSimulator details

