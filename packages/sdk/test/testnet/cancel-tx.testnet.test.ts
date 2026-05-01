/**
 * U18 testnet E2E: full Cancel flow against the public Aztec testnet.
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

// Generous timeout — testnet blocks are 30-60s.
const FIVE_MINUTES = 5 * 60_000
const TWENTY_MINUTES = 20 * 60_000
const THIRTY_MINUTES = 30 * 60_000

// Skip the long setup-then-cancel test by default. Set
// TESTNET_FULL_CANCEL=1 to opt in (≈5-10 min: one setup tx mine + cancel
// proving). The harness + build-path tests run unconditionally.
const skipFullCancel = (): boolean =>
  skipUnlessTestnet() || process.env.TESTNET_FULL_CANCEL !== "1"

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

  it.skipIf(skipFullCancel())(
    "full path: setup tx mines → account initialized → proveCancel for a separate fake hash resolves to provenCancelTx",
    async () => {
      // PRE-REQ: the testnet `sponsorFPC` at the address resolved from
      // the registry must hold enough fee juice to pay for the setup tx
      // submission. If it doesn't, expect:
      //   `Invalid tx: Insufficient fee payer balance, Invalid proof`
      // Operator step: bridge fee juice to the sponsorFPC's L1 portal
      // and wait for the message to mine. See `bridgeTokensPublic` in
      // packages/l1-bridge for the canonical flow (mint=false on
      // testnet — the L1 fee-juice tokens must already exist).
      //
      // Step 1: send a setup tx. Wallet auto-routes the first tx of an
      // alpha account through `entrypoint_setup`, which calls
      // `mark_as_initialized_from_private_initializer` and writes the
      // init-nullifier on chain. Empty payload is fine — `entrypoint_setup`
      // doesn't require any inner calls.
      const emptyPayload = new ExecutionPayload([], [], [], [])
      const t_setup_start = Date.now()
      const sendResult = await setup.wallet.sendTx(emptyPayload, {
        from: setup.fromAddress,
        fee: { paymentMethod: setup.sponsoredFeePaymentMethod },
        wait: NO_WAIT,
      })
      // sendTx({ wait: NO_WAIT }) returns { txHash, ...offchainOutput }
      // (or the parked-prove sentinel — we never park in this flow).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const setupTxHash: TxHash = (sendResult as any).txHash
      console.log(
        `[smoke] setup tx submitted in ${Date.now() - t_setup_start}ms; ` +
          `txHash: ${setupTxHash.toString()}`,
      )

      // Step 2: poll node.getTxReceipt at 5s intervals until the setup
      // tx mines. Testnet block time is 30-60s; allow up to 10 minutes.
      // Use TxReceipt.isMined() — it accepts PROPOSED / CHECKPOINTED /
      // PROVEN / FINALIZED. The bare `status === 'success'` check is
      // wrong: status is a TxStatus enum (`pending|proposed|checkpointed|...`),
      // and `executionResult: 'success'` is the field that says the
      // tx didn't revert.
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

      // Step 3: now that the account is initialized, proveCancel for a
      // SEPARATE fake hash (not the setup tx — its R6 probe would short-
      // circuit). The fake hash has no on-chain receipt → R6 returns
      // undefined → cancel build path runs end-to-end.
      const store = new InMemoryPendingTxStore()
      const fakeOriginalHash = "0x" + "cd".repeat(32)
      // proveCancel reads `record.feeOptions.walletFeePaymentMethod`
      // (NOT `paymentMethod`) — that's the field name from the
      // wallet-sdk `FeeOptions` type the wallet's completeFeeOptions
      // returns. Use realistic gas settings (matching the live FPC fee
      // path) so the encoded fee_call args hash decodes correctly inside
      // entrypoint_cancel.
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
          // accountFeePaymentMethodOptions=0 (EXTERNAL): the alpha account
          // entrypoint_cancel will let the FPC's fee_entrypoint_private
          // mark itself as fee payer.
          accountFeePaymentMethodOptions: 0,
        } as any,
        expiresAtMs: Date.now() + 60 * 60 * 1000,
        submittedAt: Date.now(),
        kind: "send",
      }
      await store.create(record)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).pendingTxStore = store
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(setup.wallet as any).masterKeyProvider = setup.masterKeyProvider

      const t_cancel_start = Date.now()
      const cancelResult = await setup.wallet.proveCancel(fakeOriginalHash)
      const cancelElapsedMs = Date.now() - t_cancel_start
      console.log(
        `[smoke] proveCancel resolved in ${cancelElapsedMs}ms; keys: ` +
          Object.keys((cancelResult ?? {}) as Record<string, unknown>).join(", "),
      )

      // The fake hash isn't on chain → R6 short-circuit doesn't fire →
      // we get the canonical { provenCancelTx, cancelTxHash } shape.
      // This validates the entire cancel build path end-to-end:
      //   1. R6 probe runs (returns undefined for the fake hash).
      //   2. Master keys derive in-process from secretKey.
      //   3. entrypoint_cancel ABI encoding succeeds.
      //   4. PXE simulation passes assert_is_initialized_private (since
      //      the setup tx mined the init-nullifier).
      //   5. push_tx_nullifier_if_cancellable produces the correct
      //      tx_nonce nullifier.
      //   6. Full ProvenTx is returned with a cancelTxHash.
      expect(cancelResult).toHaveProperty("provenCancelTx")
      expect(cancelResult).toHaveProperty("cancelTxHash")
    },
    THIRTY_MINUTES,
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
