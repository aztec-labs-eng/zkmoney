// Test for FeeJuiceBridgeHandler - demonstrates bridging fee juice from L1 to L2

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  FPCPaymentType,
  L1_CHAIN_ID,
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  Network,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { FPCDeployer } from "../src/FPCDeployer.js"
import { FeeJuiceBridgeHandler } from "../src/FeeJuiceBridgeHandler.js"
import { deployTestToken } from "../../../sdk/test/utils/helper.js"
import { ObsidionWalletTest } from "@obsidion/sdk/test"

import dotenv from "dotenv"
dotenv.config()

import {
  ANVIL_TEST_MNEMONIC,
  AZTEC_NODE_URL,
  L1_RPC_URL as CORE_L1_RPC_URL,
} from "@obsidion/core/constants"

const SANDBOX_URL = AZTEC_NODE_URL
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18 - sandbox has limited fee juice
const MNEMONIC = ANVIL_TEST_MNEMONIC
const L1_RPC_URL = CORE_L1_RPC_URL.LOCAL

describe("FeeJuiceBridgeHandler", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let bridgeHandler: FeeJuiceBridgeHandler
  let fpcDeployer: FPCDeployer
  let feeJuiceContract: FeeJuiceContract
  let contractService: ContractService

  beforeAll(async () => {
    const node = createAztecNodeClient(SANDBOX_URL)
    wallet = await ObsidionWalletTest.create(node)
    wallet.enableSimulatedSimulations()

    const accountsData = await getInitialTestAccountsData()
    const accounts = await Promise.all(
      accountsData.map(async (accountData) => {
        const manager = await wallet.createSchnorrAccount(
          accountData.secret,
          accountData.salt,
          accountData.signingKey,
        )
        const completeAddress = await manager.getCompleteAddress()
        return manager.getAccountContract().getAccount(completeAddress) as BaseAccount
      }),
    )

    deployerAccount = accounts[0]
    recipientAccount = accounts[1]

    const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX)

    ContractService.resetInstance()
    contractService = ContractService.getInstance(
      storage,
      wallet.node,
      wallet.pxe,
      Network.SANDBOX,
      {
        useHardcodedArtifact: isLocalArtifact,
        useLocalArtifactForToken: isLocalArtifact,
      },
    )

    // Initialize FPC deployer (non-singleton)
    fpcDeployer = new FPCDeployer(
      //@ts-ignore
      wallet,
      contractService,
    )

    // Register SponsoredFPC — use override address if sandbox differs from deterministic
    await fpcDeployer.registerAndGetExistingSponsoredFPC(process.env.SPONSORED_FPC_ADDRESS)

    // Create L1 client from mnemonic
    const l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
      MNEMONIC,
      0,
      L1_RPC_URL,
      L1_CHAIN_ID.LOCAL,
    )

    // Initialize bridge handler (non-singleton)
    bridgeHandler = new FeeJuiceBridgeHandler(
      //@ts-ignore
      wallet,
      l1Client,
      L1_RPC_URL,
      L1_CHAIN_ID.LOCAL,
    )

    // Get fee juice contract
    feeJuiceContract = await bridgeHandler.getFeeJuiceContractL2()

    console.log("Bridging service initialized")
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

      // Use the payment method in a transaction
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod: paymentMethod },
      }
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
        sendOptions,
      )

      expect(token).toBeDefined()
      console.log("Token deployed using Aztec's FPC:", token.contract.address.toString())
    }, 60000)
  })

  describe("Deploy our own Sponsored FPC", () => {
    let ourSponsoredFPCAddress: AztecAddress

    it("should deploy our own Sponsored FPC", async () => {
      const sponsoredOptions = await getSponsoredFeePaymentMethod(wallet.pxe)
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod: sponsoredOptions },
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
})
