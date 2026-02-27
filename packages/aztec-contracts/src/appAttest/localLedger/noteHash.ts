// // import { Fr } from "@aztec/foundation/curves/bn254"
// // import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
// // import type { AztecAddress } from "@aztec/stdlib/aztec-address"
// // import { DomainSeparator } from "@aztec/constants"

// /**
//  * Precompute the inner note hash for a standard `UintNote` using the same
//  * two-round formula as the `#[note]` macro generates in Noir:
//  *
//  *   partial_commitment = poseidon2([owner, storage_slot, randomness], NOTE_HASH)
//  *   note_hash          = poseidon2([partial_commitment, value],       NOTE_HASH)
//  *
//  * For UintNote { value: u128 }:
//  *   pack(note) = [value_as_field]
//  */
// export async function computeUintNoteHashInner(fields: {
//   amount: bigint
//   owner: AztecAddress
//   storageSlot: Fr
//   randomness: Fr
// }): Promise<Fr> {
//   const partialCommitment = await poseidon2HashWithSeparator(
//     [fields.owner, fields.storageSlot, fields.randomness],
//     GeneratorIndex.NOTE_HASH,
//   )
//   return poseidon2HashWithSeparator(
//     [partialCommitment, new Fr(fields.amount)],
//     GeneratorIndex.NOTE_HASH,
//   )
// }
