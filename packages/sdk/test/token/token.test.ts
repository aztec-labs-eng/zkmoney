import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { AssertedTokenContract, ContractService, TokenService } from "../../src/index.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { shouldProfile } from "../utils/testFlags.js"

const profile = shouldProfile()

describe("TokenService (AssertedToken)", () => {
  let wallet: ObsidionWalletTest
  let tokenService: TokenService
  let contractService: ContractService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let resolveSpendMetadata: SpendMetadataResolver

  let userAccount: BaseAccount
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount

  let tokenContract: AssertedTokenContract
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
      contractService,
      sponsoredFeePaymentMethod,
      tokenService,
      tokenContract,
      resolveSpendMetadata,
      tokenDecimals,
      fundPrivateBalance,
    } = sandbox)
    deployerAccount = sandbox.accounts[0]!
    recipientAccount = sandbox.accounts[1]!
    userAccount = sandbox.accounts[2]!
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
    expect(tokenInfo.name).toBe(tokenName)
    expect(tokenInfo.symbol).toBe(tokenSymbol)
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
      })

      await result.txPromise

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
      })
      await expect(result.txPromise).rejects.toBeDefined()
    })
  })

  describe("Additional coverage tests", () => {
    it("should handle error when getting balance for undeployed token", async () => {
      const tempService = await TokenService.create(wallet, userAccount, "WETH")
      await expect(tempService.getBalance(deployerAccount)).rejects.toBeDefined()
    })

    it("should set contract service", async () => {
      const tempService = await TokenService.create(wallet, userAccount, "DAI")
      const tokenInfo = await tempService.fetchTokenInformation()
      expect(tokenInfo).toBeDefined()
      expect(tokenInfo.name).toBe("Dai Stablecoin")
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
        { userAccount: deployerAccount, useRawAmount: true, resolveSpendMetadata },
      )
      await result.txPromise

      const finalBalance = await tokenService.getBalance(deployerAccount)
      expect(initialBalance - finalBalance).toBe(rawAmount)
    })

    it("should increase private balance via a second L1 deposit + L2 claim", async () => {
      const rawAmount = 20n
      const initialPrivateBalance = await tokenService.getBalance(deployerAccount)

      await fundPrivateBalance({ amount: rawAmount, claimSender: deployerAccount })

      const finalPrivateBalance = await tokenService.getBalance(deployerAccount)
      expect(finalPrivateBalance - initialPrivateBalance).toBe(rawAmount)
    })
  })
})
