import {
  CompleteAddress,
  ContractInstanceWithAddress,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import {
  computeAddressSecret,
  deriveKeys,
  deriveMasterIncomingViewingSecretKey,
} from "@aztec/stdlib/keys"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { ContractService, ContractName } from "@obsidion/contracts"
import type {
  DepositSpendMetadata,
  DepositSpendMetadataResolver,
  SpendMetadata,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"

export const DEFAULT_ACCOUNT_SALT = new Fr(1n)

export interface AlphaContractManagerOptions {
  artifact: ContractArtifact
  contractName: ContractName
}

/**
 * Contract manager for ObsidionAccountAlpha.
 * Accepts an injected ContractArtifact and contractName, enabling the same
 * class to serve both production (WebAuthn) and test (K256) variants.
 * Uses ContractService for PXE registration.
 */
export class ObsidionAccountContractManager {
  private contractService: ContractService = ContractService.getInstance()
  private contractRegistration: Promise<void> | null = null
  private instance: ContractInstanceWithAddress | null = null
  private completeAddress: CompleteAddress | null = null
  private readonly secretKey: Fr
  private readonly artifact: ContractArtifact
  private readonly contractName: ContractName

  public static async create(
    secretKey: Fr,
    options: AlphaContractManagerOptions,
    register: boolean = false,
  ) {
    const manager = new ObsidionAccountContractManager(secretKey, options)
    await manager.getContractInstance()

    if (register) {
      manager.contractRegistration = manager.registerAccount().catch((error) => {
        console.error("Error during account registration:", error)
      })
    }

    return manager
  }

  public static async createFromCompleteAddress(
    secretKey: Fr,
    completeAddress: CompleteAddress,
    options: AlphaContractManagerOptions,
    register: boolean = false,
  ) {
    const manager = new ObsidionAccountContractManager(secretKey, options)
    manager.completeAddress = completeAddress

    const contractClass = await getContractClassFromArtifact(manager.artifact)

    manager.instance = {
      version: 2,
      salt: DEFAULT_ACCOUNT_SALT,
      deployer: AztecAddress.ZERO,
      currentContractClassId: contractClass.id,
      originalContractClassId: contractClass.id,
      initializationHash: Fr.ZERO,
      // v5 folds immutables into address derivation; accounts carry none.
      immutablesHash: Fr.ZERO,
      publicKeys: completeAddress.publicKeys,
      address: completeAddress.address,
    }

    if (register) {
      manager.contractRegistration = manager.registerAccount().catch((error) => {
        console.error("Error during account registration:", error)
      })
    }

    return manager
  }

  private constructor(secretKey: Fr, options: AlphaContractManagerOptions) {
    this.secretKey = secretKey
    this.artifact = options.artifact
    this.contractName = options.contractName
  }

  get address(): AztecAddress {
    if (!this.instance) {
      throw new Error("Instance not yet computed. Call getContractInstance() first.")
    }
    return this.instance.address
  }

  getContractArtifact(): ContractArtifact {
    return this.artifact
  }

  async getContractInstance(): Promise<ContractInstanceWithAddress> {
    if (this.instance) return this.instance

    this.instance = await getContractInstanceFromInstantiationParams(this.artifact, {
      salt: DEFAULT_ACCOUNT_SALT,
      publicKeys: (await deriveKeys(this.secretKey)).publicKeys,
    })
    return this.instance
  }

  async getCompleteAddress(): Promise<CompleteAddress> {
    if (this.completeAddress) return this.completeAddress

    const instance = await this.getContractInstance()
    this.completeAddress = await CompleteAddress.fromSecretKeyAndInstance(this.secretKey, instance)
    return this.completeAddress
  }

  public async ensureContractRegistered(): Promise<void> {
    if (this.contractRegistration) {
      await this.contractRegistration
    }
  }

  public async getEncryptionSecret() {
    return computeAddressSecret(
      await (await this.getCompleteAddress()).getPreaddress(),
      deriveMasterIncomingViewingSecretKey(this.secretKey),
    )
  }

  /**
   * Raw master tagging public key point. v5 `PublicKeys` carries only the
   * domain-separated hash, so consumers that need the point (tag attestation,
   * app-attest enrollment) re-derive it from the account secret here.
   */
  public async getMasterTaggingPublicKey() {
    return (await deriveKeys(this.secretKey)).masterTaggingPublicKey
  }

  /** Register the account and its contract in the PXE; a failure is the caller's, not logged away. */
  public async registerAccount(): Promise<void> {
    const instance = await this.getContractInstance()
    await this.contractService.registerUserAccount(instance, this.secretKey, this.contractName)
  }

  /**
   * Build a {@link SpendMetadataResolver} bound to THIS account.
   *
   * The TEE signer's spend validation needs the owner's `ownerAddressPreimage`
   * (CompleteAddress) plus the `masterNullifierHidingKey` for each nullified
   * note. Oxide's upstream `buildSpendMetadata` helper hardcodes
   * `SchnorrAccountContract`, so it can't compute the right preimage for an
   * obsidion-account owner — the contract instance (and hence address) would
   * be derived from the wrong artifact.
   *
   * This helper closes over the account's `secretKey` privately. Callers
   * (TokenService.sendToken / TokenService.exitToL1Private) receive the
   * resolver closure but never the underlying secret. The closure asserts
   * that each nullified note's `owner` equals this account's deployed
   * address — guards against accidentally wiring the wrong account.
   */
  public async makeSpendMetadataResolver(): Promise<SpendMetadataResolver> {
    const completeAddress = await this.getCompleteAddress()
    const keys = await deriveKeys(this.secretKey)
    const ownerAddress = completeAddress.address
    return async (nullified): Promise<SpendMetadata> => {
      if (!nullified.owner.equals(ownerAddress)) {
        throw new Error(
          `[ObsidionAccountContractManager.makeSpendMetadataResolver] Owner mismatch: nullified note owner ${nullified.owner} != account address ${ownerAddress}`,
        )
      }
      return {
        creationTxHash: nullified.creationTxHash,
        ownerAddressPreimage: completeAddress,
        masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
        masterFallbackSecretKey: keys.masterFallbackSecretKey,
      }
    }
  }

  /**
   * Resolves a spent deposit's recipient into the metadata the
   * TEE needs to key the deposit-message nullifier. Same guard shape as
   * {@link makeSpendMetadataResolver}: the closure asserts the claim's
   * recipient is this account.
   */
  public async makeDepositSpendMetadataResolver(): Promise<DepositSpendMetadataResolver> {
    const completeAddress = await this.getCompleteAddress()
    const keys = await deriveKeys(this.secretKey)
    const ownerAddress = completeAddress.address
    return async (recipient): Promise<DepositSpendMetadata> => {
      if (!recipient.equals(ownerAddress)) {
        throw new Error(
          `[ObsidionAccountContractManager.makeDepositSpendMetadataResolver] Recipient mismatch: deposit claim recipient ${recipient} != account address ${ownerAddress}`,
        )
      }
      return {
        ownerAddressPreimage: completeAddress,
        masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
      }
    }
  }
}
