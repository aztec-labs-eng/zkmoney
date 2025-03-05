import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { AUTH_TYPE } from "../../utils/constants.js"
import { KernelAccountWalletWithKey } from "../../KernelAccountWalletWithKey.js"
import { JwtInput } from "../../../email/emailRegistrytest.js"

export interface EmailAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getDeploymentArgs(): Promise<
    [AztecAddress, Fr[], AztecAddress] | [AztecAddress, Fr[], AztecAddress, JwtInput]
  >
  rotate(wallet: KernelAccountWalletWithKey, authKey: any): Promise<void>
  uninstall(): void
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
