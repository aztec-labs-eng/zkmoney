import {
  CompleteAddress,
  ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { ContractService, DEFAULT_CONTRACTS } from "../services/index.js"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { deriveKeys, PublicKeys } from "@aztec/stdlib/keys"
import type { Salt } from "@aztec/aztec.js/account"
import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
import { Wallet } from "@aztec/aztec.js/wallet"

/**
 * Unified manager for Obsidion account contracts. ( sort of like Account Manager + AccountContract )
 * Handles:
 * - Contract registration with PXE
 * - Contract instance creation/retrieval
 * - Artifact provision through ContractService
 * - Complete address derivation
 * - Salt
 * - Secret key (TODO: integrate salt backup service? )
 */
export class ObsidionAccountContractManager {
  private contractService: ContractService = ContractService.getInstance()
  private contractRegistration: Promise<void> | null = null
  private instance: ContractInstanceWithAddress | null = null
  private completeAddress: CompleteAddress | null = null
  private readonly secretKey: Fr
  private readonly salt: Salt

  public static async create(secretKey: Fr, salt: Salt, register: boolean = false) {
    const manager = new ObsidionAccountContractManager(secretKey, salt)

    // Pre-compute instance
    await manager.getContractInstance()

    // Register if requested
    if (register) {
      manager.contractRegistration = manager.contractService
        .registerUserAccount(manager.instance!, secretKey)
        .catch((error) => {
          console.error("Error during account registration:", error)
        })
    }

    return manager
  }

  private constructor(secretKey: Fr, salt: Salt) {
    this.secretKey = secretKey
    this.salt = salt
  }

  get address(): AztecAddress {
    if (!this.instance) {
      throw new Error("Instance not yet computed. Call getContractInstance() first.")
    }
    return this.instance.address
  }

  async getContractArtifact(): Promise<ContractArtifact> {
    return await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.obsidionAccount)
  }

  async getObsidionAccountContract(wallet: Wallet): Promise<ObsidionAccountContract> {
    const artifact = await this.getContractArtifact()
    await this.ensureContractRegistered()
    return await ObsidionAccountContract.at(this.address, artifact, wallet)
  }

  async getContractInstance(): Promise<ContractInstanceWithAddress> {
    if (this.instance) return this.instance

    const { publicKeys } = await deriveKeys(this.secretKey)

    // TODO: original class id should be fetched using the correct v1 artifact.
    // getContractInstanceFromInstantiationParams() doesn't work that way now.
    this.instance = await getContractInstanceFromInstantiationParams(
      await this.getContractArtifact(),
      {
        // TODO: make sure that this salt is the original salt of the account
        salt: new Fr(this.salt),
        publicKeys,
        deployer: AztecAddress.ZERO,
      },
    )
    return this.instance
  }

  async getCompleteAddress(): Promise<CompleteAddress> {
    if (this.completeAddress) return this.completeAddress

    const instance = await this.getContractInstance()
    this.completeAddress = await CompleteAddress.fromSecretKeyAndInstance(this.secretKey, instance)
    return this.completeAddress
  }

  async getContractClassId(): Promise<{ currentClassId: Fr; originalClassId: Fr }> {
    const instance = await this.getContractInstance()
    return {
      currentClassId: instance.currentContractClassId,
      originalClassId: instance.originalContractClassId,
    }
  }

  async getPublicKeys(): Promise<PublicKeys> {
    const instance = await this.getContractInstance()
    return instance.publicKeys
  }

  getSecretKey(): Fr {
    return this.secretKey
  }

  getSalt(): Salt {
    return this.salt
  }

  public async ensureContractRegistered(): Promise<void> {
    if (this.contractRegistration) {
      await this.contractRegistration
    }
  }
}
