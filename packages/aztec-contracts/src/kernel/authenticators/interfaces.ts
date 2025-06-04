import { Fr } from "@aztec/foundation/fields"
import { AuthWitness, AuthWitnessProvider, AztecAddress, SendMethodOptions } from "@aztec/aztec.js"
import { AUTH_TYPE } from "../../utils/types.js"
import { KernelAccountWalletWithKey } from "../KernelAccountWalletWithKey.js"

export interface KernelAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getDeploymentFunctionAndArgs(): Promise<{
    /** The name of the function used to deploy the contract */
    constructorName: string
    /** The args to the function used to deploy the contract */
    constructorArgs: any[]
  }>
  // rotate(
  //   wallet: KernelAccountWalletWithKey,
  //   authKey: any,
  //   options?: SendMethodOptions,
  // ): Promise<void>
  rotate(authKey: any): void
  uninstall(): void
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
