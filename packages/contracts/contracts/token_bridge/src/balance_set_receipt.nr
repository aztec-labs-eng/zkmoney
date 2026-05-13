// Balance-set helper for the consolidated bridge.
//
// Phase B of the oxide-interop refactor (docs/plans/oxide-interop-refactor.md
// section 8.2) collapses the previous separate `obsidion_token` contract into
// the bridge. The bridge now owns `balances` directly. This module preserves
// obsidion's existing note format (`UintNote`) and balance arithmetic; the
// storage *slot* matches oxide (slot 3) but the *internals* stay obsidion's
// during this refactor -- swapping in oxide's `AssertedNote` is a follow-up.
use aztec::{
    context::{PrivateContext, UtilityContext},
    note::{
        note_getter_options::{NoteGetterOptions, SortOrder},
        note_interface::NoteProperties,
        MaybeNoteMessage,
        note_viewer_options::NoteViewerOptions,
        HintedNote,
    },
    protocol::{
        address::AztecAddress,
        constants::MAX_NOTE_HASH_READ_REQUESTS_PER_CALL,
        traits::{Packable, ToField},
    },
    state_vars::{OwnedStateVariable, PrivateSet},
};
use std::ops::Add;

use uint_note::UintNote;

pub struct BalanceSetReceipt<Context> {
    pub set: PrivateSet<UintNote, Context>,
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
        let options = NoteViewerOptions::<UintNote, <UintNote as Packable>::N>::new()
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
    pub fn add(self: Self, addend: u128) -> MaybeNoteMessage<UintNote> {
        let maybe_new_note = if addend == 0 as u128 {
            Option::none()
        } else {
            let addend_note = UintNote { value: addend };
            Option::some(self.set.insert(addend_note).get_new_note())
        };

        MaybeNoteMessage::new(maybe_new_note, self.set.context)
    }

    pub fn sub(self: Self, amount: u128) -> MaybeNoteMessage<UintNote> {
        let subtracted = self.try_sub(amount, MAX_NOTE_HASH_READ_REQUESTS_PER_CALL);

        assert(subtracted >= amount, "Balance too low");
        self.add(subtracted - amount)
    }

    pub fn try_sub(self: Self, target_amount: u128, max_notes: u32) -> u128 {
        let options =
            NoteGetterOptions::with_preprocessor(preprocess_notes_min_sum, target_amount)
                .sort(UintNote::properties().value, SortOrder.DESC)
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
    notes: [Option<HintedNote<UintNote>>; MAX_NOTE_HASH_READ_REQUESTS_PER_CALL],
    min_sum: u128,
) -> [Option<HintedNote<UintNote>>; MAX_NOTE_HASH_READ_REQUESTS_PER_CALL] {
    let mut selected: [Option<HintedNote<UintNote>>; MAX_NOTE_HASH_READ_REQUESTS_PER_CALL] = [Option::none(); MAX_NOTE_HASH_READ_REQUESTS_PER_CALL];
    let mut sum = 0 as u128;
    for i in 0..notes.len() {
        if notes[i].is_some() & sum < min_sum {
            let retrieved_note: HintedNote<UintNote> = notes[i].unwrap_unchecked();
            selected[i] = Option::some(retrieved_note);
            sum = sum.add(retrieved_note.note.value);
        }
    }
    selected
}
