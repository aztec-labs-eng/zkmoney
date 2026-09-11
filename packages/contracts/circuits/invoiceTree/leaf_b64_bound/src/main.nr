//! A base64 chunk of the signed body, decoded and absorbed into the attachment's own chain.
//!
//! `leaf_b64` publishes the range claim alone and is what `PaylinkEmail` verifies. This publishes the
//! same claim and the chain beside it, so the escrow that verifies the objects lane can hold the
//! file that lane walked to the bytes the body decoded: without it the objects root proves a glyph
//! table of a file nobody signed. The implementation is `invoice_leaf_lib::base64`, whose header
//! carries the alphabet and the decode.

use invoice_claim::RangeClaim;
use invoice_commit::Carry;
use invoice_leaf_lib::base64::{B64LeafWitness, DecodedChain, prove_base64_bound};

fn main(
    witness: B64LeafWitness,
    back_span: u32,
    state_in: Field,
    carry_in: Carry,
    count_in: u32,
) -> pub (RangeClaim, DecodedChain) {
    prove_base64_bound(witness, back_span, state_in, carry_in, count_in)
}
