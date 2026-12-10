mod edit;
mod entries;
mod store;
mod sync;
mod test;

use aztec::macros::aztec;

/// A private key-value store that an account keeps onchain
///
/// An entry is the value at a `(kind, id)`. A device stages an edit to it at no cost, and `flush`
/// sends the staged edits to the account itself as private logs. The edit staged at the latest
/// block wins.
#[aztec(
    ::aztec::macros::AztecConfig::new()
        .custom_message_handler(crate::sync::handle_edit_message)
        .custom_sync_state(crate::sync::sync_state),
)]
pub contract Journal {
    use crate::{edit::VALUE_LEN, entries::{self, EntryPage}};
    use aztec::{
        macros::functions::external,
        messages::delivery::{do_private_message_delivery, MessageDelivery},
        protocol::address::AztecAddress,
    };

    /// Sends `owner`'s staged edits. One call sends a limited number, and `count_unsynced` says
    /// whether more remain.
    #[external("private")]
    fn flush(owner: AztecAddress) {
        // Safety: only `owner` reads these edits, so a wrong one only harms `owner`.
        let messages = unsafe { entries::build_flush_batch(self.address, owner) };
        messages.for_each(|message| {
            do_private_message_delivery(
                self.context,
                || message,
                Option::none(),
                owner,
                MessageDelivery::onchain_unconstrained()
                    .with_sender(owner)
                    .via_recipient_tsk_secret(),
            );
        });
    }

    /// How many staged edits are not synced yet.
    #[external("utility")]
    unconstrained fn count_unsynced(owner: AztecAddress) -> pub u32 {
        entries::find_unsynced_edits(self.address, owner).len()
    }

    /// Stages `value` as the entry at `(kind, id)`.
    #[external("utility")]
    unconstrained fn set(owner: AztecAddress, kind: u16, id: Field, value: [Field; VALUE_LEN]) {
        let anchor_block = self.context.block_number();
        entries::stage_edit(
            self.address,
            owner,
            kind,
            id,
            Option::some(value),
            anchor_block,
        );
    }

    /// Stages the removal of the entry at `(kind, id)`.
    #[external("utility")]
    unconstrained fn delete(owner: AztecAddress, kind: u16, id: Field) {
        let anchor_block = self.context.block_number();
        entries::stage_edit(self.address, owner, kind, id, Option::none(), anchor_block);
    }

    /// The entry at `(kind, id)`, staged edits included.
    #[external("utility")]
    unconstrained fn get(
        owner: AztecAddress,
        kind: u16,
        id: Field,
    ) -> pub Option<[Field; VALUE_LEN]> {
        entries::read_entry(self.address, owner, kind, id)
    }

    /// A page of the entries of `kind`, staged edits included, from `page_offset` on. The order is
    /// stable but arbitrary, and an edit between two calls can shift the pages.
    #[external("utility")]
    unconstrained fn get_page(owner: AztecAddress, kind: u16, page_offset: u32) -> pub EntryPage {
        entries::read_page(self.address, owner, kind, page_offset)
    }
}
