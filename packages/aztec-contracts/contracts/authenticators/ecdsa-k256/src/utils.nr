use dep::aztec::{
    keys::getters::{get_nsk_app, get_public_keys},
    note::{
        note_getter_options::NoteStatus,
        utils::{compute_note_hash_read, compute_note_hash_for_nullification_from_note_hash_read},
        retrieved_note::RetrievedNote,
    },
    oracle::notes::{get_notes, check_nullifier_exists},
    protocol_types::{
        address::AztecAddress,
        constants::GENERATOR_INDEX__NOTE_NULLIFIER,
        hash::poseidon2_hash_with_separator,
        traits::Hash,
    },
};

use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;

/// Checks if a note at the given storage slot has been nullified (uninstalled).
/// 
/// This function is used to determine whether a public key note has been uninstalled
/// by checking if its nullifier exists on-chain.
/// 
/// ## Parameters
/// - `storage_slot`: The storage slot where the note is stored.
/// - `owner`: The account address that owns the note (used for nullifier computation).
/// 
/// ## Returns
/// - `true` if the note has been nullified (uninstalled), `false` otherwise.
pub unconstrained fn is_note_nullified(
    storage_slot: Field,
    owner: AztecAddress,
) -> bool {

    let retrieved_note: RetrievedNote<EcdsaPublicKeyNote> = unsafe { view_note_unconstrained(storage_slot, owner) };

    // 2. Compute the note hash read
    let note_hash_read = compute_note_hash_read::<EcdsaPublicKeyNote>(retrieved_note);

    // 3. Compute the note hash for nullification
    let note_hash_for_nullification = compute_note_hash_for_nullification_from_note_hash_read::<EcdsaPublicKeyNote>(retrieved_note, note_hash_read);

    // 4. Get owner's nullifier public key master and compute the secret
    let owner_npk_m = get_public_keys(owner).npk_m;
    let owner_npk_m_hash = owner_npk_m.hash();
    let secret = get_nsk_app(owner_npk_m_hash);

    // 5. Compute the note's nullifier
    let nullifier = poseidon2_hash_with_separator(
        [note_hash_for_nullification, secret],
        GENERATOR_INDEX__NOTE_NULLIFIER,
    );

    check_nullifier_exists(nullifier)
}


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
        NoteStatus.ACTIVE_OR_NULLIFIED, // view_note() from  aztec.nr sets this to ACTIVE, but we need to know if it's nullified without getting "failed to get a note" error.
    );

    opt_notes[0].expect(f"Failed to get a note")
}