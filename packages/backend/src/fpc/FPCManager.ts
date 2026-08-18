import { Fr, Fq } from "@aztec/aztec.js/fields"
import { createLogger } from "@aztec/foundation/log"
import { Account, BaseAccount } from "@aztec/aztec.js/account"
import { DeployOptions, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  NodeContractServiceStorage,
  TESTNET_TIMEOUT,
  CONTRACT_SERVICE_VERSION,
  ContractService,
  Network,
  createNode,
} from "@obsidion/sdk"
import {
  ANVIL_TEST_MNEMONIC,
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
  AZTEC_NODE_API_KEY,
} from "@obsidion/core/constants"
import { FPCDeployer, RegisteredFPC } from "./FPCDeployer.js"
import { FeeJuiceBridgeHandler } from "./FeeJuiceBridgeHandler.js"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"

export const SANDBOX_URL = AZTEC_NODE_URL

const logger = createLogger("FPCManager")

/** Fixed amount of fee juice to fund the Sponsored FPC */
const SPONSOR_FPC_FEE_JUICE_AMOUNT = 1000n * 10n ** 18n
/** Minimum balance threshold - skip funding if above this */
const MIN_BALANCE_THRESHOLD = 100n * 10n ** 18n

/**
 * FPCManager - A dedicated wallet service for deploying and managing FPCs
 *
 * This service orchestrates:
 * - SponsorFPC contract deployment
 * - Fee juice bridging and claiming
 * - Balance management
 *
 * Can be used in two ways:
 * 1. Direct construction with dependencies (preferred for index.ts)
 * 2. FPCManager.create() factory for standalone scripts
 */
export class FPCManager {
  private wallet: ObsidionWalletBackend
  private contractService: ContractService | null = null
  private fpcService: FPCDeployer
  private bridgingService: FeeJuiceBridgeHandler
  private adminAccount: Account
  private sponsoredFPCAddress: AztecAddress | null = null

  /**
   * Create a FPCManager with explicit dependencies (preferred for index.ts)
   */
  constructor(
    wallet: ObsidionWalletBackend,
    fpcService: FPCDeployer,
    bridgingService: FeeJuiceBridgeHandler,
    adminAccount: Account,
    contractService?: ContractService,
  ) {
    this.wallet = wallet
    this.fpcService = fpcService
    this.bridgingService = bridgingService
    this.adminAccount = adminAccount
    this.contractService = contractService ?? null
  }

  /**
   * Create and initialize a new FPCManager instance (for standalone scripts)
   * This is the factory method for scripts that need to create everything from scratch
   */
  public static async create(options?: {
    nodeUrl?: string
    l1RpcUrl?: string
    l1ChainId?: number
    mnemonic?: string
    hdIndex?: number
    adminSecretKey?: Fr
    adminSalt?: Fr
    adminSigningKey?: Fq
    sponsoredFpcAddress?: string
    /** Override PXE dataDirectory. Tests pass a unique suffix to avoid sharing
     * LMDB across test files. Prod leaves undefined so restarts reuse the cache. */
    dataDirectory?: string
  }): Promise<FPCManager> {
    const SECRET_KEY = options?.adminSecretKey?.toString() || process.env.ADMIN_SECRET_KEY
    if (!SECRET_KEY) {
      throw new Error("adminSecretKey or ADMIN_SECRET_KEY environment variable is required")
    }

    logger.info("Initializing FPCManager with Schnorr admin account...")

    // 1. Create Aztec node and wallet
    const nodeUrl = options?.nodeUrl || SANDBOX_URL
    const node = createNode(nodeUrl, AZTEC_NODE_API_KEY)
    const wallet = await ObsidionWalletBackend.create(
      node,
      options?.dataDirectory ? { dataDirectory: options.dataDirectory } : undefined,
    )
    logger.info("Connected to Aztec node")

    // 2. Initialize ContractService
    const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX)
    const contractService = ContractService.getInstance(
      storage,
      wallet.node,
      wallet.pxe,
      Network.SANDBOX,
      {
        useHardcodedArtifact: isLocalArtifact,
      },
    )
    logger.info("ContractService initialized")

    // 3. Initialize FPCDeployer first (needed for registering Aztec's FPC)
    const fpcService = new FPCDeployer(wallet, contractService)
    logger.info("FPCDeployer initialized")

