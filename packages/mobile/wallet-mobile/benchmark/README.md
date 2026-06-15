# Tx timing benchmark output

On-device per-tx time-performance results (docs/plans/2026-06-03-001), written
here by the local receiver when an env-gated **benchmark build** POSTs each tx.

## Layout

One md + JSON per tx, foldered by tx type; the first run of each flow per
session lands in a `cold-` subfolder (first-run CRS/sim warmup, excluded from
steady-state stats):

```
benchmark/
  cold-send/  send/
  cold-withdraw/  withdraw/
  cold-paylink-create/  paylink-create/
  cold-paylink-claim/   paylink-claim/
  cold-paylink-refund/  paylink-refund/
    tx-<timestamp>.md     # phase table: sync / simulation / enclave / userWitgen / kernelWitgen / proving / total
    tx-<timestamp>.json   # { provenance, sample } (scalar-only — no tx payload/address/txHash)
```

## Schema note (single-sim flow)

The phase schema reflects the single-simulation staged-execution flow (PR
#443): one wallet simulation feeds gas estimation, authwits, AND the TEE
attestation; the TEE sign happens inside the send's finalizer. Captures from
before that change (the old two-sim column set) are **not column-compatible**
with these files. When re-baselining against an old capture, expect:

- the TEE-side simulation phase is gone entirely (that simulation no longer
  exists);
- `sync` is now the explicit entry sync `sendTx` performs once per send (it
  used to be the prove-side sync, which is ~0 under the manual-sync PXE);
- `userWitgen` should drop beyond the removed-sim savings — witgen now reuses
  the simulation's anchor-block-keyed warm PXE cache.

## How to capture

1. Start the receiver on your Mac (writes into this folder):
   ```sh
   node packages/mobile/wallet-mobile/scripts/benchmark-receiver.mjs
   ```

2. In `packages/mobile/wallet-mobile/.env`:
   ```sh
   EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH=true
   EXPO_PUBLIC_OBSIDION_BENCHMARK_POST_URL=http://localhost:7331
   ```
   `localhost` is rewritten to your dev machine's LAN IP on a physical device
   via the shared `EXPO_PUBLIC_DEV_MACHINE_IP` (the same `toDeviceUrl` rewrite
   every other local server uses) — so there's no second IP to keep in sync.
   Just make sure `EXPO_PUBLIC_DEV_MACHINE_IP` points at this Mac's current LAN
   IP; the receiver prints it on startup so you can confirm.

3. Run a **Release** build (Release ≈ TestFlight; Debug proving is
   unrepresentative) on a device on the same LAN, and do transactions. Each tx
   POSTs here automatically. If the POST fails (Mac unreachable / receiver not
   running), the app falls back to writing the file in its own
   `Documents/benchmark/` container instead.

   The same flag also enables the simulator's per-circuit witgen-window
   decomposition in the device console (`[ACVMPerf] <fn> total/begin/
   resume(native)/oracleResolve/respPrep/deser/gap`) — the drill-down for
   investigating where a simulation phase's time actually goes.

These files are gitignored by default (run artifacts); `git add -f` a baseline
you want to keep (e.g. for an Aztec-v5 before/after).
