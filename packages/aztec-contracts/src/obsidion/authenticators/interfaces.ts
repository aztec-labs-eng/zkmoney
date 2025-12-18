import { AUTH_TYPE } from "../../utils/types.js"
import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitnessProvider } from "@aztec/entrypoints/interfaces"
import { Salt } from "@aztec/aztec.js/account"
import { IValidationMode } from "./ValidationMode.js"

export interface ObsidionAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getPubkeys(): Promise<Buffer>
  getInstallKeys(): Promise<Fr[]>
  setAccountClassId(classId: Fr): void
  getSalt(): Promise<Salt>
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  /**
   * Initialize lazy validation state by comparing salts.
   * If this authenticator's salt matches the account's original salt,
   * lazy validation is enabled and the class ID is set.
   *
   * @param originalSalt - The salt used to derive the account address
   * @param getClassId - Callback to fetch the contract class ID when lazy validation is enabled
   */
  initializeLazyValidation(originalSalt: Salt, getClassId: () => Promise<Fr>): Promise<void>
  /**
   * Get the validation mode object that encapsulates lazy state and deployment requirements.
   */
  getValidationMode(): IValidationMode
}
