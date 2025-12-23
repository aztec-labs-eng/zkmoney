import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { assert } from "ts-essentials"

import { type JwtInput, serializeJwtInputToFields } from "../../../email/utils.js"
import {
  MPK_JWT_CAPSULE_SLOT,
  MAX_RECOVERY_WITNESS_LEN,
  JWK_SERIALIZED_LEN,
} from "../../../utils/constants.js"
import {
  IRecoveryMethod,
  type RecoveryInstallArgs,
  type RecoveryMethodArtifacts,
} from "../types.js"
import { CapsuleBuilder } from "../CapsuleBuilder.js"

/**
 * Witness array layout for recovery auth witness.
 * NOTE: The Noir code (recovery_authwit.nr) currently has all indices set to 0 - this is a bug.
 * These indices represent the intended layout once the Noir code is fixed.
 */
const RECOVERY_MODULE_ADDRESS_INDEX = 0
const RECOVERY_INDEX_INDEX = 1
const RECOVERY_PARAM_CAPSULE_SLOT_INDEX = 2

export type MpkJwtProposeInputs = {
  /** The MPK preimage that hashes (with domain separator) to the on-chain mpk_hash. */
  mpkWithSaltPreimage: Fr
  /** JWT input from Google OAuth flow. */
  jwtInput: JwtInput
}

/**
 * MPK+JWT recovery method.
 *
 * Produces:
 * - Recovery auth witness for outerHash with shape [module_address, recovery_index, capsule_slot]
 * - Capsules that provide mpk_preimage and JWTInput data, matching recovery_authwit.nr expectations
 *
 * Capsule layout:
 * ```
 * baseSlot -> [mpkSlot, jwtSlot]        (2 u32 values indicating nested slots)
 * mpkSlot  -> [mpkWithSaltPreimage]     (1 Field)
 * jwtSlot  -> JWTInput serialized       (JWK_SERIALIZED_LEN Fields)
 * ```
 */
export class MpkJwtRecoveryMethod implements IRecoveryMethod<MpkJwtProposeInputs> {
  readonly type = "mpk_jwt" as const

  /**
   * Build module install args. Validates that required fields are present.
   */
  buildInstallArgs(args: RecoveryInstallArgs): RecoveryInstallArgs {
    assert(!args.mpkHash.isZero(), "mpkHash cannot be zero")
    assert(!args.emailHash.isZero(), "emailHash cannot be zero")
    assert(!args.newAuthmodAddress.isZero(), "newAuthmodAddress cannot be zero")
    return args
  }

  async buildProposeArtifacts(
    params: {
      recoveryModuleAddress: AztecAddress
      recoveryIndex: Fr
      outerHash: Fr
    } & MpkJwtProposeInputs,
  ): Promise<RecoveryMethodArtifacts> {
    const { recoveryModuleAddress, recoveryIndex, outerHash, mpkWithSaltPreimage, jwtInput } =
      params

    assert(!recoveryModuleAddress.isZero(), "recoveryModuleAddress cannot be zero")
    assert(!outerHash.isZero(), "outerHash cannot be zero")

    // Serialize JWT input to field array using shared utility
    const jwtFields = serializeJwtInputToFields(jwtInput)

    // Validate serialized length matches Noir expectation
    if (jwtFields.length !== JWK_SERIALIZED_LEN) {
      throw new Error(
        `JWT serialization length mismatch: got ${jwtFields.length}, expected ${JWK_SERIALIZED_LEN}. ` +
          `Update JWK_SERIALIZED_LEN constant or check JWTInput serialization.`,
      )
    }

    // Build capsules using CapsuleBuilder:
    // Capsule layout (matches recovery_authwit.nr):
    //   baseSlot -> [mpkSlot, jwtSlot]        (pointer capsule)
    //   mpkSlot  -> [mpkWithSaltPreimage]     (1 Field)
    //   jwtSlot  -> JWTInput serialized       (JWK_SERIALIZED_LEN Fields)
    const builder = new CapsuleBuilder(recoveryModuleAddress, MPK_JWT_CAPSULE_SLOT)
    builder.addPointerCapsule([
      new Fr(MPK_JWT_CAPSULE_SLOT + 1n),
      new Fr(MPK_JWT_CAPSULE_SLOT + 2n),
    ])
    builder.addCapsule([mpkWithSaltPreimage])
    builder.addCapsule(jwtFields)

    // Build witness array with correct indices
    const witness: Fr[] = new Array(MAX_RECOVERY_WITNESS_LEN).fill(Fr.ZERO)
    witness[RECOVERY_MODULE_ADDRESS_INDEX] = recoveryModuleAddress.toField()
    witness[RECOVERY_INDEX_INDEX] = recoveryIndex
    witness[RECOVERY_PARAM_CAPSULE_SLOT_INDEX] = new Fr(MPK_JWT_CAPSULE_SLOT)

    const authWitness = new AuthWitness(outerHash, witness)

    return {
      outerHash,
      authWitnesses: [authWitness],
      capsules: builder.build(),
    }
  }
}
