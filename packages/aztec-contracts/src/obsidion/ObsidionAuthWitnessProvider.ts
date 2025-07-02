import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/aztec.js"
import { ObsidionAuthWitnessProviderInterface } from "./ObsidionAccountContractClass.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"

export class ObsidionAuthWitnessProvider implements ObsidionAuthWitnessProviderInterface {
  constructor(private authenticator: ObsidionAuthenticatorInterface) {}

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
    console.log("[ObsidionAuthWitnessProvider] createAuthWit...")
    return this.authenticator.createAuthWit(messageHash)
  }

  public setAuthenticator(authenticator: ObsidionAuthenticatorInterface) {
    this.authenticator = authenticator
  }
}
