import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/circuits.js"
import { KernelAuthWitnessProviderInterface } from "./KernelAccountContract.js"
import { padWitness } from "./utils/padder.js"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import { IS_INIT_FLAG } from "./utils/constants.js"
export class KernelAuthWitnessProvider implements KernelAuthWitnessProviderInterface {
  constructor(
    private authenticator: KernelAuthenticatorInterface,
    private secretKey: Fr,
    private chainId: Fr,
    private version: Fr,
    private isInitialized: boolean,
  ) {}

  setInitialized() {
    this.isInitialized = true
    this.secretKey = Fr.ZERO
  }

  getAddress() {
    return this.authenticator.getAddress()
  }

  getSigningType() {
    return this.authenticator.getSigningType()
  }

  getInitParams() {
    return this.authenticator.getInitParams()
  }

  getIsWithAppPayload() {
    return this.authenticator.getIsWithAppPayload()
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    if (this.isInitialized) {
      console.log("[GenericAuthWitnessProvider] createAuthWit...")
      return this.authenticator.createAuthWit(messageHash)
    } else {
      console.log("[GenericAuthWitnessProvider] createAuthWit... (initializing)")
      const witness = [new Fr(IS_INIT_FLAG.INIT), this.secretKey, this.chainId, this.version]

      return Promise.resolve(new AuthWitness(messageHash, padWitness(witness)))
    }
  }

  getAuthenticator() {
    return this.authenticator
  }

  switchAuthenticator(authenticator: KernelAuthenticatorInterface) {
    this.authenticator = authenticator
  }
}
