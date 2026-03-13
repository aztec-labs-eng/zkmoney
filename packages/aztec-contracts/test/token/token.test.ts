import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { formatUnits, parseUnits } from "viem"
import {
  ObsidionTokenContract,
  TokenService,
  EcdsaK256AlphaAuthProvider,
  ObsidionAccount,
} from "../../src/index.js"
import { setupTest } from "../utils"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { shouldProfile } from "../utils/testFlags.js"
import { Fr } from "@aztec/aztec.js/fields"
import { TokenBridgeService } from "../../src/services/TokenBridgeService.js"
import { ContractService } from "../../src/services/contractService/index.js"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { createMockAttestedLedger } from "../utils/mockAttestedLedger.js"

const profile = shouldProfile()

describe("TokenService (ObsidionToken)", () => {
  let wallet: ObsidionWalletTest
  let tokenService: TokenService
  let bridgeService: TokenBridgeService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  let userAccount: BaseAccount
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount

  let contractService: ContractService
  let tokenContract: ObsidionTokenContract
  let tokenDecimals: number

  const mintAmount = "1000"
  const smallTransferAmount = "25"
  const mediumTransferAmount = "50"

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest(false)
    contractService = _contractService

    wallet = _wallet
    deployerAccount = _accounts[0]
    recipientAccount = _accounts[1]
    userAccount = _accounts[2]
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    tokenService = await TokenService.create(wallet, userAccount, "DAI", createMockAttestedLedger())
    bridgeService = await TokenBridgeService.create(wallet, deployerAccount, tokenService)
  })

  it("should deploy bridge and token", async () => {
    // Deploy bridge first (it will be the minter)
    const bridge = await bridgeService.deployBridge(
      deployerAccount.getAddress(),
      EthAddress.ZERO,
      0n,
      { deployerAccount },
    )
    expect(bridge.address).toBeDefined()
    console.log("bridgeAddress:", bridge.address.toString())

    // Deploy token with bridge as minter
    tokenContract = await tokenService.deployToken("Dai Stablecoin", "DAI", 9, {
      minter: bridge.address,
      deployerAccount,
    })
    expect(tokenContract.address).toBeDefined()
    console.log("tokenAddress:", tokenContract.address.toString())

    // Set token on bridge via direct contract interaction
    const bridgeArtifact = await contractService.getArtifactForContract("obsidionTokenBridge")
    const bridgeContract = Contract.at(bridge.address, bridgeArtifact, wallet)
    const sendOpts = await wallet.getDefaultSendOptions(deployerAccount.getAddress())
    await bridgeContract.methods.set_token(tokenContract.address).send(sendOpts)

    tokenDecimals = 9
  })

  it("should get token information", async () => {
    const pretokenName = await tokenContract.methods.name().simulate({
      from: deployerAccount.getAddress(),
    })
    const tokenName = readFieldCompressedString(pretokenName)
    const pretokenSymbol = await tokenContract.methods.symbol().simulate({
      from: deployerAccount.getAddress(),
    })
    const tokenSymbol = readFieldCompressedString(pretokenSymbol)

    const tokenInfo = await tokenService.fetchTokenInformation()
    console.log(tokenInfo)
    expect(tokenInfo.name).toBe(tokenName)
    expect(tokenInfo.symbol).toBe(tokenSymbol)
    expect(tokenInfo.decimals).toBe(9)
    expect(tokenInfo.address).toBe(tokenContract.address.toString())
  })

  it("should drip (mint) tokens via bridge", async () => {
    const dripTx = await bridgeService.dripToken(mintAmount, {
      userAccount: deployerAccount,
      profile,
    })
    await dripTx.txPromise
    expect(dripTx.txHash).toBeDefined()

    const balance = await tokenService.getPrivateBalance(deployerAccount)
    const rawMintAmount = parseUnits(mintAmount, tokenDecimals)
    console.log("Private balance after drip:", balance.toString())
    expect(balance).toBe(rawMintAmount)
  })

  it("should get private balance", async () => {
    const privateBalance = await tokenService.getPrivateBalance(deployerAccount)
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
      const fromInitialBalance = await tokenService.getPrivateBalance(fromWallet)
      const toInitialBalance = await tokenService.getPrivateBalance(to)

      const formattedFromInitial = await tokenService.formatAmount(fromInitialBalance)
      const formattedToInitial = await tokenService.formatAmount(toInitialBalance)

      console.log(`Initial balances for transfer of ${amount}:`, {
        from: formattedFromInitial,
        to: formattedToInitial,
      })

      const result = await tokenService.sendToken(
        to.getAddress(),
        amount,
        { userAccount: fromWallet, profile: showProfile ? profile : undefined },
      )

      await result.txPromise

      const fromFinalBalance = await tokenService.getPrivateBalance(fromWallet)
      const toFinalBalance = await tokenService.getPrivateBalance(to)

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

      const currentBalance = await tokenService.getPrivateBalance(sender)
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

  describe("Receipt nullifier (replay prevention)", () => {
    it("should reject a transfer that replays the same noteHashInner", async () => {
      const fixedNoteHashInner = Fr.random()

      // Create a token service backed by a mock that always returns the same noteHashInner
      const replayLedger = createMockAttestedLedger()
      replayLedger.buildTransferCapsule = async (args: { noteRandomness: Fr }) => {
        const capsuleData = Array(16).fill(Fr.ZERO) as Fr[]
        capsuleData[0] = fixedNoteHashInner
        capsuleData[3] = args.noteRandomness
        return capsuleData
      }

      const replayTokenService = await TokenService.create(wallet, deployerAccount, "DAI", replayLedger)

      // First transfer should succeed (nullifier is fresh)
      const result1 = await replayTokenService.sendToken(
        recipientAccount.getAddress(),
        "1",
        { userAccount: deployerAccount, useRawAmount: true },
      )
      await result1.txPromise

      // Second transfer with the same noteHashInner should fail (duplicate nullifier)
      const result2 = await replayTokenService.sendToken(
        recipientAccount.getAddress(),
        "1",
        { userAccount: deployerAccount, useRawAmount: true },
      )
      await expect(result2.txPromise).rejects.toThrow()
    })
  })

  describe("Additional coverage tests", () => {
    it("should handle error when getting balance for undeployed token", async () => {
      const tempService = await TokenService.create(wallet, userAccount, "WETH", createMockAttestedLedger())
      try {
        await tempService.getPrivateBalance(deployerAccount)
        expect(true).toBe(false)
      } catch (error) {
        expect(error).toBeDefined()
      }
    })

    it("should set contract service", async () => {
      const tempService = await TokenService.create(wallet, userAccount, "DAI", createMockAttestedLedger())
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
      const initialBalance = await tokenService.getPrivateBalance(deployerAccount)
      const rawAmount = 10n

      const result = await tokenService.sendToken(
        recipientAccount.getAddress(),
        rawAmount.toString(),
        { userAccount: deployerAccount, useRawAmount: true },
      )

      await result.txPromise

      const finalBalance = await tokenService.getPrivateBalance(deployerAccount)
      expect(initialBalance - finalBalance).toBe(rawAmount)
    })

    it("should handle useRawAmount in mint via bridge drip", async () => {
      const rawAmount = 20n
      const initialPrivateBalance = await tokenService.getPrivateBalance(deployerAccount)

      const dripTx = await bridgeService.dripToken(rawAmount.toString(), {
        userAccount: deployerAccount,
      })
      await dripTx.txPromise

      const finalPrivateBalance = await tokenService.getPrivateBalance(deployerAccount)
      // Bridge drip uses parseAmount, so raw amount is treated as a human-readable amount
      // The actual amount minted will be rawAmount * 10^decimals
      expect(finalPrivateBalance).toBeGreaterThan(initialPrivateBalance)
    })
  })
})
