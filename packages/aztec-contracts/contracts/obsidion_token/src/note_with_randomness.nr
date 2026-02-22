use dep::aztec::{
    context::PrivateContext,
    messages::{
        encryption::{aes128::AES128, message_encryption::MessageEncryption},
        logs::note::private_note_to_message_plaintext,
    },
    note::note_interface::{NoteHash, NoteType},
    oracle::notes::{get_next_app_tag_as_sender, get_sender_for_tags, notify_created_note},
};
use dep::aztec::protocol_types::{
    address::AztecAddress, constants::PRIVATE_LOG_SIZE_IN_FIELDS, debug_log::debug_log_format, traits::{Packable, ToField},
};

/// Prepend a tag field to the log so the recipient can discover it.
/// Reimplemented here because `prefix_with_tag` in aztec-nr is `pub(crate)`.
fn prefix_with_tag<let L: u32>(
    log_without_tag: [Field; L],
    recipient: AztecAddress,
) -> [Field; L + 1] {
    let tag = unsafe {
        let sender = get_sender_for_tags().expect(
            f"Sender for tags is not set when emitting a private log. Set it by calling `set_sender_for_tags(...)`.",
        );
        get_next_app_tag_as_sender(sender, recipient)
    };

    let mut log_with_tag = [0; L + 1];
    log_with_tag[0] = tag;
    for i in 0..log_without_tag.len() {
        log_with_tag[i + 1] = log_without_tag[i];
    }
    log_with_tag
}

/// Create a note with caller-provided randomness and immediately deliver it
/// (constrained, on-chain) to its owner. This is a self-contained replacement
/// for `PrivateSet::insert` + `NoteMessage::deliver(CONSTRAINED_ONCHAIN)` that
/// does not require access to the crate-private `NewNote` struct.
pub fn create_and_deliver_note_with_randomness<Note>(
    context: &mut PrivateContext,
    owner: AztecAddress,
    storage_slot: Field,
    note: Note,
    randomness: Field,
) where
    Note: NoteType + NoteHash + Packable,
{
    let note_hash_counter = context.side_effect_counter;

    debug_log_format("[NOTE_W_RAND] owner: {}, storage_slot: {}, randomness: {}", [owner.to_field(), storage_slot, randomness]);

    let note_hash = note.compute_note_hash(owner, storage_slot, randomness);

    debug_log_format("[NOTE_W_RAND] note_hash (inner): {}", [note_hash]);
    debug_log_format("[NOTE_W_RAND] note_hash_counter: {}", [note_hash_counter as Field]);

    let packed = note.pack();
    debug_log_format("[NOTE_W_RAND] packed[0] (value): {}", [packed[0]]);
    debug_log_format("[NOTE_W_RAND] packed[1] (receipt_id): {}", [packed[1]]);

    notify_created_note(
        owner,
        storage_slot,
        randomness,
        Note::get_id(),
        packed,
        note_hash,
        note_hash_counter,
    );

    context.push_note_hash(note_hash);

    let plaintext = private_note_to_message_plaintext(note, owner, storage_slot, randomness);
    let ciphertext = AES128::encrypt(plaintext, owner);
    let log_content = prefix_with_tag(ciphertext, owner);

    debug_log_format("[NOTE_W_RAND] log tag (field[0]): {}", [log_content[0]]);

    context.emit_raw_note_log(log_content, log_content.len(), note_hash_counter);
}
