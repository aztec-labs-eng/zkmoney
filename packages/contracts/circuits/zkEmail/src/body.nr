//! Reconstruct the signed body hash and hand the classifier the bytes it may scan.
//!
//! Partial SHA-256 lets a prefix of the canonicalised body be hashed outside the circuit. It buys
//! less than it looks like it should: MIME puts attachments AFTER the text part, so the bytes the
//! classifier needs sit near the front and everything past them still has to be compressed in
//! circuit. At ~80-100 gates a byte over an ~85 KiB median body that is millions of gates, which is
//! why this proof runs server-side.

mod tests;

use crate::BODY_MAX_LEN;
use zkemail::partial_hash::partial_sha256_var_end;

/// SHA-256 initial state, FIPS 180-4 §5.3.3.
global SHA256_IV: [u32; 8] =
    [1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225];

/// The canonicalised body, split at a 64-byte boundary.
///
/// `prefix_state` is the SHA-256 midstate after `prefix_blocks` compressions; `tail` is everything
/// left, and the only part the classifier ever sees. What the prefix is allowed to hold is
/// `assert_prefix_holds_no_candidates`.
pub struct BodyWitness {
    pub prefix_state: [u32; 8],
    pub prefix_blocks: u32,
    pub tail: BoundedVec<u8, BODY_MAX_LEN>,
}

/// Finish the body hash, check it against the signature's `bh=`, and return the scan window.
///
/// Canonicalisation is NOT done here. The prover supplies the body already canonicalised — relaxed
/// or simple per the signature's `c=` tag — and the body hash is the only referee: any byte string
/// that hashes to `bh=` is the signed one, since producing a different one is a SHA-256 collision.
///
/// The returned window is sealed: only `0..len` is hashed, so every byte after it is the prover's
/// to choose, and a classifier that scanned the whole backing array would read candidates the
/// signature never covered. Zeroing them here means the window cannot lie whatever loop bound the
/// classifier picks.
pub fn verify_body(witness: BodyWitness, expected: [u8; 32]) -> BoundedVec<u8, BODY_MAX_LEN> {
    let tail_len = witness.tail.len();
    // The ABI hands `len` over as a plain witness field; nothing upstream range-checks it.
    assert(tail_len <= BODY_MAX_LEN, "tail longer than BODY_MAX_LEN");

    // A moved split point does not change the digest, so `prefix_state` is only ever the honest
    // midstate by the prover's choice. `assert_prefix_holds_no_candidates` is what forces it.
    let state = if witness.prefix_blocks == 0 {
        SHA256_IV
    } else {
        witness.prefix_state
    };
    let total_len = witness.prefix_blocks as u64 * 64 + tail_len as u64;

    let digest = partial_sha256_var_end(state, witness.tail.storage(), tail_len as u64, total_len);
    assert(digest == expected, "body hash does not match bh=");

    assert_prefix_holds_no_candidates(witness);

    seal(witness.tail.storage(), tail_len)
}

/// Zero everything past `len` so the scan window holds only signed bytes.
///
/// This is what licenses `classify::at` reading the window without comparing the index against
/// `len`: a byte past the end reads as zero, which is not a digit, a separator, a currency symbol
/// or a label byte. That comparison would cost a witness compare per READ, against the one write
/// per byte it costs here. `BoundedVec::from_parts` zeroes the padding as well, so the invariant
/// has two independent guarantors; `a_figure_planted_past_the_length_is_not_a_candidate` in
/// `tests` is what fails if it ever has none.
fn seal(mut storage: [u8; BODY_MAX_LEN], len: u32) -> BoundedVec<u8, BODY_MAX_LEN> {
    for i in 0..BODY_MAX_LEN {
        if i >= len {
            storage[i] = 0;
        }
    }
    BoundedVec::from_parts(storage, len)
}

/// Constrain the pre-hashed prefix to bytes that cannot carry a currency figure.
///
/// The digest cannot see where the split falls: for a body `P || T` the prover may pre-hash `P` or
/// `P || T1` for any block-aligned `T1` and reach the same `bh=`, so moving the split forward hides
/// real figures from the candidate scan at no cost. Forging a midstate is a preimage problem;
/// choosing a longer honest one is free, and it is the free move that breaks completeness.
///
/// `prefix_blocks == 0` is the only discharge `BodyWitness` can carry, because nothing here
/// witnesses the prefix bytes and no statement about a hash midstate binds its preimage. Admitting
/// a non-empty prefix needs those bytes plus a proof they are a MIME preamble — the region ahead of
/// the first boundary delimiter, which no mail client renders — and that is a witness change, not a
/// change here.
pub fn assert_prefix_holds_no_candidates(witness: BodyWitness) {
    assert(
        witness.prefix_blocks == 0,
        "pre-hashed prefix would hide currency figures from the candidate scan",
    );
}
