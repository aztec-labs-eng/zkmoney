mod test;

use aztec::{
    context::PrivateContext,
    history::note::assert_local_note_was_valid_by,
    macros::notes::note,
    note::{HintedNote, lifecycle::destroy_note, note_getter::{get_note, view_note}, NoteMessage},
    protocol::{
        hash::poseidon2_hash_with_separator,
        storage::map::derive_storage_slot_in_map,
        traits::{Deserialize, Packable, Serialize},
    },
    state_vars::{SinglePrivateImmutable, StateVariable},
};

/// Seconds a removed signer's signatures can outlive the removal, at most.
pub global SIGNER_REVOCATION_DELAY: u64 = 3600;

pub global SIGNER_OP_ADD: Field = 1;
pub global SIGNER_OP_REMOVE: Field = 2;
pub global DOM_SEP__SIGNER_CHANGE: Field = 0x5349474e45525f4348414e4745; // "SIGNER_CHANGE" in hex

#[derive(Eq, Serialize, Packable, Deserialize)]
#[note]
pub struct SignerNote {
    pub key_commitment: Field,
}

/// Signers an account has added, one note per key commitment. Removing a signer nullifies its note.
pub struct RevocableSigners<Context> {
    context: Context,
    storage_slot: Field,
}

impl<Context> StateVariable<1, Context> for RevocableSigners<Context> {
    fn new(context: Context, storage_slot: Field) -> Self {
        assert(storage_slot != 0, "Storage slot 0 not allowed. Storage slots must start from 1.");
        Self { context, storage_slot }
    }

    fn get_storage_slot(self) -> Field {
        self.storage_slot
    }
}

fn signer_slot(storage_slot: Field, key_commitment: Field) -> Field {
    derive_storage_slot_in_map(storage_slot, key_commitment)
}

impl RevocableSigners<&mut PrivateContext> {
    /// A key can be added once, ever: its initialization nullifier stays after a removal.
    pub fn add(self, key_commitment: Field) -> NoteMessage<SignerNote> {
        let slot = signer_slot(self.storage_slot, key_commitment);
        SinglePrivateImmutable::new(self.context, slot).initialize(SignerNote { key_commitment })
    }

    pub fn remove(self, key_commitment: Field) {
        let owner = self.context.this_address();
        let slot = signer_slot(self.storage_slot, key_commitment);
        let signer = get_note::<SignerNote>(self.context, Option::some(owner), slot);
        destroy_note(self.context, signer);
    }

    /// Proves the key's signer note existed and was not nullified as of the anchor block. This bounds nothing in
    /// time by itself: `assert_authorized` adds the expiration cap.
    pub fn assert_active(self, key_commitment: Field) {
        let owner = self.context.this_address();
        let slot = signer_slot(self.storage_slot, key_commitment);
        // Safety: `assert_active_with_hint` constrains the hint.
        let hint = unsafe { view_note(Option::some(owner), slot) };
        self.assert_active_with_hint(key_commitment, hint);
    }

    /// `assert_active` with the note supplied by the caller.
    pub fn assert_active_with_hint(self, key_commitment: Field, hint: HintedNote<SignerNote>) {
        let slot = signer_slot(self.storage_slot, key_commitment);
        // A note hash carries no note type, so the slot is what stops another note of the account standing in.
        assert(hint.storage_slot == slot, "signer note slot mismatch");
        // The nullifier is derived with the owner's key, and `remove` only emits the one for this contract.
        assert(hint.owner == self.context.this_address(), "signer note owner mismatch");
        // `add` only writes a key's note at that key's slot, so the slot implies this. Asserted as defence in depth.
        assert(hint.note.key_commitment == key_commitment, "signer note key mismatch");
        // Anchor header only: any older header lets the prover pick a block from before the removal.
        assert_local_note_was_valid_by(self.context.get_anchor_block_header(), hint, self.context);
    }

    /// Accepts the committed key or an active added key. Either way the transaction's expiration is capped at
    /// `SIGNER_REVOCATION_DELAY` after its anchor, so the expiration does not show which key signed.
    pub fn assert_authorized(self, key_commitment: Field, committed_key: Field) {
        let anchor_timestamp = self.context.get_anchor_block_header().timestamp();
        self.context.set_expiration_timestamp(anchor_timestamp + SIGNER_REVOCATION_DELAY);

        if key_commitment != committed_key {
            self.assert_active(key_commitment);
        }
    }
}

/// Commits to a signer change: which operation, which key.
pub fn compute_signer_change_hash(operation: Field, key_commitment: Field) -> Field {
    poseidon2_hash_with_separator([operation, key_commitment], DOM_SEP__SIGNER_CHANGE)
}
