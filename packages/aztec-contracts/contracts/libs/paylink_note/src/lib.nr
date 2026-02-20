use aztec::{
    macros::notes::note,
    protocol_types::{
        address::AztecAddress,
        traits::{Deserialize, Packable, Serialize, ToField},
    },
    context::{note_hash_read::NoteHashRead, PrivateContext},
    note::{
        lifecycle::destroy_note_unsafe,
        note_getter::get_note,
        retrieved_note::RetrievedNote,
    },
    utils::comparison::Comparator,
};
use dep::poseidon::poseidon2::Poseidon2;
use dep::token::Token;
use router::utils::privately_check_timestamp;

/// Note for a Paylink
/// - The hash is the committed data, for paytoemail, this is the email hash
/// - For claim with zkpassport, this will be the committed data, ie the hash of the name, DOB, etc
/// - For Twitter, this will be the account handle etc.

/// The sender is needed so that initator of the paylink can claim back in
/// the appropriate time range.

/// The data field is the packed amount and claimable timestamps.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct PaylinkNote {
    pub hash: Field,
    pub sender_hash: Field,
    pub data: Field,
}



/// Packs a u128 amount and two u64 timestamps into a single Field element.
///
/// This function converts three separate values into a 32-byte array and then
/// packs them into a single Field element for efficient storage.
///
/// Memory layout (32 bytes total):
/// - Bytes 0-15:  amount (u128) - 16 bytes
/// - Bytes 16-23: from_claimable (u64) - 8 bytes
/// - Bytes 24-31: until_claimable (u64) - 8 bytes
///
/// # Parameters
/// - `amount`: The token amount as a u128 (supports up to ~3.4e38)
/// - `from_claimable`: Start timestamp as u64 (Unix timestamp in seconds)
/// - `until_claimable`: End timestamp as u64 (Unix timestamp in seconds)
///
/// # Returns
/// A single Field element containing all three values packed together
///
pub fn pack_data(amount: u128, from_claimable: u64, until_claimable: u64) -> Field {
    // TODO: Should we do all of this client-side before inputing the values into the contract?
    // The converting from unsigned ints to fields?

    // Convert into bigendian fields
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();
    let from_claimable_bytes: [u8; 32] = (from_claimable as Field).to_be_bytes();
    let until_claimable_bytes: [u8; 32] = (until_claimable as Field).to_be_bytes();

    // init the combined array
    let mut combined: [u8; 32] = [0; 32];

    // Copy last 16 bytes of amount (u128)
    for i in 0..16 {
        combined[i] = amount_bytes[16 + i];
    }

    // Copy last 8 bytes of from_claimable (u64)
    for i in 0..8 {
        combined[16 + i] = from_claimable_bytes[24 + i];
    }

    // Copy last 8 bytes of until_claimable (u64)
    for i in 0..8 {
        combined[24 + i] = until_claimable_bytes[24 + i];
    }

    let data_field = pack_be_bytes_into_field::<32, 32>(combined);
    data_field
}

// converts single big-endian byte array into a field element.
pub fn pack_be_bytes_into_field<let NBytes: u32, let MAX_FIELD_SIZE: u32>(
    x: [u8; NBytes],
) -> Field {
    let mut result: Field = 0;

    // Iterate through each byte in big-endian order
    // Each iteration: result = result * 256 + current_byte
    // This builds up the number from most significant to least significant byte
    for i in 0..MAX_FIELD_SIZE {
        result *= 256;  // Shift previous result left by 8 bits (multiply by 256)
        result += x[i] as Field;  // Add current byte
    }

    result
}

/// Unpacks a Field element back into its constituent u128 and u64 values.
///
/// This function reverses the packing done by `pack_data`, extracting the
/// original amount and two timestamp values from a single Field element.
///
/// Memory layout (32 bytes total):
/// - Bytes 0-15:  amount (u128) - 16 bytes
/// - Bytes 16-23: from_claimable (u64) - 8 bytes
/// - Bytes 24-31: until_claimable (u64) - 8 bytes
///
/// # Parameters
/// - `data_field`: The packed Field element to unpack
///
/// # Returns
/// A tuple containing:
/// - `amount`: The token amount as u128
/// - `from_claimable`: Start timestamp as u64
/// - `until_claimable`: End timestamp as u64
pub fn unpack_data(data_field: Field) -> (u128, u64, u64) {
  let bytes: [u8; 32] = data_field.to_be_bytes();

  // Extract amount (first 16 bytes)
  let mut amount: u128 = 0;
  for i in 0..16 {
      amount = amount * 256 + (bytes[i] as u128);
  }

  // Extract from_claimable (next 8 bytes)
  let mut from_claimable: u64 = 0;
  for i in 0..8 {
      from_claimable = from_claimable * 256 + (bytes[16 + i] as u64);
  }

  // Extract until_claimable (last 8 bytes)
  let mut until_claimable: u64 = 0;
  for i in 0..8 {
      until_claimable = until_claimable * 256 + (bytes[24 + i] as u64);
  }

  (amount, from_claimable, until_claimable)
}


/// Shared refund logic for post-claim period (now > until_claimable).
/// Fetches and destroys the note from the given storage slot, checks the timestamp,
/// asserts the sender, and transfers tokens back.
///
/// Called by refund_deposit in SendToEmail, ZKPEscrow, and TwitterTLS contracts.
pub fn execute_refund_deposit(
    sender: AztecAddress,
    contract_address: AztecAddress,
    storage_slot: Field,
    token: AztecAddress,
    context: &mut PrivateContext,
) {
    let sender_hash = Poseidon2::hash([sender.to_field()], 1);

    let note = _get_note(context, storage_slot);

    let (amount_val, _, until_claimable_val) = unpack_data(note.data);

    // Post-claim period: now > until_claimable
    privately_check_timestamp(Comparator.GT, until_claimable_val, context);

    assert(sender_hash == note.sender_hash, "not the sender of the note");

    Token::at(token).transfer_private_to_private(contract_address, sender, amount_val, 0).call(context);
}

/// Shared refund logic for grace period (now < from_claimable).
/// Fetches and destroys the note from the given storage slot, checks the timestamp,
/// asserts the sender, and transfers tokens back.
///
/// Called by refund_grace_period in SendToEmail, ZKPEscrow, and TwitterTLS contracts.
pub fn execute_refund_grace_period(
    sender: AztecAddress,
    contract_address: AztecAddress,
    storage_slot: Field,
    token: AztecAddress,
    context: &mut PrivateContext,
) {
    let sender_hash = Poseidon2::hash([sender.to_field()], 1);

    let note = _get_note(context, storage_slot);

    let (amount_val, from_claimable_val, _) = unpack_data(note.data);

    // Grace period: now < from_claimable
    privately_check_timestamp(Comparator.LT, from_claimable_val, context);

    assert(sender_hash == note.sender_hash, "not the sender of the note");

    Token::at(token).transfer_private_to_private(contract_address, sender, amount_val, 0).call(context);
}



pub fn _get_note(
    context: &mut PrivateContext,
    storage_slot: Field,
) -> PaylinkNote {
    let (retrieved_note, note_hash_for_read_request): (RetrievedNote<PaylinkNote>, NoteHashRead) =
        get_note(context, Option::none(), storage_slot);
    let note = retrieved_note.note;
    destroy_note_unsafe(context, retrieved_note, note_hash_for_read_request);
    note
}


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
