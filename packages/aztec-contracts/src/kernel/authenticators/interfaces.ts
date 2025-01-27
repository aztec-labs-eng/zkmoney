import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import { AuthWitnessProvider } from "@aztec/aztec.js"
import { AUTH_TYPE, AUTH_ACTION_TYPE } from "../utils/constants.js"

export interface KernelAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getDeploymentArgs(): Promise<any[] | undefined>
  setAuthActionType(authActionType: AUTH_ACTION_TYPE): void
  setPendingAuthKey(pendingAuthKey: any): void
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
