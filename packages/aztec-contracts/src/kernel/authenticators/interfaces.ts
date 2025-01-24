import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { AuthType } from "../utils/constants"

export interface KernelAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getSigningPrivateKey(): any
  getSigningType(): number
  // getInstallParams(): Fr[]
  getDeploymentArgs(): any[] | undefined
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  switchAuthType(authType: AuthType): void
  setPendingSigningPrivateKey(pendingSigningPrivateKey: Buffer): void
  // prepareRotate(newSigningPrivateKey: any): void
  // prepareUninstall(): void
}
