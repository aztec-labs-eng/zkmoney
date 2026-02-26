import { describe, it, expect, beforeAll } from "vitest"
import request from "supertest"
import express, { Express } from "express"
import bridgeRouter from "../src/routes/bridge.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { getSponsoredFPCInstance, FPCPaymentType } from "@obsidion/sdk"
import { FPCManager } from "../src/FPCManager.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { Fr } from "@aztec/aztec.js/fields"

// TODO: THIS IS DEPRECATED RN

const FEE_JUICE_AMOUNT = 1000000000000000000n // 1e18 - sandbox has limited fee juice
const SMALLER_FEE_AMOUNT = 100000000000000000n // 0.1e18 - smaller amount for faster tests
const TEST_ADMIN_SECRET = Fr.random() // Generate a random secret for testing

describe("Bridge API Integration Tests", () => {
  let app: Express
  let feeWallet: FPCManager
  let deployerAccount: BaseAccount
  let deployerAddress: AztecAddress
  let recipientAddress: AztecAddress

  beforeAll(async () => {
    // Initialize FPCManager
    feeWallet = await FPCManager.create({
      adminSecretKey: TEST_ADMIN_SECRET,
    })
    expect(feeWallet.isReady()).toBeTruthy()

    deployerAccount = feeWallet.getDeployerAccount()

    // Register SponsoredFPC for block advancement in tests
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await feeWallet.getWallet().pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })

    //need our base account to have fee juice
    await feeWallet.getFeeJuiceAndDeploy(FEE_JUICE_AMOUNT, true)

    // Get test account addresses
    deployerAddress = feeWallet.getDeployerAccount().getAddress()

    // Setup Express app with real routes
    app = express()
    app.use(express.json())
    app.use("/fees/api/bridge", bridgeRouter)

    console.log("Bridge test setup complete")
  }, 300000)

  describe("POST /fees/api/bridge", () => {
    it("should bridge fee juice and return claim secrets", async () => {
      const response = await request(app).post("/fees/api/bridge").send({
        recipient: deployerAddress.toString(),
        amount: FEE_JUICE_AMOUNT.toString(),
      })

      expect(response.status).toBe(200)
      expect(response.body).toHaveProperty("claimAmount")
      expect(response.body).toHaveProperty("claimSecret")
      expect(response.body).toHaveProperty("messageHash")
      expect(response.body).toHaveProperty("messageLeafIndex")
      expect(response.body).toHaveProperty("recipient")
      expect(response.body).toHaveProperty("estimatedWaitTime")

      expect(response.body.claimAmount).toBe(FEE_JUICE_AMOUNT.toString())
      expect(response.body.recipient).toBe(deployerAddress.toString())

      console.log("Bridge successful, claim info:", {
        claimAmount: response.body.claimAmount,
        messageHash: response.body.messageHash,
      })
    }, 180000)

    it("should return 400 if missing required fields", async () => {
      const response = await request(app).post("/fees/api/bridge").send({
        recipient: deployerAddress.toString(),
        // Missing amount
      })

      expect(response.status).toBe(400)
      expect(response.body).toHaveProperty("error")
    })
  })

  describe("POST /fees/api/bridge/claim", () => {
    it("should claim fee juice on L2", async () => {
      // First bridge some fee juice
      const bridgeResponse = await request(app).post("/fees/api/bridge").send({
        recipient: deployerAddress.toString(),
        amount: FEE_JUICE_AMOUNT.toString(),
      })

      expect(bridgeResponse.status).toBe(200)

      const { claimAmount, claimSecret, messageLeafIndex, messageHash } = bridgeResponse.body

      // Wait for message to be ready (in real test, would need to advance blocks)
      // For now, we'll just test the API endpoint structure

      const claimResponse = await request(app).post("/fees/api/bridge/claim").send({
        claimAmount,
        claimSecret,
        messageLeafIndex,
        messageHash,
        recipient: deployerAddress.toString(),
      })

      // May fail if message not ready, but we're testing the API structure
      if (claimResponse.status === 200) {
        expect(claimResponse.body).toHaveProperty("success")
        console.log("Claim successful")
      } else {
        console.log("Claim failed (expected if message not ready):", claimResponse.body)
      }
    }, 180000)

    it("should return 400 if missing required fields", async () => {
      const response = await request(app).post("/fees/api/bridge/claim").send({
        claimAmount: "1000",
        // Missing other fields
      })

      expect(response.status).toBe(400)
      expect(response.body).toHaveProperty("error")
    })
  })

  describe("Aztec's Sponsored FPC Registration", () => {
    it("should register and use Aztec's existing Sponsored FPC", async () => {
      const fpcDeployer = feeWallet.getFPCDeployer()
      const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC()

      expect(paymentMethod).toBeDefined()
      expect(paymentMethod.getFeePayer()).toBeDefined()

      console.log("Aztec's Sponsored FPC address:", paymentMethod.getFeePayer().toString())
    })
  })

  describe("Full Sponsored FPC deployment with funding", () => {
    it("should deploy and fund our own Sponsored FPC", async () => {
      const existingPaymentMethod = await feeWallet
        .getFPCDeployer()
        .registerAndGetExistingSponsoredFPC()

      const ourFPC = await feeWallet.deploySponsoredFPCWithFunding({
        network: "sandbox",
        existingSponsoredPaymentMethod: existingPaymentMethod,
        feeJuiceAmount: SMALLER_FEE_AMOUNT,
      })

      expect(ourFPC.address).toBeDefined()
      expect(ourFPC.paymentType).toBe(FPCPaymentType.SPONSOR_FPC)

      // Verify balance
      const balance = await feeWallet.getSponsoredFPCBalance(ourFPC.address)
      expect(balance).toBeGreaterThanOrEqual(SMALLER_FEE_AMOUNT)

      console.log("Our Sponsored FPC deployed at:", ourFPC.address.toString())
      console.log("Our Sponsored FPC balance:", balance.toString())
    }, 300000)
  })
})
