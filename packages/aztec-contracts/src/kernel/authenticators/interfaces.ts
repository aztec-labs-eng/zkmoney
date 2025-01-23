import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"

export interface KernelAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getSigningPrivateKey(): any
  getSigningType(): number
  getInstallParams(): Fr[]
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  prepareRotate(newSigningPrivateKey: any): void
  prepareUninstall(): void
}
