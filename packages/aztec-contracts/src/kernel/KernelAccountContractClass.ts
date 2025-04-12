import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { KernelAccountWithEmailContract, KernelAccountWithEmailContractArtifact } from "../artifacts/KernelAccountWithEmail.js"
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
import { EmailParams } from "./utils/types.js"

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
  constructor(
    private authWitnessProvider: KernelAuthenticatorInterface,
    private emailParams?: EmailParams,
  ) {
    super()
  }

  getContractArtifact(): Promise<ContractArtifact> {
    return Promise.resolve(KernelAccountWithEmailContractArtifact)
  }

  async getDeploymentFunctionAndArgs() {
    return {
      constructorName: "constructor",
      constructorArgs: [],
    }
  }

  async getSudoConstructorCall(address: AztecAddress, wallet: AccountWallet) {
    const args = await this.authWitnessProvider.getDeploymentFunctionAndArgs()
    // const constructorArgs = this.emailParams
    //   ? (args.constructorArgs[0], args.constructorArgs[1], this.emailParams.emailRegistryAddr, this.emailParams.processedJwt)
    //   : (args.constructorArgs[0], args.constructorArgs[1])

      const kernelAccounctContract = await KernelAccountWithEmailContract.at(address, wallet)

      let sudoContractorCall
      if (this.emailParams) {
        sudoContractorCall = await (kernelAccounctContract.methods.constructor_email(
          args.constructorArgs[0], 
          args.constructorArgs[1],
          this.emailParams.emailRegistryAddr,
          this.emailParams.processedJwt as any
        )).request()
      } else {
        sudoContractorCall =  await (kernelAccounctContract.methods.constructor_no_email(
          args.constructorArgs[0], args.constructorArgs[1]
        )).request()
      }

      return sudoContractorCall
  }

  getAuthWitnessProvider(address: CompleteAddress): KernelAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
