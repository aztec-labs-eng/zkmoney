import {
  Fr,
  AuthWitness,
  AztecAddress,
  CompleteAddress,
  type ContractArtifact,
  ContractInstanceWithAddress,
  deriveKeys,
  AuthWitnessProvider,
} from "@aztec/aztec.js"
import {
  computeContractAddressFromInstance,
  ContractInstance,
  getContractClassFromArtifact,
} from "@aztec/stdlib/contract"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ContractService } from "../services/index.js"

export interface ObsidionAuthWitnessProviderInterface extends AuthWitnessProvider {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthType(): number
  getAddress(): AztecAddress
  getAuthenticator(): ObsidionAuthenticatorInterface
  setAuthenticator(authenticator: ObsidionAuthenticatorInterface): void
}

export class ObsidionAccountContractClass extends DefaultAccountContract {
  private contractService: ContractService = ContractService.getInstance()
  private artifact: ContractArtifact | null = null
  private contractRegistration: Promise<void> | null = null
  private instance: ContractInstanceWithAddress | null = null

  public static async create(authWitnessProvider: ObsidionAuthenticatorInterface, secretKey?: Fr) {
    try {
      const classInstance = new ObsidionAccountContractClass(authWitnessProvider)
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

  private constructor(
    private authWitnessProvider: ObsidionAuthenticatorInterface, // private emailParams?: EmailParams,
  ) {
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
    this.artifact = await this.contractService.getArtifactForContract("obsidionAccount")
    return this.artifact
  }

  async getContractInstance(secretKey: Fr): Promise<ContractInstanceWithAddress> {
    console.log("getContractInstance called with secretKey:", secretKey.toString())

    if (this.instance) {
      console.log("Returning cached instance")
      return this.instance
    }

    try {
      console.log("Getting contract artifact...")
      const artifact = await this.getContractArtifact()
      console.log("Got contract artifact, getting contract class...")

      const contractClass = await getContractClassFromArtifact(artifact)
      console.log("Got contract class, getting salt...")

      const salt = await this.authWitnessProvider.getSalt()
      console.log("Got salt:", salt.toString())

      console.log("Deriving keys from secretKey...")
      const derivedKeys = await deriveKeys(secretKey)
      console.log("Keys derived successfully")

      const instance = {
        version: 1,
        salt: salt,
        deployer: AztecAddress.ZERO,
        currentContractClassId: contractClass.id,
        originalContractClassId: contractClass.id, // has to be proper original id?
        initializationHash: Fr.ZERO,
        publicKeys: derivedKeys.publicKeys,
      } as ContractInstance

      console.log("Computing contract address from instance...")
      const address = await computeContractAddressFromInstance(instance)
      console.log("Contract address computed:", address.toString())

      this.instance = { address, ...instance }
      return this.instance
    } catch (error) {
      console.error("Error in getContractInstance:", error)
      throw error
    }
  }

  async getInitializationFunctionAndArgs() {
    return undefined
  }

  getAuthWitnessProvider(address: CompleteAddress): ObsidionAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
