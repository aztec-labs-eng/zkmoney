//! Every leaf of one invoice, verified and joined in a single circuit.
//!
//! # Why there is no tree
//!
//! A leaf is a standalone UltraHonk circuit and its verification costs 681,881 gates in another
//! Ultra circuit — so an Ultra verifier can afford two, which is what made the fold binary and put
//! 2N-1 proofs and 1.43M gates a join between the leaves and the escrow. THE SAME opcode compiled
//! as MEGA, which is what an Aztec private function is, costs a twentieth of that. The escrow can
//! therefore verify every leaf itself, and the joins become field arithmetic on claims it is
//! already holding.
//!
//! # The shape
//!
//! `N` is a slot count, fixed by the circuit. `leaf_count` says how many of the slots are the
//! body's, and it is a witness. EVERY SLOT IS VERIFIED, including the ones past `leaf_count`: a
//! recursive verification is unconditional work, so the prover fills spare slots by repeating a
//! leaf it already has. Only the joins are conditional, so a repeated slot is proved and then
//! ignored. Nothing a padding slot carries can reach the result.
//!
//! # What holds the answer together
//!
//! Identical to the tree's, with the joins in a line instead of a tree:
//!
//!   - `assert_admitted` binds the two keys to the hashes the escrow's registry admitted, and
//!     `verify_leaf` binds each claim to a proof of it, made by whichever of the two the claim's own
//!     `is_final` names;
//!   - `fold` joins slot `i` to slot `i + 1` under the adjacency, hash-chain, halo, candidate,
//!     reference and destination rules;
//!   - `assert_root_shape` closes the two ends no join can reach.
//!
//! The order the joins run in IS the byte order, because `fold` is directional and refuses a right
//! claim that does not start where its left one ended. So a reordered slot array has no witness.
//!
//! `invoice_claim::boundary`'s completeness argument is unchanged by any of this. It rests on the
//! ranges partitioning `[0, body_len)`, on the halos being the neighbours' real bytes, and on
//! ownership by start offset — all three enforced by the same `fold` and `assert_root_shape` calls,
//! over the same claims, whatever joins them.

use super::{
    assert_root_shape,
    CLAIM_FIELDS,
    deserialize,
    fold,
    RangeClaim,
    recursion::{assert_admitted, LEAF_PROOF_SIZE, LeafKeys, verify_leaf},
};

/// One invoice's leaves, reduced to the claim over its whole body.
///
/// Claims arrive flat because that is what an Aztec private function's arguments are, and because
/// the flat form is already the leaf proof's public inputs.
///
/// Returns the whole-body claim and the body length its digest covers.
pub fn reduce<let N: u32>(
    claims: [[Field; CLAIM_FIELDS]; N],
    proofs: [[Field; LEAF_PROOF_SIZE]; N],
    leaf_count: u32,
    keys: LeafKeys,
) -> (RangeClaim, u32) {
    assert_admitted(keys);

    let mut leaves: [RangeClaim; N] = [deserialize(claims[0]); N];
    for i in 1..N {
        leaves[i] = deserialize(claims[i]);
    }
    for i in 0..N {
        verify_leaf(leaves[i], proofs[i], keys);
    }
    join(leaves, leaf_count)
}

/// The joins alone, over claims already bound to their proofs.
///
/// Split out because it is the half a test can reach: `verify_leaf` decides nothing without real
/// UltraHonk proofs, and everything about which slots are the body's and in what order lives here.
pub fn join<let N: u32>(leaves: [RangeClaim; N], leaf_count: u32) -> (RangeClaim, u32) {
    assert(leaf_count != 0, "an invoice has no leaf");
    assert(leaf_count <= N, "invoice has more leaves than the escrow verifies");

    let mut whole = leaves[0];
    for i in 1..N {
        if i < leaf_count {
            whole = fold(whole, leaves[i]);
        }
    }

    (whole, assert_root_shape(whole))
}
