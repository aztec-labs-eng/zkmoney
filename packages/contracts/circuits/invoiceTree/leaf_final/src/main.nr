//! The body's last chunk: the one that finishes the SHA-256 hash.
//!
//! A five-line wrapper on purpose. The implementation is `invoice_leaf_lib`, shared with
//! `invoice_leaf`, so the two leaves cannot disagree about what a currency figure is — see that
//! crate's header for why they are compiled apart at all.

use invoice_claim::RangeClaim;
use invoice_leaf_lib::{LeafWitness, prove_final};

fn main(witness: LeafWitness) -> pub RangeClaim {
    prove_final(witness)
}
