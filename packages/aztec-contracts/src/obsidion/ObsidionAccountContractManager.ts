import {
  CompleteAddress,
  ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import {
  computeAddressSecret,
  deriveKeys,
  deriveMasterIncomingViewingSecretKey,
} from "@aztec/stdlib/keys"
import {DEFAULT_CONTRACTS } from "../services/index.js"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
import { Wallet } from "@aztec/aztec.js/wallet"
import { ContractService } from "../services/contractService/ContractService.js"

// RANDOM THOUGHT: we can allow for infinite account creation from a secret key by incrementing the salt value
export const DEFAULT_ACCOUNT_SALT = new Fr(1n)

/**
 * Unified manager for Obsidion account contracts. ( sort of like Account Manager + AccountContract )
 * Handles:
 * - Contract registration with PXE
 * - Contract instance creation/retrieval
 * - Artifact provision through ContractService
 * - Complete address derivation
 * - Secret key
 */
export class ObsidionAccountContractManager {
  private contractService: ContractService = ContractService.getInstance()
  private contractRegistration: Promise<void> | null = null
  private instance: ContractInstanceWithAddress | null = null
  private completeAddress: CompleteAddress | null = null
  private readonly secretKey: Fr

  public static async create(secretKey: Fr, register: boolean = false) {
    const manager = new ObsidionAccountContractManager(secretKey)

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

  private constructor(secretKey: Fr) {
    this.secretKey = secretKey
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
    return ObsidionAccountContract.at(this.address, artifact, wallet)
  }

  async getContractInstance(): Promise<ContractInstanceWithAddress> {
    if (this.instance) return this.instance

    // TODO: original class id should be fetched using the correct v1 artifact.
    // getContractInstanceFromInstantiationParams() doesn't work that way now.
    this.instance = await getContractInstanceFromInstantiationParams(
      await this.getContractArtifact(),
      {
        // TODO: make sure that this salt is the original salt of the account
        salt: DEFAULT_ACCOUNT_SALT,
        publicKeys: (await deriveKeys(this.secretKey)).publicKeys,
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

  public async ensureContractRegistered(): Promise<void> {
    if (this.contractRegistration) {
      await this.contractRegistration
    }
  }

  /** Returns the encryption secret, the secret of the encryption point—the point that others use to encrypt messages to this account
   * note - this ensures that the address secret always corresponds to an address point with y being positive
   * dev - this is also referred to as the address secret, which decrypts payloads encrypted to an address point
   */
  public async getEncryptionSecret() {
    return computeAddressSecret(
      await (await this.getCompleteAddress()).getPreaddress(),
      deriveMasterIncomingViewingSecretKey(this.secretKey),
    )
  }
}
