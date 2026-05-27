import { beforeAll, it, describe, expect } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { FPCPaymentType } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { FPCDeployer } from "../src/FPCDeployer.js"
import type { ObsidionWalletTest } from "@obsidion/sdk/test"
import { deployTestToken } from "../../../sdk/test/utils/helper.js"
import { setupFeesTestHarness } from "./utils.js"

describe("FPCDeployer Integration Test", () => {
  let deployerAccount: BaseAccount
  let fpcDeployer: FPCDeployer
  let wallet: ObsidionWalletTest
  let sponsoredFeePaymentMethod: FeePaymentMethod

  beforeAll(async () => {
    const harness = await setupFeesTestHarness()
    wallet = harness.wallet
    deployerAccount = harness.deployerAccount
    fpcDeployer = harness.fpcDeployer
    sponsoredFeePaymentMethod = harness.sponsoredFeePaymentMethod
  })

  describe("Sponsored FPC Deployment", () => {
    let sponsoredFPCAddress: AztecAddress

    it("should deploy a Sponsored FPC", async () => {
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      }

      const sponsoredFPC = await fpcDeployer.deploySponsoredFPC(
        deployerAccount.getAddress(),
        sendOptions,
      )

      sponsoredFPCAddress = sponsoredFPC.address
      expect(sponsoredFPC).toBeDefined()
      expect(sponsoredFPC.paymentType).toBe(FPCPaymentType.SPONSOR_FPC)
      expect(sponsoredFPC.assetAddress).toEqual(AztecAddress.ZERO) // Sponsored FPC doesn't accept any asset

      console.log("Sponsored FPC deployed at:", sponsoredFPCAddress.toString())
    })

    it("should retrieve the deployed Sponsored FPC address", async () => {
      const address = await fpcDeployer.getSponsoredFPCAddress()
      expect(address).toEqual(sponsoredFPCAddress)
    })
  })

  describe("Aztec's Pre-deployed Sponsored FPC", () => {
    it("should register and return payment method for Aztec's Sponsored FPC", async () => {
      const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(
        process.env.SPONSORED_FPC_ADDRESS,
      )

      expect(paymentMethod).toBeDefined()
      const feePayer = await paymentMethod.getFeePayer()
      expect(feePayer).toBeDefined()

      console.log("Aztec's Sponsored FPC address:", feePayer.toString())
    })

    it("should use Aztec's FPC to deploy something", async () => {
      const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(
        process.env.SPONSORED_FPC_ADDRESS,
      )

      // Use it to deploy something
      const token = await deployTestToken(
        //@ts-ignore
        wallet,
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
        0n,
        undefined,
        "Aztec FPC Test Token",
        "AFPC",
        18n,
        {
          fee: { paymentMethod },
          from: deployerAccount.getAddress(),
        },
      )

      expect(token).toBeDefined()
      console.log("Token deployed using Aztec's FPC:", token.contract.address.toString())
    }, 60000)
  })
})
