use dep::aztec::{
    context::{PrivateContext, UtilityContext},
    note::{
        note_getter_options::{NoteGetterOptions, SortOrder},
        note_interface::NoteProperties,
        note_message::MaybeNoteMessage,
        note_viewer_options::NoteViewerOptions,
        retrieved_note::RetrievedNote,
    },
    protocol_types::{
        address::AztecAddress,
        constants::MAX_NOTE_HASH_READ_REQUESTS_PER_CALL,
        debug_log::debug_log_format,
        traits::{Packable, ToField},
    },
    state_vars::{owned_state_variable::OwnedStateVariable, PrivateSet},
};
use std::ops::Add;

use crate::notes::ObsidionTransferNote;

pub struct BalanceSetReceipt<Context> {
    pub set: PrivateSet<ObsidionTransferNote, Context>,
}

// TODO: remove this impl once we allow structs to hold state variables.
impl<Context> OwnedStateVariable<Context> for BalanceSetReceipt<Context> {
    fn new(context: Context, storage_slot: Field, owner: AztecAddress) -> Self {
        Self { set: PrivateSet::new(context, storage_slot, owner) }
    }
}

impl BalanceSetReceipt<UtilityContext> {
    pub unconstrained fn balance_of(self: Self) -> u128 {
        self.balance_of_with_offset(0)
    }

    pub unconstrained fn balance_of_with_offset(self: Self, offset: u32) -> u128 {
        let mut balance = 0 as u128;
        let options = NoteViewerOptions::<ObsidionTransferNote, <ObsidionTransferNote as Packable>::N>::new()
            .set_offset(offset);
        let notes = self.set.view_notes(options);
        for i in 0..options.limit {
            if i < notes.len() {
                balance = balance + notes.get_unchecked(i).value;
            }
        }
        if (notes.len() == options.limit) {
            balance = balance + self.balance_of_with_offset(offset + options.limit);
        }

        balance
    }
}

impl BalanceSetReceipt<&mut PrivateContext> {
    pub fn add(self: Self, addend: u128, receipt_id: Field) -> MaybeNoteMessage<ObsidionTransferNote> {
        let maybe_new_note = if addend == 0 as u128 {
            Option::none()
        } else {
            let addend_note = ObsidionTransferNote { value: addend, receipt_id };
            Option::some(self.set.insert(addend_note).get_new_note())
        };

        MaybeNoteMessage::new(maybe_new_note, self.set.context)
    }

    /// Same as `add`, but takes caller-provided `randomness` so the inner note hash is
    /// precomputable by the sender (needed for receipt signing before tx execution).
    /// Note creation and delivery are handled inline because `NewNote` is crate-private
    /// in aztec-nr and cannot be constructed externally.
    pub fn add_with_randomness(
        self: Self,
        addend: u128,
        receipt_id: Field,
        randomness: Field,
    ) {
        debug_log_format("[BAL_ADD_W_RAND] addend: {}, receipt_id: {}, randomness: {}", [addend as Field, receipt_id, randomness]);
        debug_log_format("[BAL_ADD_W_RAND] owner: {}, storage_slot: {}", [self.set.owner.to_field(), self.set.storage_slot]);
        if addend != 0 as u128 {
            let addend_note = ObsidionTransferNote { value: addend, receipt_id };
            crate::note_with_randomness::create_and_deliver_note_with_randomness(
                self.set.context,
                self.set.owner,
                self.set.storage_slot,
                addend_note,
                randomness,
            );
        }
    }

    pub fn sub(self: Self, amount: u128) -> MaybeNoteMessage<ObsidionTransferNote> {
        let subtracted = self.try_sub(amount, MAX_NOTE_HASH_READ_REQUESTS_PER_CALL);

        assert(subtracted >= amount, "Balance too low");
        // Change note uses receipt_id=0 (internal change note; not linkable to a receipt log).
        self.add(subtracted - amount, 0)
    }

    pub fn try_sub(self: Self, target_amount: u128, max_notes: u32) -> u128 {
        let options =
            NoteGetterOptions::with_preprocessor(preprocess_notes_min_sum, target_amount)
                .sort(ObsidionTransferNote::properties().value, SortOrder.DESC)
                .set_limit(max_notes);
        let notes = self.set.pop_notes(options);

        let mut subtracted = 0 as u128;
        for i in 0..options.limit {
            if i < notes.len() {
                subtracted = subtracted + notes.get_unchecked(i).value;
            }
        }

        subtracted
    }
}

pub fn preprocess_notes_min_sum(
    notes: [Option<RetrievedNote<ObsidionTransferNote>>; MAX_NOTE_HASH_READ_REQUESTS_PER_CALL],
    min_sum: u128,
) -> [Option<RetrievedNote<ObsidionTransferNote>>; MAX_NOTE_HASH_READ_REQUESTS_PER_CALL] {
    let mut selected = [Option::none(); MAX_NOTE_HASH_READ_REQUESTS_PER_CALL];
    let mut sum = 0 as u128;
    for i in 0..notes.len() {
        if notes[i].is_some() & sum < min_sum {
            let retrieved_note = notes[i].unwrap_unchecked();
            selected[i] = Option::some(retrieved_note);
            sum = sum.add(retrieved_note.note.value);
        }
    }
    selected
}

