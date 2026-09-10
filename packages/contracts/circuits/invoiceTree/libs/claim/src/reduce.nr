//! One batch of an invoice's leaves, verified and folded onto what came before.
//!
//! # Why there is no tree
//!
//! A leaf is a standalone UltraHonk circuit and its verification costs 681,881 gates in another
//! Ultra circuit — so an Ultra verifier can afford two, which is what made the fold binary and put
//! 2N-1 proofs and 1.43M gates a join between the leaves and the escrow. THE SAME opcode compiled
//! as MEGA, which is what an Aztec private function is, costs a twentieth of that. The escrow can
//! therefore verify leaves itself, and the joins become field arithmetic on claims it is already
//! holding.
//!
//! # Why there is no single call either
//!
//! `N` is what one call can verify, not what an invoice may have. ClientIVC pads each accumulated
//! circuit to a structured trace, so `N` is bounded by one circuit's trace and NOT by the
//! transaction: a transaction accumulates about fifty circuits, each with its own budget. So a long
//! invoice is folded by a line of calls to the same function, each verifying its own batch and
//! handing the running claim to the next through its return value. One transaction, one fee, one
//! atomic claim, and the leaf count stops being a ceiling.
//!
//! `carry` is that running claim, and `have_carry` is false only in the first batch. It arrives
//! unconstrained in this circuit — a caller states it — and what makes that sound is that the
//! caller is either this same function, holding a value the kernel bound to its callee's return, or
//! the escrow, passing the sentinel. Nothing else can call it.
//!
//! # The shape
//!
//! EVERY SLOT IS VERIFIED, including the ones past `count`: a recursive verification is
//! unconditional work, so the prover fills a short last batch by repeating a leaf it already has.
//! Only the joins are conditional, so a repeated slot is proved and then ignored. Nothing a padding
//! slot carries can reach the result.
//!
//! # What holds the answer together
//!
//! `assert_admitted` binds the two keys to the hashes the escrow's registry admitted, and
//! `verify_leaf` binds each claim to a proof of it, made by whichever of the two the claim's own
//! `is_final` names. `fold` joins slot `i` to slot `i + 1` under the adjacency, hash-chain, halo,
//! candidate, reference and destination rules, and joins the first slot of a batch onto the carry
//! under those same rules — a seam between two calls is checked exactly like a seam inside one.
//! `assert_root_shape` closes the two ends no join can reach, and runs once on the whole body in
//! `invoice_escrow::finalize`.
//!
//! The order the joins run in IS the byte order, because `fold` is directional and refuses a right
//! claim that does not start where its left one ended. So a reordered slot array has no witness,
//! and neither has a reordered batch.
//!
//! `invoice_claim::boundary`'s completeness argument is unchanged by any of this. It rests on the
//! ranges partitioning `[0, body_len)`, on the halos being the neighbours' real bytes, and on
//! ownership by start offset — all three enforced by the same `fold` and `assert_root_shape` calls,
//! over the same claims, whatever joins them and in however many circuits.

use super::{fold, RangeClaim, recursion::{assert_admitted, LEAF_PROOF_SIZE, LeafKeys, verify_leaf}};

/// Verify one batch of leaves and fold them onto the carry.
pub fn fold_batch<let N: u32>(
    carry: RangeClaim,
    have_carry: bool,
    leaves: [RangeClaim; N],
    proofs: [[Field; LEAF_PROOF_SIZE]; N],
    count: u32,
    keys: LeafKeys,
) -> RangeClaim {
    assert_admitted(keys);
    for i in 0..N {
        verify_leaf(leaves[i], proofs[i], keys);
    }
    join(carry, have_carry, leaves, count)
}

/// The joins alone, over claims already bound to their proofs.
///
/// Split out because it is the half a test can reach: `verify_leaf` decides nothing without real
/// UltraHonk proofs, and everything about which slots are the body's and in what order lives here.
pub fn join<let N: u32>(
    carry: RangeClaim,
    have_carry: bool,
    leaves: [RangeClaim; N],
    count: u32,
) -> RangeClaim {
    assert(count != 0, "a batch folds no leaf");
    assert(count <= N, "a batch has more leaves than the escrow verifies");

    let mut whole = if have_carry {
        fold(carry, leaves[0])
    } else {
        leaves[0]
    };
    for i in 1..N {
        if i < count {
            whole = fold(whole, leaves[i]);
        }
    }

    whole
}
