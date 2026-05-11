import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import {
  FPCContract,
  FPCPaymentType,
  DEFAULT_CONTRACTS,
  SponsorFPCContract,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  getFPCContractName,
  ObsidionFPCContract,
  ObsidionWallet,
  ContractService,
  fetchAcceptedAsset,
  ObsidionFeeJuicePaymentMethod,
} from "@obsidion/sdk"
import { Fr } from "@aztec/aztec.js/fields"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
// Local sandbox uses Aztec's canonical SponsoredFPC (auto-deployed by
// `aztec start --local-network`).
import { SponsoredFPCContractArtifact as LocalSponsorFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
// Testnet has its own SponsorFPC pinned in this repo: after Aztec SDK bumps
// the canonical artifact's class id drifts, but the on-chain testnet instance
// still matches this pinned JSON. PXE's registerContract validates
// `hash(artifact) === instance.currentContractClassId`, so the artifact must
// match the deployment target.
import TestnetSponsorFPCArtifactJson from "../../../contracts/src/artifacts/target/sponsor_fpc/sponsor_fpc-SponsorFPC.json" with { type: "json" }
import { SponsoredFeePaymentMethod, type FeePaymentMethod } from "@aztec/aztec.js/fee"
import { GasSettings } from "@aztec/stdlib/gas"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import assert from "assert"

const TestnetSponsorFPCContractArtifact = loadContractArtifact(
  TestnetSponsorFPCArtifactJson as unknown as NoirCompiledContract,
)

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
 * Deployer for Fee Payment Contracts (FPCs)
 * Handles deployment, registration, and lookup of FPC contracts
 *
 * This class is intended for backend/admin use only.
 * Client apps should use ObsidionWallet.createSponsoredFeePaymentMethod() or
 * ObsidionWallet.createFeePaymentMethod() instead.
 */
export class FPCDeployer {
  private sponsoredFPCAddress: AztecAddress | null = null

  constructor(private wallet: ObsidionWalletBackend, private contractService?: ContractService) {}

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
    paymentType: FPCPaymentType,
    deployOptions?: SendInteractionOptions,
  ): Promise<RegisteredFPC> {
    // Get the FPC artifact from contract service
    assert(this.contractService, "Contract service is required")
    const artifact = await this.contractService.getArtifactForContract("fpcContract")
    console.log("artifact:")

    // Deploy the FPC contract
    const deployment = await FPCContract.deploy(
      this.wallet,
      artifact,
      assetAddress,
      deployerAddress,
    ).send(deployOptions || { from: deployerAddress })

    console.log("deployment:")

    const fpcAddress = deployment.contract.address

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
    const fpcContractName = getFPCContractName(paymentType)
    await this.contractService.setContractAddress(fpcContractName, fpcAddress)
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
    assert(this.contractService, "Contract service is required")
    const fpcContractName = getFPCContractName(paymentType)
    const fpcAddress = await this.contractService.getContractAddress(fpcContractName)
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
      // TODO: make this for public too
      const assetAddress = await fetchAcceptedAsset(this.wallet, fpcAddress, sender)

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
   * Deploy a Sponsored FPC contract
   * This FPC pays fees in fee juice without requiring user payment
   *
   * @param deployerAddress - Address deploying the contract
   * @param deployOptions - Optional deployment options
   * @returns Deployed Sponsored FPC contract details
   */
  async deploySponsoredFPC(
    deployerAddress: AztecAddress,
    deployOptions?: SendInteractionOptions,
  ): Promise<RegisteredFPC> {
    assert(this.contractService, "Contract service is required")
    // Use hardcoded artifact from Aztec's noir-contracts.js (standard contract)
    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)

    // Deploy the Sponsored FPC contract
    const deployment = SponsorFPCContract.deploy(this.wallet, artifact)

    const { contract } = await deployment.send(deployOptions || { from: deployerAddress })
    this.sponsoredFPCAddress = contract.address

    // Get the contract instance
    const instance = await this.wallet.node.getContract(this.sponsoredFPCAddress)
    if (!instance) {
      throw new Error(
        `Failed to get contract instance for Sponsored FPC at ${this.sponsoredFPCAddress.toString()}`,
      )
    }

    // Register with PXE
    await this.wallet.pxe.registerContract({
      instance,
      artifact,
    })
    await this.wallet.pxe.registerContractClass(artifact)

    // Register with contract service for persistent storage
    await this.contractService.setContractAddress(
      DEFAULT_CONTRACTS.sponsorFPC,
      this.sponsoredFPCAddress,
    )

    // Return the Sponsored FPC details
    return {
      address: this.sponsoredFPCAddress,
      assetAddress: AztecAddress.ZERO, // Sponsored FPC doesn't accept any asset
      paymentType: FPCPaymentType.SPONSOR_FPC,
      instance,
      artifact,
    }
  }

  public async getSponsoredFPCAddress(): Promise<AztecAddress> {
    if (!this.sponsoredFPCAddress) {
      throw new Error("Sponsored FPC address not found")
    }
    return this.sponsoredFPCAddress
  }

  /**
   * Deploy a FPCMultiAsset contract
   *
   * This FPC accepts per-quote asset selection with Schnorr signature verification.
   * The operator signs quotes binding (asset, amounts, expiry, user).
   *
   * @param operatorAddress - The operator who receives token payments
   * @param operatorPubkeyX - Operator's Grumpkin public key x coordinate
   * @param operatorPubkeyY - Operator's Grumpkin public key y coordinate
   * @param deployerAddress - Address deploying the contract
   * @param deployOptions - Optional deployment options
   * @returns Deployed FPC contract details
   */
  async deployObsidionFPC(
    operatorAddress: AztecAddress,
    operatorPubkeyX: Fr,
    operatorPubkeyY: Fr,
    certChainVkeyHash: Fr,
    deployerAddress: AztecAddress,
    deployOptions?: SendInteractionOptions,
  ): Promise<RegisteredFPC> {
    assert(this.contractService, "Contract service is required")

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionFPC,
    )

    const deployment = await ObsidionFPCContract.deploy(
      this.wallet,
      artifact,
      operatorAddress,
      operatorPubkeyX,
      operatorPubkeyY,
      certChainVkeyHash,
    ).send(deployOptions || { from: deployerAddress })

    const fpcAddress = deployment.contract.address

    console.log(
      `QuoteFPC deployed at: ${fpcAddress.toString()} (operator: ${operatorAddress.toString()})`,
    )

    const instance = await this.wallet.node.getContract(fpcAddress)
    if (!instance) {
      throw new Error(`Failed to get contract instance for QuoteFPC at ${fpcAddress.toString()}`)
    }

    await this.wallet.pxe.registerContract({ instance, artifact })
    await this.wallet.pxe.registerContractClass(artifact)

    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.obsidionFPC, fpcAddress)

    return {
      address: fpcAddress,
      assetAddress: AztecAddress.ZERO, // Multi-asset: no single accepted asset
      paymentType: FPCPaymentType.OBSIDION_FPC,
      instance,
      artifact,
    }
  }

  /**
   * Register Aztec's existing Sponsored FPC and get its payment method.
   *
   * This is used for bootstrapping on testnet/mainnet where we need to use
   * Aztec's existing Sponsored FPC to pay for deploying our own contracts
   * (including our own Sponsored FPC).
   *
   * Will be removed once Aztec stops deploying Sponsored FPC.
   * Can't be usable in mainnet.
   *
   * @param overrideAddress - Explicit FPC address to register. In practice
   *   this is an FPC we deployed ourselves (from the registry) whose class
   *   id matches our repo-pinned `sponsor_fpc` artifact.
   * @param options.useTestnetArtifact - Force registerContract to use our
   *   repo-pinned sponsor_fpc artifact. Default `true` (i.e., treat override
   *   as our own deployed FPC). Set to `false` only when bootstrapping against
   *   Aztec team's canonical published FPC (no longer needed in our deploy
   *   flow — admin self-bootstrap via bridged fee juice makes this obsolete).
   * @returns SponsoredFeePaymentMethod for our deployed Sponsored FPC
   */
  async registerAndGetExistingSponsoredFPC(
    overrideAddress?: string,
    options?: { useTestnetArtifact?: boolean },
  ): Promise<FeePaymentMethod> {
    console.log("🔗 Registering Aztec's existing Sponsored FPC...")

    const useTestnetArtifact = options?.useTestnetArtifact ?? !!overrideAddress
    const artifact = useTestnetArtifact
      ? TestnetSponsorFPCContractArtifact
      : LocalSponsorFPCContractArtifact

    if (overrideAddress) {
      // Use the provided address directly (e.g., Aztec team's announced address)
      const address = AztecAddress.fromString(overrideAddress)
      console.log(`   Using override FPC address: ${address.toString()}`)

      // Still need to register the contract on PXE so simulation can resolve it
      const instance = await this.wallet.node.getContract(address)
      if (instance) {
        await this.wallet.pxe.registerContract({
          instance,
          artifact,
        })
        await this.wallet.pxe.registerContractClass(artifact)
        console.log(`   Registered override FPC on PXE`)
      } else {
        console.warn(`   WARNING: Could not fetch contract instance for ${address} from node`)
      }

      const gasSettings = GasSettings.fallback({
        maxFeesPerGas: await this.wallet.node.getCurrentMinFees(),
      })
      return new ObsidionFeeJuicePaymentMethod(address, gasSettings)
    }

    // Compute the deterministic SponsoredFPC address and register it on PXE
    const existingSponsoredFPCInstance = await getSponsoredFPCInstance()
    const fpcAddress = existingSponsoredFPCInstance.address
    console.log(`   Computed SponsoredFPC address: ${fpcAddress.toString()}`)

    // Verify the contract exists on the node before registering
    const instance = await this.wallet.node.getContract(fpcAddress)
    if (instance) {
      await this.wallet.pxe.registerContract({
        instance,
        artifact,
      })
      await this.wallet.pxe.registerContractClass(artifact)
      console.log(`   Registered SponsoredFPC on PXE`)
    } else {
      // Fall back to registering with the computed instance
      // (the node might not have it yet but PXE needs it for fee simulation)
      await this.wallet.pxe.registerContract({
        instance: existingSponsoredFPCInstance,
        artifact,
      })
      await this.wallet.pxe.registerContractClass(artifact)
      console.log(`   Registered SponsoredFPC on PXE (from computed instance)`)
    }

    const paymentMethod = new SponsoredFeePaymentMethod(fpcAddress)
    console.log(`   SponsoredFPC ready: ${paymentMethod.getFeePayer().toString()}`)

    return paymentMethod
  }
}
