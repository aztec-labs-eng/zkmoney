use crate::{
    edit::{Edit, encode_edit_message, MAX_REVISION, VALUE_LEN},
    store::{find_newest_edit, load_newest_edits, record_staged_edit, Stored},
};
use aztec::{
    ephemeral::EphemeralArray,
    messages::encoding::MESSAGE_PLAINTEXT_LEN,
    protocol::{address::AztecAddress, traits::{Deserialize, Serialize}},
};

pub(crate) global MAX_FLUSH: u32 = 16;
pub(crate) global PAGE_LEN: u32 = 8;

#[derive(Deserialize, Eq, Serialize)]
pub struct Entry {
    pub id: Field,
    pub value: [Field; VALUE_LEN],
}

/// `total_count` is how many entries the kind has.
#[derive(Deserialize, Eq, Serialize)]
pub struct EntryPage {
    pub items: BoundedVec<Entry, PAGE_LEN>,
    pub total_count: u32,
}

pub(crate) unconstrained fn stage_edit(
    contract_address: AztecAddress,
    owner: AztecAddress,
    kind: u16,
    id: Field,
    value: Option<[Field; VALUE_LEN]>,
    anchor_block: u32,
) {
    // To outrank a newest edit that is not from an earlier block, the edit takes that one's
    // block and the next revision.
    let (anchor_block, revision) = find_newest_edit(contract_address, owner, kind, id)
        .map(|newest: Stored| newest.edit)
        .filter(|newest: Edit| newest.anchor_block >= anchor_block)
        .map_or((anchor_block, 0), |newest: Edit| {
            (newest.anchor_block, std::cmp::min(newest.revision, MAX_REVISION - 1) + 1)
        });
    record_staged_edit(
        contract_address,
        owner,
        Edit { kind, id, anchor_block, revision, value },
    );
}

/// The staged edits that are not synced yet: each one that wins at its `(kind, id)`.
pub(crate) unconstrained fn find_unsynced_edits(
    contract_address: AztecAddress,
    owner: AztecAddress,
) -> EphemeralArray<Stored> {
    load_newest_edits(contract_address, owner).filter(|newest: Stored| !newest.is_synced)
}

/// The messages one flush sends: `MAX_FLUSH` unsynced edits at most.
pub(crate) unconstrained fn build_flush_batch(
    contract_address: AztecAddress,
    owner: AztecAddress,
) -> BoundedVec<[Field; MESSAGE_PLAINTEXT_LEN], MAX_FLUSH> {
    let messages = &mut BoundedVec::new();
    find_unsynced_edits(contract_address, owner).for_each(|_, unsynced: Stored| {
        if messages.len() < MAX_FLUSH {
            messages.push(encode_edit_message(unsynced.edit));
        }
    });
    *messages
}

pub(crate) unconstrained fn read_entry(
    contract_address: AztecAddress,
    owner: AztecAddress,
    kind: u16,
    id: Field,
) -> Option<[Field; VALUE_LEN]> {
    find_newest_edit(contract_address, owner, kind, id).and_then(|newest: Stored| newest.edit.value)
}

pub(crate) unconstrained fn read_page(
    contract_address: AztecAddress,
    owner: AztecAddress,
    kind: u16,
    page_offset: u32,
) -> EntryPage {
    let entries = load_newest_edits(contract_address, owner)
        .filter(|newest: Stored| (newest.edit.kind == kind) & newest.edit.value.is_some())
        .map(|newest: Stored| {
            Entry { id: newest.edit.id, value: newest.edit.value.unwrap_unchecked() }
        });
    let total_count = entries.len();
    let offset = std::cmp::min(page_offset, total_count);
    let mut items = BoundedVec::new();
    for i in 0..std::cmp::min(PAGE_LEN, total_count - offset) {
        items.push(entries.get(offset + i));
    }
    EntryPage { items, total_count }
}
