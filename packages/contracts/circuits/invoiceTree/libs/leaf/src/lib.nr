//! One chunk of the signed body.
//!
//! A leaf holds a window of `[back halo | chunk | forward halo]` and publishes a `RangeClaim` over
//! the chunk. It owns the start offsets in the chunk and no others: every one of them is tested for
//! the start of a currency figure, which is what makes its candidate set complete over its own
//! range, and the halos are what let a figure straddling either edge be seen whole. See
//! `invoice_claim::boundary` for why that is enough.
//!
//! A leaf verifies no proof and pays no recursion cost. Its budget is the three per-byte sweeps
//! over `CHUNK_BYTES`.
//!
//! # Why there are two leaf circuits over one implementation
//!
//! `partial_sha256_var_interstitial` and `partial_sha256_var_end` are separate loops over the whole
//! chunk, and a single circuit carrying both compiles both. Each costs about a third of a million
//! gates over the chunk — 64.2 and 66.2 gates a byte — so a leaf carrying both would pay two thirds
//! of a million to use one of them.
//!
//! Paying that for a path taken by one chunk in seventeen is the wrong trade, so `prove_interior`
//! and `prove_final` compile separately over the same helpers. Everything but the hash call is
//! shared, which is what keeps the two leaves' verdicts identical — a second copy of the sweep
//! would be a way for them to drift, and the completeness argument needs them not to.
//!
//! # Measured, with the candidate and destination sweeps real and the reference scan still stubbed
//!
//!     bb gates, bb 5.2.0-nightly.20260807, CHUNK_BYTES = 5120
//!
//!     1,622,178   interior leaf
//!     1,685,584   final leaf, whose hash costs 63,406 more
//!
//! What each sweep costs, as rates rather than totals, so a `CHUNK_BYTES` or a bound that moves
//! does not leave the figure behind:
//!
//!       85 g/byte    the `could_start` lockstep over the owned offsets
//!    1,830 a slot    the parse, at up to `MAX_CHUNK_PROBES` probes
//!   23,489 a slot    `label` and `emph`, at up to `MAX_CHUNK_CANDIDATES` figures
//!   11,387 a slot    `invoice_destination`'s parse, at up to `MAX_CHUNK_LABELS` labels
//!       47 g/byte    the rest of `invoice_destination::scan`, over the whole window
//!
//! Whole-leaf, the chunk moves the final leaf 197.95 gates a byte and the interior leaf 187.84.
//!
//! Both prove, and the final leaf — the binding one — has 114,416 to the 1.8M wall.
//! `sweep::scan_reference` is still a placeholder that the design costed at 90 gates a byte, which
//! is 461,000 over a chunk this wide and does not fit. It did not fit at 4,096 either; the chunk is
//! not what is in its way.
//!
//! The destination scan is the widest reader in the leaf, and `boundary::HALO_FWD` is sized against
//! it.
//!
//! The two are still uniform to a parent: both return `RangeClaim`, and which one made a claim is
//! already visible in `is_final`, which each hard-codes. `fold` rejects a final claim as a left
//! child and `assert_root_shape` requires one at the top, so an interior leaf can never be last and
//! a final leaf can never be anywhere else.
//!
//! WHAT IS NOT DONE. `sweep::scan_reference` is a placeholder: the state passes through untouched,
//! so `refscan::finalize` publishes no reference. Everything else is real — the bytes are hashed,
//! every owned offset is tested for a currency figure and for a payout label, and `label` and
//! `emph` are extracted from the leaf's own window.

pub mod features;
mod tests;
pub mod sweep;

use invoice_claim::{
    boundary::{halo_commit, HALO_BACK, HALO_FWD, LEAF_WINDOW},
    CHUNK_BYTES,
    MAX_CHUNK_CANDIDATES,
    MAX_CHUNK_LABELS,
    max_minor,
    pack_digest,
    RangeClaim,
    refscan::REF_STATE_FIELDS,
};
use invoice_destination::scan::scan as scan_destination;
use zkemail::partial_hash::{partial_sha256_var_end, partial_sha256_var_interstitial};

