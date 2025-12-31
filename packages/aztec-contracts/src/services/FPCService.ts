import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { FPCContract } from "../artifacts/FPC.js"
import { ContractService, FPCPaymentType, DEFAULT_CONTRACTS, FPC } from "./index.js"
import { ContractBase, DeployMethod, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { PrivateFeePaymentMethod } from "../fee/private_fee_payment_method.js"
import { PublicFeePaymentMethod } from "../fee/public_fee_payment_method.js"
import { ObsidionFeeJuicePaymentMethod } from "../fee/obsidion_feepayment_method.js"
import { Visibility } from "../utils/enums.js"
import { SponsorFPCContract } from "../artifacts/SponsorFPC.js"

/**
 * Registered FPC contract details
 */
export interface RegisteredFPC {
  /** FPC contract address */
  address: AztecAddress
  /** Asset (token) this FPC accepts */
  assetAddress: AztecAddress
  /** Payment type */
  paymentType: FPCPaymentType
  /** Contract instance */
  instance: ContractInstanceWithAddress
  /** Contract artifact */
  artifact: ContractArtifact
}

/**
 * Service for managing Fee Payment Contracts (FPCs)
 * Handles deployment, registration, and lookup of FPC contracts
 */
export class FPCService {
  private static instance: FPCService | null = null

  private constructor(private wallet: ObsidionWallet, private contractService: ContractService) {}

  /**
   * Get the singleton instance of FPCService
   */
  public static getInstance(
    wallet?: ObsidionWallet,
    contractService?: ContractService,
  ): FPCService {
    if (!FPCService.instance) {
      if (!wallet || !contractService) {
        throw new Error("First call to getInstance requires wallet and contractService parameters")
      }
      FPCService.instance = new FPCService(wallet, contractService)
    }
    return FPCService.instance
  }

  /**
   * Reset the singleton instance (primarily for testing)
   */
  public static resetInstance(): void {
    FPCService.instance = null
  }

  /**
   * Deploy a new FPC contract
   *
   * @param assetAddress - The asset (token) this FPC accepts for fee payments
   * @param deployerAddress - The owner/deployer of the FPC contract
   * @param paymentType - Payment type identifier (e.g., USDC, EURC), used for easy classification
   * @param deployOptions - Optional deployment options
   * @returns Deployed FPC contract details
   */
  async deployFPC(
    assetAddress: AztecAddress,
    deployerAddress: AztecAddress,
    paymentType: FPCPaymentType, // TODO: we could also fetch the ticker for the token here
    deployOptions?: SendInteractionOptions,
  ): Promise<RegisteredFPC> {
    // Get the FPC artifact from contract service
    const artifact = await this.contractService.getArtifactForContract("fpcContract")

    // Deploy the FPC contract
    const deployment = await FPCContract.deploy(
      this.wallet,
      artifact,
      assetAddress,
      deployerAddress,
    ).send(deployOptions || { from: deployerAddress })

    const fpc = await deployment.deployed()
    const fpcAddress = fpc.address

    console.log(
      `FPC deployed for ${paymentType}: ${fpcAddress.toString()} (asset: ${assetAddress.toString()})`,
    )

    // Get the contract instance
    const instance = await this.wallet.node.getContract(fpcAddress)
    if (!instance) {
      throw new Error(`Failed to get contract instance for FPC at ${fpcAddress.toString()}`)
    }

    // Register with PXE
    await this.wallet.pxe.registerContract({
      instance,
      artifact,
    })
    await this.wallet.pxe.registerContractClass(artifact)

    // Register with contract service for persistent storage
    await this.contractService.registerFPCAddress(paymentType, fpcAddress)

    // Return the FPC details (no need to store in-memory, ContractService handles persistence)
    return {
      address: fpcAddress,
      assetAddress,
      paymentType,
      instance,
      artifact,
    }
  }

  /**
   * Register an existing FPC contract
   *
   * @param paymentType - Payment type identifier
   * @param fpcAddress - Address of the existing FPC
   * @param assetAddress - Asset (token) address this FPC accepts
   */
  async registerExistingFPC(
    paymentType: FPCPaymentType,
    fpcAddress: AztecAddress,
    assetAddress: AztecAddress,
  ): Promise<RegisteredFPC> {
    // Get the FPC artifact
    const artifact = await this.contractService.getArtifactForContract("fpcContract")

    // Get the contract instance
    const instance = await this.wallet.node.getContract(fpcAddress)
    if (!instance) {
      throw new Error(`Failed to get contract instance for FPC at ${fpcAddress.toString()}`)
    }

    // Register with PXE
    await this.wallet.pxe.registerContract({
      instance,
      artifact,
    })
    await this.wallet.pxe.registerContractClass(artifact)

    // Register with contract service for persistent storage
    await this.contractService.registerFPCAddress(paymentType, fpcAddress)

    // Return the FPC details
    return {
      address: fpcAddress,
      assetAddress,
      paymentType,
      instance,
      artifact,
    }
  }

  /**
   * Get FPC address by payment type
   * Delegates to ContractService for persistent storage lookup
   *
   * @param paymentType - Payment type identifier (e.g., USDC, EURC)
   * @returns FPC address or undefined if not found
   */
  async getFPCAddress(paymentType: FPCPaymentType): Promise<AztecAddress | undefined> {
    return await this.contractService.getFPCContractAddress(paymentType)
  }

  /**
   * Get full FPC details by payment type
   * Fetches address from ContractService, then loads instance and artifact
   *
   * @param paymentType - Payment type identifier
   * @param sender - this is simulated, just for the sake of it :()
   * @returns Complete FPC details or undefined if not found
   */
  async getFPC(
    paymentType: FPCPaymentType,
    sender: AztecAddress,
  ): Promise<RegisteredFPC | undefined> {
    // Get FPC address from ContractService
    const fpcAddress = await this.contractService.getFPCContractAddress(paymentType)
    if (!fpcAddress) {
      return undefined
    }

    try {
      // Load artifact and instance
      const artifact = await this.contractService.getArtifactForContract("fpcContract")
      const instance = await this.wallet.node.getContract(fpcAddress)

      if (!instance) {
        console.warn(`FPC instance not found for ${paymentType} at ${fpcAddress.toString()}`)
        return undefined
      }

      // Get the accepted asset by calling the FPC contract
      const fpcContract = FPCContract.at(fpcAddress, artifact, this.wallet)
      const assetAddress = await fpcContract.methods.get_accepted_asset().simulate({
        from: sender,
      })

      return {
        address: fpcAddress,
        assetAddress,
        paymentType,
        instance,
        artifact,
      }
    } catch (error) {
      console.error(`Error loading FPC details for ${paymentType}:`, error)
      return undefined
    }
  }

  /**
   * Get the asset address accepted by an FPC
   *
   * @param paymentType - Payment type identifier
   * @returns Asset address or undefined if FPC not found
   */
  async getAssetAddress(
    paymentType: FPCPaymentType,
    sender: AztecAddress,
  ): Promise<AztecAddress | undefined> {
    const fpc = await this.getFPC(paymentType, sender)
    return fpc?.assetAddress
  }

  /**
   * Get FPC contract instance
   *
   * @param paymentType - Payment type identifier
   * @returns FPC contract instance or undefined if not found
   */
  async getFPCContract(paymentType: FPCPaymentType): Promise<FPCContract | undefined> {
    const fpcAddress = await this.getFPCAddress(paymentType)
    if (!fpcAddress) {
      return undefined
    }

    const artifact = await this.contractService.getArtifactForContract("fpcContract")
    return FPCContract.at(fpcAddress, artifact, this.wallet)
  }

  /**
   * Check if an FPC is registered for a payment type
   *
   * @param paymentType - Payment type identifier
   * @returns True if FPC exists in ContractService storage
   */
  async hasFPC(paymentType: FPCPaymentType): Promise<boolean> {
    const address = await this.getFPCAddress(paymentType)
    return address !== undefined
  }

  /**
   * Deploy a Sponsored FPC contract
   * This FPC pays fees in fee juice without requiring user payment
   *
   * @param deployerAddress - Address deploying the contract
   * @param deployOptions - Optional deployment options
   * @param noDeploy - If true, only compute the address without deploying
   * @returns Deployed Sponsored FPC contract details or just the address if noDeploy=true
   */
  async deploySponsoredFPC(
    deployerAddress: AztecAddress,
    deployOptions?: SendInteractionOptions,
  ): Promise<RegisteredFPC | DeployMethod<SponsorFPCContract>> {
    // Get the Sponsored FPC artifact from contract service
    const artifact = await this.contractService.getArtifactForContract("sponsorFPC")

    // Deploy the Sponsored FPC contract
    const deployment = SponsorFPCContract.deploy(this.wallet, artifact)

    const sponsorFpc = await deployment.send(deployOptions || { from: deployerAddress }).deployed()
    const sponsorFpcAddress = sponsorFpc.address

    console.log(`Sponsored FPC deployed: ${sponsorFpcAddress.toString()}`)

    // Get the contract instance
    const instance = await this.wallet.node.getContract(sponsorFpcAddress)
    if (!instance) {
      throw new Error(
        `Failed to get contract instance for Sponsored FPC at ${sponsorFpcAddress.toString()}`,
      )
    }

    // Register with PXE
    await this.wallet.pxe.registerContract({
      instance,
      artifact,
    })
    await this.wallet.pxe.registerContractClass(artifact)

    // Register with contract service for persistent storage
    await this.contractService.registerFPCAddress(FPCPaymentType.SPONSOR_FPC, sponsorFpcAddress)

    // Return the Sponsored FPC details
    return {
      address: sponsorFpcAddress,
      assetAddress: AztecAddress.ZERO, // Sponsored FPC doesn't accept any asset
      paymentType: FPCPaymentType.SPONSOR_FPC,
      instance,
      artifact,
    }
  }

  /**
   * Deploy a Sponsored FPC contract and claim fee juice in the same transaction
   * This is more efficient than deploying then claiming separately
   *
   * @param deployerAddress - Address deploying the contract
   * @param feePaymentOptions - Fee payment options that include the claim
   * @returns Deployed Sponsored FPC contract details
   */
  async deploySponsoredFPCWithClaim(
    fpcInstance: DeployMethod<SponsorFPCContract>,
    feePaymentOptions: SendInteractionOptions,
  ) {
    // Get the Sponsored FPC artifact from contract service

    const sponsorFpcAddress = (await fpcInstance.getInstance()).address
    console.log(`Sponsor FPC address: ${sponsorFpcAddress.toString()}`)

    // Create a deployment method using the instance's public keys to ensure it deploys to the same address
    const deployment = await fpcInstance.send(feePaymentOptions).deployed()

    // console.log(`Deploying Sponsored FPC with claim: ${deployment}`)

    // // Register with contract service for persistent storage
    // await this.contractService.registerFPCAddress(FPCPaymentType.SPONSOR_FPC, sponsorFpcAddress)

    // Return the Sponsored FPC details
    return {
      address: sponsorFpcAddress,
      paymentType: FPCPaymentType.SPONSOR_FPC,
      instance: await fpcInstance.getInstance(),
    }
  }

  /**
   * Get default gas settings
   * Helper for creating fee payment methods
   *
   * @returns Gas settings with current base fees * 1.5
   */
  async getGasSettings(): Promise<GasSettings> {
    return GasSettings.default({
      maxFeesPerGas: (await this.wallet.node.getCurrentBaseFees()).mul(1.5),
    })
  }

  /**
   * Create a sponsored fee payment method using the Sponsored FPC
   * This FPC pays fees in fee juice without requiring user payment
   * These live here and not in the wallet with the assumption the wallet will
   * always be available.
   *
   * @returns Sponsored fee payment method
   */
  async createSponsoredFeePaymentMethod(sender: AztecAddress): Promise<SendInteractionOptions> {
    const fpcAddress = await this.contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
    if (!fpcAddress) {
      throw new Error("Sponsored FPC address not found")
    }
    return {
      from: sender,
      fee: {
        paymentMethod: new ObsidionFeeJuicePaymentMethod(fpcAddress, await this.getGasSettings()),
      },
    }
  }

  /**
   * Create a fee payment method for a specific FPC payment type
   * Automatically selects private or public payment based on visibility
   *
   * @param visibility - Private or public fee payment
   * @param fpcPaymentType - FPC payment type (USDC, EURC, etc.)
   * @param sender - Address paying the fee
   * @param gasSettings - Optional custom gas settings
   * @returns Send interaction options with fee payment method configured
   */
  async createFeePaymentMethod(
    visibility: Visibility,
    fpcPaymentType: FPCPaymentType,
    sender: AztecAddress,
    gasSettings?: GasSettings,
  ): Promise<SendInteractionOptions> {
    const fpcAddress = await this.getFPCAddress(fpcPaymentType)
    if (!fpcAddress) {
      throw new Error(`FPC address not found for payment type: ${fpcPaymentType}`)
    }

    const gas = gasSettings || (await this.getGasSettings())

    let paymentMethod: FeePaymentMethod
    if (visibility === Visibility.PRIVATE) {
      paymentMethod = new PrivateFeePaymentMethod(fpcAddress, sender, this.wallet, gas)
    } else {
      paymentMethod = new PublicFeePaymentMethod(fpcAddress, sender, this.wallet, gas)
    }

    return {
      from: sender,
      fee: {
        paymentMethod,
      },
    }
  }
}
