# PXE

Mobile fork of `@aztec/pxe` (Private Execution Environment).

Last synced: v4.1.0-rc.4

---

## Overview

The PXE implementation lives in `packages/pxe/` (shared between web and mobile). The mobile wrapper
at `packages/mobile/aztec/pxe/` is a thin re-export (`export * from "@aztec/pxe-impl"`).

This fork is based on upstream `@aztec/pxe` but includes a handful of Obsidion-specific changes:

- UX hooks for proving progress (`provingProgress` stages)
- Optional `proveTx` performance logging via `PXEConfig.proveTxPerfLogs`
- `syncContractNotes()` method for on-demand note discovery (used by `PxeDataSource`)
- A small config export tweak to avoid bundler-unfriendly metadata (`getPackageInfo`)

In practice, mobile apps typically inject:

- a native prover (`@obsidion/aztec-react-native-prover`)
- a native simulator (`@obsidion/aztec-react-native-simulator`)
- a SQLite store (`@obsidion/aztec-sqlite-store`)

---

## Changes from Upstream

Upstream reference: `aztec-packages/yarn-project/pxe/src/`

| File                                                | Obsidion change                                                                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `config/index.ts`                                   | `getPackageInfo` export commented out; `proveTxPerfLogs` config field added for opt-in prove timing logs               |
| `pxe.ts`                                            | `syncContractNotes()` public method added; emits `provingProgress` stage events; logs prove timings when enabled       |
| `private_kernel/private_kernel_execution_prover.ts` | Emits `provingProgress` transitions for `witness-generation` -> `proving` and completion                                |
| `proving-progress/index.ts`                         | **New file** (not in upstream). `ProvingProgressEmitter` singleton for proving UI feedback. Exported as `@aztec/pxe/proving-progress` subpath. |
| `entrypoints/client/lazy/utils.ts`                  | Duck-type check for injected prover (`'createChonkProof' in proverOrOptions`) before `instanceof BBPrivateKernelProver`. Without this, mobile's `BBRNPrivateKernelProver` falls through to WASM-based `BBLazyPrivateKernelProver`. |

### syncContractNotes

This is an Obsidion-custom method on the PXE class that runs block sync + contract note discovery
without executing a user function. It's used by `PxeDataSource` (in `@obsidion/sdk`) to ensure
recently created notes are discoverable before querying the NoteStore directly.

```typescript
public async syncContractNotes(
  contractAddress: AztecAddress,
  scopes: AztecAddress[],
): Promise<void>
```

---

## Upgrade Procedure

1. Rename `packages/pxe/src` to `packages/pxe/_src`
2. Copy upstream `yarn-project/pxe/src/` into `packages/pxe/src/`
3. Copy back `proving-progress/index.ts` from `_src/` (mobile-only, not in upstream)
4. Re-apply Obsidion patches to these files (reference `_src/` for exact changes):
   - `config/index.ts` — comment out `getPackageInfo`, add `proveTxPerfLogs` config field
   - `pxe.ts` — add `provingProgress` import, `proveTxPerfLogs` constructor field,
     `#logProveTxPerf()` method, perf timestamps + `provingProgress.emit*()` calls in `proveTx()`,
     and the `syncContractNotes()` method
   - `private_kernel/private_kernel_execution_prover.ts` — add `provingProgress` import and
     emit calls in the proving phase
   - `entrypoints/client/lazy/utils.ts` — add duck-type check for injected prover before
     `instanceof BBPrivateKernelProver` (checks `'createChonkProof' in proverOrOptions`).
     Without this, mobile's native prover is ignored and WASM prover is used instead.
5. Update `package.json` if upstream added new dependencies
6. Run `pnpm build` and fix compilation errors
7. Delete `_src/`

**Important**: When upstream renames methods (e.g. `#simulateUtility` -> `#executeUtility` in v4.1.0),
update `syncContractNotes` to call the new name.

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

const pxeConfig = {
  ...config,
  proveTxPerfLogs: true, // Opt in to [Perf][ProveTx] logs on mobile only
}

const pxe = await createPXE(aztecNode, pxeConfig, {
  prover,
  store,
  simulator,
})
```

This injection pattern keeps the PXE surface compatible with upstream, while allowing
mobile-specific implementations to be swapped in without changing upstream types.

`proveTxPerfLogs` defaults to `false`, so contract tests and other non-mobile consumers stay quiet
unless they explicitly enable it.

### proving-progress singleton

The `provingProgress` singleton lives in `packages/pxe/src/proving-progress/index.ts` and is
exported as the `@aztec/pxe/proving-progress` subpath. The mobile PXE fork's `package.json` must
include this export so Metro can resolve it.

**Important**: The UI components (`ProvingProgressToast`, `TransactionCompletionModal`) must import
from `@aztec/pxe/proving-progress`, NOT from `@aztec/foundation/proving-progress`. The foundation
fork has a separate copy that is NOT the same singleton — events won't cross if different modules
are used. During upgrades, verify the import path is consistent across PXE and UI.

---

## Related Documentation

- [PROVER.md](./PROVER.md) - React Native prover implementation
- [STORE.md](./STORE.md) - SQLite store implementation
- [SIMULATOR.md](./SIMULATOR.md) - ACVMRNSimulator details