    // 4. Register Aztec's sponsored FPC for fee payment (needed for admin account deployment)
    logger.info("Registering Aztec's sponsored FPC for bootstrapping...")
    const sponsoredPaymentMethod = await fpcService.registerAndGetExistingSponsoredFPC(
      options?.sponsoredFpcAddress,
    )
    if (options?.sponsoredFpcAddress) {
      wallet.setOwnSponsorFPCAddress(AztecAddress.fromStringUnsafe(options.sponsoredFpcAddress))
    } else {
      const { getSponsoredFPCInstance } = await import("@obsidion/sdk")
      const sponsoredFPCInstance = await getSponsoredFPCInstance()
      wallet.setOwnSponsorFPCAddress(sponsoredFPCInstance.address)
    }
    logger.info("Aztec's sponsored FPC registered")

    // 5. Create Schnorr admin account
    logger.info("Creating Schnorr admin account...")
    const secretKey = Fr.fromHexString(SECRET_KEY)
    const salt = options?.adminSalt ?? Fr.ONE
    const signingKey = options?.adminSigningKey ?? Fq.random()

    const { account: adminAccount } = await wallet.createAdminAccount(
      secretKey,
      salt,
      signingKey,
      sponsoredPaymentMethod,
    )
    logger.info(`Admin account: ${adminAccount.getAddress().toString()}`)

    // 6. Initialize FeeJuiceBridgeHandler
    const l1RpcUrl = options?.l1RpcUrl || L1_RPC_URL.LOCAL
    const l1ChainId = options?.l1ChainId || L1_CHAIN_ID.LOCAL
    const mnemonic = options?.mnemonic || ANVIL_TEST_MNEMONIC
    const hdIndex = options?.hdIndex || 0

