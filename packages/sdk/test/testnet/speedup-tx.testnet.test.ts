/**
 * U18 testnet E2E: full Speed Up flow against the public Aztec testnet.
 *
 * **Manual / pre-merge gate.** Skipped under `TESTNET_SKIP=1`. Mirrors
 * `cancel-tx.testnet.test.ts` — fee path through Obsidion's sponsorFPC,
 * fresh keys per run, no L1 fee juice required.
 *
 * Run:
 *   pnpm --prefix packages/backend/address-registry start
 *   pnpm --prefix packages/sdk vitest run test/testnet/speedup-tx.testnet.test.ts
 *   #    (TESTNET_SKIP=1 disables in CI; TESTNET_FULL_SPEEDUP=1 opts into the
 *   #     long setup-then-speedup test that submits a real testnet tx.)
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { TxHash } from "@aztec/stdlib/tx"

import { setupTestnet, skipUnlessTestnet } from "./setupTestnet.js"
import type { TestnetSetupResult } from "./setupTestnet.js"
import { InMemoryPendingTxStore } from "../../src/obsidion/pending/InMemoryPendingTxStore.js"
import type { PendingTxRecord } from "../../src/obsidion/pending/types.js"

const FIVE_MINUTES = 5 * 60_000
const TWENTY_MINUTES = 20 * 60_000
const THIRTY_MINUTES = 30 * 60_000

// Default-skipped opt-in for the long setup-then-speedup test (~5-10 min:
// one setup-tx mine + one speedup proving). Build-path test runs without env.
const skipFullSpeedup = (): boolean =>
  skipUnlessTestnet() || process.env.TESTNET_FULL_SPEEDUP !== "1"

describe.skipIf(skipUnlessTestnet())("Speed Up — testnet smoke", () => {
  let setup: TestnetSetupResult

  beforeAll(async () => {
    setup = await setupTestnet()
  }, FIVE_MINUTES)

  afterAll(async () => {
    await setup?.teardown()
  })

  it(
    "proveSpeedUp build path: simulation reaches entrypoint against testnet (seeded record, no submit)",
    async () => {
      // Mirrors the cancel build-path test: seed an InMemoryPendingTxStore
      // with a fake record. proveSpeedUp's R6 probe calls
      // node.getTxReceipt on a hash the testnet doesn't know about →
      // returns undefined → proceeds to prove.
      // For a fresh account the simulator fails on the init-nullifier
      // read inside `assert_is_initialized_private` — that's the
      // expected failure mode for the smoke test.
      const store = new InMemoryPendingTxStore()
      const fakeOriginalHash = "0x" + "ef".repeat(32)
      const record: PendingTxRecord = {
        txHash: fakeOriginalHash,
        txNonce: Fr.random(),
        from: setup.fromAddress,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        executionPayload: { calls: [], authWitnesses: [], capsules: [], extraHashedArgs: [] } as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        feeOptions: {
          walletFeePaymentMethod: setup.sponsoredFeePaymentMethod,
          gasSettings: GasSettings.fallback({
            maxFeesPerGas: (await setup.wallet.node.getCurrentMinFees()).mul(2n),
          }),
          accountFeePaymentMethodOptions: 0 /* EXTERNAL */,
        } as any,
        expiresAtMs: Date.now() + 60 * 60 * 1000,
        submittedAt: Date.now(),
        kind: "send",
      }
      await store.create(record)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).pendingTxStore = store

      const t0 = Date.now()
      let resolved: unknown
      let rejection: Error | null = null
      try {
        resolved = await setup.wallet.proveSpeedUp(fakeOriginalHash, 2)
      } catch (err) {
        rejection = err instanceof Error ? err : new Error(String(err))
      }
      const elapsedMs = Date.now() - t0
      console.log(
        `[smoke] proveSpeedUp settled in ${elapsedMs}ms; ` +
          (rejection
            ? `rejection: ${rejection.message}`
            : `resolved keys: ${Object.keys(
                (resolved ?? {}) as Record<string, unknown>,
              ).join(", ")}`),
      )

      // Validates:
      //   1. proveSpeedUp's R6 probe correctly proceeds to prove (fake
      //      hash → undefined receipt → falls through).
      //   2. The fee envelope decodes correctly (regression for the
      //      `GasFees.mul(multiplier)` shape on persisted records).
      //   3. PXE actually entered private execution for the alpha
      //      `entrypoint` (the failure must come from the nullifier-leaf
      //      lookup, not earlier wiring).
      if (rejection) {
        expect(rejection.message).toMatch(
          /Cannot find the leaf for nullifier|nullifier.*not.*found/i,
        )
      } else {
        expect(resolved).toHaveProperty("provenSpeedUpTx")
        expect(resolved).toHaveProperty("speedUpTxHash")
      }
    },
    TWENTY_MINUTES,
  )

  it(
    "rejects unsupported multiplier with InvalidMultiplier",
    async () => {
      const store = new InMemoryPendingTxStore()
      const fakeHash = "0x" + "11".repeat(32)
      await store.create({
        txHash: fakeHash,
        txNonce: Fr.random(),
        from: setup.fromAddress,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        executionPayload: { calls: [], authWitnesses: [], capsules: [], extraHashedArgs: [] } as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        feeOptions: {
          walletFeePaymentMethod: setup.sponsoredFeePaymentMethod,
          gasSettings: GasSettings.fallback({
            maxFeesPerGas: (await setup.wallet.node.getCurrentMinFees()).mul(2n),
          }),
          accountFeePaymentMethodOptions: 0,
        } as any,
        expiresAtMs: Date.now() + 60 * 60 * 1000,
        submittedAt: Date.now(),
        kind: "send",
      })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).pendingTxStore = store

      // 2.5 isn't in the {1.5, 2, 3} allow-list — runtime-validated.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await expect(setup.wallet.proveSpeedUp(fakeHash, 2.5 as any)).rejects.toThrow(
        /InvalidMultiplier/,
      )
    },
    FIVE_MINUTES,
  )

  it.skipIf(skipFullSpeedup())(
    "full path: setup tx mines → account initialized → proveSpeedUp(_, 2) for a separate fake hash resolves to provenSpeedUpTx",
    async () => {
      // Step 1: send a setup tx (empty payload routes through
      // entrypoint_setup for the first tx of an alpha account).
      const emptyPayload = new ExecutionPayload([], [], [], [])
      const t_setup_start = Date.now()
      const sendResult = await setup.wallet.sendTx(emptyPayload, {
        from: setup.fromAddress,
        fee: { paymentMethod: setup.sponsoredFeePaymentMethod },
        wait: NO_WAIT,
      })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const setupTxHash: TxHash = (sendResult as any).txHash
      console.log(
        `[smoke] setup tx submitted in ${Date.now() - t_setup_start}ms; ` +
          `txHash: ${setupTxHash.toString()}`,
      )

      // Step 2: poll until mined via TxReceipt.isMined() (covers
      // PROPOSED → FINALIZED). Bare `status === 'success'` is wrong —
      // status is a TxStatus enum, executionResult is the success field.
      const POLL_INTERVAL_MS = 5_000
      const POLL_TIMEOUT_MS = 10 * 60_000
      const t_poll_start = Date.now()
      let mined = false
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let lastReceipt: any = undefined
      while (Date.now() - t_poll_start < POLL_TIMEOUT_MS) {
        const receipt = await setup.wallet.node.getTxReceipt(setupTxHash)
        lastReceipt = receipt
        if (receipt?.isMined?.()) {
          mined = true
          break
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      }
      console.log(
        `[smoke] setup tx final receipt: ` +
          `status=${lastReceipt?.status} executionResult=${lastReceipt?.executionResult} ` +
          `block=${lastReceipt?.blockNumber}`,
      )
      expect(mined).toBe(true)
      console.log(
        `[smoke] setup tx mined in ${Date.now() - t_poll_start}ms; ` +
          `block ${await setup.wallet.node.getBlockNumber()}`,
      )

      // Step 3: seed a SEPARATE fake record + run proveSpeedUp for it.
      // The fake hash isn't on chain → R6 probe undefined → full prove
      // path runs end-to-end. With the account initialized,
      // assert_is_initialized_private passes inside the alpha entrypoint.
      const store = new InMemoryPendingTxStore()
      const fakeOriginalHash = "0x" + "22".repeat(32)
      const minFeesNow = await setup.wallet.node.getCurrentMinFees()
      const realisticGas = GasSettings.fallback({ maxFeesPerGas: minFeesNow.mul(2n) })
      const record: PendingTxRecord = {
        txHash: fakeOriginalHash,
        txNonce: Fr.random(),
        from: setup.fromAddress,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        executionPayload: { calls: [], authWitnesses: [], capsules: [], extraHashedArgs: [] } as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        feeOptions: {
          walletFeePaymentMethod: setup.sponsoredFeePaymentMethod,
          gasSettings: realisticGas,
          accountFeePaymentMethodOptions: 0 /* EXTERNAL */,
        } as any,
        expiresAtMs: Date.now() + 60 * 60 * 1000,
        submittedAt: Date.now(),
        kind: "send",
      }
      await store.create(record)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).pendingTxStore = store

      const t_speedup_start = Date.now()
      const speedupResult = await setup.wallet.proveSpeedUp(fakeOriginalHash, 2)
      const speedupElapsedMs = Date.now() - t_speedup_start
      console.log(
        `[smoke] proveSpeedUp resolved in ${speedupElapsedMs}ms; keys: ` +
          Object.keys((speedupResult ?? {}) as Record<string, unknown>).join(", "),
      )

      // Validates the entire speed-up build path end-to-end:
      //   1. R6 probe runs (returns undefined for the fake hash).
      //   2. Fee bumped 2x via GasFees.mul.
      //   3. Original payload re-runs through alpha `entrypoint`
      //      (cancellable=true → tx_nullifier pushed for the original
      //      tx_nonce — this is the on-chain race lever).
      //   4. PXE simulation passes assert_is_initialized_private (since
      //      the setup tx mined the init-nullifier).
      //   5. Real BB circuit prover generates valid kernel proof for
      //      the speed-up tx.
      //   6. Returns ProvenTx ready for submission.
      expect(speedupResult).toHaveProperty("provenSpeedUpTx")
      expect(speedupResult).toHaveProperty("speedUpTxHash")
    },
    THIRTY_MINUTES,
  )

  it.todo(
    "speedup wins → recipient.getNotes(token) decrypts to the transferred amount " +
      "(deferred — full race requires a deployed token to transfer)",
  )

  it.todo(
    "sender's balance reflects exactly ONE transfer's worth, not two " +
      "(deferred — full race requires a deployed token to transfer)",
  )

  it.todo(
    "losing leg's tx receipt is DROPPED and never later flips to MINED",
  )

  it.todo(
    "3× repeat with multiplier 2× — log per-run race-window numbers " +
      "to test-results/testnet/speedup-tx.jsonl",
  )

  /**
   * Note on payload byte-equality: the speed-up tx must reuse the
   * original `executionPayload` byte-for-byte (R24 paylink-ciphertext
   * preservation also relies on this). Once a deployed token is wired
   * into the harness, hash the payload passed into `proveSpeedUp`
   * against the persisted record's `executionPayload` to assert byte
   * equality before submission.
   */
})
