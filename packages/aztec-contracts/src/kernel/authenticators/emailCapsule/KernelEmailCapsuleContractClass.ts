import { ContractArtifact } from "@aztec/aztec.js"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { type CompleteAddress } from "@aztec/circuit-types"
import { KernelAccountWithEmailCapsuleContractArtifact } from "../../../artifacts/KernelAccountWithEmailCapsule.js"
import { Fr, AuthWitness, AztecAddress } from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { EmailCapsuleAuthenticatorInterface } from "./interfaces.js"
import { JwtInput } from "../../../email/emailRegistrytest.js"

export interface KernelEmailCapsuleAuthWitnessProviderInterface extends AuthWitnessProvider {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthType(): number
  getDeploymentArgs(): Promise<[AztecAddress, Fr[], boolean]>
  getAddress(): AztecAddress
  getAuthenticator(): EmailCapsuleAuthenticatorInterface
  setAuthenticator(authenticator: EmailCapsuleAuthenticatorInterface): void
}

export class KernelEmailCapsuleContractClass extends DefaultAccountContract {
  constructor(
    private authWitnessProvider: EmailCapsuleAuthenticatorInterface,
    private addingEmail: boolean = false,
  ) {
    super(KernelAccountWithEmailCapsuleContractArtifact as ContractArtifact)
  }

  async getDeploymentArgs(): Promise<any[] | undefined> {
    const args = await this.authWitnessProvider.getDeploymentArgs()
    if (!args) return undefined

    // Check if args is an array and has the expected properties
    if (!Array.isArray(args)) {
      throw new Error("Deployment args is not an array")
    }

    if (args.length !== 3) {
      throw new Error(`Invalid deployment args length: ${args}. Expected 3 arguments.`)
    }

    if (!args[0] || !args[1] || args[2] === undefined) {
      throw new Error("Missing required arguments")
    }

    return args
  }

  getAuthWitnessProvider(address: CompleteAddress): EmailCapsuleAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
