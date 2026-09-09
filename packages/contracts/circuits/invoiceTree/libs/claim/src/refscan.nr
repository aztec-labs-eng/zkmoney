//! The invoice-reference scanner's carried state — the one place the tree uses carry, not overlap.
//!
//! `classify.nr`'s `find_reference` matches
//! `\b(invoice|inv|receipt|bill|statement)\s*(no\.|no|number|#|:)\s*(token)` and keeps the
//! LEFTMOST match. Two `\s*` runs are unbounded, so no fixed halo covers a match that spans a chunk
//! edge — which is why this alone is carried rather than overlapped.
//!
//! The state is opaque to `fold`, which only checks `left.ref_state_out == right.ref_state_in`. The
//! guarantee it buys is the same shape as the SHA chain's: the classifier lane owes that
//! `ref_state_out` is a pure function of `(ref_state_in, the chunk's bytes)` and that
//! `REF_STATE_START` is the state before byte zero. `fold` makes the seam agree; only the leaf
//! makes it true.
//!
//! The existing scan runs right to left, because "leftmost match wins" falls out of taking the last
//! write. A chained version has to run left to right and freeze the first complete match instead.
//! Eight fields is what that costs: the frozen match (packed token, then its length and digit
//! flag), the live keyword-prefix and separator-prefix frontiers as bitmasks, the in-flight token,
//! and room the lane has not spent.
//!
//! A field of this state that the lane leaves unused is a field the prover picks freely. It cannot
//! break the amount — nothing here feeds `Picked.amount` — but it does let the prover choose the
//! `reference` the escrow publishes, so unused fields must be pinned to zero by the leaf, not left
//! floating.

/// Fields of scanner state carried across a chunk edge.
pub global REF_STATE_FIELDS: u32 = 8;

/// The state before the body's first byte: no frozen match, no live frontier, no token.
pub global REF_STATE_START: [Field; REF_STATE_FIELDS] = [0; REF_STATE_FIELDS];

/// Reduce a finished scan to `InvoiceClaim.reference`.
///
/// Zero when the body carries no reference, which is what `find_reference` returns and what the
/// escrow reads as "none". The classifier lane replaces this with the Poseidon2 over the frozen
/// match; until then the root publishes zero, and no consumer can mistake that for a real one.
pub fn finalize(state: [Field; REF_STATE_FIELDS]) -> Field {
    let mut any: Field = 0;
    for i in 0..REF_STATE_FIELDS {
        any = any + state[i];
    }
    assert(any == 0, "reference scanner state is not implemented");
    0
}
