use dep::aztec::{
    note::{
        note_getter_options::NoteStatus,
        retrieved_note::RetrievedNote,
    },
    oracle::notes::get_notes,
    protocol_types::address::AztecAddress,
};

use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;

// NOTE: is_note_nullified has been removed.
// Uninstalling (revoking) keys is not supported due to the "devil's proof" problem.
// See private-state-security-analysis.md for details.

pub unconstrained fn view_note_unconstrained(
    storage_slot: Field,
    owner: AztecAddress,
) -> RetrievedNote<EcdsaPublicKeyNote> {
    // oracle::notes::get_notes returns [Option<RetrievedNote<Note>>; MaxNotes]
    let opt_notes: [Option<RetrievedNote<EcdsaPublicKeyNote>>; 1] = get_notes(
        Option::some(owner), // owner filter - none to get any note at this slot
        storage_slot,
        0,
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        1, // limit
        0, // offset
        NoteStatus.ACTIVE, // Changed from ACTIVE_OR_NULLIFIED since we don't need nullification checks
    );

    opt_notes[0].expect(f"Failed to get a note")
}
