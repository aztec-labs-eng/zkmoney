// Test for FeeJuiceBridgeHandler - demonstrates bridging fee juice from L1 to L2

import { beforeAll, it, describe, expect } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { FPCPaymentType } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import type { FPCDeployer } from "../../src/fpc/FPCDeployer.js"
import type { FeeJuiceBridgeHandler } from "../../src/fpc/FeeJuiceBridgeHandler.js"
import {
  setupFeesTestHarnessWithBridge,
  deployDepositContract,
  getSandboxGasSettings,
} from "./utils.js"
import type { ObsidionWalletTest } from "@obsidion/sdk/test"

import dotenv from "dotenv"
dotenv.config()

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18 - sandbox has limited fee juice

describe("FeeJuiceBridgeHandler", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let bridgeHandler: FeeJuiceBridgeHandler
  let fpcDeployer: FPCDeployer
  let sponsoredFeePaymentMethod: FeePaymentMethod

  beforeAll(async () => {
    const harness = await setupFeesTestHarnessWithBridge()
    wallet = harness.wallet
    deployerAccount = harness.deployerAccount
    recipientAccount = harness.recipientAccount
    fpcDeployer = harness.fpcDeployer
    bridgeHandler = harness.bridgeHandler
    sponsoredFeePaymentMethod = harness.sponsoredFeePaymentMethod
  })

  describe("L1 Balance checks", () => {
    it("should get L1 fee juice balance", async () => {
      const balance = await bridgeHandler.getL1Balance()
      console.log("L1 Fee Juice Balance:", balance.toString())
      expect(balance).toBeDefined()
      expect(balance).toBeGreaterThanOrEqual(0n)
    })
  })

  describe("Bridge and claim to deployer account", () => {
    it("should bridge fee juice to deployer account", async () => {
      const balanceBefore = await bridgeHandler.getL2Balance(
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
      )
      console.log("Deployer L2 balance before:", balanceBefore.toString())

      const finalBalance = await bridgeHandler.bridgeAndClaim(
        FEE_JUICE_AMOUNT,
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
        true, // for local testing
        undefined,
        deployerAccount, // this is needed for testing
      )

      console.log("Deployer L2 balance after:", finalBalance.toString())
      expect(finalBalance).toBeGreaterThan(balanceBefore)
      expect(finalBalance).toBeGreaterThanOrEqual(FEE_JUICE_AMOUNT)
    }, 180000)

    it("should verify deployer has fee juice", async () => {
      const balance = await bridgeHandler.getL2Balance(
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
      )
      console.log("Deployer fee juice balance:", balance.toString())
      expect(balance).toBeGreaterThanOrEqual(FEE_JUICE_AMOUNT)
    })
  })

  describe("Multiple bridges", () => {
    it("should bridge to multiple recipients", async () => {
      const recipient1 = deployerAccount.getAddress()
      const recipient2 = recipientAccount.getAddress()

      const balance1Before = await bridgeHandler.getL2Balance(recipient1, recipient1)
      const balance2Before = await bridgeHandler.getL2Balance(recipient2, recipient2)

      // Bridge to recipient 1 - must mint full FEE_JUICE_AMOUNT
      await bridgeHandler.bridgeAndClaim(
        FEE_JUICE_AMOUNT,
        recipient1,
        deployerAccount.getAddress(),
        true,
        undefined,
        deployerAccount,
      )

      // Bridge to recipient 2 - must mint full FEE_JUICE_AMOUNT
      await bridgeHandler.bridgeAndClaim(
        FEE_JUICE_AMOUNT,
        recipient2,
        deployerAccount.getAddress(),
        true,
        undefined,
        deployerAccount,
      )

      const balance1After = await bridgeHandler.getL2Balance(recipient1, recipient1)
      const balance2After = await bridgeHandler.getL2Balance(recipient2, recipient2)

      console.log("Recipient 1 balance increase:", (balance1After - balance1Before).toString())
      console.log("Recipient 2 balance increase:", (balance2After - balance2Before).toString())

      expect(balance1After).toBeGreaterThan(balance1Before)
      expect(balance2After).toBeGreaterThan(balance2Before)
    }, 300000)
  })

  describe("Aztec's Existing Sponsored FPC", () => {
    it("should register Aztec's pre-deployed Sponsored FPC", async () => {
      const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(
        process.env.SPONSORED_FPC_ADDRESS,
      )

      expect(paymentMethod).toBeDefined()
      const fpcContract = paymentMethod.getFeePayer()
      expect(fpcContract).toBeDefined()

      console.log("Aztec's Sponsored FPC:", fpcContract.toString())
    })

    it("should use Aztec's FPC for fee payment", async () => {
      const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(
        process.env.SPONSORED_FPC_ADDRESS,
      )

      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod: paymentMethod },
      }
      const depositContract = await deployDepositContract(
        wallet,
        deployerAccount.getAddress(),
        sendOptions,
      )

      expect(depositContract).toBeDefined()
      console.log("Deposit contract deployed using Aztec's FPC:", depositContract.address.toString())
    }, 60000)
  })

  describe("Deploy our own Sponsored FPC", () => {
    let ourSponsoredFPCAddress: AztecAddress

    it("should deploy our own Sponsored FPC", async () => {
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      }

      const ourFPC = await fpcDeployer.deploySponsoredFPC(deployerAccount.getAddress(), sendOptions)

      ourSponsoredFPCAddress = ourFPC.address
      expect(ourFPC.address).toBeDefined()
      expect(ourFPC.paymentType).toBe(FPCPaymentType.SPONSOR_FPC)
      console.log("Our Sponsored FPC:", ourFPC.address.toString())
    }, 60000)

    it("should bridge and claim fee juice to our Sponsored FPC", async () => {
      await bridgeHandler.bridgeAndClaim(
        FEE_JUICE_AMOUNT,
        ourSponsoredFPCAddress,
        deployerAccount.getAddress(),
        true, // sandbox
        undefined,
        deployerAccount,
      )

      const balance = await bridgeHandler.getL2Balance(
        ourSponsoredFPCAddress,
        deployerAccount.getAddress(),
      )
      expect(balance).toBeGreaterThanOrEqual(FEE_JUICE_AMOUNT)
      console.log("Our Sponsored FPC balance:", balance.toString())
    }, 180000)
  })

  describe("Explicit gas settings on claim", () => {
    it("honors caller-provided gas settings for the claim tx", async () => {
      const recipient = deployerAccount.getAddress()
      const bridgeResult = await bridgeHandler.bridge(
        FEE_JUICE_AMOUNT,
        recipient,
        true,
        undefined,
        deployerAccount,
      )

      // Distinguishable settings: a fee limit too small to pay any tx. Only a real
      // pass-through can fail on it — the internal recompute would produce workable settings
      // and succeed, so a rejection here proves the explicit object reached the claim.
      const tinyGas = GasSettings.fallback({
        maxFeesPerGas: await wallet.node.getCurrentMinFees(),
        gasLimits: Gas.from({ daGas: 1, l2Gas: 1 }),
      })
      await expect(
        bridgeHandler.claim(bridgeResult, recipient, recipient, true, sponsoredFeePaymentMethod, tinyGas),
      ).rejects.toThrow()

      // The failed claim consumed nothing — adequate settings complete the same message.
      const before = await bridgeHandler.getL2Balance(recipient, recipient)
      await bridgeHandler.claim(
        bridgeResult,
        recipient,
        recipient,
        false,
        sponsoredFeePaymentMethod,
        await getSandboxGasSettings(wallet.node, 2),
      )
      const after = await bridgeHandler.getL2Balance(recipient, recipient)
      expect(after).toBeGreaterThan(before)
    }, 240000)
  })

  describe("Self-paying claim (fee paid from the claimed juice)", () => {
    it("consumes the bridge message exactly once, in fee setup", async () => {
      const recipient = deployerAccount.getAddress()
      const before = await bridgeHandler.getL2Balance(recipient, recipient)

      const bridgeResult = await bridgeHandler.bridge(
        FEE_JUICE_AMOUNT,
        recipient,
        true,
        undefined,
        deployerAccount,
      )

      // One minimal tx whose FEE is the claim: claim_and_end_setup consumes the L1→L2
      // message during fee setup and credits the recipient with the remainder. No
      // FeeJuice.claim call is made with this bridgeResult.
      const claimSendOptions = await bridgeHandler.createFeePaymentMethodWithClaim({
        sender: recipient,
        bridgeResult,
      })
      const feeJuice = await bridgeHandler.getFeeJuiceContractL2()
      await feeJuice.methods.check_balance(0n).send(claimSendOptions)

      const after = await bridgeHandler.getL2Balance(recipient, recipient)
      expect(after).toBeGreaterThan(before)

      // The message is spent: an app-level claim with the same bridgeResult must fail.
      await expect(
        bridgeHandler.claim(bridgeResult, recipient, recipient, true, sponsoredFeePaymentMethod),
      ).rejects.toThrow()
    }, 240000)
  })
})
