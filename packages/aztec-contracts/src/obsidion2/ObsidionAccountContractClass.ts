import { DefaultAccountContract } from "@aztec/accounts/defaults"
// import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
import {
  Fr,
  AuthWitness,
  AztecAddress,
  CompleteAddress,
  type ContractArtifact,
  AccountWallet,
  AztecNode,
} from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { EmailParams } from "../utils/types.js"
import { ContractService } from "../services/ContractService.js"
import { ObsidionAccount2ContractArtifact } from "../artifacts/ObsidionAccount2.js"

export interface ObsidionAuthWitnessProviderInterface extends AuthWitnessProvider {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthType(): number
  getIsAuthKeyEverRotated(aztecNode: AztecNode, args: Fr[]): Promise<boolean>
  getDeploymentFunctionAndArgs(): Promise<{
    /** The name of the function used to deploy the contract */
    constructorName: string
    /** The args to the function used to deploy the contract */
    constructorArgs: any[]
  }>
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
    return ObsidionAccount2ContractArtifact
  }

  async getDeploymentFunctionAndArgs() {
    console.log("[ObsidionAccountContractClass] getDeploymentFunctionAndArgs...")
    // return undefined
    const ret = await this.authWitnessProvider.getDeploymentFunctionAndArgs()
    console.log("[ObsidionAccountContractClass] getDeploymentFunctionAndArgs ret: ", ret)
    return ret
  }

  // async getSudoConstructorCall(address: AztecAddress, wallet: AccountWallet) {
  //   const args = await this.authWitnessProvider.getDeploymentFunctionAndArgs()

  //   const artifact = await this.getContractArtifact()
  //   const obsidionAccounctContract = await ObsidionAccountContract.at(address, artifact, wallet)

  //   let sudoContractorCall

  //   if (this.emailParams) {
  //     sudoContractorCall = obsidionAccounctContract.methods.constructor_email(
  //       args.constructorArgs[0],
  //       args.constructorArgs[1],
  //       this.emailParams.emailRegistryAddr,
  //       this.emailParams.processedJwt as any,
  //     )
  //   } else {
  //     sudoContractorCall = obsidionAccounctContract.methods.constructor_no_email(
  //       args.constructorArgs[0],
  //       args.constructorArgs[1],
  //     )
  //   }

  //   return sudoContractorCall
  // }

  getAuthWitnessProvider(address: CompleteAddress): ObsidionAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
