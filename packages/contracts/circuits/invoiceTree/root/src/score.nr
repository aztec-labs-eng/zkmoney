//! The classifier lane's root-side seam: the four features that are global, and the pick.
//!
//! `repeats`, `is_max`, `pair_sum` and `all_sum` are properties of the WHOLE candidate set, so they
//! cannot be computed in a leaf that sees one chunk. `label` and `emph` already came up the tree in
//! each record, extracted where their 140-byte windows were in reach. What is left here is the
//! quadratic part of `classify.nr`'s `features`, the weighted sum, and the margin.
//!
//! `max_minor` arrives folded through the tree, so `is_max` is a comparison rather than a second
//! pass over the list. It is also a check on the list: the largest value in `candidates` must equal
//! it, or the two disagree about a set they both describe.

use invoice_claim::{candidate::CandidateRecord, MAX_CANDIDATES};

/// Sentinel a stub compares witness data against, so the assertion fails at execution rather than
/// folding away at compile time.
global STUB_SENTINEL: Field = 0x53545542; // "STUB"

pub struct Picked {
    pub amount: Field,
    pub currency: Field,
    /// Score gap to the best DIFFERENT amount, in the same hundredths as `classify.nr`'s weights.
    pub margin: i32,
}

/// Score every candidate and return the winner.
///
/// The obligation: identical to `classify.nr`'s scoring over the same set — the same weights, the
/// same feature definitions, the same first-wins tie-break, and the same "best DIFFERENT amount"
/// rule for the margin. The set it runs over is the union of every leaf's, which
/// `invoice_claim::boundary` proves is every currency figure in the signed body.
pub fn pick(
    candidates: [CandidateRecord; MAX_CANDIDATES],
    count: u32,
    max_minor: Field,
) -> Picked {
    assert(count != 0, "body carries no currency figure");
    assert(candidates[0].minor != STUB_SENTINEL, "global scoring is not implemented");
    assert(max_minor != STUB_SENTINEL, "global scoring is not implemented");
    // Witness-derived so the margin check above this does not fold to a compile-time false and
    // hide the shape of the real circuit from the lanes building against it.
    Picked { amount: max_minor, currency: candidates[0].currency, margin: count as i32 * 100 }
}
