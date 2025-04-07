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
  constructor(private authWitnessProvider: KernelAuthenticatorInterface) {
    super()
  }

  getContractArtifact(): Promise<ContractArtifact> {
    return Promise.resolve(KernelAccountWithEmailContractArtifact)
  }

  async getDeploymentFunctionAndArgs() {
    return this.authWitnessProvider.getDeploymentFunctionAndArgs()
  }

  getAuthWitnessProvider(address: CompleteAddress): KernelAuthenticatorInterface {
    return this.authWitnessProvider
  }
}