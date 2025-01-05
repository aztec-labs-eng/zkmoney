import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { type CompleteAddress } from "@aztec/circuit-types"
import { type ContractArtifact } from "@aztec/foundation/abi"
import { KernelAccountContractArtifact } from "../artifacts/KernelAccount.js"
import { Fr, AuthWitness, AztecAddress } from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { poseidon2Hash } from "@aztec/foundation/crypto"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"

export interface KernelAuthWitnessProviderInterface extends AuthWitnessProvider {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getSigningType(): number
  getInitParams(): Fr[]
  getAddress(): AztecAddress
  setInitialized(): void
  getIsWithAppPayload(): boolean
  switchAuthenticator(authenticator: KernelAuthenticatorInterface): void
}

export class KernelAccountContract extends DefaultAccountContract {
  constructor(private authWitnessProvider: KernelAuthenticatorInterface, private initSecret: Fr[]) {
    super(KernelAccountContractArtifact as ContractArtifact)
  }

  getDeploymentArgs() {
    return [poseidon2Hash(this.initSecret)]
  }

  getAuthWitnessProvider(address: CompleteAddress): KernelAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
