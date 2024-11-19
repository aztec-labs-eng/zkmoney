use dep::aztec::prelude::{AztecAddress, NoteHeader, NullifiableNote, PrivateContext};
use dep::aztec::{
    encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
    note::utils::compute_note_hash_for_nullify,
    keys::getters::{get_nsk_app, get_public_keys},
    protocol_types::{
        traits::Serialize,
        constants::GENERATOR_INDEX__NOTE_NULLIFIER, 
        hash::poseidon2_hash_with_separator,
    },
    macros::notes::note,
    oracle::debug_log::{debug_log, debug_log_format},
};

#[note]
pub struct OwnerNote {
    owner_id: u32,
    weight: u32,
    owner: AztecAddress,
}

impl OwnerNote {
    pub fn new(owner_id: u32, weight: u32, owner: AztecAddress) -> Self {
        debug_log_format("owner_id {}", [owner_id as Field]);
        debug_log_format("weight {}", [weight as Field]);
        debug_log_format("owner {}", [owner.to_field()]);
        OwnerNote { owner_id, weight, owner, header: NoteHeader::empty() }
    }

    pub fn empty() -> Self {
        OwnerNote { owner_id: 0, weight: 0, owner: AztecAddress::zero(), header: NoteHeader::empty() }
    }
}


impl NullifiableNote for OwnerNote {

    fn compute_nullifier(
        self,
        context: &mut PrivateContext,
        note_hash_for_nullify: Field,
    ) -> Field {
        let owner_npk_m_hash: Field = get_public_keys(self.owner).npk_m.hash();
        let secret = context.request_nsk_app(owner_npk_m_hash);
        poseidon2_hash_with_separator(
            [note_hash_for_nullify, secret],
            GENERATOR_INDEX__NOTE_NULLIFIER as Field,
        )
        // TODO: share note with owner
        // needs owner's encryption pubkey???
        // only if it's a new enc key and not zero value
    }

    unconstrained fn compute_nullifier_without_context(self) -> Field {
        let note_hash_for_nullify = compute_note_hash_for_nullify(self);
        let owner_npk_m_hash: Field = get_public_keys(self.owner).npk_m.hash();
        let secret = get_nsk_app(owner_npk_m_hash);
        poseidon2_hash_with_separator(
            [note_hash_for_nullify, secret],
            GENERATOR_INDEX__NOTE_NULLIFIER as Field,
        )
    }
}