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
  PasswordFPCBootstrapPaymentMethod,
  computeFpcPasswordHash,
} from "@obsidion/sdk"
import { Fr } from "@aztec/aztec.js/fields"
import { BatchCall, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import { ProtocolContractAddress } from "@aztec/aztec.js/protocol"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import type { BridgeResult } from "./FeeJuiceBridgeHandler.js"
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

  /**
   * Deploy a PasswordFPC that pays for its own deployment.
   *
   * `constructor_and_pay` makes the not-yet-deployed FPC the fee payer, funded by juice bridged to
   * the address this method derives and claimed earlier in the same transaction. The sender only
   * signs — it spends no fee juice, so this is the one path that brings up an FPC on a chain where
   * nothing is funded yet.
   *
   * `bridge` is invoked with the derived address rather than taking a pre-made claim, so the
   * bridge target and the deploy target cannot drift apart. The salt is fixed, making the address
   * reproducible: a crash between the bridge and the deploy is recovered by re-running.
   */
  async deployPasswordFPCSelfFunded(opts: {
    admin: AztecAddress
    sender: AztecAddress
    password: string
    gasSettings: GasSettings
    bridge: (fpcAddress: AztecAddress) => Promise<BridgeResult>
    salt?: Fr
    maxFeeCap?: bigint
  }): Promise<RegisteredFPC> {
    assert(this.contractService, "Contract service is required")
    const { admin, sender, password, gasSettings, bridge } = opts
    const maxFeeCap = opts.maxFeeCap ?? PLACEHOLDER_MAX_FEE
    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.passwordFPC)

    // The hash, not the password: the storage write below happens in a public call, so the
    // plaintext must never enter the payload.
    const passwordHash = await computeFpcPasswordHash(password)

    // universalDeploy: the address must not depend on which account sends the tx, and
    // `constructor_and_pay` accepts any sender when the instance carries a zero deployer.
    const deployMethod = PasswordFPCContract.deployWithOpts(
      {
        method: "constructor_and_pay",
        wallet: this.wallet,
        artifact,
        instantiation: { salt: opts.salt ?? Fr.ONE, universalDeploy: true },
      },
      admin,
      passwordHash,
      maxFeeCap,
    )

    const fpcAddress = (await deployMethod.getInstance()).address
    console.log(`PasswordFPC will deploy at: ${fpcAddress.toString()}`)

    // The address is a function of (class id, salt, constructor args), so redeploying an unchanged
    // artifact with the same salt lands on the live instance. Fail before bridging rather than
    // inside the deploy tx — an artifact change moves the address by itself, so this only bites a
    // same-artifact redeploy such as a password rotation.
    if (await this.wallet.node.getContract(fpcAddress)) {
      throw new Error(
        `PasswordFPC already deployed at ${fpcAddress.toString()} for salt ${(opts.salt ?? Fr.ONE).toString()}. ` +
          `Set PASSWORD_FPC_SALT to a fresh value to deploy another instance at this artifact.`,
      )
    }

    const claim = await bridge(fpcAddress)

    // Order is load-bearing, and the phase boundary is why. A sequencer only admits allow-listed
    // public calls during setup — FeeJuice's own claim credit is on that list, ordinary app calls
    // are not — so the claim has to come first, while setup is still open, and everything public
    // that this deployment needs has to come after `constructor_and_pay` closes it. Publication is
    // deferred out of the deploy request for exactly that reason.
    const feeJuice = await FeeJuiceContract.at(
      AztecAddress.fromStringUnsafe(ProtocolContractAddress.FeeJuice.toString()),
      this.wallet,
    )
    const claimInteraction = feeJuice.methods.claim(
      fpcAddress,
      claim.claimAmount,
      claim.claimSecret,
      claim.messageLeafIndex,
    )

    const deployPayload = await deployMethod.request({
      fee: undefined,
      skipClassPublication: true,
      skipInstancePublication: true,
    })

    const pendingInstance = await deployMethod.getInstance()
    const fpcContract = await PasswordFPCContract.at(fpcAddress, artifact, this.wallet)
    const setStorageInteraction = fpcContract.methods.bootstrap_set_storage(
      admin,
      passwordHash,
      maxFeeCap,
    )

    // The class is shared by every instance of this artifact, so a second deploy at a fresh salt
    // finds it already registered — publishing again collides on the class nullifier and takes the
    // whole tx down. The instance is always new.
    const classPublished = (
      await this.wallet.getContractClassMetadata(pendingInstance.currentContractClassId)
    ).isContractClassPubliclyRegistered
    if (classPublished) {
      console.log("PasswordFPC class already published; skipping class registration")
    }

    await new BatchCall(this.wallet, [
      claimInteraction,
      deployPayload,
      ...(classPublished ? [] : [await publishContractClass(this.wallet, artifact)]),
      publishInstance(this.wallet, pendingInstance),
      setStorageInteraction,
    ]).send({
      from: sender,
      fee: {
        paymentMethod: new PasswordFPCBootstrapPaymentMethod(fpcAddress, gasSettings),
        gasSettings,
      },
    })

    const instance = await this.wallet.node.getContract(fpcAddress)
    if (!instance) {
      throw new Error(`Failed to get contract instance for PasswordFPC at ${fpcAddress.toString()}`)
    }
    await this.wallet.pxe.registerContractClass(artifact)
    await this.wallet.pxe.registerContract(instance)
    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.passwordFPC, fpcAddress)

    return {
      address: fpcAddress,
      assetAddress: AztecAddress.ZERO,
      paymentType: FPCPaymentType.PASSWORD_FPC,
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
   * Deploy ClaimFPC — campaign sponsorship for clients that cannot do App Attest. Its whole
   * policy (accepted domain owner, account factory, sponsorable call whitelist) is the immutable
   * `config` constructor arg; build it with `buildClaimFpcConfig` so the constants match the
   * target chain. Changing a whitelisted class or selector requires a fresh deploy.
   */
  async deployClaimFPC(
    deployerAddress: AztecAddress,
    config: unknown,
    deployOptions?: SendInteractionOptions,
  ): Promise<RegisteredFPC> {
    assert(this.contractService, "Contract service is required")
    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc)

    const deployment = await ClaimFPCContract.deploy(this.wallet, artifact, config as never).send(
      deployOptions || { from: deployerAddress },
    )
    const fpcAddress = deployment.contract.address

    console.log(`ClaimFPC deployed at: ${fpcAddress.toString()}`)

    const instance = await this.wallet.node.getContract(fpcAddress)
    if (!instance) {
      throw new Error(`Failed to get contract instance for ClaimFPC at ${fpcAddress.toString()}`)
    }

    await this.wallet.pxe.registerContractClass(artifact)
    await this.wallet.pxe.registerContract(instance)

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
