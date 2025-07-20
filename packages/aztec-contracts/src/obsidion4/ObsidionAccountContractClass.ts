import { DefaultAccountContract } from "@aztec/accounts/defaults"
// import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
import {
  Fr,
  AuthWitness,
  AztecAddress,
  CompleteAddress,
  type ContractArtifact,
  AccountWallet,
  FunctionCall,
  AztecNode,
} from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { EmailParams } from "../utils/types.js"
import { ContractService } from "../services/ContractService.js"
import { ObsidionAccount4ContractArtifact } from "../artifacts/ObsidionAccount4.js"

export interface ObsidionAuthWitnessProviderInterface extends AuthWitnessProvider {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthType(): number
  // getDeploymentFunctionAndArgs(): Promise<{
  //   /** The name of the function used to deploy the contract */
  //   constructorName: string
  //   /** The args to the function used to deploy the contract */
  //   constructorArgs: any[]
  // }>
  getAddress(): AztecAddress
  getAuthenticator(): ObsidionAuthenticatorInterface
  setAuthenticator(authenticator: ObsidionAuthenticatorInterface): void
  // setRotated(): void
}

export class ObsidionAccountContractClass extends DefaultAccountContract {
  // private contractService: ContractService = ContractService.getInstance()
  private artifact: ContractArtifact | null = null

  public static async create(
    authWitnessProvider: ObsidionAuthenticatorInterface,
    // emailParams?: EmailParams,
    address?: AztecAddress,
    secretKey?: Fr,
  ) {
    console.log("[ObsidionAccountContractClass] create...")
    try {
      // const classInstance = new ObsidionAccountContractClass(authWitnessProvider, emailParams)
      const classInstance = new ObsidionAccountContractClass(authWitnessProvider)
      // if (address && secretKey) {
      //   await classInstance.contractService.registerUserAccount(address, secretKey)
      // }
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
    // if (this.artifact) {
    //   return this.artifact
    // }
    // this.artifact = await this.contractService.getArtifactForContract("kernelAccount")
    // return this.artifact
    return ObsidionAccount4ContractArtifact
  }

  async getDeploymentFunctionAndArgs() {
    console.log("[ObsidionAccountContractClass] getDeploymentFunctionAndArgs...")
    // return await this.authWitnessProvider.getDeploymentFunctionAndArgs()
    return undefined
  }

  getAuthWitnessProvider(address: CompleteAddress): ObsidionAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
