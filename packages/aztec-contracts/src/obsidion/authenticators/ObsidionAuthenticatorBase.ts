import { Fr } from "@aztec/aztec.js/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AUTH_TYPE } from "../../utils/types.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"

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
  abstract getPubkeys(): Promise<[Buffer<ArrayBufferLike>, Buffer<ArrayBufferLike>]>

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
   * Create the base auth witness (indices 0-1).
   *
   * Layout:
   *   [0]: authmod_address
   *   [1]: pubkey_index
   *
   * Subclasses add signature starting at index 2.
   */
  protected async createAuthWitBase(): Promise<Fr[]> {
    console.log("[AuthWitBase] ═══════════════════════════════════════════")
    console.log("[AuthWitBase] createAuthWitBase starting...")
    console.log("[AuthWitBase] address:", this.address.toString())
    console.log("[AuthWitBase] pubkeyIndex:", this.pubkeyIndex?.toString?.() ?? "undefined")
    console.log("[AuthWitBase] pubkeyIndex type:", typeof this.pubkeyIndex)
    
    const witness: Fr[] = new Array(SIGNATURE_INDEX).fill(Fr.ZERO)
    console.log("[AuthWitBase] Created witness array with length:", witness.length)

    // [0]: authmod_address
    const addressField = this.address.toField()
    console.log("[AuthWitBase] addressField:", addressField.toString())
    witness[AUTHMOD_ADDRESS_INDEX] = addressField

    // [1]: pubkey_index
    console.log("[AuthWitBase] Creating Fr for pubkeyIndex:", this.pubkeyIndex)
    try {
      const pubkeyIndexField = new Fr(this.pubkeyIndex)
      console.log("[AuthWitBase] pubkeyIndexField:", pubkeyIndexField.toString())
      witness[PUBKEY_INDEX_INDEX] = pubkeyIndexField
    } catch (frError: any) {
      console.error("[AuthWitBase] ERROR creating Fr from pubkeyIndex:", frError?.message ?? frError)
      throw frError
    }

    console.log("[AuthWitBase] Base witness created successfully")
    console.log("[AuthWitBase] ═══════════════════════════════════════════")
    return witness
  }

  /**
   * Create auth witness - must be implemented by subclasses
   * Subclasses should call createAuthWitBase() and add their signature
   */
  abstract createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
