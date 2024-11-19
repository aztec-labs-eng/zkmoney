use dep::aztec::prelude::{AztecAddress, NoteHeader, NullifiableNote, PrivateContext};
use dep::aztec::{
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

use std::hash::from_field_unsafe;

#[note]
pub struct MultiSigNote {
    signer_count: u32,
    threshold: u32,
    owner: AztecAddress, // owner to get the secret key to compute the nullifier
}

impl MultiSigNote {
    pub fn new(
       signer_count: u32,
       threshold: u32,  // threshold for the multi-sig
       owner: AztecAddress, // owner to get the secret key to compute the nullifier
    ) -> Self {
        debug_log_format("signer_count {}", [signer_count as Field]);
        debug_log_format("threshold {}", [threshold as Field]);
        debug_log_format("owner {}", [owner.to_field()]);

        MultiSigNote { 
            signer_count, 
            threshold,
            owner, 
            header: NoteHeader::empty() 
        }
    }

    pub fn empty() -> Self {
        MultiSigNote {
            signer_count: 0,
            threshold: 0,
            owner: AztecAddress::zero(),
            header: NoteHeader::empty() 
        }

    }
}

impl NullifiableNote for MultiSigNote {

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