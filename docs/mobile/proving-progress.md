---
title: Proving progress
---

# Proving progress

`@obsidion/proving-progress` (`packages/proving-progress/`) is the event emitter the SDK and the UI
use to drive proving-stage UI. PXE reports no progress of its own: every stage below is emitted by
our code at the two boundaries we control — the wallet's `pxe.proveTx` call and the prover PXE
invokes. On web the upstream WASM prover emits nothing, so `witgen`/`proving` are absent there.

| Stage        | Emitter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `simulating` | `proveTxWithProgress` emits `start` immediately before `pxe.proveTx`. Its callers are `ObsidionWallet.sendTx` / `proveCancel` / `proveSpeedUp`, `ObsidionWalletTest`, and front-core's `useAccount` (account recovery). The matching `complete` fires from `BBRNPrivateKernelProver` on entry to the first kernel step (`generateInitOutput` / `simulateInit`).                                                                                                                                                                              |
| `witgen`     | `BBRNPrivateKernelProver.generateInitOutput` / `simulateInit` emit `start`; `createChonkProof` emits `complete` at entry.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `proving`    | `BBRNPrivateKernelProver.createChonkProof` emits `start` at entry and `complete` at return (once per tx).                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `mining`     | `start` is emitted immediately before `aztecNode.sendTx` by `ObsidionWallet.sendTx` (and its parked fast path), `ProvenTx.send`, and `useAccount`; each emits `complete` after its own `waitForTx`. Sends driven through `ServiceBase` call the wallet with `NO_WAIT`, so `complete` comes from `ServiceBase`'s wait phase — or, when the service leg runs `silent`, from the UI hook that owns the flow (`usePaymentFlow`, `useWithdrawFlow`). Error paths emit `provingProgress.emitReset()` so a failed send doesn't strand mining state. |

The `ProvingStage` const + type union is exposed from `@obsidion/proving-progress` so consumers
reference `ProvingStage.Simulating | Witgen | Proving | Mining` instead of bare strings. The emitter
also carries non-stage events (`emitTerminalState`, `emitSigningStart`/`emitSigningEnd`,
`emitCancelRequested`, `emitParkedProveStatus`); the table above covers only the stage events.

`proveTxPerfLogs` is implemented as a wallet-level option (`PerfBucketAccumulator` in
`packages/sdk/src/obsidion/proving-progress-helpers.ts`) gated by an env flag
(`OBSIDION_PROVE_TX_PERF_LOGS` or `EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS`). The
`ObsidionWallet.sendTx` override subscribes when the flag is on and snapshots durations after the tx
is mined.

---

## Package layout

- `packages/proving-progress/` — root-workspace package `@obsidion/proving-progress` (event
  emitter + `ProvingStage` const). Mobile consumers (`wallet-mobile`, `aztec-react-native-prover`)
  depend on it via `link:` because the package has no environment-specific transitive deps; a
  wrapper would only complicate symlink resolution under nested workspace topology without buying
  anything.

Consumers import from `@obsidion/proving-progress` directly. In `wallet-mobile` that is
`app/(tabs)/activity.tsx`, the paylink components (`ClaimPaylinkNative`, `SendFundsLinkNative`,
`PaylinkRefundController`, `RefundFlowProvider`), the flow hooks (`usePaymentFlow`,
`useWithdrawFlow`, `useInFlowCancel`, `useActivityRowRemediation`), and `MobileAlphaAuthService`
(signing events); in `front-core` it is `TxLifecycleService` and `useAccount`.

---

## Related documentation

- [PXE.md](PXE.md) — upstream PXE consumption and mobile injection
- [native-prover.md](native-prover.md) — React Native prover implementation
