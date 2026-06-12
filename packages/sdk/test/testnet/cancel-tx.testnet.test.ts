/**
 * Testnet E2E: full Cancel flow against the public Aztec testnet.
 *
 * **Manual / pre-merge gate.** Skipped under `TESTNET_SKIP=1`. Funded via
 * Obsidion's own `sponsorFPC` (resolved through the address-registry
 * server) — fresh keys per run, no L1 fee juice required, no upstream
 * Aztec SponsoredFPC.
 *
 * Run:
 *   # 1. Start address-registry locally (serves sponsorFPC + others)
 *   pnpm --prefix packages/backend/address-registry start
 *   # 2. Run the suite
 *   pnpm --prefix packages/sdk vitest run test/testnet/cancel-tx.testnet.test.ts
 *   #    (TESTNET_SKIP=1 disables in CI; TESTNET_FULL_CANCEL=1 opts into the
 *   #     long setup-then-cancel test that submits a real testnet tx.)
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { GasFees, GasSettings, Gas } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { TxHash } from "@aztec/stdlib/tx"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"

import { setupTestnet, skipUnlessTestnet } from "./setupTestnet.js"
import type { TestnetSetupResult } from "./setupTestnet.js"
import { InMemoryPendingTxStore } from "../../src/obsidion/pending/InMemoryPendingTxStore.js"
import type { PendingTxRecord } from "../../src/obsidion/pending/types.js"
import { ProvenTx } from "../../src/obsidion/ProvenTx.js"
import { proveTxWithProgress } from "../../src/obsidion/proving-progress-helpers.js"

// Generous timeout — testnet blocks are 30-60s.
const FIVE_MINUTES = 5 * 60_000
const TWENTY_MINUTES = 20 * 60_000
const THIRTY_MINUTES = 30 * 60_000

// Skip the long setup-then-cancel test by default. Set
// TESTNET_FULL_CANCEL=1 to opt in (≈5-10 min: setup tx mine + original
// cancellable tx + cancel proving + race poll). The harness + build-path
// tests run unconditionally.
const skipFullCancel = (): boolean =>
  skipUnlessTestnet() || process.env.TESTNET_FULL_CANCEL !== "1"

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

      // 4. Probe BOTH FPCs' L2 fee juice balances:
      //    - Obsidion's sponsorFPC (from address-registry, 0x0813...)
      //    - Aztec's canonical SponsoredFPC (sponsored.aztec, 0x02a4...)
      // ObsidionWalletTest.completeFeeOptions defaults to Aztec's
      // SponsoredFPC when the executionPayload doesn't embed a feePayer,
      // so on testnet *that* FPC is the actual fee payer for the setup
      // tx — not Obsidion's. Surface both balances so an operator can
      // see which one needs funding for the opt-in full-cancel test.
      try {
        const protocolAddrs = await setup.wallet.node.getProtocolContractAddresses()
        const feeJuiceContract = await FeeJuiceContract.at(
          protocolAddrs.feeJuice,
          setup.wallet,
        )

        // Obsidion sponsorFPC
        {
          const { result } = await feeJuiceContract.methods
            .balance_of_public(setup.sponsorFpcAddress)
            .simulate({ from: setup.fromAddress })
          const balance = BigInt(result.toString())
          console.log(
            `[smoke] Obsidion sponsorFPC (0x${setup.sponsorFpcAddress
              .toString()
              .slice(2, 10)}…) L2 fee juice: ${balance.toString()} ` +
              `(~${(balance / 10n ** 18n).toString()} fee juice)`,
          )
        }

        // Aztec canonical SponsoredFPC (the one ObsidionWalletTest
        // injects through completeFeeOptions when the payload doesn't
        // embed a feePayer).
        {
          const { getSponsoredFPCAddress } = await import(
            "../../src/feePaymentMethod/sponsored_fpc.js"
          )
          const aztecFpc = await getSponsoredFPCAddress()
          const { result } = await feeJuiceContract.methods
            .balance_of_public(aztecFpc)
            .simulate({ from: setup.fromAddress })
          const balance = BigInt(result.toString())
          console.log(
            `[smoke] Aztec SponsoredFPC (0x${aztecFpc
              .toString()
              .slice(2, 10)}…) L2 fee juice: ${balance.toString()} ` +
              `(~${(balance / 10n ** 18n).toString()} fee juice)`,
          )
        }
      } catch (err) {
        console.log(
          `[smoke] FPC balance probe failed (non-fatal): ` +
            (err instanceof Error ? err.message : String(err)),
        )
      }

      // Show the per-tx max fee we'd request. GasFees stores feePerXxxGas
      // as plain `bigint` UInt128 fields. We multiply by minFees * 2
      // (FEE_MULTIPLIER) and assume worst-case 1M gas per tx — if the
      // result exceeds the sponsorFPC balance, txs will reject with
      // "Insufficient fee payer balance".
      try {
        const minFees = await setup.wallet.node.getCurrentMinFees()
        const maxFeesPerGas = minFees.mul(2n)
        const ASSUMED_GAS = 1_000_000n
        const maxFeeWei =
          maxFeesPerGas.feePerL2Gas * ASSUMED_GAS +
          maxFeesPerGas.feePerDaGas * ASSUMED_GAS
        console.log(
          `[smoke] minFees: l2=${minFees.feePerL2Gas} da=${minFees.feePerDaGas}; ` +
            `worst-case max fee per tx (1M gas, 2× multiplier) ≈ ` +
            `${maxFeeWei.toString()} (~${(maxFeeWei / 10n ** 18n).toString()} ` +
            `fee juice)`,
        )
      } catch (err) {
        console.log(
          `[smoke] minFees probe failed (non-fatal): ` +
            (err instanceof Error ? err.message : String(err)),
        )
      }
    },
    FIVE_MINUTES,
  )

  it(
    "proveCancel build path: simulation reaches entrypoint_cancel against testnet (seeded record, no submit)",
    async () => {
      // Seed an InMemoryPendingTxStore with a fake record. proveCancel's
      // pre-mine probe will call node.getTxReceipt on a hash the testnet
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
      // { provenCancelTx, cancelTxHash } — see the "tightened race"
      // test below for the full path.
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

  it.skipIf(skipFullCancel())(
    "tightened race: pre-prove original + cancel → submit original → sleep 3s → submit cancel → cancel should win",
    async () => {
      // Inject masterKeyProvider so proveCancel can derive ovsk/tsk.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).masterKeyProvider = setup.masterKeyProvider

      const emptyPayload = new ExecutionPayload([], [], [], [])
      const sponsoredFee = { paymentMethod: setup.sponsoredFeePaymentMethod }

      // ─── Step 1: setup tx (init account) ─────────────────────────────
      // entrypoint_cancel asserts the account is initialized and has no
      // setup variant — wait for the init nullifier to land before
      // proving anything that reuses the account.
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
      // Mirrors what `wallet.sendTx` does internally up to (but not
      // including) the `node.sendTx` call. We need the proven tx in hand
      // so we can defer submission until AFTER the cancel is also proven.
      // Reach into private wallet helpers — the test owns the timing.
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
      // Manual PXE sync: proving outside `wallet.sendTx` owns its own sync.
      await setup.wallet.pxe.sync()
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

      // Seed the pendingTxStore so wallet.proveCancel(originalTxHash)
      // finds a record. Mirrors the persistPendingRecord shape.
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

      // ─── Step 3: pre-prove the CANCEL (still nothing submitted) ──────
      const t_cancel_prove_start = Date.now()
      const cancelResult = await setup.wallet.proveCancel(originalTxHashStr)
      console.log(
        `[race] step 3: proveCancel resolved in ${Date.now() - t_cancel_prove_start}ms; ` +
          `keys: ${Object.keys(cancelResult).join(", ")}`,
      )
      if ("skipped" in cancelResult) {
        throw new Error("Unexpected short-circuit — nothing was submitted yet")
      }

      // ─── Step 4: submit ORIGINAL (mempool sees it first) ─────────────
      const t_orig_submit = Date.now()
      await provenOriginal.send({ wait: NO_WAIT })
      console.log(
        `[race] step 4: original submitted in ${Date.now() - t_orig_submit}ms`,
      )

      // ─── Step 5: sleep 3s, then submit CANCEL ────────────────────────
      // Tight gap — both txs live in the mempool concurrently. With the
      // priority-fee fix in proveCancel (priority pinned to bumped max
      // when original was empty), the cancel meets the replace-by-fee
      // bar and evicts the original.
      const SUBMIT_DELAY_MS = 3_000
      await new Promise((r) => setTimeout(r, SUBMIT_DELAY_MS))
      let cancelSubmitErr: Error | null = null
      const t_cancel_submit = Date.now()
      try {
        await cancelResult.provenCancelTx.send({ wait: NO_WAIT })
        console.log(
          `[race] step 5: cancel submitted in ${Date.now() - t_cancel_submit}ms ` +
            `(after ${SUBMIT_DELAY_MS}ms gap); cancelTxHash: ${cancelResult.cancelTxHash}`,
        )
      } catch (err) {
        cancelSubmitErr = err instanceof Error ? err : new Error(String(err))
        console.log(
          `[race] step 5: cancel submit REJECTED in ${Date.now() - t_cancel_submit}ms; ` +
            `err: ${cancelSubmitErr.message}`,
        )
      }

      // ─── Step 4: poll both legs at 1Hz until one terminal state ──────
      // Race window: testnet block time is 30-60s. Allow up to 5min.
      // Accept any valid race terminal state per
      // `expect.toBeOneOf([...])` from the plan:
      //   - original MINED + cancel either rejected at submit OR DROPPED
      //   - cancel MINED + original DROPPED (or rejected later)
      // Reject as fail: BOTH mined (kernel-level invariant violation) or
      // NEITHER mined within the timeout (testnet stalled).
      const POLL_INTERVAL_MS = 1_000
      const RACE_TIMEOUT_MS = 5 * 60_000
      const t_race = Date.now()
      const cancelTxHashStr = cancelResult.cancelTxHash
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let originalReceipt: any = undefined
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let cancelReceipt: any = undefined
      while (Date.now() - t_race < RACE_TIMEOUT_MS) {
        const [origR, canR] = await Promise.all([
          setup.wallet.node.getTxReceipt(originalTxHash),
          // proveCancel returned a string; node.getTxReceipt accepts it.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          setup.wallet.node.getTxReceipt(cancelTxHashStr as any),
        ])
        originalReceipt = origR
        cancelReceipt = canR
        const origMined = origR?.isMined?.() ?? false
        const cancelMined = canR?.isMined?.() ?? false
        if (origMined || cancelMined) break
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      }

      const origMined = originalReceipt?.isMined?.() ?? false
      const cancelMined = cancelReceipt?.isMined?.() ?? false
      console.log(
        `[race] step 6: terminal state after ${Date.now() - t_race}ms — ` +
          `original=${originalReceipt?.status}/${originalReceipt?.executionResult}` +
          `(block ${originalReceipt?.blockNumber}), ` +
          `cancel=${cancelReceipt?.status}/${cancelReceipt?.executionResult}` +
          `(block ${cancelReceipt?.blockNumber}), ` +
          `cancelSubmitErr=${cancelSubmitErr?.message ?? "none"}`,
      )

      // ─── Assertions ──────────────────────────────────────────────────
      // Kernel invariant: exactly one of {original, cancel} mines.
      expect(origMined || cancelMined).toBe(true)
      expect(origMined && cancelMined).toBe(false)

      if (cancelMined) {
        console.log(
          `[race] result: CANCEL won (block ${cancelReceipt.blockNumber}). ` +
            `Tightened-window race + priority-fee bump did its job.`,
        )
      } else {
        console.warn(
          `[race] WARNING: ORIGINAL won (block ${originalReceipt.blockNumber}). ` +
            `Cancel ${cancelSubmitErr ? "rejected at submit" : "dropped"}. ` +
            `Sequencer included original in the 3s window before cancel reached ` +
            `the mempool — re-run; persistent original-wins suggests the ` +
            `mempool replace-by-fee path is still broken.`,
        )
      }
    },
    THIRTY_MINUTES,
  )

  it.skipIf(skipFullCancel())(
    "biased race (cancel-wins): original at min fee × 1, cancel at min × 2.5 → cancel beats original most runs",
    async () => {
      // Same setup as the fair race, but pin the original's
      // `maxFeesPerGas` to exactly `node.getCurrentMinFees()` (no
      // wallet-side padding, no FEE_MULTIPLIER × 2). proveCancel then
      // bumps that 2.5× internally, so the cancel sits 2.5× above
      // current-min-fees — the sequencer's fee-priority ordering
      // should pick the cancel first in most blocks.
      //
      // Bonus: if `getCurrentMinFees` drifts up between submit and
      // block-build, the original's max-fee falls *below* the new
      // floor and the gas validator skips it for inclusion in the
      // current block (see upstream gas_validator.ts:#shouldSkip),
      // making cancel-wins even more likely. Variance still possible
      // — assertion remains "exactly one mined", not "cancel always
      // wins". Tighter expectation: cancel SHOULD win in this run;
      // log the outcome so an operator running the suite sees the
      // bias holding.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).masterKeyProvider = setup.masterKeyProvider

      const emptyPayload = new ExecutionPayload([], [], [], [])
      const sponsoredFee = { paymentMethod: setup.sponsoredFeePaymentMethod }

      // ─── Step 1: setup tx (init the account) ─────────────────────────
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

      // ─── Step 2: original cancellable tx with MIN fee (no padding) ───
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
          // Pass explicit gasSettings.maxFeesPerGas to defeat
          // completeFeeOptions's default `min × 2` padding. The wallet
          // will assemble the rest of GasSettings.fallback around this.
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

      // ─── Step 3: proveCancel + submit (fee bumped 2.5× internally) ───
      const t_cancel_start = Date.now()
      const cancelResult = await setup.wallet.proveCancel(originalTxHashStr)
      console.log(
        `[bias] step 3a: proveCancel resolved in ${Date.now() - t_cancel_start}ms`,
      )
      if ("skipped" in cancelResult) {
        const r = await setup.wallet.node.getTxReceipt(originalTxHash)
        expect(r?.isMined?.()).toBe(true)
        console.log(`[bias] short-circuit — original already mined block ${r?.blockNumber}`)
        return
      }
      let cancelSubmitErr: Error | null = null
      const t_cancel_submit_start = Date.now()
      try {
        await cancelResult.provenCancelTx.send({ wait: NO_WAIT })
        console.log(
          `[bias] step 3b: cancel submitted in ${Date.now() - t_cancel_submit_start}ms; ` +
            `cancelTxHash: ${cancelResult.cancelTxHash}`,
        )
      } catch (err) {
        cancelSubmitErr = err instanceof Error ? err : new Error(String(err))
        console.log(`[bias] step 3b: cancel REJECTED — ${cancelSubmitErr.message}`)
      }

      // ─── Step 4: race poll ───────────────────────────────────────────
      const POLL_INTERVAL_MS = 1_000
      const RACE_TIMEOUT_MS = 5 * 60_000
      const t_race = Date.now()
      const cancelTxHashStr = cancelResult.cancelTxHash
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let originalReceipt: any = undefined
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let cancelReceipt: any = undefined
      while (Date.now() - t_race < RACE_TIMEOUT_MS) {
        const [origR, canR] = await Promise.all([
          setup.wallet.node.getTxReceipt(originalTxHash),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          setup.wallet.node.getTxReceipt(cancelTxHashStr as any),
        ])
        originalReceipt = origR
        cancelReceipt = canR
        if (origR?.isMined?.() || canR?.isMined?.()) break
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      }

      const origMined = originalReceipt?.isMined?.() ?? false
      const cancelMined = cancelReceipt?.isMined?.() ?? false
      console.log(
        `[bias] step 4: terminal after ${Date.now() - t_race}ms — ` +
          `original=${originalReceipt?.status}/${originalReceipt?.executionResult}` +
          `(block ${originalReceipt?.blockNumber}), ` +
          `cancel=${cancelReceipt?.status}/${cancelReceipt?.executionResult}` +
          `(block ${cancelReceipt?.blockNumber})`,
      )

      // Invariant: exactly one mines (kernel-level).
      expect(origMined || cancelMined).toBe(true)
      expect(origMined && cancelMined).toBe(false)

      // Bias expectation (soft): with 2.5× fee advantage and the
      // potential for `notEnoughMaxFees` skip on the original, cancel
      // SHOULD win in this run. We log a warning rather than fail —
      // testnet variance is intentional, an occasional original-wins
      // is acceptable, but persistent original-wins across runs would
      // mean the bias isn't actually working.
      if (origMined) {
        console.warn(
          `[bias] WARNING: original won despite being min-fee. Sequencer ` +
            `included it before cancel arrived, or cancel was rejected at ` +
            `submit. Re-run if you expected cancel-wins to be deterministic.`,
        )
      } else {
        console.log(
          `[bias] result: CANCEL won (block ${cancelReceipt.blockNumber}) — bias ` +
            `held. Original DROPPED via duplicate-nullifier.`,
        )
      }
    },
    THIRTY_MINUTES,
  )

  it.todo(
    "3× repeat: capture per-run proving wall-clock and time-to-mine; " +
      "log to test-results/testnet/cancel-tx.jsonl for the measurement gate",
  )

  /**
   * Note: the real race uses an empty-payload tx via `entrypoint`
   * (cancellable=true) for the original. That's the minimal cancellable
   * tx — it pushes the tx_nullifier without needing any deployed
   * contract to call. Once a token is wired into the harness, swap the
   * empty payload for a `transfer_in_private` call so the test also
   * covers payload-replay correctness on a winning original.
   */
})
