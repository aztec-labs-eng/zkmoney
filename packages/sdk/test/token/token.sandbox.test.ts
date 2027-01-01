import { beforeAll, describe, expect, it, vi } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { NO_WAIT, type NoWait } from "@aztec-labs/aztec.js/contracts"
import { getGasLimits } from "@aztec-labs/wallet-sdk/base-wallet"
import { Gas } from "@aztec-labs/stdlib/gas"
import { waitForTx, type AztecNode } from "@aztec-labs/aztec.js/node"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash, type TxReceipt } from "@aztec-labs/stdlib/tx"
import type { TxSimulationResultWithAppOffset } from "@aztec-labs/aztec.js/wallet"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { buildTokenOperationCall } from "../../src/services/tee/tokenOperationCall.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import {
  type OxideTokenContract,
  TokenService,
  buildTeeOperation,
  type FinalizedPayload,
  type PayloadFinalizer,
} from "../../src/index.js"
import { collectAccountingEffects, type Operation } from "../../src/oxide/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { TIMEOUT } from "../utils/index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import {
  fundedSandboxUser,
  setupSandboxExits,
  type SandboxExits,
} from "../utils/relay/sandboxExits.js"
import { HARNESS_WITHDRAWAL_FEE } from "../utils/tee/oxidePortalHarness.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { shouldProfile } from "../utils/bench/testFlags.js"
import { inspectTransaction } from "../utils/bench/txInspector.js"

const profile = shouldProfile()

