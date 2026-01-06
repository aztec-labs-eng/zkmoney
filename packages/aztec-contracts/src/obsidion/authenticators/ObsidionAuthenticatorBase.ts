import { Fr } from "@aztec/aztec.js/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AUTH_TYPE } from "../../utils/types.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { Salt } from "@aztec/aztec.js/account"

/**
 * Simplified witness layout after nuke-lazy refactor.
 *
 * Layout:
 *   [0]: authmod_address
 *   [1]: pubkey_index
 *   [2+]: signature (64 bytes for ECDSA)
 */
export const AUTHMOD_ADDRESS_INDEX = 0
export const PUBKEY_INDEX_INDEX = 1
export const SIGNATURE_INDEX = 2

/**
 * Abstract base class for Obsidion authenticators.
 * Handles auth witness base creation.
 *
 * Simplified after nuke-lazy: no ValidationMode, just pubkeyIndex.
 */
export abstract class ObsidionAuthenticatorBase implements ObsidionAuthenticatorInterface {
  /**
   * The pubkey index to use in auth witnesses.
   * - 0n for setup tx (first key installed at index 0)
   * - Queried from authenticator contract for subsequent keys
   */
  protected pubkeyIndex: bigint = 0n

  constructor(protected address: AztecAddress) {}

  /**
   * Get the authenticator module address
   */
  getAddress(): AztecAddress {
    return this.address
  }

  /**
   * Get the pubkey index for auth witness construction
   */
  getPubkeyIndex(): bigint {
    return this.pubkeyIndex
  }

  /**
   * Set the pubkey index. Called by account after querying the authenticator contract.
   * @param index - The pubkey index to use
   */
  setPubkeyIndex(index: bigint): void {
    this.pubkeyIndex = index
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
   * Get the salt for address derivation.
   * After nuke-lazy: this is a constant.
   */
  abstract getSalt(): Promise<Salt>

  /**
   * Create the base auth witness (indices 0-1).
   *
   * Layout:
   *   [0]: authmod_address
   *   [1]: pubkey_index
   *
   * Subclasses add signature starting at index 2.
   */
  protected async createAuthWitBase(): Promise<Fr[]> {
    const witness: Fr[] = new Array(SIGNATURE_INDEX).fill(Fr.ZERO)

    // [0]: authmod_address
    witness[AUTHMOD_ADDRESS_INDEX] = this.address.toField()

    // [1]: pubkey_index
    witness[PUBKEY_INDEX_INDEX] = new Fr(this.pubkeyIndex)

    return witness
  }

  /**
   * Create auth witness - must be implemented by subclasses
   * Subclasses should call createAuthWitBase() and add their signature
   */
  abstract createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