    const l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
      mnemonic,
      hdIndex,
      l1RpcUrl,
      l1ChainId,
    )
    const bridgingService = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, l1ChainId)
    logger.info("FeeJuiceBridgeHandler initialized")

    return new FPCManager(wallet, fpcService, bridgingService, adminAccount, contractService)
  }

  /**
   * Deploy our own Sponsored FPC with full funding flow
   */
  async deploySponsoredFPCWithFunding(options: {
    network: Network
    existingSponsoredPaymentMethod?: FeePaymentMethod
    feeJuiceAmount?: bigint
    minBalanceThreshold?: bigint
    bridgeTimeoutSeconds?: number
  }): Promise<RegisteredFPC> {
    const {
      network,
      existingSponsoredPaymentMethod,
      feeJuiceAmount = SPONSOR_FPC_FEE_JUICE_AMOUNT,
      minBalanceThreshold = MIN_BALANCE_THRESHOLD,
      bridgeTimeoutSeconds = 120,
    } = options

    const isSandbox = network === Network.SANDBOX
    const adminAddress = this.adminAccount.getAddress()

    logger.info("📦 Deploying our own Sponsored FPC with funding...")
    logger.info(`   Network: ${network}`)
    logger.info(`   Admin: ${adminAddress.toString()}`)
    logger.info(`   Fee juice amount: ${feeJuiceAmount}`)

    // Step 1: Deploy our own Sponsored FPC
    logger.info("\n🚀 Step 1: Deploying our Sponsored FPC...")

    const deployOptions: SendInteractionOptions = { from: adminAddress }
    if (existingSponsoredPaymentMethod) {
      deployOptions.fee = { paymentMethod: existingSponsoredPaymentMethod }
    }

    const ourFPC = await this.fpcService.deploySponsoredFPC(adminAddress, deployOptions)
    this.sponsoredFPCAddress = ourFPC.address
    logger.info(`   Our FPC deployed at: ${ourFPC.address.toString()}`)

    // Check if FPC already has sufficient balance
    const currentBalance = await this.bridgingService.getL2Balance(ourFPC.address, adminAddress)
    logger.info(`   Current FPC balance: ${currentBalance}`)

    if (currentBalance >= minBalanceThreshold) {
      logger.info(
        `   ✅ FPC already has sufficient balance (>= ${minBalanceThreshold}), skipping bridge and claim`,
      )
    } else {
      // Step 2: Bridge fee juice to our FPC
      logger.info(`\n💰 Step 2: Bridging ${feeJuiceAmount} fee juice to our FPC...`)
      // Block-advancer account is sandbox-only (tx-driven sequencer). Testnet/mainnet
      // sequencers advance on a wall clock — passing an account there wrongly runs
      // waitForSandboxL1ToL2Message → sendEmptyTx → "SponsoredFPC not deployed."
      const bridgeResult = await this.bridgingService.bridge(
        feeJuiceAmount,
        ourFPC.address,
        isSandbox,
        bridgeTimeoutSeconds,
        isSandbox ? this.adminAccount : undefined,
      )
      logger.info(`   Bridge result: messageHash=${bridgeResult.messageHash}`)

      // Step 3: Claim fee juice for our FPC
      logger.info("\n💰 Step 3: Claiming fee juice for our FPC...")
      await this.bridgingService.claim(
        bridgeResult,
        ourFPC.address,
        adminAddress,
        false,
        existingSponsoredPaymentMethod,
      )
    }

    const fpcBalance = await this.bridgingService.getL2Balance(ourFPC.address, adminAddress)
    logger.info(`   Our FPC balance: ${fpcBalance}`)

    logger.info("\n✅ Our Sponsored FPC deployment complete!")

    // Set our FPC address in the wallet so subsequent deployments use it
    this.wallet.setOwnSponsorFPCAddress(ourFPC.address)

    return ourFPC
  }

  /**
   * Deploy Sponsored FPC without funding (for sandbox where fee juice is free)
   */
  async deploySponsoredFPC(deployOptions?: DeployOptions): Promise<RegisteredFPC> {
    const adminAddress = this.adminAccount.getAddress()
    const ourFPC = await this.fpcService.deploySponsoredFPC(adminAddress, deployOptions)
    this.sponsoredFPCAddress = ourFPC.address
    return ourFPC
  }

  /**
   * Bridge and claim fee juice to the admin account
   */
  async getFeeJuiceAndDeploy(
    amount: bigint,
    isSandbox: boolean,
    recipientAddress?: AztecAddress,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<bigint> {
    const adminAddress = this.adminAccount.getAddress()

    const recipient = recipientAddress ?? adminAddress
    logger.info(`Bridging ${amount} fee juice to admin account ${adminAddress.toString()}...`)

    const bridgeResult = await this.bridgingService.bridge(
      amount,
      recipient,
      isSandbox,
      undefined,
      isSandbox ? this.adminAccount : undefined,
    )

    logger.info(`Bridge complete, claiming fee juice...`)

    // Claim the bridged fee juice to the admin account
    await this.bridgingService.claim(bridgeResult, recipient, adminAddress, false, feePaymentMethod)

    const balance = await this.bridgingService.getL2Balance(adminAddress, adminAddress)
    logger.info(`Admin account L2 balance after claim: ${balance}`)

    return balance
  }

  /**
   * Top up an existing Sponsored FPC with fee juice
   */
  async topFPCWithFeeJuice(
    amount: bigint,
    fpcAddress: AztecAddress,
    isSandbox: boolean,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<bigint> {
    if (!this.sponsoredFPCAddress) {
      throw new Error("Sponsored FPC not deployed. Call deploySponsoredFPC first.")
    }

    const adminAddress = this.adminAccount.getAddress()

    const bridgeResult = await this.bridgingService.bridge(
      amount,
      fpcAddress,
      isSandbox,
      undefined,
      isSandbox ? this.adminAccount : undefined,
    )

    await this.bridgingService.claim(
      bridgeResult,
      fpcAddress,
      adminAddress,
      false,
      feePaymentMethod,
    )

    return this.bridgingService.getL2Balance(fpcAddress, adminAddress)
  }

  /**
   * Get the current balance of a Sponsored FPC
   */
  async getFPCBalance(fpcAddress: AztecAddress): Promise<bigint> {
    return this.bridgingService.getL2Balance(fpcAddress, this.adminAccount.getAddress())
  }

  /**
   * Deploy the ObsidionFPC contract and fund it with fee juice.
   *
   * @param certChainVkeyHash - App Attest cert-chain verification key hash to trust
   * @param certChainRootCaHash - App Attest root CA hash to trust
   * @param options - Deployment and funding options
   * @returns Deployed FPC contract details
   */
  async deployAndFundObsidionFPC(
    certChainVkeyHash: Fr,
    certChainRootCaHash: Fr,
    options: {
      network: Network
      existingSponsoredPaymentMethod?: FeePaymentMethod
      feeJuiceAmount?: bigint
      minBalanceThreshold?: bigint
      bridgeTimeoutSeconds?: number
    },
  ): Promise<RegisteredFPC> {
    const {
      network,
      existingSponsoredPaymentMethod,
      feeJuiceAmount = SPONSOR_FPC_FEE_JUICE_AMOUNT,
      minBalanceThreshold = MIN_BALANCE_THRESHOLD,
      bridgeTimeoutSeconds = 120,
    } = options

    const isSandbox = network === Network.SANDBOX
    const adminAddress = this.adminAccount.getAddress()

    logger.info("Deploying ObsidionFPC with funding...")

    const deployOptions: SendInteractionOptions = { from: adminAddress }
    if (existingSponsoredPaymentMethod) {
      deployOptions.fee = { paymentMethod: existingSponsoredPaymentMethod }
    }

    const fpc = await this.fpcService.deployObsidionFPC(
      adminAddress,
      certChainVkeyHash,
      certChainRootCaHash,
      adminAddress,
      deployOptions,
    )
    logger.info(`ObsidionFPC deployed at: ${fpc.address.toString()}`)

    const currentBalance = await this.bridgingService.getL2Balance(fpc.address, adminAddress)
    if (currentBalance >= minBalanceThreshold) {
      logger.info(`ObsidionFPC already has sufficient balance (${currentBalance})`)
    } else {
      logger.info(`Bridging ${feeJuiceAmount} fee juice to ObsidionFPC...`)
      const bridgeResult = await this.bridgingService.bridge(
        feeJuiceAmount,
        fpc.address,
        isSandbox,
        bridgeTimeoutSeconds,
        isSandbox ? this.adminAccount : undefined,
      )

      await this.bridgingService.claim(
        bridgeResult,
        fpc.address,
        adminAddress,
        false,
        existingSponsoredPaymentMethod,
      )
    }

    const fpcBalance = await this.bridgingService.getL2Balance(fpc.address, adminAddress)
    logger.info(`ObsidionFPC balance: ${fpcBalance}`)

    return fpc
  }

  /**
   * Deploy the PasswordFPC contract and fund it with fee juice.
   *
   * The password gates *who* may pay fees; the contract also enforces a generous per-tx
   * `max_fee` ceiling (see FPCDeployer.deployPasswordFPC). The password is immutable once
   * deployed, so deploy with the intended secret — a wrong value means redeploy.
   *
   * @param password - The fee-payment password (str<31>, high-entropy secret)
   * @param options - Deployment and funding options (incl. optional `maxFeeCap`)
   * @returns Deployed FPC contract details
   */
  async deployAndFundPasswordFPC(
    password: string,
    options: {
      network: Network
      existingSponsoredPaymentMethod?: FeePaymentMethod
      feeJuiceAmount?: bigint
      minBalanceThreshold?: bigint
      bridgeTimeoutSeconds?: number
      maxFeeCap?: bigint
    },
  ): Promise<RegisteredFPC> {
    const {
      network,
      existingSponsoredPaymentMethod,
      feeJuiceAmount = SPONSOR_FPC_FEE_JUICE_AMOUNT,
      minBalanceThreshold = MIN_BALANCE_THRESHOLD,
      bridgeTimeoutSeconds = 120,
      maxFeeCap,
    } = options

    const isSandbox = network === Network.SANDBOX
    const adminAddress = this.adminAccount.getAddress()

    logger.info("Deploying PasswordFPC with funding...")

    const deployOptions: SendInteractionOptions = { from: adminAddress }
    if (existingSponsoredPaymentMethod) {
      deployOptions.fee = { paymentMethod: existingSponsoredPaymentMethod }
    }

    const fpc = await this.fpcService.deployPasswordFPC(
      adminAddress,
      password,
      deployOptions,
      maxFeeCap,
    )
    logger.info(`PasswordFPC deployed at: ${fpc.address.toString()}`)

    const currentBalance = await this.bridgingService.getL2Balance(fpc.address, adminAddress)
    if (currentBalance >= minBalanceThreshold) {
      logger.info(`PasswordFPC already has sufficient balance (${currentBalance})`)
    } else {
      logger.info(`Bridging ${feeJuiceAmount} fee juice to PasswordFPC...`)
      const bridgeResult = await this.bridgingService.bridge(
        feeJuiceAmount,
        fpc.address,
        isSandbox,
        bridgeTimeoutSeconds,
        isSandbox ? this.adminAccount : undefined,
      )

      await this.bridgingService.claim(
        bridgeResult,
        fpc.address,
        adminAddress,
        false,
        existingSponsoredPaymentMethod,
      )
    }

    const fpcBalance = await this.bridgingService.getL2Balance(fpc.address, adminAddress)
    logger.info(`PasswordFPC balance: ${fpcBalance}`)

    return fpc
  }

  /**
   * Deploy ClaimFPC and top it up with fee juice. Unlike the token-accepting FPCs it never earns
   * anything back, so its balance is pure subsidy — size `feeJuiceAmount` to the campaign.
   */
  async deployAndFundClaimFPC(
    password: string,
    config: unknown,
    options: {
      network: Network
      /** L1 portal of the oxide generation this config binds — selects the per-portal pin. */
      portal?: string
      existingSponsoredPaymentMethod?: FeePaymentMethod
      feeJuiceAmount?: bigint
      minBalanceThreshold?: bigint
      bridgeTimeoutSeconds?: number
    },
  ): Promise<RegisteredFPC> {
    const {
      network,
      portal,
      existingSponsoredPaymentMethod,
      feeJuiceAmount = SPONSOR_FPC_FEE_JUICE_AMOUNT,
      minBalanceThreshold = MIN_BALANCE_THRESHOLD,
      bridgeTimeoutSeconds = 120,
    } = options

    const isSandbox = network === Network.SANDBOX
    const adminAddress = this.adminAccount.getAddress()

    logger.info("Deploying ClaimFPC with funding...")

    // ONE resolved payment method has to cover both legs: the deploy and the fee-juice claim that
    // funds the new FPC below. Each is its own tx, and a bare `{ from }` REPLACES the wallet's send
    // defaults rather than merging into them, so either leg left without one bills the admin, who
    // holds no fee juice. Past bootstrap the wallet's default IS the funded sponsorFPC; an
    // explicitly passed bootstrap payer wins, and mainnet's direct-fee-juice mode yields none
    // (correctly — there the admin pays from its own bridged balance).
    const paymentMethod =
      existingSponsoredPaymentMethod ??
      (await this.wallet.getDefaultSendOptions(adminAddress)).fee?.paymentMethod

    const deployOptions: SendInteractionOptions = paymentMethod
      ? { from: adminAddress, fee: { paymentMethod } }
      : { from: adminAddress }

    const fpc = await this.fpcService.deployClaimFPC(
      adminAddress,
      password,
      config,
      network,
      deployOptions,
      portal,
    )
    logger.info(`ClaimFPC deployed at: ${fpc.address.toString()}`)

    const currentBalance = await this.bridgingService.getL2Balance(fpc.address, adminAddress)
    if (currentBalance >= minBalanceThreshold) {
      logger.info(`ClaimFPC already has sufficient balance (${currentBalance})`)
    } else {
      logger.info(`Bridging ${feeJuiceAmount} fee juice to ClaimFPC...`)
      const bridgeResult = await this.bridgingService.bridge(
        feeJuiceAmount,
        fpc.address,
        isSandbox,
        bridgeTimeoutSeconds,
        isSandbox ? this.adminAccount : undefined,
      )

      await this.bridgingService.claim(
        bridgeResult,
        fpc.address,
        adminAddress,
        false,
        paymentMethod,
      )
    }

    logger.info(
      `ClaimFPC balance: ${await this.bridgingService.getL2Balance(fpc.address, adminAddress)}`,
    )
    return fpc
  }

  /**
   * Get the deployed Sponsored FPC address
   */
  getSponsoredFPCAddress(): AztecAddress {
    if (!this.sponsoredFPCAddress) {
      throw new Error("Sponsored FPC not deployed. Call deploySponsoredFPC first.")
    }
    return this.sponsoredFPCAddress
  }

  /**
   * Get the admin/deployer account
   */
  getDeployerAccount(): Account {
    return this.adminAccount
  }

  /**
   * Alias for getDeployerAccount (for backward compatibility)
   */
  getAdminAccount(): Account {
    return this.adminAccount
  }

  /**
   * Get the wallet instance
   */
  getWallet(): ObsidionWalletBackend {
    return this.wallet
  }

  /**
   * Get the FPC service
   */
  getFPCDeployer(): FPCDeployer {
    return this.fpcService
  }

  /**
   * Get the bridging service
   */
  getBridgeHandler(): FeeJuiceBridgeHandler {
    return this.bridgingService
  }

  /**
   * Get the contract service (may be null if not created via factory)
   */
  getContractService(): ContractService {
    if (!this.contractService) {
      throw new Error(
        "ContractService not available. Use FPCManager.create() for full initialization.",
      )
    }
    return this.contractService
  }

  /**
   * Check if wallet is ready (always true for constructor-based initialization)
   */
  isReady(): boolean {
    return true
  }
}
