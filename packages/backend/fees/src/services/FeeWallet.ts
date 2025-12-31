import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import {
  ObsidionWallet,
  ContractService,
  NodeContractServiceStorage,
  FPCService,
  FeeJuiceBridgingService,
  CONTRACT_SERVICE_VERSION,
  NetworkType,
  getSponsoredFPCInstance,
  ObsidionWalletTest,
  getSponsoredFeePaymentMethod,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk"
import {
  AZTEC_NODE_URL,
  L1_RPC_URL,
  L1_CHAIN_ID as CHAIN_ID,
  SERVICE_MNEMONIC,
  SERVICE_HD_INDEX,
  SERVICE_AZTEC_PRIVATE_KEY,
  NETWORK,
} from "../utils/constants.js"
import { logger } from "../utils/logger.js"
import { createPXE, getPXEConfig } from "@aztec/pxe/server"
import { SchnorrAccountContract } from "@aztec/accounts/schnorr"
import { deriveSigningKey } from "@aztec/stdlib/keys"
import { AccountManager } from "@aztec/aztec.js/wallet"
import {
  SponsoredFPCContract,
  SponsoredFPCContractArtifact,
} from "@aztec/noir-contracts.js/SponsoredFPC"
import { Account } from "viem"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"

export const SANDBOX_URL = "http://localhost:8080"

// TODO: have an inital script that deploys the initial sponsor fpc so we can use it to deploy other fpcs.

/**
 * Service to manage wallet and service instances
 */
export class FeeWallet {
  private static instance: FeeWallet | null = null
  private wallet: ObsidionWalletTest | null = null
  private contractService: ContractService | null = null
  private fpcService: FPCService | null = null
  private bridgingService: FeeJuiceBridgingService | null = null
  // private accountManager: AccountManager | null = null
  private account: AccountManager | null = null
  private isInitialized = false
  private testSponsorFPCMethod: SponsoredFeePaymentMethod | null = null
  private testAccount: AccountWithSecretKey | null = null

  private constructor() {}

  public static getInstance(): FeeWallet {
    if (!FeeWallet.instance) {
      FeeWallet.instance = new FeeWallet()
    }
    return FeeWallet.instance
  }

  /**
   * Initialize the wallet and services
   */
  public async initialize(): Promise<void> {
    if (this.isInitialized) {
      logger.debug("FeeWallet already initialized")
      return
    }

    try {
      logger.log("Initializing FeeWallet...")

      // Create Aztec node and PXE clients
      const node = createAztecNodeClient(SANDBOX_URL)
      this.wallet = await ObsidionWalletTest.create(node)

      logger.log("Connected to Aztec node and PXE for FeeWallet")

      const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"
      const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")

      // clear the contract service instance if exits
      ContractService.resetInstance()

      this.contractService = ContractService.getInstance(
        storage,
        this.wallet.node,
        this.wallet.pxe,
        "sandbox",
        {
          useHardcodedArtifact: isLocalArtifact,
          useLocalArtifactForToken: isLocalArtifact,
        },
      )

      // TESTING
      //create test account to forward blocks
      //get the initial test accounts data
      const accountsData = await getInitialTestAccountsData()
      const accountManager = await this.wallet.createSchnorrAccount(
        accountsData[0].secret,
        accountsData[0].salt,
      )
      this.testAccount = await accountManager.getAccount()

      // TODO: TESTING
      const sponsoredFPCInstance = await getSponsoredFPCInstance()

      console.log("registering sponsored fpc contract...")
      await this.wallet.pxe.registerContract({
        instance: sponsoredFPCInstance,
        artifact: SponsoredFPCContractArtifact,
      })

      this.testSponsorFPCMethod = await getSponsoredFeePaymentMethod(this.wallet.pxe)

      // set sponsored fpc as fpc so wallet.getDefaultPaymentOptions() uses obsidion deployer fpc.
      await this.contractService.setContractAddress(
        DEFAULT_CONTRACTS.obsidionDeployerFPC,
        sponsoredFPCInstance.address,
      )

      // Initialize the service account
      if (!SERVICE_AZTEC_PRIVATE_KEY) {
        throw new Error("SERVICE_AZTEC_PRIVATE_KEY not configured")
      }

      /////////////////////////////////////////
      // create testing account
      this.account = await this.wallet.createSchnorrAccount(
        Fr.fromHexString(SERVICE_AZTEC_PRIVATE_KEY),
        0n,
      )

      // Initialize FPCService
      this.fpcService = FPCService.getInstance(this.wallet, this.contractService)
      logger.log("FPCService for FeeWallet initialized")

      // Initialize FeeJuiceBridgingService
      const l1Client = FeeJuiceBridgingService.createL1ClientFromMnemonic(
        SERVICE_MNEMONIC,
        SERVICE_HD_INDEX,
        L1_RPC_URL,
        CHAIN_ID,
      )

      this.bridgingService = FeeJuiceBridgingService.getInstance(
        this.wallet,
        l1Client,
        L1_RPC_URL,
        CHAIN_ID,
      )

      this.isInitialized = true
      logger.log("FeeWallet initialization complete")
    } catch (error) {
      logger.error("Failed to initialize FeeWallet:", error)
      throw error
    }
  }

  public getWallet(): ObsidionWallet {
    if (!this.wallet) {
      throw new Error("FeeWallet not initialized. Call initialize() first.")
    }
    return this.wallet
  }

  public getContractService(): ContractService {
    if (!this.contractService) {
      throw new Error("WalletService not initialized. Call initialize() first.")
    }
    return this.contractService
  }

  public getFPCService(): FPCService {
    if (!this.fpcService) {
      throw new Error("WalletService not initialized. Call initialize() first.")
    }
    return this.fpcService
  }

  public getBridgingService(): FeeJuiceBridgingService {
    if (!this.bridgingService) {
      throw new Error("WalletService not initialized. Call initialize() first.")
    }
    return this.bridgingService
  }

  public async getAccount() {
    return this.account
  }

  public getTestAccount(): AccountWithSecretKey {
    if (!this.testAccount) {
      throw new Error("Test account not found")
    }
    return this.testAccount
  }
}

// // Initialize the service on startup
// const feeWallet = FeeWallet.getInstance()
// feeWallet.initialize().catch((error) => {
//   logger.error("Failed to initialize FeeWallet on startup:", error)
//   process.exit(1)
// })

// export { feeWallet }
