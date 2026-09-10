//! A chunk of the signed body that is base64, and so holds no currency figure to find.
//!
//! A five-line wrapper on purpose. The implementation is `invoice_leaf_lib::base64`, whose header
//! carries the alphabet, and `invoice_claim::boundary` the argument that skipping the sweep over it
//! changes no verdict.

use invoice_claim::RangeClaim;
use invoice_leaf_lib::base64::{B64LeafWitness, prove_base64};

fn main(witness: B64LeafWitness) -> pub RangeClaim {
    prove_base64(witness)
}
