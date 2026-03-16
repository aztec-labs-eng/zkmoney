use aztec::{
    macros::notes::note,
    protocol::{
        address::AztecAddress,
        traits::{Deserialize, FromField, Packable, Serialize, ToField},
    },
    context::PrivateContext,
    note::{
        lifecycle::destroy_note,
        note_getter::get_note,
    },
    utils::comparison::Comparator,
    oracle::capsules,
};
use poseidon::poseidon2::Poseidon2;
use obsidion_token::ObsidionToken;
use public_checks::utils::privately_check_timestamp;

// Hardcoded addresses -- patched at compile time by test/utils/patchPaylinkEmail.ts
// Shared across all paylink flavors (email, twitter, zkpassport, etc.)
pub global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field(0x2f03c11533189bded7d6755ecfea7d0f6f1d89eca6ad808de4d3cfc83905f0bc);

/// Note for a Paylink
/// - hash: the committed data (email hash, zkpassport hash, twitter handle, etc.)
/// - sender_hash: so the initiator can reclaim in the appropriate time range
/// - data: packed amount and claimable timestamps
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct PaylinkNote {
    pub hash: Field,
    pub sender_hash: Field,
    pub data: Field,
}

// =============================================
// CAPSULE SLOTS (one per paylink method)
// =============================================

/// Capsule slot for the claim transfer receipt.
pub global CLAIM_CAPSULE_SLOT: Field = 0x504c5f434c41494d; // "PL_CLAIM"
/// Capsule slot for the refund transfer receipt.
pub global REFUND_CAPSULE_SLOT: Field = 0x504c5f524546554e44; // "PL_REFUND"
/// Capsule slot for the deposit transfer receipt.
pub global DEPOSIT_CAPSULE_SLOT: Field = 0x504c5f4445504f534954; // "PL_DEPOSIT"

// =============================================
// PACKING / UNPACKING
// =============================================

/// Packs a u128 amount and two u64 timestamps into a single Field element.
///
/// Memory layout (32 bytes total):
/// - Bytes 0-15:  amount (u128)
/// - Bytes 16-23: from_claimable (u64)
/// - Bytes 24-31: until_claimable (u64)
pub fn pack_data(amount: u128, from_claimable: u64, until_claimable: u64) -> Field {
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();
    let from_claimable_bytes: [u8; 32] = (from_claimable as Field).to_be_bytes();
    let until_claimable_bytes: [u8; 32] = (until_claimable as Field).to_be_bytes();

    let mut combined: [u8; 32] = [0; 32];

    for i in 0..16 {
        combined[i] = amount_bytes[16 + i];
    }
    for i in 0..8 {
        combined[16 + i] = from_claimable_bytes[24 + i];
    }
    for i in 0..8 {
        combined[24 + i] = until_claimable_bytes[24 + i];
    }

    pack_be_bytes_into_field::<32, 32>(combined)
}

pub fn pack_be_bytes_into_field<let NBytes: u32, let MAX_FIELD_SIZE: u32>(
    x: [u8; NBytes],
) -> Field {
    let mut result: Field = 0;
    for i in 0..MAX_FIELD_SIZE {
        result *= 256;
        result += x[i] as Field;
    }
    result
}

/// Unpacks a Field element back into (amount, from_claimable, until_claimable).
pub fn unpack_data(data_field: Field) -> (u128, u64, u64) {
    let bytes: [u8; 32] = data_field.to_be_bytes();

    let mut amount: u128 = 0;
    for i in 0..16 {
        amount = amount * 256 + (bytes[i] as u128);
    }

    let mut from_claimable: u64 = 0;
    for i in 0..8 {
        from_claimable = from_claimable * 256 + (bytes[16 + i] as u64);
    }

    let mut until_claimable: u64 = 0;
    for i in 0..8 {
        until_claimable = until_claimable * 256 + (bytes[24 + i] as u64);
    }

    (amount, from_claimable, until_claimable)
}