/// Everything the prover supplies about one chunk.
///
/// `window` is the only source of bytes. Its middle `CHUNK_BYTES` are the chunk; the `HALO_BACK`
/// before and `HALO_FWD` after are the neighbours' bytes, which this circuit commits to and `fold`
/// checks against the neighbours' own commitments.
///
/// There is no `is_final`: which leaf circuit ran decides it, so it is not the prover's to pick.
pub struct LeafWitness {
    pub window: [u8; LEAF_WINDOW],
    /// Index of this chunk. Only the root cares about the value; the tree cares that it is
    /// contiguous.
    pub first_index: u32,
    /// Body offset of the chunk's first byte.
    pub start_offset: u32,
    /// Bytes of `window` that are this chunk's.
    pub byte_len: u32,
    pub sha_state_in: [u32; 8],
    pub cand_chain_in: Field,
    pub ref_state_in: [Field; REF_STATE_FIELDS],
    /// Bit of the compressed stream the inflate walk stands at entering this chunk.
    pub inflate_bit_in: u32,
    /// Carried, not checked. A leaf cannot know which keys the tree admits; the root pins all
    /// three.
    pub leaf_vk_hash: Field,
    pub final_leaf_vk_hash: Field,
    pub node_vk_hash: Field,
}

/// A chunk with more body after it. Compresses whole blocks and chains the midstate on.
///
/// `partial_sha256_var_interstitial` takes whole blocks only — a partial one cannot be compressed
/// until the padding is known — so an interior chunk is a whole run of them.
pub fn prove_interior(witness: LeafWitness) -> RangeClaim {
    assert(witness.byte_len == CHUNK_BYTES, "an interior chunk is not a whole block run");
    // Nothing is sealed: an interior chunk has body on both sides of it, so every byte of the
    // window is a signed byte and the forward halo is the next chunk's prefix that `fold` will
    // check against that chunk's own `head_commit`.
    let sha_state_out = partial_sha256_var_interstitial(
        witness.sha_state_in,
        chunk_of(witness.window),
        witness.byte_len,
    );
    claim(witness, witness.window, false, sha_state_out, [0, 0])
}

/// The last chunk of the body. Pads and finishes the hash.
///
/// The length inside the padding is `start_offset + byte_len`, both public inputs the range chain
/// has already pinned, so the digest covers exactly the bytes the tree covered. Nothing else ties
/// the two together.
pub fn prove_final(witness: LeafWitness) -> RangeClaim {
    assert(witness.byte_len != 0, "the final chunk covers no byte");
    assert(witness.byte_len <= CHUNK_BYTES, "chunk longer than CHUNK_BYTES");
    let sealed = seal(witness.window, witness.byte_len);
    let total = (witness.start_offset + witness.byte_len) as u64;
    let digest = partial_sha256_var_end(
        witness.sha_state_in,
        chunk_of(sealed),
        witness.byte_len as u64,
        total,
    );
    // The midstate is zeroed rather than left free: a final claim's is never checked against a
    // right sibling, so anything it carried would be the prover's to choose.
    claim(witness, sealed, true, [0; 8], pack_digest(digest))
}

/// Everything a leaf publishes that does not depend on which end of the body it is.
fn claim(
    witness: LeafWitness,
    sealed: [u8; LEAF_WINDOW],
    is_final: bool,
    sha_state_out: [u32; 8],
    body_digest: [Field; 2],
) -> RangeClaim {
    let (records, cand_count) = sweep::sweep_chunk(sealed, witness.start_offset, witness.byte_len);
    let ref_state_out = sweep::scan_reference(sealed, witness.byte_len, witness.ref_state_in);
    let inflate_bit_out = sweep::inflate_bits(sealed, witness.byte_len, witness.inflate_bit_in);
    // Owned by start offset, like a candidate: a label straddling the chunk edge is read whole by
    // the chunk holding its first byte, out of a forward halo sized for exactly that.
    let dest = scan_destination::<LEAF_WINDOW, HALO_BACK, HALO_BACK + CHUNK_BYTES, MAX_CHUNK_LABELS>(
        sealed,
    );

    let mut max = 0;
    for i in 0..MAX_CHUNK_CANDIDATES {
        if i < cand_count {
            // Offsets are body offsets, so a record must sit in this chunk and nowhere else.
            assert(records[i].offset >= witness.start_offset, "candidate lies before the chunk");
            assert(
                records[i].offset < witness.start_offset + witness.byte_len,
                "candidate lies past the chunk",
            );
            max = max_minor(max, records[i].minor);
        }
    }

    RangeClaim {
        first_index: witness.first_index,
        chunk_count: 1,
        start_offset: witness.start_offset,
        byte_len: witness.byte_len,
        sha_state_in: witness.sha_state_in,
        sha_state_out,
        is_final,
        body_digest,
        head_commit: head_commit(sealed),
        fwd_halo_commit: fwd_halo_commit(sealed, witness.byte_len),
        tail_commit: tail_commit(sealed, witness.byte_len),
        back_halo_commit: back_halo_commit(sealed),
        cand_chain_in: witness.cand_chain_in,
        cand_chain_out: invoice_claim::candidate::replay(witness.cand_chain_in, records, cand_count),
        cand_count,
        max_minor: max,
        ref_state_in: witness.ref_state_in,
        ref_state_out,
        leaf_vk_hash: witness.leaf_vk_hash,
        final_leaf_vk_hash: witness.final_leaf_vk_hash,
        node_vk_hash: witness.node_vk_hash,
        dest,
        inflate_bit_in: witness.inflate_bit_in,
        inflate_bit_out,
    }
}

