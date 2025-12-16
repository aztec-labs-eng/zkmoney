import { AUTH_TYPE } from "../../utils/types.js"
import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { AuthWitnessProvider } from "@aztec/entrypoints/interfaces"

export interface ObsidionAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getPubkeys(): Promise<Buffer>
  getInstallKeys(): Promise<Fr[]>
  isLazyValidationActive(aztecNode: AztecNode, accountAddress: AztecAddress): Promise<boolean>
  setAccountClassId(classId: Fr): void
  getSalt(): Promise<Fr>
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  /**
   * Initialize lazy validation state.
   * If lazy validation is active, fetches the class ID via callback and sets it.
   */
  initializeLazyValidation(
    aztecNode: AztecNode,
    accountAddress: AztecAddress,
    getClassId: () => Promise<Fr>,
  ): Promise<void>
  /**
   * Get the cached lazy validation status.
   * Returns true if lazy validation was initialized and is active.
   */
  isLazyValidation(): boolean
}
