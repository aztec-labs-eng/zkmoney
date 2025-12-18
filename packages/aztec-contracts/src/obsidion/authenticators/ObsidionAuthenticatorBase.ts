import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AUTH_TYPE } from "../../utils/types.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { Salt } from "@aztec/aztec.js/account"
import { IValidationMode, ValidationMode } from "./ValidationMode.js"

// Witness layout indices (matches EcdsaAuthWitness in Noir)
export const AUTHMOD_ADDRESS_INDEX = 0
export const PUBKEYS_INDEX = 1
export const PUBKEYS_LEN = 64
export const CLASS_ID_INDEX = 65
export const PUBKEY_INDEX_INDEX = 66
export const SIGNATURE_INDEX = 67

/**
 * Abstract base class for Obsidion authenticators.
 * Handles lazy validation logic and auth witness base creation.
 */
export abstract class ObsidionAuthenticatorBase implements ObsidionAuthenticatorInterface {
  protected validationMode: ValidationMode = ValidationMode.lazy()
  protected accountClassId: Fr | undefined = undefined

  // Each authenticator should define its pubkey index (constant for now)
  protected readonly pubkeyIndex: Fr = new Fr(0)

  constructor(protected address: AztecAddress) {}

  /**
   * Get the authenticator module address
   */
  getAddress(): AztecAddress {
    return this.address
  }

  /**
   * Set the account class ID for lazy validation
   */
  setAccountClassId(classId: Fr): void {
    this.accountClassId = classId
  }

  /**
   * Get the validation mode object
   */
  getValidationMode(): IValidationMode {
    return this.validationMode
  }

  /**
   * Get public keys as Buffer - must be implemented by subclasses
   */
  abstract getPubkeys(): Promise<Buffer>

  /**
   * Get the auth type - must be implemented by subclasses
   */
  abstract getAuthType(): AUTH_TYPE

  /**
   * Get the auth key - must be implemented by subclasses
   */
  abstract getAuthKey(): any

  /**
   * Get install keys for the authenticator module
   */
  abstract getInstallKeys(): Promise<Fr[]>

  /**
   * Get the salt for address derivation
   */
  abstract getSalt(): Promise<Salt>

  /**
   * Create the base auth witness (indices 0-66)
   * Layout:
   *   [0]: authmod_address
   *   [1-64]: pubkeys (64 fields) - only set if lazy, otherwise 0s
   *   [65]: class_id - only set if lazy, otherwise 0
   *   [66]: pubkey_index
   */
  protected async createAuthWitBase(): Promise<Fr[]> {
    const witness: Fr[] = new Array(SIGNATURE_INDEX).fill(Fr.ZERO)

    // [0]: authmod_address
    witness[AUTHMOD_ADDRESS_INDEX] = this.address.toField()

    // If lazy validation is active, populate pubkeys and class_id
    if (this.validationMode.isLazy && this.accountClassId) {
      // [1-64]: pubkeys
      const pubkeys = await this.getPubkeys()
      const pubkeysFrArray = Array.from(pubkeys).map((byte) => new Fr(byte))
      for (let i = 0; i < PUBKEYS_LEN; i++) {
        witness[PUBKEYS_INDEX + i] = pubkeysFrArray[i] ?? Fr.ZERO
      }

      // [65]: class_id
      witness[CLASS_ID_INDEX] = this.accountClassId
      witness[PUBKEY_INDEX_INDEX] = this.pubkeyIndex
    } else {
      // TODO: figure out how to fetch the correct pubkey_index
      witness[PUBKEY_INDEX_INDEX] = Fr.ONE
    }
    // [66]: pubkey_index

    return witness
  }

  /**
   * Initialize lazy validation state by comparing salts.
   * If this authenticator's salt matches the account's original salt,
   * lazy validation is enabled and the class ID is set.
   *
   * @param originalSalt - The salt used to derive the account address
   * @param getClassId - Callback to fetch the contract class ID when lazy validation is enabled
   */
  async initializeLazyValidation(originalSalt: Salt, getClassId: () => Promise<Fr>): Promise<void> {
    console.log("initializeLazyValidation")

    // Compare this authenticator's salt with the original salt used to derive the address
    const candidateSalt = await this.getSalt()
    const isLazy = Number(candidateSalt) === Number(originalSalt)

    console.log("candidateSalt: ", candidateSalt.toString())
    console.log("originalSalt: ", originalSalt.toString())
    console.log("isLazy (salt match): ", isLazy)

    if (isLazy) {
      const classId = await getClassId()
      console.log("classId: ", classId.toString())
      this.setAccountClassId(classId)
      this.validationMode = ValidationMode.lazy()
    } else {
      this.setAccountClassId(Fr.ZERO)
      // TODO: Determine if deployment is needed based on on-chain state
      // For now, assume mustDeploy=true when not lazy (new authenticator needs install)
      this.validationMode = ValidationMode.nonLazyWithDeploy()
    }
  }

  /**
   * Create auth witness - must be implemented by subclasses
   * Subclasses should call createAuthWitBase() and add their signature
   */
  abstract createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
