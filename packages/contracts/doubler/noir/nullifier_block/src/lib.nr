use aztec::{
    context::PrivateContext,
    oracle::get_nullifier_membership_witness::get_nullifier_membership_witness,
    protocol::{merkle_tree::{membership::check_membership_with_hasher, nullifier_merkle_hash}, traits::Hash},
};

/// The timestamp of block `number`, after proving that `siloed_nullifier` was inserted in that block: its index in the
/// nullifier tree lies between where the previous block's tree ended and where this block's tree ended. The membership
/// proof is against the transaction's anchor, and leaf indices never move, so the proof works however long after the
/// block it runs, and no node has to keep old tree state.
///
/// A game marks the block that holds an action with a nullifier of its own and reads the action's time back with this,
/// since a private function cannot see the time of the block that will include it.
pub fn block_timestamp_of(context: &mut PrivateContext, number: u32, siloed_nullifier: Field) -> u64 {
    assert(number > 0, "marker block required");
    let anchor = context.get_anchor_block_header();
    let block = context.get_block_header_at(number);
    let before = context.get_block_header_at(number - 1);
    // Safety: the witness only has to make the membership proof below pass.
    let (leaf, witness) = unsafe { get_nullifier_membership_witness(anchor, siloed_nullifier) };
    assert(
        check_membership_with_hasher(
            leaf.hash(),
            witness,
            anchor.state.partial.nullifier_tree.root,
            nullifier_merkle_hash,
        ),
        "marker not found",
    );
    assert_eq(leaf.nullifier, siloed_nullifier, "marker not found");
    let index = witness.leaf_index as u64;
    assert(
        index >= before.state.partial.nullifier_tree.next_available_leaf_index as u64,
        "marker landed before that block",
    );
    assert(
        index < block.state.partial.nullifier_tree.next_available_leaf_index as u64,
        "marker landed after that block",
    );
    block.timestamp()
}
