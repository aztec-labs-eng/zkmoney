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
import { JwtInput } from "../email/utils.js"
import { EmailParams } from "./utils/helper.js"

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

  async getDeploymentFunctionAndArgs(): Promise<{ constructorName: string; constructorArgs: any[] } | undefined> {
    const args = await this.authWitnessProvider.getDeploymentFunctionAndArgs()
    
    if (this.emailParams) {
      // Email constructor case
      return {
        constructorName: 'constructor_email',
        constructorArgs: [args.constructorArgs[0], args.constructorArgs[1], this.emailParams.emailRegistryAddr, this.emailParams.processedJwt]
      };
    } else {
      // No email constructor case
      return {
        constructorName: 'constructor_no_email',
        constructorArgs: [args.constructorArgs[0], args.constructorArgs[1]]
      };
    }
  }

  getAuthWitnessProvider(address: CompleteAddress): KernelAuthenticatorInterface {
    return this.authWitnessProvider
  }
}