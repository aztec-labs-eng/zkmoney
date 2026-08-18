import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { NO_WAIT, type ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { getGasLimits } from "@aztec/wallet-sdk/base-wallet"
import { Gas } from "@aztec/stdlib/gas"
import { waitForTx, type AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import type { TxSimulationResultWithAppOffset } from "@aztec/aztec.js/wallet"
import type { Capsule } from "@aztec/stdlib/tx"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"
import type { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import {
  AssertedTokenContract,
  ContractService,
  TokenService,
  buildTeeOperation,
  type FinalizedPayload,
  type PayloadFinalizer,
} from "../../src/index.js"
import { collectTokenEffects, type Operation } from "../../src/oxide/index.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { shouldProfile } from "../utils/testFlags.js"
import { inspectTransaction } from "../utils/txInspector.js"
import { emptyTransferMeta, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"

const profile = shouldProfile()

describe("TokenService (AssertedToken)", () => {
  let wallet: ObsidionWalletTest
  let node: AztecNode
  let networkTxGasLimits: Gas
  let tokenService: TokenService
  let contractService: ContractService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  let userAccount: BaseAccount
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount

  let tokenContract: AssertedTokenContract
  let teeSigner: LocalTeeSigner
  let tokenDecimals: number
  let fundPrivateBalance: Awaited<
    ReturnType<typeof setupAssertedTokenSandbox>
  >["fundPrivateBalance"]

  const smallTransferAmount = "25"
  const mediumTransferAmount = "50"

  beforeAll(async () => {
    const sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "1000" })
    ;({
      wallet,
      node,
      contractService,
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

  it("should have deployed the token", () => {
    expect(tokenContract.address).toBeDefined()
  })

  it("should get token information", async () => {
    const simResult = await tokenContract.methods.name().simulate({
      from: deployerAccount.getAddress(),
    })
    const tokenName = readFieldCompressedString(simResult.result)
    const simResultSymbol = await tokenContract.methods.symbol().simulate({
      from: deployerAccount.getAddress(),
    })
    const tokenSymbol = readFieldCompressedString(simResultSymbol.result)

    const tokenInfo = await tokenService.fetchTokenInformation()
    // Name and symbol come from the wallet's own identity constant, NOT from the
    // contract's views — the on-chain values read above are deliberately ignored,
    // so the deployed token can be named anything without moving the UI.
    expect(tokenInfo.name).toBe(WALLET_TOKEN_SYMBOL)
    expect(tokenInfo.symbol).toBe(WALLET_TOKEN_SYMBOL)
    expect(tokenName).not.toBe(WALLET_TOKEN_SYMBOL)
    expect(tokenSymbol).not.toBe(WALLET_TOKEN_SYMBOL)
    // Address and decimals are real reads and must track the deployment.
    expect(tokenInfo.decimals).toBe(tokenDecimals)
    expect(tokenInfo.address).toBe(tokenContract.address.toString())
  })

  it("should get private balance", async () => {
    const privateBalance = await tokenService.getBalance(deployerAccount)
    const formattedPrivateBalance = await tokenService.formatAmount(privateBalance)
    expect(privateBalance).toBeDefined()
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
    it("reports the wallet's display identity, not the deployed token's name", async () => {
      const tempService = await TokenService.create(wallet, userAccount)
      const tokenInfo = await tempService.fetchTokenInformation()
      expect(tokenInfo).toBeDefined()
      // The sandbox harness deploys this token under a different on-chain
      // `name()`, and TokenService deliberately does not read that view — the
      // wallet's identity comes from its own constant. Leaving the fixture name
      // alone is what makes this assertion prove the independence.
      expect(tokenInfo.name).toBe(WALLET_TOKEN_SYMBOL)
      expect(tokenInfo.symbol).toBe(WALLET_TOKEN_SYMBOL)
      // contractService is wired through TokenService.create — sanity check it's the shared instance.
      expect(contractService).toBeDefined()
      expect(sponsoredFeePaymentMethod).toBeDefined()
    })

    it("should handle invalid amount formats", async () => {
      await expect(tokenService.parseAmount("not-a-number")).rejects.toThrowError(
        /Invalid amount format/,
      )
      await expect(tokenService.formatAmount("not-a-number" as any)).rejects.toThrowError(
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

    /** Builds the staged op exactly like TokenService does, exposing the sidecar. */
    async function prepareStagedOp(operations: Operation[], sender: BaseAccount) {
      const tokenC = await tokenService.getTokenContract()
      const buildOperationCall = (
        op: Operation,
        capsules: Capsule[],
      ): ContractFunctionInteraction => {
        switch (op.kind) {
          case "transfer":
            return tokenC.methods.transfer!(op.from, op.to, op.amount, emptyTransferMeta(), 0).with(
              {
                capsules,
              },
            )
          case "withdraw":
            return tokenC.methods.withdraw!(
              op.from,
              op.l1Recipient,
              op.amount,
              op.processorTip,
              op.proverTip,
              0,
            ).with({ capsules })
          default:
            throw new Error(`unsupported op kind in staged gas test: ${op.kind}`)
        }
      }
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
      const result = await batchCall.send(sendOptions)
      const receipt = await waitForTx(wallet.node, result.txHash)
      if (!capture) {
        throw new Error("finalize spy never ran — the staged path is not wired through sendTx")
      }
      return { capture, receipt }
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

    it("withdraw: estimate stays exact with an exit message + withdrawal publishing log", async () => {
      const amount = 5n
      const fromBefore = await tokenService.getBalance(deployerAccount)

      const { capture } = await dispatchStagedWithCapture(
        [
          {
            kind: "withdraw",
            from: deployerAccount.getAddress(),
            l1Recipient: EthAddress.random(),
            amount,
            processorTip: 0n,
            proverTip: 0n,
          },
        ],
        deployerAccount,
      )

      expectStagedEqualsLegacy(capture)
      expect(await tokenService.getBalance(deployerAccount)).toBe(fromBefore - amount)
    })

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
      //     exceeds the gas limits" (what 4.3.0 does today);
      //   - the wallet's own pre-submission guard throws the typed
      //     ProvenGasExceedsLimitsError (defense-in-depth backstop, fires if
      //     a proven tx ever materializes over-limit).
      await expect(batchCall.send(sendOptions)).rejects.toThrow(
        /gas used exceeds the gas limits|ProvenGasExceedsLimitsError/i,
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
      // recomputed from the captured simulation with the same collectTokenEffects call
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

        const collected = await collectTokenEffects(
          tokenContract.address,
          capture.sim.offchainEffects,
        )
        expect(collected.deposits).toHaveLength(1)
        expect(collected.deposits[0]!.amount).toBe(depositAmount)
        expect(await tokenService.getBalance(recipientAccount)).toBe(toBefore + spend)
        expect(await tokenService.getBalance(deployerAccount)).toBe(depositAmount - spend)
      })

      it("withdraw consumes the deposit and emits one DEPOSIT_EFFECT", async () => {
        await drainPrivateBalance(deployerAccount)
        const depositAmount = 30n
        await fundPrivateBalance({ amount: depositAmount, claimSender: deployerAccount })
        const spend = 12n

        const { capture } = await dispatchStagedWithCapture(
          [
            {
              kind: "withdraw",
              from: deployerAccount.getAddress(),
              l1Recipient: EthAddress.random(),
              amount: spend,
              processorTip: 0n,
              proverTip: 0n,
            },
          ],
          deployerAccount,
        )

        const collected = await collectTokenEffects(
          tokenContract.address,
          capture.sim.offchainEffects,
        )
        expect(collected.deposits).toHaveLength(1)
        expect(collected.deposits[0]!.amount).toBe(depositAmount)
        expect(await tokenService.getBalance(deployerAccount)).toBe(depositAmount - spend)
      })
    })
  })
})
