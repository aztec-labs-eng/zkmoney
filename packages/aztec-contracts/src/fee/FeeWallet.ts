import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import { createLogger } from "@aztec/foundation/log"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { ContractService } from "../services/contractService/ContractService.js"
import { FPCService, RegisteredFPC } from "../services/FPCService.js"
import { FeeJuiceBridgingService } from "../services/FeeJuiceBridgingService.js"
import { ObsidionDeployerFPCContractClass } from "../services/ObsidionDeployerFPCContractClass.js"
import {
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
} from "../services/contractService/constants.js"
import { OBSIDION_DEPLOYER_SECRET_KEY } from "./fpcDeployer.js"
import { NodeContractServiceStorage } from "../services/index.js"
import { Contract, DeployMethod } from "@aztec/aztec.js/contracts"
import assert from "assert"
import { FeeJuicePaymentMethodWithClaim } from "@aztec/aztec.js/fee"
import { TESTNET_TIMEOUT } from "../utils/constants.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

export const SANDBOX_URL = "http://localhost:8080"

const logger = createLogger("FeeWallet")

/**
 * FeeWallet - A dedicated wallet service for deploying and managing FPCs
 *
 * This service uses ObsidionDeployerFPC as its sole account to deploy:
 * - SponsorFPC contracts
 * - Normal FPC contracts (USDC, EURC, etc.)
 * - Other infrastructure contracts
 *
 * The ObsidionDeployerFPC account is a special account contract that combines
 * account functionality with fee payment capabilities.
 */
export class FeeWallet {
  private static instance: FeeWallet | null = null
  private wallet: ObsidionWallet | null = null
  private contractService: ContractService | null = null
  private fpcService: FPCService | null = null
  private bridgingService: FeeJuiceBridgingService | null = null
  private accountManager: AccountManager | null = null
  private obsidionDeployerFPC: AccountWithSecretKey | null = null
  private obsidionDeployerFPCSigningKey: string | null = null
  private isInitialized = false
  private signingKey: Fq | null = null
  private secretKey: Fr | null = null
  private deployMethod: DeployMethod | null = null
  private deployAddress: AztecAddress | null = null
  private hasDeployed = false

  private constructor() {}

  public static getInstance(): FeeWallet {
    if (!FeeWallet.instance) {
      FeeWallet.instance = new FeeWallet()
    }
    return FeeWallet.instance
  }

  /**
   * Initialize the FeeWallet with ObsidionDeployerFPC account
   *
   * This creates:
   * 1. ObsidionWallet instance
   * 2. ContractService for managing contract artifacts
   * 3. ObsidionDeployerFPC account (the sole account for this wallet)
   * 4. FPCService for deploying and managing FPCs
   * 5. FeeJuiceBridgingService for L1<->L2 fee juice bridging
   */
  public async initialize(options?: {
    nodeUrl?: string
    l1RpcUrl?: string
    l1ChainId?: number
    mnemonic?: string
    hdIndex?: number
  }): Promise<void> {
    if (this.isInitialized) {
      logger.info("FeeWallet already initialized")
      return
    }

    try {
      logger.info("Initializing FeeWallet with ObsidionDeployerFPC...")

      // 1. Create Aztec node and wallet
      const nodeUrl = options?.nodeUrl || SANDBOX_URL
      const node = createAztecNodeClient(nodeUrl)
      this.wallet = await ObsidionWallet.create(node)

      logger.info("Connected to Aztec node")

      // 2. Initialize ContractService
      const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"
      const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")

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

      logger.info("ContractService initialized")

      // 3. Create ObsidionDeployerFPC account
      logger.info("Creating ObsidionDeployerFPC account...")

      await this.getFeeDeployerFPCDeployMethod()

      // 4. Initialize FPCService
      this.fpcService = FPCService.getInstance(this.wallet, this.contractService)
      logger.info("FPCService initialized")

      // 5. Initialize FeeJuiceBridgingService
      const l1RpcUrl = options?.l1RpcUrl || "http://localhost:8545"
      const l1ChainId = options?.l1ChainId || 31337
      const mnemonic =
        options?.mnemonic || "test test test test test test test test test test test junk"
      const hdIndex = options?.hdIndex || 0

      const l1Client = FeeJuiceBridgingService.createL1ClientFromMnemonic(
        mnemonic,
        hdIndex,
        l1RpcUrl,
        l1ChainId,
      )

      this.bridgingService = FeeJuiceBridgingService.getInstance(
        this.wallet,
        l1Client,
        l1RpcUrl,
        l1ChainId,
      )

      logger.info("FeeJuiceBridgingService initialized")

      this.isInitialized = true
    } catch (error) {
      logger.error("Failed to initialize FeeWallet:", error)
      throw error
    }
  }

  public async getFeeDeployerFPCDeployMethod(): Promise<DeployMethod> {
    assert(this.wallet !== null, "Wallet not initialized")
    assert(this.contractService !== null, "Contract service not initialized")

    // Prevent calling this method more than once
    if (this.deployMethod && this.obsidionDeployerFPC) {
      logger.info("Fee deployer FPC already initialized, returning existing deploy method")
      return this.deployMethod
    }

    this.secretKey = Fr.fromHexString(OBSIDION_DEPLOYER_SECRET_KEY)
    if (!this.signingKey) {
      this.signingKey = Fq.random()
    }

    const accountContract = await ObsidionDeployerFPCContractClass.create(
      this.signingKey,
      this.wallet.node,
    )

    this.accountManager = await AccountManager.create(this.wallet, this.secretKey, accountContract)

    const artifact = await accountContract.getContractArtifact()

    // Register the contract with PXE
    await this.getWallet().registerContract(
      this.accountManager.getInstance(),
      artifact,
      this.secretKey,
    )

    this.obsidionDeployerFPC = await this.accountManager.getAccount()
    if (!this.obsidionDeployerFPC) {
      throw new Error("Account not found")
    }
    this.deployAddress = this.obsidionDeployerFPC.getAddress()
    console.log("obsidion deployer fpc account: ", this.deployAddress.toString())
    await this.wallet.setAccounts([this.obsidionDeployerFPC])

    //check stuff is initialized properly
    this.deployMethod = await this.accountManager.getDeployMethod()

    await this.getContractService().setContractAddress(
      DEFAULT_CONTRACTS.obsidionDeployerFPC,
      this.obsidionDeployerFPC.getAddress(),
    )
    return this.deployMethod
  }

