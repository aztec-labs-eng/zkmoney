# PXE

Mobile fork of `@aztec/pxe` (Private Execution Environment).

Last synced: v4.3.0-nightly.20260421

---

## Overview

The PXE implementation lives in `packages/pxe/` (shared between web and mobile). The mobile wrapper
at `packages/mobile/aztec/pxe/` is a thin re-export (`export * from "@aztec/pxe-impl"`).

This fork is based on upstream `@aztec/pxe` but includes a handful of Obsidion-specific changes:

- UX hooks for proving progress (`provingProgress` stages)
- Optional `proveTx` performance logging via `PXEConfig.proveTxPerfLogs`
- A small config export tweak to avoid bundler-unfriendly metadata (`getPackageInfo`)

In practice, mobile apps typically inject:

- a native prover (`@obsidion/aztec-react-native-prover`)
- a native simulator (`@obsidion/aztec-react-native-simulator`)
- a SQLite store (`@obsidion/aztec-sqlite-store`)

---

## Changes from Upstream

Upstream reference: `aztec-packages/yarn-project/pxe/src/`

| File | Obsidion change |
| --- | --- |
| `config/index.ts` | `getPackageInfo` export commented out; `proveTxPerfLogs` config field added (`KernelProverConfig.proveTxPerfLogs?: boolean`) with a config mapping defaulting to `false`. |
| `pxe.ts` | Adds `proveTxPerfLogs: boolean` as the last ctor param (wired in `PXE.create` via `config.proveTxPerfLogs ?? false`); adds `#logProveTxPerf()` helper; wraps `proveTx()` with `provingProgress.emitStageStart/Complete` for `simulating`, `witness-generation`, and `mining` stages plus `#logProveTxPerf` timestamps using the upstream `Timer` class. |
| `private_kernel/private_kernel_execution_prover.ts` | Imports `provingProgress` and emits `emitStageComplete('witness-generation')` + `emitStageStart/Complete('proving')` around the `createChonkProof` call. |
| `proving-progress/index.ts` | **New file** (not in upstream). `ProvingProgressEmitter` singleton for proving UI feedback. Exported as `@aztec/pxe/proving-progress` subpath via `package.json` exports. |
| `package.json` | Extra subpath exports (`./config`, `./storage/note_store`, `./proving-progress`), pnpm-flavored build scripts, and version-pinned `@aztec/*` deps (upstream uses workspace/portal). Added `@aztec/bb.js` devDep for `private_kernel_execution_prover.test.ts`. |

### What *no longer* needs patching (as of v4.3.0-nightly)

- **`entrypoints/client/lazy/utils.ts`** (and `client/bundle/utils.ts`, `server/utils.ts`) — upstream now exports `isPrivateKernelProver(value)` from `entrypoints/pxe_creation_options.ts`, which does the same duck-typed check we used to patch in (`typeof value.createChonkProof === 'function'`). All three client entrypoints call it consistently, so our native `BBRNPrivateKernelProver` is detected correctly without any local modification.
- **`syncContractNotes()`** on `PXE` — removed during this bump. There are no callers anywhere in the monorepo (confirmed via `grep -r "syncContractNotes"` — only self-referenced in pxe.ts). If this is needed again later, reintroduce on the class rather than keeping a vestigial unused method.

---

## Upgrade Procedure

1. Rename `packages/pxe/src` to `packages/pxe/_src`.
2. Copy upstream `yarn-project/pxe/src/` into `packages/pxe/src/`.
3. Copy back `proving-progress/index.ts` from `_src/` (mobile-only, not in upstream).
4. Re-apply Obsidion patches to these files (reference `_src/` for exact changes):
   - `config/index.ts` — comment out `getPackageInfo`, add `proveTxPerfLogs` config field and its mapping.
   - `pxe.ts` — add `provingProgress` import; append `proveTxPerfLogs: boolean` as the last ctor param; wire `config.proveTxPerfLogs ?? false` in `create()` and pass it through to the `new PXE(...)` call; add `#logProveTxPerf()` helper; wrap `proveTx()` with perf timings + `provingProgress.emit*` stage transitions (`simulating`, `witness-generation`, `mining`). Do **not** re-introduce `syncContractNotes` — removed as of v4.3.0-nightly.20260421.
   - `private_kernel/private_kernel_execution_prover.ts` — add `provingProgress` import and emit calls around `createChonkProof` in the proving phase.
5. Verify the three entrypoint `utils.ts` files (`server/`, `client/lazy/`, `client/bundle/`) all call `isPrivateKernelProver(options.proverOrOptions)` — if upstream keeps this helper, no patch is needed. If a future version goes back to `instanceof BBPrivateKernelProver` only, you'll need to re-add a duck-type check so injected native provers are recognized.
6. Update `package.json` if upstream added new deps, and preserve our subpath exports + version pins. Always keep the `./proving-progress` export.
7. Run `pnpm build` from `packages/pxe/`, fix compilation errors.
8. Delete `_src/`.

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
