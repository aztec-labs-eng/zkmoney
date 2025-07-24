import { DefaultAccountContract } from "@aztec/accounts/defaults"
import {
  Fr,
  AuthWitness,
  AztecAddress,
  CompleteAddress,
  type ContractArtifact,
  loadContractArtifact,
  NoirCompiledContract,
  ContractInstanceWithAddress,
  deriveKeys,
} from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ContractService } from "../services/ContractService.js"
import {
  computeContractAddressFromInstance,
  ContractInstance,
  getContractClassFromArtifact,
} from "@aztec/stdlib/contract"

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
  private instance: ContractInstanceWithAddress | null = null

  public static async create(authWitnessProvider: ObsidionAuthenticatorInterface, secretKey?: Fr) {
    console.log("[ObsidionAccountContractClass] create...")
    try {
      const classInstance = new ObsidionAccountContractClass(authWitnessProvider)
      if (secretKey) {
        // if secret key is provided, we need to register the account
        const instance = await classInstance.getContractInstance(secretKey)
        await classInstance.contractService.registerUserAccount(instance, secretKey)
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

  async getContractArtifact(): Promise<ContractArtifact> {
    if (this.artifact) {
      return this.artifact
    }
    this.artifact = await this.contractService.getArtifactForContract("obsidionAccount")
    return this.artifact
  }

  async getContractInstance(secretKey: Fr): Promise<ContractInstanceWithAddress> {
    if (this.instance) {
      return this.instance
    }
    const contractClass = await getContractClassFromArtifact(await this.getContractArtifact())
    const instance = {
      version: 1,
      salt: await this.authWitnessProvider.getSalt(),
      deployer: AztecAddress.ZERO,
      currentContractClassId: contractClass.id,
      originalContractClassId: contractClass.id, // has to be proper original id?
      initializationHash: Fr.ZERO,
      publicKeys: (await deriveKeys(secretKey)).publicKeys,
    } as ContractInstance
    const address = await computeContractAddressFromInstance(instance)

    return { address, ...instance }
  }

  async getDeploymentFunctionAndArgs() {
    // return await this.authWitnessProvider.getDeploymentFunctionAndArgs()
    return undefined
  }

  getAuthWitnessProvider(address: CompleteAddress): ObsidionAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
