// import { Fr } from "@aztec/foundation/curves/bn254"
// import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
// import type { AztecAddress } from "@aztec/stdlib/aztec-address"
// import { DomainSeparator } from "@aztec/constants"

// /**
//  * Precompute the inner note hash for an `ObsidionTransferNote` using the same
//  * formula as the `#[note]` macro generates in Noir:
//  *
//  *   note_hash = poseidon2_hash_with_separator(
//  *     pack(note) ++ [owner, storage_slot, randomness],
//  *     GENERATOR_INDEX__NOTE_HASH
//  *   )
//  *
//  * For ObsidionTransferNote { value: u128, receipt_id: Field }:
//  *   pack(note) = [value_as_field, receipt_id]
//  */
// export async function computeObsidionNoteHashInner(fields: {
//   amount: bigint
//   receiptId: Fr
//   owner: AztecAddress
//   storageSlot: Fr
//   randomness: Fr
// }): Promise<Fr> {
//   const valueAsField = new Fr(fields.amount)

//   return poseidon2HashWithSeparator(
//     [valueAsField, fields.receiptId, fields.owner, fields.storageSlot, fields.randomness],
//     DomainSeparator.NOTE_HASH,
//   )
// }
