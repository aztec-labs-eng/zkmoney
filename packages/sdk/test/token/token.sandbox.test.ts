import { beforeAll, describe, expect, it } from "vitest"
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
  type ContractService,
  TokenService,
  buildTeeOperation,
  type FinalizedPayload,
  type PayloadFinalizer,
  type PlainWithdrawalContext,
} from "../../src/index.js"
import { collectAccountingEffects, type Operation } from "../../src/oxide/index.js"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import {
  planWithdrawal,
  type WithdrawalOptions,
} from "../../src/services/withdrawal/plainWithdrawal.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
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
  let contractService: ContractService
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
  let plainWithdrawal: PlainWithdrawalContext
  let withdrawal: WithdrawalOptions

  const smallTransferAmount = "25"
  const mediumTransferAmount = "50"

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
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
      withdrawal,
    } = sandbox)
    deployerAccount = sandbox.accounts[0]!
    recipientAccount = sandbox.accounts[1]!
    userAccount = sandbox.accounts[2]!
    plainWithdrawal = {
      executor: EthAddress.fromString(sandbox.oxideStack.l1Deployment.plainWithdrawalExecutor),
      fee: HARNESS_WITHDRAWAL_FEE,
    }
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
    interface StagedCapture {
      sim: TxSimulationResultWithAppOffset
      finalized: FinalizedPayload
      legacySim: TxSimulationResultWithAppOffset
    }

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
          plainWithdrawal,
        },
      )
    }

    async function withdrawOp(from: BaseAccount, amount: bigint): Promise<Operation> {
      const recipient = EthAddress.random()
      const { operation } = await planWithdrawal(
        wallet,
        contractService,
        tokenContract.address,
        { from: from.getAddress(), recipient, amount },
        { ...withdrawal, stablecoin: undefined },
      )
      return {
        ...operation,
        userPayload: encodePlainWithdrawalPayload({ recipient, relayerTip: 0n }),
      }
    }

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

    function expectStagedEqualsLegacy(capture: StagedCapture) {
      const stagedSim = getGasLimits(capture.sim.gasUsed, networkTxGasLimits, 0)
      const declared = capture.finalized.gasDelta
      expect(declared).toBeDefined()
      const staged = stagedSim.gasLimits.add(declared!)
      const legacy = getGasLimits(capture.legacySim.gasUsed, networkTxGasLimits, 0)
      expect(declared!.daGas).toBeGreaterThan(0)
      expect(declared!.l2Gas).toBeGreaterThan(0)
      expect(staged.daGas).toBe(legacy.gasLimits.daGas)
      expect(staged.l2Gas).toBe(legacy.gasLimits.l2Gas)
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
      const amount = HARNESS_WITHDRAWAL_FEE + 5n
      const fromBefore = await tokenService.getBalance(deployerAccount)

      const { capture } = await dispatchStagedWithCapture(
        [await withdrawOp(deployerAccount, amount)],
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
      await expect(batchCall.send(sendOptions)).rejects.toThrow(
        /gas used exceeds the gas limits|Proven tx gas exceeds the limits/i,
      )

      expect(await tokenService.getBalance(deployerAccount)).toBe(fromBefore)
    })

    describe("lazy deposit consume on first spend", () => {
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

      it("withdraw consumes the deposit and emits one DEPOSIT_EFFECT", async () => {
        await drainPrivateBalance(deployerAccount)
        const depositAmount = HARNESS_WITHDRAWAL_FEE + 30n
        await fundPrivateBalance({ amount: depositAmount, claimSender: deployerAccount })
        const spend = HARNESS_WITHDRAWAL_FEE + 12n

        const { capture } = await dispatchStagedWithCapture(
          [await withdrawOp(deployerAccount, spend)],
          deployerAccount,
        )

        const collected = collectAccountingEffects(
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
