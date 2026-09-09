//! Fold two adjacent range claims into one.
//!
//! The whole circuit is two recursive verifications and `invoice_claim::fold`. Everything that
//! makes the tree sound lives in `fold`; this file exists to verify that the two claims being
//! folded were actually proved, and to publish the result in the same shape a leaf publishes, so
//! its own parent cannot tell the two apart.
//!
//! Uniformity is not a convention here, it is the type: a node returns `RangeClaim`, the same
//! struct a leaf returns, with the same 50 public inputs in the same order. That is what lets the
//! prover build any tree shape over any number of chunks, and what lets a body of one chunk skip
//! the tree entirely and go straight to the root.
//!
//! Budget, measured with `bb gates`. One recursive UltraHonk verification of a 410-field proof is
//! 681,880 gates at one public input and 683,433 at fifty — so a claim's width costs about 32 gates
//! a field and is not worth packing against. Two of them plus `fold` measures 1,429,541, which is
//! 370k under the 1.8M browser ceiling. A third child would add another 683k and blow through it,
//! which is why the tree is binary.

mod tests;

use invoice_claim::{fold, RangeClaim, recursion::{ChildProof, verify_child}};

fn main(
    left: RangeClaim,
    left_proof: ChildProof,
    right: RangeClaim,
    right_proof: ChildProof,
) -> pub RangeClaim {
    verify_child(left, left_proof);
    verify_child(right, right_proof);
    fold(left, right)
}
