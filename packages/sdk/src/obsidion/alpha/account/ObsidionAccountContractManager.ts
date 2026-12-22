import {
  CompleteAddress,
  type ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import {
  computeAddressSecret,
  deriveKeys,
  deriveMasterIncomingViewingSecretKey,
} from "@aztec-labs/stdlib/keys"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractName, ContractService } from "@obsidion/contracts"
import type { PXE } from "@aztec-labs/pxe/client/lazy"
import type {
  DepositSpendMetadata,
  DepositSpendMetadataResolver,
  SpendMetadata,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"
import { deriveAccountSecretKey } from "./accountSecretKey.js"
import type { AlphaPasskeySet } from "./alphaPasskeySet.js"

export const DEFAULT_ACCOUNT_SALT = new Fr(1n)

export interface AlphaContractManagerOptions {
  artifact: ContractArtifact
  contractName: ContractName
  pxe: PXE
  contractService: ContractService
}

export class ObsidionAccountContractManager {
  private readonly contractService: ContractService
  private contractRegistration: Promise<void> | null = null
  private instance: ContractInstanceWithAddress | null = null
  private completeAddress: CompleteAddress | null = null
  private readonly secretKey: Fr
  private readonly passkeySet: AlphaPasskeySet
  private readonly artifact: ContractArtifact
  private readonly contractName: ContractName
  private readonly pxe: PXE

  public static async create(
    masterSecretKey: Fr,
    passkeySet: AlphaPasskeySet,
    options: AlphaContractManagerOptions,
  ) {
    const manager = new ObsidionAccountContractManager(masterSecretKey, passkeySet, options)
    await manager.getContractInstance()
    return manager
  }

  public static async createFromCompleteAddress(
    masterSecretKey: Fr,
    passkeySet: AlphaPasskeySet,
    completeAddress: CompleteAddress,
    options: AlphaContractManagerOptions,
  ) {
    const manager = new ObsidionAccountContractManager(masterSecretKey, passkeySet, options)
    const derived = await manager.getCompleteAddress()
    if (!derived.equals(completeAddress)) {
      throw new Error(
        `stored account ${completeAddress.address.toString()} is not the account this master secret and ` +
          `passkey set derive (${derived.address.toString()}); this wallet needs re-onboarding`,
      )
    }
    return manager
  }

  private constructor(
    masterSecretKey: Fr,
    passkeySet: AlphaPasskeySet,
    options: AlphaContractManagerOptions,
  ) {
    this.secretKey = deriveAccountSecretKey(masterSecretKey)
    this.passkeySet = passkeySet
    this.artifact = options.artifact
    this.contractName = options.contractName
    this.pxe = options.pxe
    this.contractService = options.contractService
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

  getPasskeySet(): AlphaPasskeySet {
    return this.passkeySet
  }

  async getContractInstance(): Promise<ContractInstanceWithAddress> {
    if (this.instance) return this.instance

    this.instance = await getContractInstanceFromInstantiationParams(this.artifact, {
      salt: DEFAULT_ACCOUNT_SALT,
      publicKeys: (await deriveKeys(this.secretKey)).publicKeys,
      immutablesHash: this.passkeySet.immutablesHash,
    })
    return this.instance
  }

  async getCompleteAddress(): Promise<CompleteAddress> {
    if (this.completeAddress) return this.completeAddress

    const instance = await this.getContractInstance()
    this.completeAddress = await CompleteAddress.fromSecretKeyAndInstance(this.secretKey, instance)
    return this.completeAddress
  }

  public register(): Promise<void> {
    this.contractRegistration ??= this.registerAccount().catch((error) => {
      this.contractRegistration = null
      throw error
    })
    return this.contractRegistration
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

  public async getMasterTaggingPublicKey() {
    return (await deriveKeys(this.secretKey)).masterTaggingPublicKey
  }

  public async registerAccount(): Promise<void> {
    const instance = await this.getContractInstance()
    await this.contractService.registerUserAccount(
      instance,
      this.secretKey,
      this.contractName,
      this.pxe,
    )
  }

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
      }
    }
  }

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
