import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { AUTH_TYPE } from "../../utils/types.js"
import { getIsLazyValidationActive } from "./utils.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"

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
  protected lazyValidationActive: boolean | undefined = undefined
  protected accountClassId: Fr | undefined = undefined

  // Each authenticator should define its pubkey index (constant for now)
  protected readonly pubkeyIndex: Fr = new Fr(1)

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
    this.lazyValidationActive = true
  }

  /**
   * Check if lazy validation is active for the given account
   */
  async isLazyValidationActive(
    aztecNode: AztecNode,
    accountAddress: AztecAddress,
  ): Promise<boolean> {
    console.log("isLazyValidationActive")
    // If already determined to be active (via setAccountClassId), return true
    if (this.lazyValidationActive === true) {
      console.log("lazyValidationActive is true")
      return true
    }

    // Query the chain to check
    this.lazyValidationActive = await getIsLazyValidationActive(
      accountAddress,
      aztecNode,
      this.getAddress(),
    )
    return this.lazyValidationActive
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
  abstract getSalt(): Promise<Fr>

  /**
   * Create the base auth witness (indices 0-66)
   * Layout:
   *   [0]: authmod_address
   *   [1-64]: pubkeys (64 fields) - only set if lazyValidationActive, otherwise 0s
   *   [65]: class_id - only set if lazyValidationActive, otherwise 0
   *   [66]: pubkey_index
   */
  protected async createAuthWitBase(): Promise<Fr[]> {
    const witness: Fr[] = new Array(SIGNATURE_INDEX).fill(Fr.ZERO)

    // [0]: authmod_address
    witness[AUTHMOD_ADDRESS_INDEX] = this.address.toField()

    // If lazy validation is active, populate pubkeys and class_id
    if (this.lazyValidationActive && this.accountClassId) {
      // [1-64]: pubkeys
      const pubkeys = await this.getPubkeys()
      const pubkeysFrArray = Array.from(pubkeys).map((byte) => new Fr(byte))
      for (let i = 0; i < PUBKEYS_LEN; i++) {
        witness[PUBKEYS_INDEX + i] = pubkeysFrArray[i] ?? Fr.ZERO
      }

      // [65]: class_id
      witness[CLASS_ID_INDEX] = this.accountClassId
    }
    // If not lazy validation, indices 1-65 remain as Fr.ZERO

    // [66]: pubkey_index
    witness[PUBKEY_INDEX_INDEX] = this.pubkeyIndex

    return witness
  }

  /**
   * Initialize lazy validation state.
   * If lazy validation is active, fetches the class ID via callback and sets it.
   *
   * @param aztecNode - The Aztec node for querying chain state
   * @param accountAddress - The account address to check lazy validation for
   * @param getClassId - Callback to fetch the contract class ID when needed
   */
  async initializeLazyValidation(
    aztecNode: AztecNode,
    accountAddress: AztecAddress,
    getClassId: () => Promise<Fr>,
  ): Promise<void> {
    console.log("initializeLazyValidation")
    const isLazyActive = await this.isLazyValidationActive(aztecNode, accountAddress)
    console.log("isLazyActive: ", isLazyActive)
    if (isLazyActive) {
      const classId = await getClassId()
      console.log("classId: ", classId.toString())
      this.setAccountClassId(classId)
    }
  }

  /**
   * Get the cached lazy validation status.
   * Returns true if lazy validation was initialized and is active.
   */
  isLazyValidation(): boolean {
    return this.lazyValidationActive === true
  }

  /**
   * Create auth witness - must be implemented by subclasses
   * Subclasses should call createAuthWitBase() and add their signature
   */
  abstract createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
