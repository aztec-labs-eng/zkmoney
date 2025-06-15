import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { KernelAccountContract } from "../artifacts/KernelAccount.js"
import {
  Fr,
  AuthWitness,
  AztecAddress,
  CompleteAddress,
  type ContractArtifact,
  AccountWallet,
} from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import { EmailParams } from "../utils/types.js"
import { ContractService } from "../services/ContractService.js"

export interface KernelAuthWitnessProviderInterface extends AuthWitnessProvider {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthType(): number
  getDeploymentFunctionAndArgs(): Promise<{
    /** The name of the function used to deploy the contract */
    constructorName: string
    /** The args to the function used to deploy the contract */
    constructorArgs: any[]
  }>
  getAddress(): AztecAddress
  getAuthenticator(): KernelAuthenticatorInterface
  setAuthenticator(authenticator: KernelAuthenticatorInterface): void
}

export class KernelAccountContractClass extends DefaultAccountContract {
  private contractService: ContractService = ContractService.getInstance()
  private artifact: ContractArtifact | null = null

  public static async create(
    authWitnessProvider: KernelAuthenticatorInterface,
    emailParams?: EmailParams,
    address?: AztecAddress,
    secretKey?: Fr,
  ) {
    try {
      const classInstance = new KernelAccountContractClass(authWitnessProvider, emailParams)
      if (address && secretKey) {
        await classInstance.contractService.registerUserAccount(address, secretKey)
      }
      return classInstance
    } catch (error) {
      console.error("Error registering kernel account contract:", error)
      throw error
    }
  }

  private constructor(
    private authWitnessProvider: KernelAuthenticatorInterface,
    private emailParams?: EmailParams,
  ) {
    super()
  }

  async getContractArtifact(): Promise<ContractArtifact> {
    if (this.artifact) {
      return this.artifact
    }
    this.artifact = await this.contractService.getArtifactForContract("kernelAccount")
    return this.artifact
  }

  async getDeploymentFunctionAndArgs() {
    return undefined
  }

  async getSudoConstructorCall(address: AztecAddress, wallet: AccountWallet) {
    const args = await this.authWitnessProvider.getDeploymentFunctionAndArgs()

    const artifact = await this.getContractArtifact()
    const kernelAccounctContract = await KernelAccountContract.at(address, artifact, wallet)

    let sudoContractorCall
    // if (this.emailParams) {
    //   sudoContractorCall = await kernelAccounctContract.methods
    //     .constructor_email(
    //       args.constructorArgs[0],
    //       args.constructorArgs[1],
    //       this.emailParams.emailRegistryAddr,
    //       this.emailParams.processedJwt as any,
    //     )
    //     .request()
    // } else {
    //   sudoContractorCall = await kernelAccounctContract.methods
    //     .constructor_no_email(args.constructorArgs[0], args.constructorArgs[1])
    //     .request()
    // }
    if (this.emailParams) {
      sudoContractorCall = await kernelAccounctContract.methods.constructor_email(
        args.constructorArgs[0],
        args.constructorArgs[1],
        this.emailParams.emailRegistryAddr,
        this.emailParams.processedJwt as any,
      )
    } else {
      sudoContractorCall = await kernelAccounctContract.methods.constructor_no_email(
        args.constructorArgs[0],
        args.constructorArgs[1],
      )
    }

    return sudoContractorCall
  }

  getAuthWitnessProvider(address: CompleteAddress): KernelAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
