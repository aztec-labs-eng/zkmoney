/**
 * Testnet E2E: full Speed Up flow against the public Aztec testnet.
 *
 * **Manual / pre-merge gate.** Skipped under `TESTNET_SKIP=1`. Mirrors
 * `cancel-tx.testnet.test.ts` — fee path through Obsidion's sponsorFPC,
 * fresh keys per run, no L1 fee juice required.
 *
 * Run:
 *   OXIDE_MANIFEST_URL=<oxide staging.v4.json> OXIDE_PORTAL=<portal> \
 *     pnpm --prefix packages/sdk vitest run test/testnet/speedup-tx.testnet.test.ts
 *   #    (TESTNET_SKIP=1 disables in CI; TESTNET_FULL_SPEEDUP=1 opts into the
 *   #     long setup-then-speedup test that submits a real testnet tx.)
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { TxHash } from "@aztec/stdlib/tx"

import { setupTestnet, skipUnlessTestnet } from "./setupTestnet.js"
import type { TestnetSetupResult } from "./setupTestnet.js"
import { InMemoryPendingTxStore } from "../../src/obsidion/pending/InMemoryPendingTxStore.js"
import type { PendingTxRecord } from "../../src/obsidion/pending/types.js"
import { ProvenTx } from "../../src/obsidion/ProvenTx.js"
import { proveTxWithProgress } from "../../src/obsidion/proving-progress-helpers.js"

const FIVE_MINUTES = 5 * 60_000
const TWENTY_MINUTES = 20 * 60_000
const THIRTY_MINUTES = 30 * 60_000

// Default-skipped opt-in for the long setup → original → speedup race
// (~5-10 min: setup mine + original tx + speedup proving + race poll).
// Build-path test runs without env.
const skipFullSpeedup = (): boolean =>
  skipUnlessTestnet() || process.env.TESTNET_FULL_SPEEDUP !== "1"

/** Poll node.getTxReceipt at 5s intervals until isMined() is true. */
async function pollUntilMined(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  node: any,
  txHash: TxHash,
  label: string,
  timeoutMs: number = 10 * 60_000,
  intervalMs: number = 5_000,
): Promise<void> {
  const t_start = Date.now()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let lastReceipt: any = undefined
  while (Date.now() - t_start < timeoutMs) {
    lastReceipt = await node.getTxReceipt(txHash)
    if (lastReceipt?.isMined?.()) {
      console.log(
        `[race] ${label} mined in ${Date.now() - t_start}ms; ` +
          `block=${lastReceipt.blockNumber} status=${lastReceipt.status}`,
      )
      return
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(
    `${label} not mined within ${timeoutMs}ms; ` +
      `last receipt: status=${lastReceipt?.status} ` +
      `executionResult=${lastReceipt?.executionResult}`,
  )
}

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
      // with a fake record. proveSpeedUp's pre-mine probe calls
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
            gasLimits: Gas.from((await setup.wallet.node.getNodeInfo()).txsLimits.gas),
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
      //   1. proveSpeedUp's pre-mine probe correctly proceeds to prove (fake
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
            gasLimits: Gas.from((await setup.wallet.node.getNodeInfo()).txsLimits.gas),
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
    "tightened race: pre-prove original + speedup → submit original → sleep 3s → submit speedup → speedup should win",
    async () => {
      // Inject masterKeyProvider so proveSpeedUp can derive ovsk/tsk
      // (carrier requirement for cancel + speedup signing).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).masterKeyProvider = setup.masterKeyProvider

      const emptyPayload = new ExecutionPayload([], [], [], [])
      const sponsoredFee = { paymentMethod: setup.sponsoredFeePaymentMethod }

      // ─── Step 1: setup tx (init account) ─────────────────────────────
      const t_setup_start = Date.now()
      const setupSend = await setup.wallet.sendTx(emptyPayload, {
        from: setup.fromAddress,
        fee: sponsoredFee,
        wait: NO_WAIT,
      })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const setupTxHash: TxHash = (setupSend as any).txHash
      console.log(
        `[race] step 1: setup tx submitted in ${Date.now() - t_setup_start}ms; ` +
          `txHash: ${setupTxHash.toString()}`,
      )
      await pollUntilMined(setup.wallet.node, setupTxHash, "setup")

      // ─── Step 2: pre-build & pre-prove the ORIGINAL (no submit) ──────
      // Mirrors wallet.sendTx up to (but not including) node.sendTx so
      // we can defer submission until AFTER the speedup is also proven.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const wallet = setup.wallet as any
      const feeOptions = await wallet.completeFeeOptions({
        from: setup.fromAddress,
        feePayer: emptyPayload.feePayer,
        gasSettings: undefined,
      })
      const txNonce = Fr.random()
      const t_orig_prove_start = Date.now()
      const { txRequest } = await wallet.buildSendRequest(
        emptyPayload,
        setup.fromAddress,
        feeOptions,
        txNonce,
      )
      const provedOriginal = await proveTxWithProgress(
        setup.wallet.pxe,
        txRequest,
        wallet.scopesFrom(setup.fromAddress),
      )
      const originalTx = await provedOriginal.toTx()
      const originalTxHash: TxHash = originalTx.getTxHash()
      const originalTxHashStr = originalTxHash.toString()
      const provenOriginal = new ProvenTx(
        setup.wallet.node,
        originalTx,
        provedOriginal.getOffchainEffects(),
        provedOriginal.stats,
      )
      console.log(
        `[race] step 2: original proved (no-submit) in ${Date.now() - t_orig_prove_start}ms; ` +
          `txHash: ${originalTxHashStr}`,
      )

      // Seed pendingTxStore so wallet.proveSpeedUp(originalTxHash) finds
      // a record. Mirrors persistPendingRecord shape.
      const submittedAt = Date.now()
      const MAX_TX_LIFETIME_MS = 24 * 60 * 60 * 1000
      const ceilingMs = submittedAt + MAX_TX_LIFETIME_MS
      const kernelSeconds = provedOriginal.publicInputs.expirationTimestamp
      let expiresAtMs = ceilingMs
      if (kernelSeconds && kernelSeconds > 0n) {
        const kernelMs = Number(kernelSeconds) * 1000
        if (Number.isFinite(kernelMs) && kernelMs > 0) {
          expiresAtMs = Math.min(kernelMs, ceilingMs)
        }
      }
      const seededRecord: PendingTxRecord = {
        txHash: originalTxHashStr,
        txNonce,
        from: setup.fromAddress,
        executionPayload: emptyPayload,
        feeOptions,
        expiresAtMs,
        submittedAt,
        kind: "send",
      }
      await setup.wallet.pendingTxStore.create(seededRecord)

      // ─── Step 3: pre-prove the SPEEDUP (still nothing submitted) ─────
      const t_speedup_prove_start = Date.now()
      const speedupResult = await setup.wallet.proveSpeedUp(originalTxHashStr, 2)
      console.log(
        `[race] step 3: proveSpeedUp resolved in ${Date.now() - t_speedup_prove_start}ms; ` +
          `keys: ${Object.keys(speedupResult).join(", ")}`,
      )
      if ("skipped" in speedupResult) {
        throw new Error("Unexpected short-circuit — nothing was submitted yet")
      }

      // ─── Step 4: submit ORIGINAL ─────────────────────────────────────
      const t_orig_submit = Date.now()
      await provenOriginal.send({ wait: NO_WAIT })
      console.log(
        `[race] step 4: original submitted in ${Date.now() - t_orig_submit}ms`,
      )

      // ─── Step 5: sleep 3s, then submit SPEEDUP ───────────────────────
      // Tight gap — both txs live in the mempool concurrently. With the
      // priority-fee fix in proveSpeedUp (priority pinned to bumped max
      // when original was empty), the speedup meets the replace-by-fee
      // bar and evicts the original.
      const SUBMIT_DELAY_MS = 3_000
      await new Promise((r) => setTimeout(r, SUBMIT_DELAY_MS))
      let speedupSubmitErr: Error | null = null
      const t_speedup_submit = Date.now()
      try {
        await speedupResult.provenSpeedUpTx.send({ wait: NO_WAIT })
        console.log(
          `[race] step 5: speedup submitted in ${Date.now() - t_speedup_submit}ms ` +
            `(after ${SUBMIT_DELAY_MS}ms gap); speedUpTxHash: ${speedupResult.speedUpTxHash}`,
        )
      } catch (err) {
        speedupSubmitErr = err instanceof Error ? err : new Error(String(err))
        console.log(
          `[race] step 5: speedup submit REJECTED in ${Date.now() - t_speedup_submit}ms; ` +
            `err: ${speedupSubmitErr.message}`,
        )
      }

      // ─── Step 4: poll both legs at 1Hz ───────────────────────────────
      const POLL_INTERVAL_MS = 1_000
      const RACE_TIMEOUT_MS = 5 * 60_000
      const t_race = Date.now()
      const speedupTxHashStr = speedupResult.speedUpTxHash
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let originalReceipt: any = undefined
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let speedupReceipt: any = undefined
      while (Date.now() - t_race < RACE_TIMEOUT_MS) {
        const [origR, spR] = await Promise.all([
          setup.wallet.node.getTxReceipt(originalTxHash),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          setup.wallet.node.getTxReceipt(speedupTxHashStr as any),
        ])
        originalReceipt = origR
        speedupReceipt = spR
        if (origR?.isMined?.() || spR?.isMined?.()) break
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      }

      const origMined = originalReceipt?.isMined?.() ?? false
      const speedupMined = speedupReceipt?.isMined?.() ?? false
      console.log(
        `[race] step 6: terminal state after ${Date.now() - t_race}ms — ` +
          `original=${originalReceipt?.status}/${originalReceipt?.executionResult}` +
          `(block ${originalReceipt?.blockNumber}), ` +
          `speedup=${speedupReceipt?.status}/${speedupReceipt?.executionResult}` +
          `(block ${speedupReceipt?.blockNumber}), ` +
          `speedupSubmitErr=${speedupSubmitErr?.message ?? "none"}`,
      )

      // Kernel invariant: exactly one of {original, speedup} mines.
      expect(origMined || speedupMined).toBe(true)
      expect(origMined && speedupMined).toBe(false)

      if (speedupMined) {
        console.log(
          `[race] result: SPEEDUP won (block ${speedupReceipt.blockNumber}). ` +
            `Tightened-window race + priority-fee bump did its job.`,
        )
      } else {
        console.warn(
          `[race] WARNING: ORIGINAL won (block ${originalReceipt.blockNumber}). ` +
            `Speedup ${speedupSubmitErr ? "rejected at submit" : "dropped"}. ` +
            `Sequencer included original in the 3s window before speedup reached ` +
            `the mempool — re-run; persistent original-wins suggests the ` +
            `mempool replace-by-fee path is still broken.`,
        )
      }
    },
    THIRTY_MINUTES,
  )

  it.skipIf(skipFullSpeedup())(
    "biased race (speedup-wins): original at min fee × 1, speedup at min × 3 → speedup beats original most runs",
    async () => {
      // Same shape as the fair race, but pin original's maxFeesPerGas
      // to current minFees (no padding, no FEE_MULTIPLIER × 2). Speedup
      // applies multiplier=3 → sits 3× above current min fees → strong
      // mempool priority. If minFees drifts up between submit and
      // block-build, the original is also skipped by the gas validator
      // for that block (gas_validator.ts:#shouldSkip).
      const emptyPayload = new ExecutionPayload([], [], [], [])
      const sponsoredFee = { paymentMethod: setup.sponsoredFeePaymentMethod }

      // ─── Step 1: setup ───────────────────────────────────────────────
      const t_setup_start = Date.now()
      const setupSend = await setup.wallet.sendTx(emptyPayload, {
        from: setup.fromAddress,
        fee: sponsoredFee,
        wait: NO_WAIT,
      })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const setupTxHash: TxHash = (setupSend as any).txHash
      console.log(
        `[bias] step 1: setup tx submitted in ${Date.now() - t_setup_start}ms; ` +
          `txHash: ${setupTxHash.toString()}`,
      )
      await pollUntilMined(setup.wallet.node, setupTxHash, "setup")

      // ─── Step 2: original at MIN fee (no padding) ────────────────────
      const minFeesAtSubmit = await setup.wallet.node.getCurrentMinFees()
      console.log(
        `[bias] minFees at original submit: l2=${minFeesAtSubmit.feePerL2Gas} ` +
          `da=${minFeesAtSubmit.feePerDaGas}`,
      )
      const t_orig_start = Date.now()
      const originalSend = await setup.wallet.sendTx(emptyPayload, {
        from: setup.fromAddress,
        fee: {
          paymentMethod: setup.sponsoredFeePaymentMethod,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          gasSettings: { maxFeesPerGas: minFeesAtSubmit } as any,
        },
        wait: NO_WAIT,
      })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const originalTxHash: TxHash = (originalSend as any).txHash
      const originalTxHashStr = originalTxHash.toString()
      console.log(
        `[bias] step 2: original (min-fee) submitted in ${Date.now() - t_orig_start}ms; ` +
          `txHash: ${originalTxHashStr}`,
      )

      const persistedRecord = await setup.wallet.pendingTxStore.get(originalTxHashStr)
      expect(persistedRecord).toBeDefined()
      console.log(
        `[bias] persisted gas: maxFeesPerGas.l2=` +
          `${persistedRecord?.feeOptions.gasSettings.maxFeesPerGas.feePerL2Gas} ` +
          `(should match minFees ${minFeesAtSubmit.feePerL2Gas})`,
      )

      // ─── Step 3: proveSpeedUp(_, 3) → submit ─────────────────────────
      const t_speedup_start = Date.now()
      const speedupResult = await setup.wallet.proveSpeedUp(originalTxHashStr, 3)
      console.log(
        `[bias] step 3a: proveSpeedUp(3×) resolved in ${Date.now() - t_speedup_start}ms`,
      )
      if ("skipped" in speedupResult) {
        const r = await setup.wallet.node.getTxReceipt(originalTxHash)
        expect(r?.isMined?.()).toBe(true)
        console.log(`[bias] short-circuit — original already mined block ${r?.blockNumber}`)
        return
      }
      let speedupSubmitErr: Error | null = null
      const t_speedup_submit = Date.now()
      try {
        await speedupResult.provenSpeedUpTx.send({ wait: NO_WAIT })
        console.log(
          `[bias] step 3b: speedup submitted in ${Date.now() - t_speedup_submit}ms; ` +
            `speedUpTxHash: ${speedupResult.speedUpTxHash}`,
        )
      } catch (err) {
        speedupSubmitErr = err instanceof Error ? err : new Error(String(err))
        console.log(`[bias] step 3b: speedup REJECTED — ${speedupSubmitErr.message}`)
      }

      // ─── Step 4: poll both legs ──────────────────────────────────────
      const POLL_INTERVAL_MS = 1_000
      const RACE_TIMEOUT_MS = 5 * 60_000
      const t_race = Date.now()
      const speedupTxHashStr = speedupResult.speedUpTxHash
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let originalReceipt: any = undefined
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let speedupReceipt: any = undefined
      while (Date.now() - t_race < RACE_TIMEOUT_MS) {
        const [origR, spR] = await Promise.all([
          setup.wallet.node.getTxReceipt(originalTxHash),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          setup.wallet.node.getTxReceipt(speedupTxHashStr as any),
        ])
        originalReceipt = origR
        speedupReceipt = spR
        if (origR?.isMined?.() || spR?.isMined?.()) break
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      }

      const origMined = originalReceipt?.isMined?.() ?? false
      const speedupMined = speedupReceipt?.isMined?.() ?? false
      console.log(
        `[bias] step 4: terminal after ${Date.now() - t_race}ms — ` +
          `original=${originalReceipt?.status}/${originalReceipt?.executionResult}` +
          `(block ${originalReceipt?.blockNumber}), ` +
          `speedup=${speedupReceipt?.status}/${speedupReceipt?.executionResult}` +
          `(block ${speedupReceipt?.blockNumber})`,
      )

      expect(origMined || speedupMined).toBe(true)
      expect(origMined && speedupMined).toBe(false)

      if (origMined) {
        console.warn(
          `[bias] WARNING: original won despite being min-fee. Sequencer ` +
            `included it before speedup arrived, or speedup was rejected at submit.`,
        )
      } else {
        console.log(
          `[bias] result: SPEEDUP won (block ${speedupReceipt.blockNumber}) — bias ` +
            `held. Original DROPPED via duplicate-nullifier.`,
        )
      }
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
   * original `executionPayload` byte-for-byte (paylink-ciphertext
   * preservation also relies on this). Once a deployed token is wired
   * into the harness, hash the payload passed into `proveSpeedUp`
   * against the persisted record's `executionPayload` to assert byte
   * equality before submission.
   */
})
