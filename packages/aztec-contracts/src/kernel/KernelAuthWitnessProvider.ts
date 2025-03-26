import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/aztec.js"
import { KernelAuthWitnessProviderInterface } from "./KernelAccountContractClass.js"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"

export class KernelAuthWitnessProvider implements KernelAuthWitnessProviderInterface {
  constructor(private authenticator: KernelAuthenticatorInterface) {}

  getAddress() {
    return this.authenticator.getAddress()
  }

  getAuthType() {
    return this.authenticator.getAuthType()
  }

  getAuthenticator() {
    return this.authenticator
  }

  async getDeploymentFunctionAndArgs() {
    return this.authenticator.getDeploymentFunctionAndArgs()
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[KernelAuthWitnessProvider] createAuthWit...")
    return this.authenticator.createAuthWit(messageHash)
  }

  public setAuthenticator(authenticator: KernelAuthenticatorInterface) {
    this.authenticator = authenticator
  }
}
