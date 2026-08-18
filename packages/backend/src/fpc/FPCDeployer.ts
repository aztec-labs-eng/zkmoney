import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import {
  FPCPaymentType,
  DEFAULT_CONTRACTS,
  SponsorFPCContract,
  getSponsoredFPCInstance,
  getFPCContractName,
  ObsidionFPCContract,
  ClaimFPCContract,
  ContractService,
  fetchAcceptedAsset,
  ObsidionFeeJuicePaymentMethod,
  PasswordFPCContract,
  CLAIM_FPC_SALT,
  claimFpcPasswordHash,
  getClaimFpcInstance,
} from "@obsidion/sdk"
import { CLAIM_FPC_ADDRESS_PINS, Network } from "@obsidion/core/constants"
import { hashClaimFpcConfig } from "../claimFpcConfig.js"
import type { ClaimFpcConfig } from "@obsidion/sdk"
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
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import assert from "assert"

const TestnetSponsorFPCContractArtifact = loadContractArtifact(
  TestnetSponsorFPCArtifactJson as unknown as NoirCompiledContract,
)

// TEST
const PLACEHOLDER_MAX_FEE = 1000000000000000000000n // 1e21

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
    await this.wallet.pxe.registerContractClass(artifact)
    await this.wallet.pxe.registerContract(instance)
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
   * Deploy the ObsidionFPC contract.
   *
   * The FPC pays fees on behalf of users who provide a valid sponsor-zk
   * payload (App Attest cert-chain proof + Schnorr signature). The admin
   * controls trusted root CAs, trusted vkeys, and `max_fee`.
   *
   * @param adminAddress - Address authorised to update trust roots / vkeys / max fee
   * @param certChainVkeyHash - Initial App Attest cert-chain verification key hash
   * @param certChainRootCaHash - Initial Apple App Attest root CA hash
   * @param deployerAddress - Address deploying the contract
   * @param deployOptions - Optional deployment options
   * @returns Deployed FPC contract details
   */
  async deployObsidionFPC(
    adminAddress: AztecAddress,
    certChainVkeyHash: Fr,
    certChainRootCaHash: Fr,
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
      adminAddress,
      PLACEHOLDER_MAX_FEE,
      certChainRootCaHash,
      certChainVkeyHash,
    ).send(deployOptions || { from: deployerAddress })

    const fpcAddress = deployment.contract.address

    console.log(`ObsidionFPC deployed at: ${fpcAddress.toString()} (admin: ${adminAddress.toString()})`)

    const instance = await this.wallet.node.getContract(fpcAddress)
    if (!instance) {
      throw new Error(`Failed to get contract instance for ObsidionFPC at ${fpcAddress.toString()}`)
    }

    await this.wallet.pxe.registerContractClass(artifact)
    await this.wallet.pxe.registerContract(instance)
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

  async deployPasswordFPC(
    deployerAddress: AztecAddress,
    password: string,
    deployOptions?: SendInteractionOptions,
    maxFeeCap: bigint = PLACEHOLDER_MAX_FEE,
  ): Promise<RegisteredFPC> {
    assert(this.contractService, "Contract service is required")
    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.passwordFPC)

    // `maxFeeCap` is a generous per-tx ceiling (parity with ObsidionFPC's PLACEHOLDER_MAX_FEE):
    // it must clear the inflated gas limits of the wallet's fee-estimation pass, so it is a
    // sanity ceiling rather than a tight drain bound. Drain protection rests on password secrecy.
    const deployment = await PasswordFPCContract.deploy(
      this.wallet,
      artifact,
      password,
      maxFeeCap,
    ).send(deployOptions || { from: deployerAddress })
    const fpcAddress = deployment.contract.address

    console.log(`PasswordFPC deployed at: ${fpcAddress.toString()}`)

    const instance = await this.wallet.node.getContract(fpcAddress)
    if (!instance) {
      throw new Error(`Failed to get contract instance for PasswordFPC at ${fpcAddress.toString()}`)
    }

    await this.wallet.pxe.registerContractClass(artifact)
    await this.wallet.pxe.registerContract(instance)
    await this.wallet.pxe.registerContractClass(artifact)

    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.passwordFPC, fpcAddress)

    return {
      address: fpcAddress,
      assetAddress: AztecAddress.ZERO, // Password FPC doesn't accept any asset
      paymentType: FPCPaymentType.PASSWORD_FPC,
      instance,
      artifact,
    }
  }

  /**
   * Deploy + configure ClaimFPC — campaign sponsorship for clients that cannot do App Attest.
   *
   * Two phases because the address must be deterministic (oxide's skim pool deposits to it before
   * our config exists): a universal deploy at a fixed salt whose only initializer arg is the
   * password hash, then a one-shot password-gated `configure` carrying the whole policy (build it
   * with `buildClaimFpcConfig` so the constants match the target chain). Both phases are
   * idempotent: an already-live instance is not redeployed, an already-configured one is checked
   * against the intended config and a mismatch fails loudly — changing config means a fresh
   * address (sandbox derives it from the config fingerprint for unpinned portals; pinned tiers
   * bump `CLAIM_FPC_SALT` or the password).
   */
  async deployClaimFPC(
    deployerAddress: AztecAddress,
    password: string,
    config: unknown,
    network: Network,
    deployOptions?: SendInteractionOptions,
    /** L1 portal of the oxide generation this config binds — selects the per-portal pin. */
    portal?: string,
  ): Promise<RegisteredFPC> {
    assert(this.contractService, "Contract service is required")
    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc)

    const passwordHash = await claimFpcPasswordHash(password)

    // Each pin is the address a portal generation's L1 FPCFunder deposits to; deploying anywhere
    // else would fund nothing. A divergence means the artifact, salt, or password moved — update
    // CLAIM_FPC_ADDRESS_PINS (the sdk's claimFpcAddressPin test recomputes it) and re-share the
    // address with oxide before deploying. A portal with no pin: sandbox derives a fresh salt from
    // the config fingerprint — the same fingerprint that triggers the redeploy, so any config
    // drift lands on a new address instead of tripping assertClaimFpcConfigMatches — and prints
    // the pin to record; other tiers fail closed (oxide must wire the funder first).
    const pinTable = CLAIM_FPC_ADDRESS_PINS[network]
    const pin = pinTable?.pins.find((p) => p.portal.toLowerCase() === portal?.toLowerCase())
    let salt = CLAIM_FPC_SALT
    if (!pin && pinTable) {
      if (network !== Network.SANDBOX) {
        throw new Error(
          `ClaimFPC has no ${network} pin for portal ${portal} — wire the funder with oxide and ` +
            `add the pin to CLAIM_FPC_ADDRESS_PINS before deploying`,
        )
      }
      salt = new Fr(BigInt(hashClaimFpcConfig(config as ClaimFpcConfig)) >> 8n)
    }
    const counterfactual = await getClaimFpcInstance(artifact, passwordHash, salt)
    const fpcAddress = counterfactual.address
    if (pin && fpcAddress.toString() !== pin.address) {
      throw new Error(
        `ClaimFPC counterfactual ${fpcAddress.toString()} diverges from the pinned ${network} ` +
          `address ${pin.address} for portal ${pin.portal}`,
      )
    }
    if (!pin) {
      console.log(
        `ClaimFPC pin for this generation (add to CLAIM_FPC_ADDRESS_PINS[${network}].pins): ` +
          `{ portal: "${portal}", address: "${fpcAddress.toString()}" }`,
      )
    }

    const sendOptions = deployOptions || { from: deployerAddress }

    let instance = await this.wallet.node.getContract(fpcAddress)
    if (instance) {
      console.log(`ClaimFPC already live at: ${fpcAddress.toString()}`)
    } else {
      await ClaimFPCContract.deploy(this.wallet, artifact, passwordHash, {
        salt,
        universalDeploy: true,
      }).send(sendOptions)
      console.log(`ClaimFPC deployed at: ${fpcAddress.toString()}`)
      instance = await this.wallet.node.getContract(fpcAddress)
      if (!instance) {
        throw new Error(`Failed to get contract instance for ClaimFPC at ${fpcAddress.toString()}`)
      }
    }

    await this.wallet.pxe.registerContractClass(artifact)
    await this.wallet.pxe.registerContract(instance)

    const fpc = ClaimFPCContract.at(fpcAddress, artifact, this.wallet)
    const configured = (await fpc.methods.is_configured().simulate({ from: deployerAddress }))
      .result as boolean
    if (!configured) {
      await fpc.methods.configure(password, config as never).send(sendOptions)
      console.log(`ClaimFPC configured`)
    } else {
      this.assertClaimFpcConfigMatches(
        config as Record<string, unknown>,
        (await fpc.methods.get_config().simulate({ from: deployerAddress })).result as Record<
          string,
          unknown
        >,
        fpcAddress,
      )
      console.log(`ClaimFPC already configured`)
    }

    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.claimFpc, fpcAddress)

    return {
      address: fpcAddress,
      // ClaimFPC sponsors outright; it never takes a token in exchange for fees.
      assetAddress: AztecAddress.ZERO,
      paymentType: FPCPaymentType.SPONSOR_FPC,
      instance,
      artifact,
    }
  }

  /**
   * `configure` is one-shot, so a live configured instance whose config differs from the intended
   * one cannot be fixed in place — the salt (or password) must move. Silently keeping the stale
   * config would record a fresh configHash beside an instance that does not carry it.
   */
  private assertClaimFpcConfigMatches(
    intended: Record<string, unknown>,
    onchain: Record<string, unknown>,
    fpcAddress: AztecAddress,
  ): void {
    const normalize = (value: unknown): bigint => {
      if (typeof value === "bigint") return value
      if (typeof value === "number") return BigInt(value)
      const asObject = value as { toBigInt?: () => bigint; toString: () => string }
      if (typeof asObject?.toBigInt === "function") return asObject.toBigInt()
      return BigInt(asObject.toString())
    }
    const drifted = Object.keys(intended).filter(
      (key) => normalize(intended[key]) !== normalize(onchain[key]),
    )
    if (drifted.length > 0) {
      throw new Error(
        `ClaimFPC at ${fpcAddress.toString()} is already configured and its config drifted ` +
          `(${drifted.join(", ")}) — bump CLAIM_FPC_SALT (or the password) to deploy a fresh instance`,
      )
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
      const address = AztecAddress.fromStringUnsafe(overrideAddress)
      console.log(`   Using override FPC address: ${address.toString()}`)

      // Still need to register the contract on PXE so simulation can resolve it
      const instance = await this.wallet.node.getContract(address)
      if (instance) {
        await this.wallet.pxe.registerContractClass(artifact)
        await this.wallet.pxe.registerContract(instance)
        await this.wallet.pxe.registerContractClass(artifact)
        console.log(`   Registered override FPC on PXE`)
      } else {
        console.warn(`   WARNING: Could not fetch contract instance for ${address} from node`)
      }

      const gasSettings = GasSettings.fallback({
        maxFeesPerGas: await this.wallet.node.getCurrentMinFees(),
        gasLimits: Gas.from((await this.wallet.node.getNodeInfo()).txsLimits.gas),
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
      await this.wallet.pxe.registerContractClass(artifact)
      await this.wallet.pxe.registerContract(instance)
      await this.wallet.pxe.registerContractClass(artifact)
      console.log(`   Registered SponsoredFPC on PXE`)
    } else {
      // Fall back to registering with the computed instance
      // (the node might not have it yet but PXE needs it for fee simulation)
      await this.wallet.pxe.registerContractClass(artifact)
      await this.wallet.pxe.registerContract(existingSponsoredFPCInstance)
      await this.wallet.pxe.registerContractClass(artifact)
      console.log(`   Registered SponsoredFPC on PXE (from computed instance)`)
    }

    const paymentMethod = new SponsoredFeePaymentMethod(fpcAddress)
    console.log(`   SponsoredFPC ready: ${paymentMethod.getFeePayer().toString()}`)

    return paymentMethod
  }
}
