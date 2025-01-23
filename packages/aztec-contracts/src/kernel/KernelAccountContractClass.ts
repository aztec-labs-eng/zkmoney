import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { type CompleteAddress } from "@aztec/circuit-types"
import { type ContractArtifact } from "@aztec/foundation/abi"
import { KernelAccountContractArtifact } from "../artifacts/KernelAccount.js"
import { Fr, AuthWitness, AztecAddress } from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { poseidon2Hash } from "@aztec/foundation/crypto"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import { AuthType } from "./utils/constants.js"

export interface KernelAuthWitnessProviderInterface extends AuthWitnessProvider {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getSigningType(): number
  // getInitParams(): Fr[]
  getAddress(): AztecAddress
  // setInitialized(): void
  setAuthType(authType: AuthType): void
  getAuthenticator(): KernelAuthenticatorInterface
}

export class KernelAccountContractClass extends DefaultAccountContract {
  // constructor(private authWitnessProvider: KernelAuthenticatorInterface, private initSecret: Fr[]) {
  //   super(KernelAccountContractArtifact as ContractArtifact)
  // }
  constructor(private authWitnessProvider: KernelAuthenticatorInterface) {
    super(KernelAccountContractArtifact as ContractArtifact)
  }

  // getDeploymentArgs() {
  //   return [poseidon2Hash(this.initSecret)]
  // }
  getDeploymentArgs() {
    return undefined
  }

  getAuthWitnessProvider(address: CompleteAddress): KernelAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