describe("TokenService (OxideToken)", () => {
  let wallet: ObsidionWalletTest
  let node: AztecNode
  let networkTxGasLimits: Gas
  let tokenService: TokenService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  let userAccount: BaseAccount
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount

  let tokenContract: OxideTokenContract
  let teeSigner: RegisteredTeeSigner
  let tokenDecimals: number
  let fundPrivateBalance: Awaited<ReturnType<typeof setupOxideTokenSandbox>>["fundPrivateBalance"]
  let sandbox: OxideTokenSandbox

  const smallTransferAmount = "25"
  const mediumTransferAmount = "50"

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    ;({
      wallet,
      node,
      sponsoredFeePaymentMethod,
      tokenService,
      tokenContract,
      teeSigner,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
      tokenDecimals,
      fundPrivateBalance,
    } = sandbox)
    deployerAccount = sandbox.accounts[0]!
    recipientAccount = sandbox.accounts[1]!
    userAccount = sandbox.accounts[2]!
    networkTxGasLimits = Gas.from((await node.getNodeInfo()).txsLimits.gas)
  })

  it("should get token information", async () => {
    const tokenInfo = await tokenService.fetchTokenInformation()
    expect(tokenInfo.name).toBe("DAI")
    expect(tokenInfo.symbol).toBe("DAI")
    expect(tokenInfo.decimals).toBe(tokenDecimals)
    expect(tokenInfo.address).toBe(tokenContract.address.toString())
  })

  it("should get private balance", async () => {
    const privateBalance = await tokenService.getBalance(deployerAccount)
    const formattedPrivateBalance = await tokenService.formatAmount(privateBalance)
    expect(formattedPrivateBalance).toBe("1000")
  })

  describe("Token transfers (private-to-private)", () => {
    async function verifyTransfer(
      fromWallet: BaseAccount,
      to: BaseAccount,
      amount: string,
      showProfile = false,
    ) {
      const fromInitialBalance = await tokenService.getBalance(fromWallet)
      const toInitialBalance = await tokenService.getBalance(to)

      const formattedFromInitial = await tokenService.formatAmount(fromInitialBalance)
      const formattedToInitial = await tokenService.formatAmount(toInitialBalance)

      const result = await tokenService.sendToken(to.getAddress(), amount, {
        userAccount: fromWallet,
        profile: showProfile ? profile : undefined,
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
      })

      const { txHash } = await result.txPromise

      const { transactionFee } = await inspectTransaction(new TxHash(Fr.fromString(txHash)), node)
      console.log(`TX FEE (transfer ${amount}): ${transactionFee}`)

      const fromFinalBalance = await tokenService.getBalance(fromWallet)
      const toFinalBalance = await tokenService.getBalance(to)

      const formattedFromFinal = await tokenService.formatAmount(fromFinalBalance)
      const formattedToFinal = await tokenService.formatAmount(toFinalBalance)

      const expectedFromFinalFormatted = (
        parseFloat(formattedFromInitial) - parseFloat(amount)
      ).toFixed(tokenDecimals)
      const expectedToFinalFormatted = (
        parseFloat(formattedToInitial) + parseFloat(amount)
      ).toFixed(tokenDecimals)

      expect(parseFloat(formattedFromFinal)).toBeCloseTo(parseFloat(expectedFromFinalFormatted), 5)
      expect(parseFloat(formattedToFinal)).toBeCloseTo(parseFloat(expectedToFinalFormatted), 5)

      return result
    }

    it("should transfer exact amounts from private to private", async () => {
      await verifyTransfer(deployerAccount, recipientAccount, smallTransferAmount, true)
      await verifyTransfer(deployerAccount, recipientAccount, mediumTransferAmount)
    })

    it("should correctly handle round-trip transfers", async () => {
      const amount = mediumTransferAmount
      await verifyTransfer(deployerAccount, recipientAccount, amount)
      await verifyTransfer(recipientAccount, deployerAccount, amount)
    })

    it("cannot send 0 amount", async () => {
      await expect(
        tokenService.sendToken(recipientAccount.getAddress(), "0", {
          userAccount: deployerAccount,
          profile,
        }),
      ).rejects.toThrow("Send amount must be greater than zero")
    })

    it("should fail when trying to send more than available balance", async () => {
      const currentBalance = await tokenService.getBalance(deployerAccount)
      const formattedBalance = await tokenService.formatAmount(currentBalance)
      const excessiveAmount = (parseFloat(formattedBalance) + 1000).toString()

      const result = await tokenService.sendToken(recipientAccount.getAddress(), excessiveAmount, {
        userAccount: deployerAccount,
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
      })
      await expect(result.txPromise).rejects.toBeDefined()
    })
  })

  describe("Additional coverage tests", () => {
    it("a fresh service reads the deployed token's metadata from its immutables", async () => {
      const tempService = await TokenService.create(wallet, userAccount)
      expect(await tempService.fetchTokenInformation()).toEqual(
        await tokenService.fetchTokenInformation(),
      )
    })

    it("should handle invalid amount formats", async () => {
      await expect(tokenService.parseAmount("not-a-number")).rejects.toThrowError(
        /Invalid amount format/,
      )
      await expect(tokenService.formatAmount("not-a-number" as never)).rejects.toThrowError(
        /Invalid amount format/,
      )
    })

    it("should use raw amounts when specified", async () => {
      const initialBalance = await tokenService.getBalance(deployerAccount)
      const rawAmount = 10n

      const result = await tokenService.sendToken(
        recipientAccount.getAddress(),
        rawAmount.toString(),
        {
          userAccount: deployerAccount,
          useRawAmount: true,
          resolveSpendMetadata,
          resolveDepositSpendMetadata,
        },
      )
      await result.txPromise

      const finalBalance = await tokenService.getBalance(deployerAccount)
      expect(initialBalance - finalBalance).toBe(rawAmount)
    })

    it("should increase private balance via a second lazy-claim deposit", async () => {
      const rawAmount = 20n
      const initialPrivateBalance = await tokenService.getBalance(deployerAccount)

      await fundPrivateBalance({ amount: rawAmount, claimSender: deployerAccount })

      const finalPrivateBalance = await tokenService.getBalance(deployerAccount)
      expect(finalPrivateBalance - initialPrivateBalance).toBe(rawAmount)
    })
  })

  describe("Staged TEE dispatch — gas estimation accuracy", () => {
    // The staged path runs ONE wallet-side simulation per dispatch; the
    // finalizer declares the publish_da emissions and the wallet prices them
    // into the gas limits. These tests verify the staged estimate
    // `getGasLimits(preSim.gasUsed, txsLimits, 0) + priceDeclaredEffectDeltas(declaredDeltas)`
    // is BIT-IDENTICAL to what the pre-staging flow estimated (a second
    // simulation of the finalized payload), and that the tx
    // then lands under those limits. The wallet's own pre-submission guard
    // (`assertProvenGasWithinLimits`) additionally pins estimate ≥ proven on
    // every send in this suite — the last test proves that guard is live by
    // under-declaring on purpose.

    interface StagedCapture {
      sim: TxSimulationResultWithAppOffset
      finalized: FinalizedPayload
      legacySim: TxSimulationResultWithAppOffset
    }

    let exits: SandboxExits

    beforeAll(async () => {
      exits = await setupSandboxExits(sandbox)
    }, TIMEOUT)

    /** Builds the staged op exactly like TokenService does, exposing the sidecar. */
    async function prepareStagedOp(operations: Operation[], sender: BaseAccount) {
      const tokenC = await tokenService.getTokenContract()
      const buildOperationCall = (op: Operation, capsules: Capsule[]) =>
        buildTokenOperationCall(tokenC, op, capsules)
      return await buildTeeOperation(
        { wallet, node: wallet.node, paymentMethod: sponsoredFeePaymentMethod },
        sender.getAddress(),
        {
          tokenContract: tokenC,
          signer: teeSigner,
          operations,
          buildOperationCall,
          resolveSpendMetadata,
          resolveDepositSpendMetadata,
        },
      )
    }

    /**
     * Dispatches through the real staged path with a finalize spy that also
     * runs the LEGACY estimate — a second simulation of the finalized
     * payload — at the only moment it is still valid (before the tx is
     * proven and mined, while PXE note state matches what the staged
     * simulation saw).
     */
    async function dispatchStagedWithCapture(operations: Operation[], sender: BaseAccount) {
      const { batchCall, sendOpts } = await prepareStagedOp(operations, sender)

      let capture: StagedCapture | undefined
      const finalize: PayloadFinalizer = async (sim) => {
        const finalized = await sendOpts.finalize(sim)
        const legacySim = await wallet.simulateTx(finalized.payload, {
          from: sender.getAddress(),
          additionalScopes: sendOpts.additionalScopes,
          skipTxValidation: true,
          skipFeeEnforcement: true,
        })
        capture = { sim, finalized, legacySim }
        return finalized
      }

      const sendOptions = {
        from: sender.getAddress(),
        fee: sendOpts.fee,
        additionalScopes: sendOpts.additionalScopes,
        finalize,
        wait: NO_WAIT,
      }
      const result = await batchCall.send<TxReceipt, NoWait>(sendOptions)
      const receipt = await waitForTx(wallet.node, result.txHash)
      await wallet.advance()
      if (!capture) {
        throw new Error("finalize spy never ran — the staged path is not wired through sendTx")
      }
      return { capture, receipt }
    }

    /**
     * Burns `amount` of `user`'s balance on the exit rail, with a spy on the wallet's send that
     * captures the staged pass as {@link dispatchStagedWithCapture} does.
     */
    async function exitStagedWithCapture(user: ObsidionAccount, amount: bigint) {
      const sendTx = wallet.sendTx.bind(wallet)
      let capture: StagedCapture | undefined
      const spy = vi.spyOn(wallet, "sendTx").mockImplementation(((payload, opts) =>
        sendTx(payload, {
          ...opts,
          finalize: async (sim) => {
            if (!opts.finalize) throw new Error("the exit's send carries no finalizer")
            const finalized = await opts.finalize(sim)
            const legacySim = await wallet.simulateTx(finalized.payload, {
              from: opts.from,
              sendMessagesAs: opts.sendMessagesAs,
              additionalScopes: opts.additionalScopes,
              skipTxValidation: true,
              skipFeeEnforcement: true,
            })
            capture = { sim, finalized, legacySim }
            return finalized
          },
        })) as typeof wallet.sendTx)
      try {
        await tokenService.exitToL1PrivateSponsored(
          EthAddress.random(),
          amount.toString(),
          await exits.sponsor(user.getAddress()),
          { userAccount: user, useRawAmount: true, withdrawal: await exits.withdrawal() },
        )
      } finally {
        spy.mockRestore()
      }
      if (!capture) {
        throw new Error("finalize spy never ran — the staged path is not wired through sendTx")
      }
      return capture
    }

    function expectStagedEqualsLegacy(capture: StagedCapture) {
      const stagedSim = getGasLimits(capture.sim.gasUsed, networkTxGasLimits, 0)
      const declared = capture.finalized.gasDelta
      expect(declared).toBeDefined()
      const staged = stagedSim.gasLimits.add(declared!)
      const legacy = getGasLimits(capture.legacySim.gasUsed, networkTxGasLimits, 0)
      // The delta is load-bearing: publish_da is absent from the staged
      // pre-simulation, so a zero delta would under-estimate.
      expect(declared!.daGas).toBeGreaterThan(0)
      expect(declared!.l2Gas).toBeGreaterThan(0)
      // Gas conservation: single staged simulation + priced declaration
      // reproduces the legacy double-simulation estimate exactly.
      expect(staged.daGas).toBe(legacy.gasLimits.daGas)
      expect(staged.l2Gas).toBe(legacy.gasLimits.l2Gas)
      // Teardown is the same FPC leg in both shapes — conserved with no delta.
      expect(stagedSim.teardownGasLimits.daGas).toBe(legacy.teardownGasLimits.daGas)
      expect(stagedSim.teardownGasLimits.l2Gas).toBe(legacy.teardownGasLimits.l2Gas)
    }

    it("transfer: staged single-sim estimate equals the legacy double-sim estimate and the tx lands", async () => {
      const amount = 7n
      const fromBefore = await tokenService.getBalance(deployerAccount)
      const toBefore = await tokenService.getBalance(recipientAccount)

      const { capture } = await dispatchStagedWithCapture(
        [
          {
            kind: "transfer",
            from: deployerAccount.getAddress(),
            to: recipientAccount.getAddress(),
            amount,
          },
        ],
        deployerAccount,
      )

      expectStagedEqualsLegacy(capture)
      expect(await tokenService.getBalance(deployerAccount)).toBe(fromBefore - amount)
      expect(await tokenService.getBalance(recipientAccount)).toBe(toBefore + amount)
    })

    it(
      "withdraw: estimate stays exact with an exit message, its release request + withdrawal publishing log",
      async () => {
        const amount = HARNESS_WITHDRAWAL_FEE + 5n
        const user = await fundedSandboxUser(sandbox, 2n * amount)

        const capture = await exitStagedWithCapture(user, amount)

        expectStagedEqualsLegacy(capture)
        expect(await tokenService.getBalance(user)).toBe(amount)
      },
      TIMEOUT,
    )

    it("under-declared finalize deltas fail locally before submission", async () => {
      const amount = 3n
      const fromBefore = await tokenService.getBalance(deployerAccount)
      const { batchCall, sendOpts } = await prepareStagedOp(
        [
          {
            kind: "transfer",
            from: deployerAccount.getAddress(),
            to: recipientAccount.getAddress(),
            amount,
          },
        ],
        deployerAccount,
      )

      // Tamper: keep the real finalized payload but omit the gas delta, so
      // the gas limits stay at the pre-simulation's estimate while the
      // payload emits publish_da's logs on top.
      const tampered: PayloadFinalizer = async (sim) => {
        const finalized = await sendOpts.finalize(sim)
        return { payload: finalized.payload }
      }

      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: sendOpts.fee,
        additionalScopes: sendOpts.additionalScopes,
        finalize: tampered,
        wait: NO_WAIT,
      }
      // Two acceptable local failure modes, both pre-submission:
      //   - the private kernel tail asserts gasUsed <= gasLimits in-circuit,
      //     so proveTx throws "Circuit execution failed: The gas used
      //     exceeds the gas limits";
      //   - the wallet's own pre-submission guard throws the typed
      //     ProvenGasExceedsLimitsError (defense-in-depth backstop, fires if
      //     a proven tx ever materializes over-limit).
      await expect(batchCall.send(sendOptions)).rejects.toThrow(
        /gas used exceeds the gas limits|Proven tx gas exceeds the limits/i,
      )

      // Failure happened BEFORE node submission — nothing landed on-chain.
      expect(await tokenService.getBalance(deployerAccount)).toBe(fromBefore)
    })

    describe("lazy deposit consume on first spend", () => {
      // balance_of counts an UNSPENT deposit, so a balance delta alone
      // can't prove the deposit was consumed. The contract spends deposits only to
      // cover what existing notes don't (next_deposits stops once the spend
      // amount is met), so each test drains the spender to zero notes, funds exactly
      // one deposit, then asserts the first spend emits one DEPOSIT_EFFECT —
      // recomputed from the captured simulation with the same collectAccountingEffects call
      // the send path makes when building the TEE operation.
      async function drainPrivateBalance(account: BaseAccount) {
        const balance = await tokenService.getBalance(account)
        if (balance === 0n) return
        const result = await tokenService.sendToken(
          recipientAccount.getAddress(),
          balance.toString(),
          {
            userAccount: account,
            useRawAmount: true,
            resolveSpendMetadata,
            resolveDepositSpendMetadata,
          },
        )
        await result.txPromise
      }

      it("transfer consumes the deposit and emits one DEPOSIT_EFFECT", async () => {
        await drainPrivateBalance(deployerAccount)
        const depositAmount = 40n
        await fundPrivateBalance({ amount: depositAmount, claimSender: deployerAccount })
        const spend = 15n
        const toBefore = await tokenService.getBalance(recipientAccount)

        const { capture } = await dispatchStagedWithCapture(
          [
            {
              kind: "transfer",
              from: deployerAccount.getAddress(),
              to: recipientAccount.getAddress(),
              amount: spend,
            },
          ],
          deployerAccount,
        )

        const collected = collectAccountingEffects(
          tokenContract.address,
          capture.sim.offchainEffects,
        )
        expect(collected.deposits).toHaveLength(1)
        expect(collected.deposits[0]!.amount).toBe(depositAmount)
        expect(await tokenService.getBalance(recipientAccount)).toBe(toBefore + spend)
        expect(await tokenService.getBalance(deployerAccount)).toBe(depositAmount - spend)
      })

      it(
        "withdraw consumes the deposit and emits one DEPOSIT_EFFECT",
        async () => {
          // A user with no note: its one deposit is all its first spend can take.
          const depositAmount = HARNESS_WITHDRAWAL_FEE + 30n
          const user = await fundedSandboxUser(sandbox, depositAmount)
          const spend = HARNESS_WITHDRAWAL_FEE + 12n

          const capture = await exitStagedWithCapture(user, spend)

          const collected = collectAccountingEffects(
            tokenContract.address,
            capture.sim.offchainEffects,
          )
          expect(collected.deposits).toHaveLength(1)
          expect(collected.deposits[0]!.amount).toBe(depositAmount)
          expect(await tokenService.getBalance(user)).toBe(depositAmount - spend)
        },
        TIMEOUT,
      )
    })
  })
})
