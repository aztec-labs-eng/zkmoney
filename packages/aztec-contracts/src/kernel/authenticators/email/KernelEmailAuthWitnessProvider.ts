import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/circuits.js"
import { KernelEmailAuthWitnessProviderInterface } from "./KernelEmailContractClass.js"
import { EmailAuthenticatorInterface } from "./interfaces.js"

export class KernelEmailAuthWitnessProvider implements KernelEmailAuthWitnessProviderInterface {
  constructor(private authenticator: EmailAuthenticatorInterface) {}

  getAddress() {
    return this.authenticator.getAddress()
  }

  getAuthType() {
    return this.authenticator.getAuthType()
  }

  getAuthenticator() {
    return this.authenticator
  }

  getDeploymentArgs() {
    return this.authenticator.getDeploymentArgs()
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[KernelAuthWitnessProvider] createAuthWit...")
    return this.authenticator.createAuthWit(messageHash)
  }

  public setAuthenticator(authenticator: EmailAuthenticatorInterface) {
    this.authenticator = authenticator
  }
}