/// Zero the window past the body's last byte. Only the final chunk has any.
///
/// Everything after a final chunk is off the end of the body, and the monolithic scan reads zeros
/// there — `at` and `back_at` both return zero out of range. Zeroing the forward halo too is what
/// `assert_root_shape` then pins, by requiring the whole-body claim's `fwd_halo_commit` to be the
/// all-zero halo.
///
/// An interior chunk never runs this: its forward halo is the next chunk's real prefix, and zeroing
/// it would put `fwd_halo_commit` at the all-zero halo while the neighbour's `head_commit` covered
/// real bytes, so no two chunks could ever fold.
fn seal(mut window: [u8; LEAF_WINDOW], byte_len: u32) -> [u8; LEAF_WINDOW] {
    let end = HALO_BACK + byte_len;
    for i in 0..LEAF_WINDOW {
        if i >= end {
            window[i] = 0;
        }
    }
    window
}

fn chunk_of(window: [u8; LEAF_WINDOW]) -> [u8; CHUNK_BYTES] {
    let mut chunk: [u8; CHUNK_BYTES] = [0; CHUNK_BYTES];
    for i in 0..CHUNK_BYTES {
        chunk[i] = window[HALO_BACK + i];
    }
    chunk
}

/// `H(body[start .. start + HALO_FWD))` — what a left neighbour must have read as its forward halo.
///
/// Reaches into this chunk's own forward halo when the chunk is shorter than `HALO_FWD`. That is
/// correct: the bytes there are still the body's.
fn head_commit(window: [u8; LEAF_WINDOW]) -> Field {
    let mut head: [u8; HALO_FWD] = [0; HALO_FWD];
    for i in 0..HALO_FWD {
        head[i] = window[HALO_BACK + i];
    }
    halo_commit(head)
}

fn back_halo_commit(window: [u8; LEAF_WINDOW]) -> Field {
    let mut halo: [u8; HALO_BACK] = [0; HALO_BACK];
    for i in 0..HALO_BACK {
        halo[i] = window[i];
    }
    halo_commit(halo)
}

fn fwd_halo_commit(window: [u8; LEAF_WINDOW], byte_len: u32) -> Field {
    let mut halo: [u8; HALO_FWD] = [0; HALO_FWD];
    for i in 0..HALO_FWD {
        halo[i] = window[HALO_BACK + byte_len + i];
    }
    halo_commit(halo)
}

/// `H(body[end - HALO_BACK .. end))` — what a right neighbour must have read as its back halo.
///
/// Reaches into this chunk's own back halo when the chunk is shorter than `HALO_BACK`, for the same
/// reason `head_commit` reaches forward. Window index `byte_len + i` is body offset
/// `start + byte_len - HALO_BACK + i`.
fn tail_commit(window: [u8; LEAF_WINDOW], byte_len: u32) -> Field {
    let mut tail: [u8; HALO_BACK] = [0; HALO_BACK];
    for i in 0..HALO_BACK {
        tail[i] = window[byte_len + i];
    }
    halo_commit(tail)
}
