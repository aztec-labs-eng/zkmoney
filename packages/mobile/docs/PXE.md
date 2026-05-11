# PXE

`@aztec/pxe` (Private Execution Environment) is consumed straight from upstream npm — there is no
mobile fork. Upgrading PXE is a version-pin bump.

Last verified: `v4.3.0-nightly.20260421`.

---

## How proving-progress works without a fork

The fork used to wrap `proveTx()` and the kernel prover with `provingProgress.emit*` calls plus
`[Perf][ProveTx]` timestamps. After the OBS-608 refactor those emits live in the components we
already inject around PXE, so PXE itself stays untouched.

| Stage        | Emitter                                                                                                                                                                                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `simulating` | `proveTxWithProgress` (called from `ObsidionWallet.sendTx`, `ServiceBase`, `PaylinkService`, `useAccount`) emits `start`. The matching `complete` fires from the prover when `generateInitOutput` is entered.                                                                                                                                                                   |
| `witgen`     | `BBRNPrivateKernelProver.generateInitOutput` emits `start`; `BBRNPrivateKernelProver.createChonkProof` emits `complete` at entry.                                                                                                                                                                                                                                               |
| `proving`    | `BBRNPrivateKernelProver.createChonkProof` emits `start` at entry and `complete` at return (one pair per kernel iteration).                                                                                                                                                                                                                                                     |
| `mining`     | `ObsidionWallet.sendTx`, `ProvenTx.send`, `ServiceBase` (each second-stage helper), and `useAccount` emit `start` immediately before `aztecNode.sendTx` and the matching `complete` after their own `waitForTx`. UI consumers no longer need to emit `mining` complete themselves. Error paths emit `provingProgress.emitReset()` so a failed send doesn't strand mining state. |

The `ProvingStage` const + type union is exposed from `@obsidion/proving-progress` so consumers
reference `ProvingStage.Simulating | Witgen | Proving | Mining` instead of bare strings.

`proveTxPerfLogs` is implemented as a wallet-level option (`PerfBucketAccumulator` in
`packages/sdk/src/obsidion/proving-progress-helpers.ts`) gated by an env flag
(`OBSIDION_PROVE_TX_PERF_LOGS` or `EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS`). The
`ObsidionWallet.sendTx` override subscribes when the flag is on and snapshots durations after the tx
is mined.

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
   the same order. If a stage regresses, the cause is almost certainly a change inside the injected
   component (`@obsidion/aztec-react-native-prover` or `ObsidionWallet.sendTx`), not PXE.

If upstream introduces an internal phase that does not flow through the injected
prover/simulator/wallet, that phase will not be observable from outside PXE. In that case the only
options are: live with reduced granularity, ask upstream to expose a hook, or reintroduce a narrow
patch on a per-symbol basis.

---

## proving-progress package layout

- `packages/proving-progress/` — root-workspace package `@obsidion/proving-progress` (event
  emitter + `ProvingStage` const). Mobile consumers (`wallet-mobile`, `aztec-react-native-prover`)
  depend on it via `link:` because the package has no environment-specific transitive deps; a
  wrapper would only complicate symlink resolution under nested workspace topology without buying
  anything.

UI components (`ProvingProgressToast`, `TransactionCompletionModal`, `ClaimPaylinkNative`,
`SendFundsLinkNative`, `useWithdrawFlow`, `index.tsx`) all import from `@obsidion/proving-progress`.

---

## Related documentation

- [PROVER.md](./PROVER.md) — React Native prover implementation
- [STORE.md](./STORE.md) — SQLite store implementation
- [SIMULATOR.md](./SIMULATOR.md) — ACVMRNSimulator details
