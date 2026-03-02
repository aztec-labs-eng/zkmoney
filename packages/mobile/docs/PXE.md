# PXE

Mobile fork of `@aztec/pxe` (Private Execution Environment).

---

## Overview

This fork is based on upstream `@aztec/pxe` but includes a handful of mobile-specific changes:

- UX hooks for proving progress (`provingProgress` stages)
- Performance logging helpers (`utils/perf_logger.ts`)
- A more permissive prover injection check (duck-typing) so non-upstream prover implementations can
  be passed in
- A small config export tweak to avoid bundler-unfriendly metadata (`getPackageInfo`)

In practice, mobile apps typically inject:

- a native prover (`@obsidion/aztec-react-native-prover`)
- a native simulator (`@obsidion/aztec-react-native-simulator`)
- a SQLite store (`@obsidion/aztec-sqlite-store`)

---

## Changes from Upstream

Upstream reference: `aztec-packages/yarn-project/pxe/src/`

| File                                                | Mobile change                                                                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config/index.ts`                                   | `getPackageInfo` export commented out (avoids bundler-unfriendly metadata import)                                                                |
| `entrypoints/client/bundle/utils.ts`                | Prover injection uses **duck-typing** (`'simulateInit' in prover`) instead of `instanceof BBPrivateKernelProver` so custom provers can be passed |
| `pxe.ts`                                            | Emits `provingProgress` stage events (`simulating`, `witness-generation`, `mining`) and logs `perfLog.proveTx(...)` timings                      |
| `private_kernel/private_kernel_execution_prover.ts` | Emits `provingProgress` transitions for `witness-generation` → `proving` and completion                                                          |
| `utils/perf_logger.ts`                              | Mobile-only helper used by `pxe.ts` for structured perf logs                                                                                     |

---

## Usage

The PXE accepts injectable prover and store implementations via `PXECreationOptions`:

```typescript
import { createPXE } from "@aztec/pxe/client/bundle"
import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { createStore } from "@obsidion/aztec-sqlite-store"

const simulator = new ACVMRNSimulator()
const prover = new BBRNPrivateKernelProver(simulator)
const store = await createStore("pxe_data", config, logger)

const pxe = await createPXE(aztecNode, pxeConfig, {
  prover,
  store,
  simulator,
})
```

This injection pattern keeps the PXE surface compatible with upstream, while allowing
mobile-specific implementations to be swapped in without changing upstream types.

---

## Related Documentation

- [PROVER.md](./PROVER.md) - React Native prover implementation
- [STORE.md](./STORE.md) - SQLite store implementation
- [SIMULATOR.md](./SIMULATOR.md) - ACVMRNSimulator details
