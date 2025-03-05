import { ContractArtifact } from "@aztec/aztec.js"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { type CompleteAddress } from "@aztec/circuit-types"
import { type ContractArtifact as AbiContractArtifact } from "@aztec/foundation/abi"
import { KernelAccountWithEmailContractArtifact } from "../../../artifacts/KernelAccountWithEmail.js"
import { Fr, AuthWitness, AztecAddress } from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { EmailAuthenticatorInterface } from "./interfaces.js"
import { JwtInput } from "../../../email/emailRegistrytest.js"

export interface KernelEmailAuthWitnessProviderInterface extends AuthWitnessProvider {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthType(): number
  getDeploymentArgs(): Promise<
    [AztecAddress, Fr[], AztecAddress] | [AztecAddress, Fr[], AztecAddress, JwtInput]
  >
  getAddress(): AztecAddress
  getAuthenticator(): EmailAuthenticatorInterface
  setAuthenticator(authenticator: EmailAuthenticatorInterface): void
}

export class KernelEmailContractClass extends DefaultAccountContract {
  constructor(
    private authWitnessProvider: EmailAuthenticatorInterface,
    private emailRegistryAddress?: AztecAddress,
    private jwt?: JwtInput,
  ) {
    super(KernelAccountWithEmailContractArtifact as ContractArtifact)
  }

  async getDeploymentArgs(): Promise<any[] | undefined> {
    const args = await this.authWitnessProvider.getDeploymentArgs()
    if (!args) return undefined

    // Check if args is an array and has the expected properties
    if (!Array.isArray(args)) {
      throw new Error("Deployment args is not an array")
    }

    if (args.length !== 3 && args.length !== 4) {
      throw new Error(`Invalid deployment args length: ${args}. Expected 3 or 4 arguments.`)
    }

    if (this.jwt && args.length === 4) {
      if (!args[2] || !args[3]) {
        throw new Error("Missing required JWT arguments")
      }
      return args
    } else {
      if (!args[0] || !args[1] || !args[2]) {
        throw new Error("Missing required arguments")
      }
      return args.slice(0, 3)
    }
  }

  getAuthWitnessProvider(address: CompleteAddress): EmailAuthenticatorInterface {
    return this.authWitnessProvider
  }
}
