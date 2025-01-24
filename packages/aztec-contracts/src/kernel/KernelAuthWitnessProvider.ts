import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/circuits.js"
import { KernelAuthWitnessProviderInterface } from "./KernelAccountContractClass.js"
import { padWitness } from "./utils/padder.js"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
// import { IS_INIT_FLAG } from "./utils/constants.js"
import { AuthType } from "./utils/constants.js"

export class KernelAuthWitnessProvider implements KernelAuthWitnessProviderInterface {
  constructor(
    private authenticator: KernelAuthenticatorInterface, // private isInitialized: boolean, // private authType: AuthType,
  ) {}

  // setInitialized() {
  //   this.isInitialized = true
  // }

  getAddress() {
    return this.authenticator.getAddress()
  }

  getSigningType() {
    return this.authenticator.getSigningType()
  }

  getAuthenticator() {
    return this.authenticator
  }

  // getDeploymentArgs() {
  //   return [this.getAddress().toField(), this.authenticator.getDeploymentArgs()]
  // }
  getDeploymentArgs() {
    return this.authenticator.getDeploymentArgs()
  }

  // getInitParams() {
  //   return this.authenticator.getInitParams()
  // }

  // async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
  //   if (this.isInitialized) {
  //     console.log("[GenericAuthWitnessProvider] createAuthWit...")
  //     return this.authenticator.createAuthWit(messageHash)
  //   } else {
  //     console.log("[GenericAuthWitnessProvider] createAuthWit... (initializing)")
  //     const witness = [new Fr(IS_INIT_FLAG.INIT), this.secretKey, this.chainId, this.version]

  //     return Promise.resolve(new AuthWitness(messageHash, padWitness(witness)))
  //   }
  // }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    // if (this.authType === AuthType.INIT) {
    //   console.log("[KernelAuthWitnessProvider] createAuthWit... (initializing)")
    //   this.authType = AuthType.NULL
    //   return Promise.resolve(new AuthWitness(messageHash, padWitness([new Fr(AuthType.INIT)])))
    // } else {
    console.log("[KernelAuthWitnessProvider] createAuthWit...")
    return this.authenticator.createAuthWit(messageHash)
    // }
  }

  // setAuthType(authType: AuthType) {
  //   this.authType = authType
  // }
}