// =============================================
// TRANSFER HELPER
// =============================================

/// Loads the note_randomness from a 1-field capsule and calls ObsidionToken::transfer_private_to_private.
/// The caller (TS) must provide two capsules:
///   1. (paylinkAddress, capsule_slot) -> [note_randomness]  (for this function)
///   2. (TOKEN_ADDRESS, note_randomness) -> 16-field capsule  (for the token contract)
pub fn transfer_with_capsule(
    from: AztecAddress,
    to: AztecAddress,
    amount: u128,
    capsule_slot: Field,
    context: &mut PrivateContext,
) {
    let capsule: [Field; 1] = unsafe {
        let opt: Option<[Field; 1]> = capsules::load(context.this_address(), capsule_slot);
        assert(opt.is_some(), "missing paylink transfer capsule");
        opt.unwrap()
    };

    let note_randomness = capsule[0];

    ObsidionToken::at(TOKEN_ADDRESS).transfer_private_to_private(from, to, amount, note_randomness, 0).call(context);
}

// =============================================
// CLAIM (shared across paylink flavors)
// =============================================

/// Shared claim logic. Reads note, enforces claim window, checks commitment hash, transfers tokens.
pub fn execute_claim(
    sender: AztecAddress,
    contract_address: AztecAddress,
    storage_slot: Field,
    commitment_hash: Field,
    context: &mut PrivateContext,
) {
    let note = _get_note(context, storage_slot);
    let (amount_val, from_claimable_val, until_claimable_val) = unpack_data(note.data);

    // Enforce claim window: from_claimable <= now <= until_claimable
    privately_check_timestamp(Comparator.GTE, from_claimable_val, context);
    privately_check_timestamp(Comparator.LTE, until_claimable_val, context);

    assert(note.hash == commitment_hash, "Incorrect commitment to claim");

    transfer_with_capsule(contract_address, sender, amount_val, CLAIM_CAPSULE_SLOT, context);
}

// =============================================
// REFUND (shared across paylink flavors)
// =============================================

/// Shared refund logic. Returns (from_claimable, until_claimable)
/// so the caller can enforce the appropriate timestamp check.
pub fn execute_refund(
    sender: AztecAddress,
    contract_address: AztecAddress,
    storage_slot: Field,
    context: &mut PrivateContext,
) -> (u64, u64) {
    let sender_hash = Poseidon2::hash([sender.to_field()], 1);
    let note = _get_note(context, storage_slot);
    let (amount_val, from_claimable_val, until_claimable_val) = unpack_data(note.data);

    assert(sender_hash == note.sender_hash, "not the sender of the note");

    transfer_with_capsule(contract_address, sender, amount_val, REFUND_CAPSULE_SLOT, context);

    (from_claimable_val, until_claimable_val)
}

// =============================================
// NOTE GETTER
// =============================================

/// Reads the paylink note and pushes a nullifier to prevent replay.
/// A second call with the same storage_slot will fail due to duplicate nullifier.
pub fn _get_note(
    context: &mut PrivateContext,
    storage_slot: Field,
) -> PaylinkNote {
    let note = get_note(context, Option::none(), storage_slot).note;

    let nullifier = Poseidon2::hash([context.this_address().to_field(), storage_slot], 2);
    context.push_nullifier(nullifier);

    note
}

// =============================================
// TESTS
// =============================================

#[test]
fn test_pack_unpack_timestamp_like_values() {
    let amount: u128 = 1000000000000000000;
    let from_claimable: u64 = 1704067200;
    let until_claimable: u64 = 1735689600;

    let packed = pack_data(amount, from_claimable, until_claimable);
    let (unpacked_amount, unpacked_from, unpacked_until) = unpack_data(packed);

    assert_eq(unpacked_amount, amount);
    assert_eq(unpacked_from, from_claimable);
    assert_eq(unpacked_until, until_claimable);
}
