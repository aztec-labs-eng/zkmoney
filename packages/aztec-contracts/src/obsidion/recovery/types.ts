import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { Capsule } from "@aztec/stdlib/tx"
import type { ExecutionPayload } from "@aztec/entrypoints/payload"

/**
 * Recovery method identifiers.
 * Extend this union to add new recovery types.
 */
export type RecoveryType = "mpk_jwt"

/**
 * Arguments for installing a recovery note on the recovery module contract.
 */
export type RecoveryInstallArgs = {
  /** Index for this recovery setup (auto-incremented per account). */
  recoveryIndex: Fr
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

/**
 * Common interface for all recovery methods (MPK/JWT is the first implementation).
 *
 * IMPORTANT: This is NOT an ObsidionAuthenticatorInterface.
 * Recovery methods should NEVER be used to sign normal transactions.
 * They are exclusively for account recovery flows.
 *
 * @typeParam TProposeInputs - Method-specific inputs required to build propose artifacts.
 */
export interface IRecoveryMethod<TProposeInputs = unknown> {
  /** Identifier for this recovery method type. */
  readonly type: RecoveryType

  /**
   * Validate and normalize install args for the recovery module.
   *
   * Implementations should validate that required fields are set correctly
   * before returning the args.
   *
   * @param args - Install arguments to validate
   * @returns Validated install arguments
   * @throws Error if validation fails
   */
  buildInstallArgs(args: RecoveryInstallArgs): RecoveryInstallArgs

  /**
   * Build the recovery auth witness and capsules for propose_recovery.
   *
   * The returned artifacts contain everything needed to authorize the
   * propose_recovery call on the recovery module.
   *
   * @param params - Recovery parameters including method-specific inputs
   * @returns Auth witnesses and capsules for the transaction
   */
  buildProposeArtifacts(
    params: {
      /** Address of the recovery module contract. */
      recoveryModuleAddress: AztecAddress
      /** Index of this recovery setup. */
      recoveryIndex: Fr
      /** outerHash = RecoveryPayload.hash() - the message hash for auth witness. */
      outerHash: Fr
    } & TProposeInputs,
  ): Promise<RecoveryMethodArtifacts>

  /**
   * Optional helper for constructing module-specific calls.
   * Returning ExecutionPayloads makes it easy to reuse existing EncodedAppEntrypointCalls tooling.
   */
  buildCalls?(params: {
    recoveryModuleAddress: AztecAddress
    outerHash: Fr
    recoveryIndex: Fr
  }): Promise<{
    proposeCall?: ExecutionPayload
    isExecutableCall?: ExecutionPayload
  }>
}
