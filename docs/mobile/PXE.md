---
title: PXE
---
# PXE

`@aztec/pxe` (Private Execution Environment) is consumed straight from upstream npm — there is no
mobile fork. Upgrading PXE is a version-pin bump.

---

## Mobile injection

The PXE accepts injectable prover, store, and simulator implementations via `PXECreationOptions`:

```typescript
import { createPXE } from "@aztec/pxe/client/lazy"
import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { createStore } from "@obsidion/aztec-sqlite-store"

const simulator = new ACVMRNSimulator()
const prover = new BBRNPrivateKernelProver(simulator)
const store = await createStore("pxe_data", config, logger)

const pxe = await createPXE(aztecNode, pxeConfig, { prover, store, simulator })
```

The injection pattern keeps PXE compatible with upstream — only the components we inject need
mobile-specific implementations.

---

## Upgrade procedure

1. Bump the `@aztec/pxe` version pin everywhere (`pnpm bump` runs the script that does this).
2. Run `pnpm install` and rebuild the SDK and front-core.
3. Smoke test the mobile app — the proving-progress toast should still display the same stages in
   the same order. PXE reports no proving progress; the stages are emitted by our own code around
   `pxe.proveTx` and inside the injected prover (see [proving-progress.md](proving-progress.md)),
   so a regressed stage points at `@obsidion/aztec-react-native-prover` or `ObsidionWallet.sendTx`,
   not PXE.

A phase upstream adds inside `proveTx` that does not flow through the injected prover/simulator is
not observable from outside PXE. The only options then are: live with reduced granularity, ask
upstream to expose a hook, or introduce a narrow patch on a per-symbol basis.

---

## Related documentation

- [proving-progress.md](proving-progress.md) — where each proving stage is emitted
- [native-prover.md](native-prover.md) — React Native prover implementation
- [sqlite-store.md](sqlite-store.md) — SQLite store implementation
- [circuit-simulator.md](circuit-simulator.md) — ACVMRNSimulator details
