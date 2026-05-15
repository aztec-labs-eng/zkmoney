import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { parseUnits } from "viem"
import {
  AssertedTokenContract,
  TokenService,
} from "../../src/index.js"
import { setupTest } from "../utils"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { shouldProfile } from "../utils/testFlags.js"
import { EthAddress } from "@aztec/aztec.js/addresses"

const profile = shouldProfile()

describe("TokenService (AssertedToken)", () => {
  let wallet: ObsidionWalletTest
  let tokenService: TokenService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  let userAccount: BaseAccount
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount

  let tokenContract: AssertedTokenContract
  let tokenDecimals: number

  const mintAmount = "1000"
  const smallTransferAmount = "25"
  const mediumTransferAmount = "50"

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest(false)

    wallet = _wallet
    deployerAccount = _accounts[0]
    recipientAccount = _accounts[1]
    userAccount = _accounts[2]
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    tokenService = await TokenService.create(wallet, userAccount, "DAI")
  })

  it("should deploy token", async () => {
    // Oxide consolidated model: bridge and token are the same AssertedTokenContract.
    // Deployer is its own minter for the test fixture; portal is zero because we
    // are not exercising the L1↔L2 bridge in this suite.
    tokenContract = await tokenService.deployToken(
      EthAddress.ZERO,
      "Dai Stablecoin",
      "DAI",
      9,
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      { deployerAccount },
    )
    expect(tokenContract.address).toBeDefined()
    console.log("tokenAddress:", tokenContract.address.toString())

    tokenDecimals = 9
  })

  it("should get token information", async () => {
    const simResult = await tokenContract.methods.name().simulate({
      from: deployerAccount.getAddress(),
    })
    const pretokenName = simResult.result
    const tokenName = readFieldCompressedString(pretokenName)
    const simResultSymbol = await tokenContract.methods.symbol().simulate({
      from: deployerAccount.getAddress(),
    })
    const pretokenSymbol = simResultSymbol.result
    const tokenSymbol = readFieldCompressedString(pretokenSymbol)

    const tokenInfo = await tokenService.fetchTokenInformation()
    console.log(tokenInfo)
    expect(tokenInfo.name).toBe(tokenName)
    expect(tokenInfo.symbol).toBe(tokenSymbol)
    expect(tokenInfo.decimals).toBe(9)
    expect(tokenInfo.address).toBe(tokenContract.address.toString())
  })

  it("should mint tokens via mint_to_private", async () => {
    const rawMintAmount = parseUnits(mintAmount, tokenDecimals)
    const mintTx = await tokenContract
      .withWallet(wallet)
      .methods.mint_to_private(deployerAccount.getAddress(), rawMintAmount)
      .send({
        from: deployerAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })
      .wait()
    expect(mintTx.txHash).toBeDefined()

    const balance = await tokenService.getBalance(deployerAccount)
    console.log("Private balance after mint:", balance.toString())
    expect(balance).toBe(rawMintAmount)
  })

  it("should get private balance", async () => {
    const privateBalance = await tokenService.getBalance(deployerAccount)
    const formattedPrivateBalance = await tokenService.formatAmount(privateBalance)
    console.log("Raw private balance:", privateBalance.toString())
    console.log("Formatted private balance:", formattedPrivateBalance)
    expect(privateBalance).toBeDefined()
    expect(formattedPrivateBalance).toBe(mintAmount)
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

      console.log(`Initial balances for transfer of ${amount}:`, {
        from: formattedFromInitial,
        to: formattedToInitial,
      })

      const result = await tokenService.sendToken(to.getAddress(), amount, {
        userAccount: fromWallet,
        profile: showProfile ? profile : undefined,
      })

      await result.txPromise

      const fromFinalBalance = await tokenService.getBalance(fromWallet)
      const toFinalBalance = await tokenService.getBalance(to)

      const formattedFromFinal = await tokenService.formatAmount(fromFinalBalance)
      const formattedToFinal = await tokenService.formatAmount(toFinalBalance)

      console.log(`Final balances for transfer of ${amount}:`, {
        from: formattedFromFinal,
        to: formattedToFinal,
      })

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
      const sender = deployerAccount
      const recipient = recipientAccount.getAddress()

      await expect(
        tokenService.sendToken(recipient, "0", { userAccount: sender, profile }),
      ).rejects.toThrow("Send amount must be greater than zero")
    })

    it("should fail when trying to send more than available balance", async () => {
      const sender = deployerAccount
      const recipient = recipientAccount.getAddress()

      const currentBalance = await tokenService.getBalance(sender)
      const formattedBalance = await tokenService.formatAmount(currentBalance)

      const excessiveAmount = (parseFloat(formattedBalance) + 1000).toString()

      const expectTransferToFail = async () => {
        try {
          const result = await tokenService.sendToken(recipient, excessiveAmount, {
            userAccount: sender,
          })
          await result.txPromise
          return { success: true, result }
        } catch (error: any) {
          console.log("Transfer failed as expected:", error.message)
          return { success: false, error }
        }
      }

      const result = await expectTransferToFail()
      expect(result.success).toBe(false)
      expect(result.error).toBeDefined()
    })
  })

  describe("Additional coverage tests", () => {
    it("should handle error when getting balance for undeployed token", async () => {
      const tempService = await TokenService.create(
        wallet,
        userAccount,
        "WETH",
      )
      try {
        await tempService.getBalance(deployerAccount)
        expect(true).toBe(false)
      } catch (error) {
        expect(error).toBeDefined()
      }
    })

    it("should set contract service", async () => {
      const tempService = await TokenService.create(
        wallet,
        userAccount,
        "DAI",
      )
      const tokenInfo = await tempService.fetchTokenInformation()
      expect(tokenInfo).toBeDefined()
      expect(tokenInfo.name).toBe("Dai Stablecoin")
    })

    it("should handle invalid amount formats", async () => {
      try {
        await tokenService.parseAmount("not-a-number")
        expect(true).toBe(false)
      } catch (error: any) {
        expect(error).toBeDefined()
        expect(error.message).toContain("Invalid amount format")
      }

      try {
        await tokenService.formatAmount("not-a-number" as any)
        expect(true).toBe(false)
      } catch (error: any) {
        expect(error).toBeDefined()
        expect(error.message).toContain("Invalid amount format")
      }
    })

    it("should use raw amounts when specified", async () => {
      const initialBalance = await tokenService.getBalance(deployerAccount)
      const rawAmount = 10n

      const result = await tokenService.sendToken(
        recipientAccount.getAddress(),
        rawAmount.toString(),
        { userAccount: deployerAccount, useRawAmount: true },
      )

      await result.txPromise

      const finalBalance = await tokenService.getBalance(deployerAccount)
      expect(initialBalance - finalBalance).toBe(rawAmount)
    })

    it("should mint raw amounts via mint_to_private", async () => {
      const rawAmount = 20n
      const initialPrivateBalance = await tokenService.getBalance(deployerAccount)

      await tokenContract
        .withWallet(wallet)
        .methods.mint_to_private(deployerAccount.getAddress(), rawAmount)
        .send({
          from: deployerAccount.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })
        .wait()

      const finalPrivateBalance = await tokenService.getBalance(deployerAccount)
      expect(finalPrivateBalance - initialPrivateBalance).toBe(rawAmount)
    })
  })
})
