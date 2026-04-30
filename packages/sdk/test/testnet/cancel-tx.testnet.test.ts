/**
 * U18 testnet E2E: full Cancel flow against the public Aztec testnet.
 *
 * **Manual / pre-merge gate.** Skipped under `TESTNET_SKIP=1`. Funded
 * via SponsoredFPC — no L1 fee juice required, fresh keys per run.
 *
 * Run:
 *   pnpm --prefix packages/sdk vitest run test/testnet/cancel-tx.testnet.test.ts
 *   (or set TESTNET_SKIP=1 to disable in CI)
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { GasFees, GasSettings, Gas } from "@aztec/stdlib/gas"

import { setupTestnet, skipUnlessTestnet } from "./setupTestnet.js"
import type { TestnetSetupResult } from "./setupTestnet.js"
import { InMemoryPendingTxStore } from "../../src/obsidion/pending/InMemoryPendingTxStore.js"
import type { PendingTxRecord } from "../../src/obsidion/pending/types.js"

// Generous timeout — testnet blocks are 30-60s.
const FIVE_MINUTES = 5 * 60_000
const TWENTY_MINUTES = 20 * 60_000

describe.skipIf(skipUnlessTestnet())("Cancel — testnet smoke", () => {
  let setup: TestnetSetupResult

  beforeAll(async () => {
    setup = await setupTestnet()
  }, FIVE_MINUTES)

  afterAll(async () => {
    await setup?.teardown()
  })

  it(
    "harness: testnet RPC reachable, SponsoredFPC registered, alpha account derived",
    async () => {
      // 1. Node RPC reachable.
      const blockNumber = await setup.wallet.node.getBlockNumber()
      expect(typeof blockNumber).toBe("number")
      expect(blockNumber).toBeGreaterThan(0)
      console.log(`[smoke] testnet block number: ${blockNumber}`)

      // 2. Account address is derivable without on-chain state.
      expect(setup.fromAddress).toBeDefined()
      const addrStr = setup.fromAddress.toString()
      expect(addrStr).toMatch(/^0x[0-9a-fA-F]{64}$/)
      console.log(`[smoke] alpha account address: ${addrStr}`)

      // 3. Master-key provider derives ovsk + tsk in-process.
      const ovsk = await setup.masterKeyProvider.getOvsk()
      const tsk = await setup.masterKeyProvider.getTsk()
      expect(ovsk.hi).toBeInstanceOf(Fr)
      expect(ovsk.lo).toBeInstanceOf(Fr)
      expect(tsk.hi).toBeInstanceOf(Fr)
      expect(tsk.lo).toBeInstanceOf(Fr)
      console.log("[smoke] master-key derivation succeeded")
    },
    FIVE_MINUTES,
  )

  it(
    "proveCancel build path: simulation reaches entrypoint_cancel against testnet (seeded record, no submit)",
    async () => {
      // Seed an InMemoryPendingTxStore with a fake record. proveCancel's
      // R6 probe will call node.getTxReceipt on a hash the testnet
      // doesn't know about → returns undefined → proceeds to prove.
      // We DO NOT submit the resulting cancel tx; the goal is to
      // validate the build path (master-key derivation +
      // entrypoint_cancel ABI encoding + ProvenTx generation) under
      // real testnet conditions.
      const store = new InMemoryPendingTxStore()
      const fakeOriginalHash =
        "0x" + "ab".repeat(32) // 64-char hex, valid TxHash shape
      const record: PendingTxRecord = {
        txHash: fakeOriginalHash,
        txNonce: Fr.random(),
        from: setup.fromAddress,
        // ExecutionPayload: empty calls is valid for cancel (cancel uses
        // entrypoint_cancel which doesn't replay the original payload).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        executionPayload: { calls: [], authWitnesses: [], capsules: [], extraHashedArgs: [] } as any,
        // FeeOptions: SponsoredFPC method + a real GasSettings instance
        // (proveCancel calls .mul on maxFeesPerGas — needs the GasFees
        // class, not a plain object). Using the canonical 'empty' shape
        // because we're not actually mining; the build path only needs
        // valid types.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        feeOptions: {
          paymentMethod: setup.sponsoredFeePaymentMethod,
          gasSettings: new GasSettings(
            Gas.empty(),
            Gas.empty(),
            new GasFees(new Fr(1n), new Fr(1n)),
            GasFees.empty(),
          ),
        } as any,
        expiresAtMs: Date.now() + 60 * 60 * 1000,
        submittedAt: Date.now(),
        kind: "send",
      }
      await store.create(record)

      // Wire the wallet for cancel: inject the store + master-key
      // provider via the public surface.
      // The wallet was constructed earlier without these, so we rebuild
      // it with the cancel deps.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).pendingTxStore = store
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).masterKeyProvider = setup.masterKeyProvider

      const t0 = Date.now()
      let resolved: unknown
      let rejection: Error | null = null
      try {
        resolved = await setup.wallet.proveCancel(fakeOriginalHash)
      } catch (err) {
        rejection = err instanceof Error ? err : new Error(String(err))
      }
      const elapsedMs = Date.now() - t0
      console.log(
        `[smoke] proveCancel settled in ${elapsedMs}ms; ` +
          (rejection
            ? `rejection: ${rejection.message}`
            : `resolved keys: ${Object.keys(
                (resolved ?? {}) as Record<string, unknown>,
              ).join(", ")}`),
      )

      // The build path SHOULD reach entrypoint_cancel simulation. A fresh
      // account hasn't been initialized on-chain yet, so the simulator
      // fails on the init-nullifier read inside `assert_is_initialized_private`
      // — that's the expected failure mode for the smoke test.
      //
      // Validates:
      //   1. The cancel selector exists in the deployed test artifact
      //      (regression for ObsidionAccountAlphaTest regen).
      //   2. The fee envelope decodes correctly (regression for the
      //      GasFees.mul shape requirement on persisted records).
      //   3. PXE actually entered private execution for entrypoint_cancel
      //      (the failure must come from the nullifier-leaf lookup, not
      //      earlier wiring).
      //
      // Once an operator wires the full flow (deploy account via setup
      // tx, wait for mine, then proveCancel), the same path resolves to
      // { provenCancelTx, cancelTxHash } per the it.todo below.
      if (rejection) {
        expect(rejection.message).toMatch(
          /Cannot find the leaf for nullifier|nullifier.*not.*found/i,
        )
      } else {
        // If the smoke unexpectedly succeeds (e.g. testnet recycled an
        // address with a prior init-nullifier), the resolved shape must
        // be the canonical proveCancel return.
        expect(resolved).toHaveProperty("provenCancelTx")
        expect(resolved).toHaveProperty("cancelTxHash")
      }
    },
    TWENTY_MINUTES,
  )

  it.todo(
    "3× repeat: capture per-run proving wall-clock and time-to-mine; " +
      "log to test-results/testnet/cancel-tx.jsonl for the U17 measurement gate",
  )

  /**
   * Sketch (deferred — full race requires a deployed token to transfer):
   *
   *   const transferTx = await tokenContract.methods
   *     .transfer_in_private(setup.fromAddress, recipient, amount, nonce)
   *     .send({ wait: NO_WAIT, fee: { paymentMethod: setup.sponsoredFeePaymentMethod } })
   *
   *   const originalTxHash = transferTx.txHash.toString()
   *
   *   const cancelResult = await setup.wallet.proveCancel(originalTxHash)
   *   if ("skipped" in cancelResult) return
   *   const cancelSubmit = await cancelResult.provenCancelTx.send({ wait: NO_WAIT })
   *
   *   // Poll both legs at 1Hz, accept whichever terminal state actually
   *   // occurred. Use expect.toBeOneOf([...]) per the plan.
   */
})
