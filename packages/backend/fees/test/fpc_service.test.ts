import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  FPCPaymentType,
  getSponsoredFeePaymentMethod,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  ContractService,
  Network,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { FPCDeployer } from "../src/FPCDeployer.js"
import { ObsidionWalletTest } from "@obsidion/sdk/test"
import { deployTestToken } from "../../../sdk/test/utils/helper.js"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"

const SANDBOX_URL = AZTEC_NODE_URL

describe("FPCDeployer Integration Test", () => {
  let deployerAccount: BaseAccount
  let contractService: ContractService
  let fpcDeployer: FPCDeployer
  let wallet: ObsidionWalletTest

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

    // Create FPCDeployer (non-singleton)
    fpcDeployer = new FPCDeployer(
      //@ts-ignore
      wallet,
      contractService,
    )

    // Register SponsoredFPC — use override address if sandbox differs from deterministic
    await fpcDeployer.registerAndGetExistingSponsoredFPC(process.env.SPONSORED_FPC_ADDRESS)

    deployerAccount = accounts[0]
  })

  describe("Sponsored FPC Deployment", () => {
    let sponsoredFPCAddress: AztecAddress

    it("should deploy a Sponsored FPC", async () => {
      const sponsoredOptions = await getSponsoredFeePaymentMethod(wallet.pxe)
      const sendOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod: sponsoredOptions },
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
