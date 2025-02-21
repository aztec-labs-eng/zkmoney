import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { type CompleteAddress } from "@aztec/circuit-types"
import { type ContractArtifact } from "@aztec/foundation/abi"
import { KernelAccountWithEmailContractArtifact } from "../../../artifacts/KernelAccountWithEmail.js"
import { Fr, AuthWitness, AztecAddress } from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { EmailAuthenticatorInterface } from "./interfaces.js"
import { JwtInput } from "../../../email/emailRegistrytest.js"

export interface KernelEmailAuthWitnessProviderInterface extends AuthWitnessProvider {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthType(): number
  getDeploymentArgs(): Promise<[AztecAddress, Fr[], boolean, AztecAddress, JwtInput]>
  getAddress(): AztecAddress
  getAuthenticator(): EmailAuthenticatorInterface
  setAuthenticator(authenticator: EmailAuthenticatorInterface): void
}

export class KernelEmailContractClass extends DefaultAccountContract {
  constructor(
    private authWitnessProvider: EmailAuthenticatorInterface,
    private addingEmail: boolean = false,
    private emailRegistryAddress?: AztecAddress,
    private jwt?: JwtInput,
  ) {
    super(KernelAccountWithEmailContractArtifact as ContractArtifact)
  }

  async getDeploymentArgs() {
    const args = await this.authWitnessProvider.getDeploymentArgs()
    if (!args) return undefined

    console.log("Args from authenticator:", args)
    console.log("Adding email (this.addingEmail):", this.addingEmail)
    console.log("Email registry address:", this.emailRegistryAddress?.toString())

    return args
  }

  getAuthWitnessProvider(address: CompleteAddress): EmailAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
