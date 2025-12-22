import {
  CompleteAddress,
  ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ContractService, DEFAULT_CONTRACTS } from "../services/index.js"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { deriveKeys } from "@aztec/stdlib/keys"

export class ObsidionAccountContractClass extends DefaultAccountContract {
  private contractService: ContractService = ContractService.getInstance()
  private artifact: ContractArtifact | null = null
  private contractRegistration: Promise<void> | null = null
  private instance: ContractInstanceWithAddress | null = null

  public static async create(authenticator: ObsidionAuthenticatorInterface, secretKey?: Fr) {
    try {
      const classInstance = new ObsidionAccountContractClass(authenticator)
      if (secretKey) {
        // if secret key is provided, we need to register the account
        const instance = await classInstance.getContractInstance(secretKey)
        classInstance.contractRegistration = classInstance.contractService
          .registerUserAccount(instance, secretKey)
          .catch((error) => {
            console.error("Error during ObsidionAccountContractClass initialization:", error)
          })
      }
      return classInstance
    } catch (error) {
      console.error("Error registering obsidion account contract:", error)
      throw error
    }
  }

  private constructor(private authenticator: ObsidionAuthenticatorInterface) {
    super()
  }

  /**
   * Ensures contract registration is complete before proceeding
   */
  private async ensureContractsRegistered(): Promise<void> {
    if (this.contractRegistration) {
      await this.contractRegistration
    }
  }

  async getContractArtifact(): Promise<ContractArtifact> {
    if (this.artifact) {
      return this.artifact
    }

    await this.ensureContractsRegistered()
    this.artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionAccount,
    )
    return this.artifact
  }

  /**
   * Get the contract class ID for this account contract
   */
  async getContractClassId(secretKey: Fr): Promise<{
    currentClassId: Fr
    originalClassId: Fr
  }> {
    const instance = await this.getContractInstance(secretKey)
    return {
      currentClassId: instance.currentContractClassId,
      originalClassId: instance.originalContractClassId,
    }
  }

  public async getContractInstance(secretKey: Fr): Promise<ContractInstanceWithAddress> {
    if (this.instance) {
      return this.instance
    }

    // TODO: original class id should be fetched using the correct v1 artifact.
    // getContractInstanceFromInstantiationParams() doesn't work that way now.
    const instance = await getContractInstanceFromInstantiationParams(
      await this.getContractArtifact(),
      {
        salt: new Fr(await this.authenticator.getSalt()),
        publicKeys: (await deriveKeys(secretKey)).publicKeys,
        deployer: AztecAddress.ZERO,
      },
    )

    this.instance = instance
    return instance
  }

  async getInitializationFunctionAndArgs() {
    return undefined
  }

  getAuthWitnessProvider(address: CompleteAddress): ObsidionAuthenticatorInterface {
    return this.authenticator
  }
}
