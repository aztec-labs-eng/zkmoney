use aztec::{
    authwit::auth::{compute_inner_authwit_hash, IS_VALID_SELECTOR},
    hash::hash_args,
    macros::notes::note,
    protocol::{
        address::{AztecAddress, EthAddress},
        traits::{Deserialize, FromField, Packable, Serialize, ToField},
    },
    context::PrivateContext,
    note::{
        lifecycle::destroy_note,
        note_getter::get_note,
    },
    utils::comparison::Comparator,
};
use poseidon::poseidon2::Poseidon2;
use token::Token;
use token_bridge_interface::TokenBridge;
use public_checks::utils::privately_check_timestamp;

// Hardcoded addresses -- patched at compile time by test/utils/patchPaylinkEmail.ts
// Shared across all paylink flavors (email, twitter, zkpassport, etc.)
pub global TOKEN_BRIDGE_ADDRESS: AztecAddress = AztecAddress::from_field(0x1b90517f560a415ea7f6733652f50d4e756d6780dc24526d62cd955ae389d53d);
pub global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field(0x2ea6603ced8a28f60bd230dfac820bea786746beb35be5760ed854f666d10136);

// burn_private((Field),u128,Field) selector
pub global BURN_PRIVATE_SELECTOR: Field = 0xc282ed79;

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
// CLAIM (shared across paylink flavors)
// =============================================

/// Shared claim logic for L2 transfers.
/// Reads note, enforces claim window, checks commitment hash, transfers tokens.
/// Returns the note for flavor-specific checks (e.g. email registry).
pub fn execute_claim_l2(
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

    Token::at(TOKEN_ADDRESS).transfer_private_to_private(contract_address, sender, amount_val, 0).call(context);
}

/// Shared claim logic for L1 bridge exit.
/// Reads note, enforces claim window, checks commitment hash, exits to L1 via bridge.
pub fn execute_claim_l1(
    contract_address: AztecAddress,
    storage_slot: Field,
    commitment_hash: Field,
    l1_recipient: EthAddress,
    context: &mut PrivateContext,
) {
    let note = _get_note(context, storage_slot);
    let (amount_val, from_claimable_val, until_claimable_val) = unpack_data(note.data);

    // Enforce claim window: from_claimable <= now <= until_claimable
    privately_check_timestamp(Comparator.GTE, from_claimable_val, context);
    privately_check_timestamp(Comparator.LTE, until_claimable_val, context);

    assert(note.hash == commitment_hash, "Incorrect commitment to claim");

    TokenBridge::at(TOKEN_BRIDGE_ADDRESS).exit_to_l1_private(l1_recipient, amount_val, 0).call(context);
}

// =============================================
// REFUND (shared across paylink flavors)
// =============================================

/// Shared refund logic for L2. Returns (from_claimable, until_claimable)
/// so the caller can enforce the appropriate timestamp check.
pub fn execute_refund_l2(
    sender: AztecAddress,
    contract_address: AztecAddress,
    storage_slot: Field,
    context: &mut PrivateContext,
) -> (u64, u64) {
    let sender_hash = Poseidon2::hash([sender.to_field()], 1);
    let note = _get_note(context, storage_slot);
    let (amount_val, from_claimable_val, until_claimable_val) = unpack_data(note.data);

    assert(sender_hash == note.sender_hash, "not the sender of the note");

    Token::at(TOKEN_ADDRESS).transfer_private_to_private(contract_address, sender, amount_val, 0).call(context);

    (from_claimable_val, until_claimable_val)
}

/// Shared refund logic for L1 bridge exit. Returns (from_claimable, until_claimable)
/// so the caller can enforce the appropriate timestamp check.
pub fn execute_refund_l1(
    storage_slot: Field,
    l1_recipient: EthAddress,
    context: &mut PrivateContext,
) -> (u64, u64) {
    let sender_hash = Poseidon2::hash([l1_recipient.to_field()], 1);
    let note = _get_note(context, storage_slot);
    let (amount_val, from_claimable_val, until_claimable_val) = unpack_data(note.data);

    assert(sender_hash == note.sender_hash, "not the correct l1 recipient");

    TokenBridge::at(TOKEN_BRIDGE_ADDRESS).exit_to_l1_private(l1_recipient, amount_val, 0).call(context);

    (from_claimable_val, until_claimable_val)
}

// =============================================
// AUTHWIT (shared across paylink flavors)
// =============================================

/// Verifies that the inner_hash matches a burn_private call from the bridge
/// for the escrowed amount. Returns IS_VALID_SELECTOR on success.
pub fn verify_burn_authwit(
    inner_hash: Field,
    contract_address: AztecAddress,
    note: PaylinkNote,
) -> Field {
    let (amount, _, _) = unpack_data(note.data);

    let args_hash = hash_args([contract_address.to_field(), amount as Field, 0]);
    let expected = compute_inner_authwit_hash([
        TOKEN_BRIDGE_ADDRESS.to_field(),
        BURN_PRIVATE_SELECTOR,
        args_hash,
    ]);

    assert(expected == inner_hash, "only burn_private from bridge allowed");

    IS_VALID_SELECTOR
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
