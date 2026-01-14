import { AUTH_TYPE } from "../../utils/types.js"
import { Fr } from "@aztec/aztec.js/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitnessProvider } from "@aztec/entrypoints/interfaces"

/**
 * Simplified authenticator interface after nuke-lazy refactor.
 *
 * No longer uses ValidationMode - just pubkeyIndex.
 * isSetup is determined by account's getIsInitializedCached().
 */
export interface ObsidionAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getPubkeys(): Promise<[Buffer<ArrayBufferLike>, Buffer<ArrayBufferLike>]>
  getInstallKeys(): Promise<Fr[]>
  createAuthWit(messageHash: Fr): Promise<AuthWitness>

  /**
   * Get the pubkey index for auth witness construction.
   * - 0n for first key (setup tx)
   * - Queried index for subsequent keys
   */
  getPubkeyIndex(): bigint

  /**
   * Set the pubkey index. Called by account after querying the authenticator contract.
   * @param index - The pubkey index to use
   */
  setPubkeyIndex(index: bigint): void
}
