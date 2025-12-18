import { AUTH_TYPE } from "../../utils/types.js"
import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitnessProvider } from "@aztec/entrypoints/interfaces"
import { Salt } from "@aztec/aztec.js/account"
import { IValidationMode, ValidationMode } from "./ValidationMode.js"

export interface ObsidionAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getPubkeys(): Promise<Buffer>
  getInstallKeys(): Promise<Fr[]>
  getSalt(): Promise<Salt>
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  /**
   * Get the validation mode object that encapsulates lazy state, pubkeyIndex, and setup requirements.
   */
  getValidationMode(): IValidationMode
  /**
   * Set the validation mode. Called by the account after determining lazy vs non-lazy mode.
   * @param validationMode - The validation mode to set
   */
  setValidationMode(validationMode: ValidationMode): void
}
