import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { KernelAccountWithEmailContractArtifact } from "../artifacts/KernelAccountWithEmail.js"
import {
  Fr,
  AuthWitness,
  AztecAddress,
  CompleteAddress,
  type ContractArtifact,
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
    const args = await this.authWitnessProvider.getDeploymentFunctionAndArgs()
    const constructorName = this.emailParams ? "constructor_email" : "constructor_no_email"
    const constructorArgs = this.emailParams
      ? [...args.constructorArgs, this.emailParams.emailRegistryAddr, this.emailParams.processedJwt]
      : [...args.constructorArgs]

    return {
      constructorName,
      constructorArgs,
    }
  }

  getAuthWitnessProvider(address: CompleteAddress): KernelAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
