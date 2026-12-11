use crate::edit::Edit;
use aztec::{
    ephemeral::EphemeralArray,
    facts::{
        deserialize_payload, Fact, FactCollection, FactScope, get_fact_collection,
        get_fact_collections_by_type, record_non_retractable_fact, record_retractable_fact,
        serialize_payload,
    },
    messages::processing::ResolvedTx,
    oracle::block_reference::BlockReference,
    protocol::{
        address::AztecAddress,
        hash::{poseidon2_hash, sha256_to_field},
        traits::{Deserialize, Serialize},
    },
};

/// An edit the device holds, staged or synced.
#[derive(Deserialize, Serialize)]
pub(crate) struct Stored {
    pub(crate) edit: Edit,
    pub(crate) is_synced: bool,
}

/// A reorg that drops the tx's block retracts the record.
pub(crate) unconstrained fn record_synced_edit(
    contract_address: AztecAddress,
    owner: AztecAddress,
    edit: Edit,
    resolved_tx: ResolvedTx,
) {
    record_retractable_fact(
        contract_address,
        FactScope::account(owner),
        ENTRY_COLLECTION_TYPE_ID,
        compute_collection_id(edit.kind, edit.id),
        EDIT_FACT_TYPE_ID,
        serialize_payload(edit),
        BlockReference {
            block_number: resolved_tx.block_number,
            block_hash: resolved_tx.block_hash,
        },
    );
}

/// The record stays for good, so a flush sends the edit again if a reorg drops its synced copy.
pub(crate) unconstrained fn record_staged_edit(
    contract_address: AztecAddress,
    owner: AztecAddress,
    edit: Edit,
) {
    record_non_retractable_fact(
        contract_address,
        FactScope::account(owner),
        ENTRY_COLLECTION_TYPE_ID,
        compute_collection_id(edit.kind, edit.id),
        EDIT_FACT_TYPE_ID,
        serialize_payload(edit),
    );
}

/// The edit that wins at `(kind, id)`.
pub(crate) unconstrained fn find_newest_edit(
    contract_address: AztecAddress,
    owner: AztecAddress,
    kind: u16,
    id: Field,
) -> Option<Stored> {
    get_fact_collection(
        contract_address,
        FactScope::account(owner),
        ENTRY_COLLECTION_TYPE_ID,
        compute_collection_id(kind, id),
    )
        .and_then(|collection: FactCollection| find_newest(collection.facts))
}

/// The edit that wins at each `(kind, id)`.
pub(crate) unconstrained fn load_newest_edits(
    contract_address: AztecAddress,
    owner: AztecAddress,
) -> EphemeralArray<Stored> {
    let newest = EphemeralArray::empty();
    get_fact_collections_by_type(
        contract_address,
        FactScope::account(owner),
        ENTRY_COLLECTION_TYPE_ID,
    )
        .for_each(|_, collection: FactCollection| {
            let maybe_newest = find_newest(collection.facts);
            if maybe_newest.is_some() {
                newest.push(maybe_newest.unwrap_unchecked());
            }
        });
    newest
}

unconstrained fn find_newest(facts: EphemeralArray<Fact>) -> Option<Stored> {
    let mut maybe_newest = Option::none();
    for i in 0..facts.len() {
        let candidate = read_fact(facts.get(i));
        if maybe_newest.map_or(true, |newest: Stored| is_after(candidate, newest)) {
            maybe_newest = Option::some(candidate);
        }
    }
    maybe_newest
}

unconstrained fn read_fact(fact: Fact) -> Stored {
    // Only a synced edit's fact has a block.
    Stored { edit: deserialize_payload(fact.payload), is_synced: fact.origin_block.is_some() }
}

fn compute_collection_id(kind: u16, id: Field) -> Field {
    poseidon2_hash([kind as Field, id])
}

/// The higher rank wins, then the higher hash, so every device picks the same edit. A synced
/// edit wins over its own staged copy.
fn is_after(candidate: Stored, other: Stored) -> bool {
    let candidate_rank = candidate.edit.rank();
    let other_rank = other.edit.rank();
    if candidate_rank != other_rank {
        candidate_rank > other_rank
    } else {
        let candidate_hash = poseidon2_hash(candidate.edit.serialize());
        let other_hash = poseidon2_hash(other.edit.serialize());
        if candidate_hash != other_hash {
            other_hash.lt(candidate_hash)
        } else {
            candidate.is_synced & !other.is_synced
        }
    }
}

/// One collection per `(kind, id)` holds every edit of that entry.
global ENTRY_COLLECTION_TYPE_ID: Field = sha256_to_field("journal:entry".as_bytes());
global EDIT_FACT_TYPE_ID: Field = 1;
