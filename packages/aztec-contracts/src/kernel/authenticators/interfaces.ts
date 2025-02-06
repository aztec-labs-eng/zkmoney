import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { AUTH_TYPE } from "../utils/constants.js"
import { KernelAccountWalletWithKey } from "../KernelAccountWalletWithKey.js"

export interface KernelAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getDeploymentArgs(): Promise<any[] | undefined>
  rotate(wallet: KernelAccountWalletWithKey, authKey: any): Promise<void>
  uninstall(): void
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
