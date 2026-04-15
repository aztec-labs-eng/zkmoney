import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { Capsule } from "@aztec/stdlib/tx"

/**
 * Arguments for installing a recovery note on the recovery module contract.
 */
export type RecoveryInstallArgs = {
  /** Index for this recovery setup (auto-incremented per account). */
  recoveryIndex: bigint
  /** Hash of the MPK (master password key) with salt. */
  mpkHash: Fr
  /** Hash of the email address used for JWT verification. */
  emailHash: Fr
  /** Delay period (in blocks or seconds depending on contract) before recovery can execute. */
  delay: Fr
  /** Expiry time after which the recovery proposal becomes invalid. */
  expiry: Fr
  /** Address of the new authenticator module to enable upon successful recovery. */
  newAuthmodAddress: AztecAddress
}

/**
 * Output of recovery-method witness/capsule construction.
 *
 * - `outerHash` is the message hash used by the recovery module to load authwitness/capsules.
 *   Per design: outerHash = RecoveryPayload.hash() (same as AppPayload hash).
 * - `authWitnesses` must include an AuthWitness for `outerHash` that matches `recovery_authwit.nr`.
 * - `capsules` must include all capsules referenced by the witness (and any nested references).
 */
export type RecoveryMethodArtifacts = {
  /** The hash that the recovery module uses to lookup auth witness and capsules. */
  outerHash: Fr
  /** Auth witnesses to include in the transaction. */
  authWitnesses: AuthWitness[]
  /** Capsules containing method-specific data (MPK preimage, JWT input, etc.). */
  capsules: Capsule[]
}
