import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/circuits.js"
import { KernelAuthWitnessProviderInterface } from "./KernelAccountContractClass.js"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"

export class KernelAuthWitnessProvider implements KernelAuthWitnessProviderInterface {
  private payloadHashes: Fr[] = []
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

  getDeploymentArgs() {
    return this.authenticator.getDeploymentArgs()
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[KernelAuthWitnessProvider] createAuthWit...")
    return this.authenticator.createAuthWit(messageHash)
  }

  public setAuthenticator(authenticator: KernelAuthenticatorInterface) {
    this.authenticator = authenticator
  }

  public setPayloadHashes(payloadHashes: Fr[]) {
    this.payloadHashes = payloadHashes
  }
}
