// Test for FeeJuiceBridgingService - demonstrates bridging fee juice from L1 to L2

import { beforeAll, it, describe, expect } from "vitest"
import { deployToken, setupTest } from "../utils/helper.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  FeeJuiceBridgingService,
  FPCService,
  L1_CHAIN_ID,
  ObsidionWalletTest,
  FPCPaymentType,
  Visibility,
  getSponsoredFeePaymentMethod,
} from "../../src"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"

const FEE_JUICE_AMOUNT = 1000000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"

describe("FeeJuiceBridgingService", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let bridgingService: FeeJuiceBridgingService
  let fpcService: FPCService
  let fpcAddress: AztecAddress
  let feeJuiceContract: FeeJuiceContract
  let usdcContract: any

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
    } = await setupTest()

    deployerAccount = _accounts[0]
    recipientAccount = _accounts[1]
    wallet = _wallet

    // Initialize FPC service
    console.log("FPC SERVICE", FPCService)
    fpcService = FPCService.getInstance(wallet, _contractService)

    // Create L1 client from mnemonic
    const l1Client = FeeJuiceBridgingService.createL1ClientFromMnemonic(
      MNEMONIC,
      0,
      L1_RPC_URL,
      L1_CHAIN_ID.LOCAL,
    )

    // Initialize bridging service
    bridgingService = FeeJuiceBridgingService.getInstance(
      wallet,
      l1Client,
      L1_RPC_URL,
      L1_CHAIN_ID.LOCAL,
    )

    // Get fee juice contract
    feeJuiceContract = FeeJuiceContract.at(
      (await wallet.node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )

    console.log("Bridging service initialized")
  })

  describe("L1 Balance checks", () => {
    it("should get L1 fee juice balance", async () => {
      const balance = await bridgingService.getL1Balance()
      console.log("L1 Fee Juice Balance:", balance.toString())
      expect(balance).toBeDefined()
      expect(balance).toBeGreaterThanOrEqual(0n)
    })
  })

  describe("Bridge and claim to deployer account", () => {
    it("should bridge fee juice to deployer account", async () => {
      const balanceBefore = await bridgingService.getL2Balance(
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
      )
      console.log("Deployer L2 balance before:", balanceBefore.toString())

      const finalBalance = await bridgingService.bridgeAndClaim(
        {
          amount: FEE_JUICE_AMOUNT,
          recipient: deployerAccount.getAddress(),
          claimAccount: deployerAccount,
          mint: true, // for local testing
        },
        deployerAccount.getAddress(),
      )

      console.log("Deployer L2 balance after:", finalBalance.toString())
      expect(finalBalance).toBeGreaterThan(balanceBefore)
      expect(finalBalance).toBeGreaterThanOrEqual(FEE_JUICE_AMOUNT)
    }, 180000)

    it("should verify deployer has fee juice", async () => {
      const balance = await bridgingService.getL2Balance(
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
      )
      console.log("Deployer fee juice balance:", balance.toString())
      expect(balance).toBeGreaterThanOrEqual(FEE_JUICE_AMOUNT)
    })
  })

  describe("Bridge to FPC and use createFeePaymentMethodWithClaim", () => {
    it("should deploy an FPC using sponsored fee payment", async () => {
      // First, deploy a simple token to use with the FPC

      const sponsoredOptions = await getSponsoredFeePaymentMethod(wallet.pxe)
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: {
          paymentMethod: sponsoredOptions,
        },
      }

      const token = await deployToken(
        wallet,
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        1000000000000000000000n,
        undefined,
        "USDC",
        "USDC",
        18n,
        sendOptions,
      )

      // Deploy FPC
      const fpc = await fpcService.deployFPC(
        token.contract.address,
        deployerAccount.getAddress(),
        FPCPaymentType.USDC,
        sendOptions,
      )

      fpcAddress = fpc.address
      console.log("FPC deployed at:", fpcAddress.toString())
      expect(fpcAddress).toBeDefined()
    }, 60000)

    it("should bridge fee juice to FPC (without claiming)", async () => {
      const bridgeResult = await bridgingService.bridge(
        {
          amount: FEE_JUICE_AMOUNT,
          recipient: fpcAddress,
          mint: true,
        },
        deployerAccount.getAddress(),
      )

      console.log("Bridge result:", {
        claimAmount: bridgeResult.claimAmount.toString(),
        messageHash: bridgeResult.messageHash,
      })

      expect(bridgeResult).toBeDefined()
      expect(bridgeResult.claimAmount).toBe(FEE_JUICE_AMOUNT)
      expect(bridgeResult.claimSecret).toBeDefined()
      expect(bridgeResult.messageHash).toBeDefined()
      expect(bridgeResult.messageLeafIndex).toBeDefined()

      // Now claim it separately
      await bridgingService.claim(bridgeResult, fpcAddress, deployerAccount.getAddress())

      const balance = await bridgingService.getL2Balance(fpcAddress, deployerAccount.getAddress())
      console.log("FPC balance after claim:", balance.toString())
      expect(balance).toBe(FEE_JUICE_AMOUNT)
    }, 180000)

    it("should verify FPC can pay for transactions", async () => {
      const balanceBefore = await bridgingService.getL2Balance(
        fpcAddress,
        deployerAccount.getAddress(),
      )
      console.log("FPC fee juice before tx:", balanceBefore.toString())

      // Make a simple transaction using the FPC
      const feeOptions = await fpcService.createFeePaymentMethod(
        Visibility.PRIVATE,
        FPCPaymentType.USDC,
        recipientAccount.getAddress(),
      )

      const token = await deployToken(
        wallet,
        recipientAccount.getAddress(),
        recipientAccount.getAddress(),
        1000000000000000000000n,
        undefined,
        "Another Token",
        "ANOTHER",
        18n,
        feeOptions,
      )

      expect(token).toBeDefined()

      const balanceAfter = await bridgingService.getL2Balance(
        fpcAddress,
        deployerAccount.getAddress(),
      )
      console.log("FPC fee juice after tx:", balanceAfter.toString())
      expect(balanceAfter).toBeLessThan(balanceBefore)
    }, 60000)
  })

  describe("Bridge with createFeePaymentMethodWithClaim (atomic deployment)", () => {
    let newFPCAddress: AztecAddress

    it("should bridge and create fee payment method with claim", async () => {
      // First deploy a token for this FPC - use getSponsoredFeePaymentMethod instead
      const sponsoredOptions = await getSponsoredFeePaymentMethod(wallet.pxe)
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: {
          paymentMethod: sponsoredOptions,
        },
      }

      const token = await deployToken(
        wallet,
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        1000000000000000000000n,
        undefined,
        "Euro Token",
        "EURO",
        18n,
        sendOptions,
      )

      const fpc = await fpcService.deployFPC(
        token.contract.address,
        deployerAccount.getAddress(),
        FPCPaymentType.EURC,
        sendOptions,
      )

      newFPCAddress = fpc.address

      const bridgeResult = await bridgingService.bridge(
        {
          amount: FEE_JUICE_AMOUNT,
          recipient: newFPCAddress,
          mint: true,
        },
        deployerAccount.getAddress(),
      )

      // Now create fee payment method with claim and use it
      const feeOptionsWithClaim = await bridgingService.createFeePaymentMethodWithClaim({
        feePayer: deployerAccount.getAddress(),
        bridgeResult,
      })

      console.log("Created fee payment method with claim")
      expect(feeOptionsWithClaim).toBeDefined()
      expect(feeOptionsWithClaim.fee?.paymentMethod).toBeDefined()
    }, 180000)
  })

  describe("Multiple bridges", () => {
    it("should bridge to multiple recipients", async () => {
      const recipient1 = deployerAccount.getAddress()
      const recipient2 = recipientAccount.getAddress()

      const balance1Before = await bridgingService.getL2Balance(recipient1, recipient1)
      const balance2Before = await bridgingService.getL2Balance(recipient2, recipient2)

      // Bridge to recipient 1 - must mint full FEE_JUICE_AMOUNT
      await bridgingService.bridgeAndClaim(
        {
          amount: FEE_JUICE_AMOUNT,
          recipient: recipient1,
          claimAccount: deployerAccount,
          mint: true,
        },
        deployerAccount.getAddress(),
      )

      // Bridge to recipient 2 - must mint full FEE_JUICE_AMOUNT
      await bridgingService.bridgeAndClaim(
        {
          amount: FEE_JUICE_AMOUNT,
          recipient: recipient2,
          claimAccount: deployerAccount,
          mint: true,
        },
        deployerAccount.getAddress(),
      )

      const balance1After = await bridgingService.getL2Balance(recipient1, recipient1)
      const balance2After = await bridgingService.getL2Balance(recipient2, recipient2)

      console.log("Recipient 1 balance increase:", (balance1After - balance1Before).toString())
      console.log("Recipient 2 balance increase:", (balance2After - balance2Before).toString())

      expect(balance1After).toBeGreaterThan(balance1Before)
      expect(balance2After).toBeGreaterThan(balance2Before)
    }, 300000)
  })
})
