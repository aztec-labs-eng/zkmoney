//! Claims built by hand, and the rules that decide whether a set of them is an invoice.
//!
//! Midstates and commitments are opaque to every rule here — each is only ever compared against the
//! value it is paired with — so the fixtures use small distinct constants rather than real hashes,
//! and a test that needs a seam to disagree changes exactly one of them.

mod fold;
mod join;
mod keys;
mod shape;

use super::{KIND_INTERIOR, RangeClaim};
use invoice_destination::DEST_NONE;

/// One interior chunk's claim, with every field distinct so a check reading the wrong one fails.
pub(crate) fn chunk(first_index: u32, start_offset: u32, byte_len: u32) -> RangeClaim {
    RangeClaim {
        first_index,
        chunk_count: 1,
        start_offset,
        byte_len,
        sha_state_in: [first_index + 100; 8],
        sha_state_out: [first_index + 101; 8],
        kind: KIND_INTERIOR,
        body_digest: [0, 0],
        head_commit: (first_index as Field) + 200,
        fwd_halo_commit: (first_index as Field) + 300,
        tail_commit: (first_index as Field) + 400,
        back_halo_commit: (first_index as Field) + 500,
        cand_chain_in: (first_index as Field) + 600,
        cand_chain_out: (first_index as Field) + 601,
        cand_count: 0,
        max_minor: 0,
        ref_state_in: [(first_index as Field) + 700; 8],
        ref_state_out: [(first_index as Field) + 701; 8],
        dest: DEST_NONE,
        inflate_bit_in: first_index * 10 + 800,
        inflate_bit_out: first_index * 10 + 801,
        decoded_commit: 0,
        decoded_offset: 0,
        decoded_len: 0,
        sender_commit: 0,
        currency_mask: 0,
    }
}

/// `right`, rewired so every chained value entering it is the one leaving `left`.
pub(crate) fn behind(left: RangeClaim, mut right: RangeClaim) -> RangeClaim {
    right.sha_state_in = left.sha_state_out;
    right.head_commit = left.fwd_halo_commit;
    right.back_halo_commit = left.tail_commit;
    right.cand_chain_in = left.cand_chain_out;
    right.ref_state_in = left.ref_state_out;
    right.inflate_bit_in = left.inflate_bit_out;
    right
}