  public async getFeeJuiceAndDeploy(
    amount: bigint,
    test: boolean,
    testAccount?: BaseAccount, // this is only needed for testing
  ): Promise<any> {
    //DeployTxReceipt<Contract>, cant import the type
    assert(this.bridgingService, "bridging service not initialised")
    assert(this.accountManager, "account manager not initialised")
    assert(this.deployAddress, "deploy address not initialised")

    // Prevent calling this method more than once
    if (this.hasDeployed) {
      throw new Error(
        "getFeeJuiceAndDeploy can only be called once. Account has already been deployed.",
      )
    }

    const deployMethod = await this.accountManager.getDeployMethod()

    const bridge = await this.bridgingService.bridge(
      amount,
      this.deployAddress,
      test,
      undefined,
      testAccount,
    )
    console.log("bridge result: ", bridge)

    //deploy with the claim!!
    const sendoptions = await this.bridgingService.createFeePaymentMethodWithClaim({
      sender: this.deployAddress,
      bridgeResult: bridge,
      gasSettings: await this.fpcService?.getGasSettings(),
    })

    const sentTx = deployMethod.send({
      ...sendoptions,
      skipClassPublication: false,
      skipInstancePublication: false,
    })

    const tx = await sentTx.wait({
      timeout: TESTNET_TIMEOUT,
    })

    // Mark as deployed
    this.hasDeployed = true
    logger.info("ObsidionDeployerFPC successfully deployed")

    return tx
  }

  public async deploySponsoredFPC(): Promise<RegisteredFPC> {
    assert(this.deployAddress, "deploy address not initialised")
    assert(this.accountManager, "account manager not initialised")
    assert(this.deployMethod, "deploy method not initialised")
    assert(this.hasDeployed, "account has not been deployed")

    const registeredFPC = await this.fpcService?.deploySponsoredFPC(this.deployAddress)
    if (!registeredFPC) {
      throw new Error("Failed to deploy sponsored FPC")
    }

    return registeredFPC
  }

  public async getSponsoredFPCAddress(): Promise<AztecAddress> {
    assert(this.fpcService, "fpc service not initialised")
    return this.fpcService.getSponsoredFPCAddress()
  }

  public async topSponsoredFPCWithFeeJuice(amount: bigint, test: boolean): Promise<bigint> {
    assert(this.fpcService, "fpc service not initialised")
    assert(this.deployAddress, "deploy address not initialised")
    assert(this.accountManager, "account manager not initialised")
    assert(this.deployMethod, "deploy method not initialised")
    assert(this.hasDeployed, "account has not been deployed")
    assert(this.bridgingService, "bridging service not initialised")
    assert(this.obsidionDeployerFPC, "obsidion deployer fpc not initialised")

    const sponsoredFPCAddress = await this.getSponsoredFPCAddress()

    // start the bridge process with the sponosred fpc
    const feejuiceBalance = await this.bridgingService.bridgeAndClaim(
      amount,
      sponsoredFPCAddress,
      this.obsidionDeployerFPC?.getAddress(),
      test,
      undefined,
      this.obsidionDeployerFPC, // TODO: rethink this interface
    )
    return feejuiceBalance
  }

  /**
   * Reset the singleton instance (primarily for testing)
   */
  public static resetInstance(): void {
    FeeWallet.instance = null
  }

  /**
   * Get the ObsidionWallet instance
   */
  public getWallet(): ObsidionWallet {
    if (!this.wallet) {
      throw new Error("FeeWallet not initialized. Call initialize() first.")
    }
    return this.wallet
  }

  /**
   * Get the ContractService instance
   */
  public getContractService(): ContractService {
    if (!this.contractService) {
      throw new Error("FeeWallet not initialized. Call initialize() first.")
    }
    return this.contractService
  }

  /**
   * Get the FPCService instance
   */
  public getFPCService(): FPCService {
    if (!this.fpcService) {
      throw new Error("FeeWallet not initialized. Call initialize() first.")
    }
    return this.fpcService
  }

  /**
   * Get the FeeJuiceBridgingService instance
   */
  public getBridgingService(): FeeJuiceBridgingService {
    if (!this.bridgingService) {
      throw new Error("FeeWallet not initialized. Call initialize() first.")
    }
    return this.bridgingService
  }

  /**
   * Get the ObsidionDeployerFPC account
   * This is the sole account used by FeeWallet for all deployments
   */
  public getDeployerAccount(): AccountWithSecretKey {
    if (!this.obsidionDeployerFPC) {
      throw new Error("FeeWallet not initialized. Call initialize() first.")
    }
    return this.obsidionDeployerFPC
  }

  /**
   * Get the ObsidionDeployerFPC signing key
   */
  public getDeployerSigningKey(): string {
    if (!this.obsidionDeployerFPCSigningKey) {
      throw new Error("FeeWallet not initialized. Call initialize() first.")
    }
    return this.obsidionDeployerFPCSigningKey
  }

  /**
   * Check if FeeWallet is initialized
   */
  public isReady(): boolean {
    return this.isInitialized
  }
}
