//! One chunk of the signed body, swept for every currency figure that starts in it.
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
//! The `base64` module beside this one is the third leaf circuit, over a wider chunk it does not
//! sweep at all. It publishes the same `RangeClaim` through the same halo commitments, so `fold`
//! joins the kinds without knowing there is more than one.
//!
//! # Why the two swept leaves are two circuits over one implementation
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
//!      1.2 g/byte    the currency mask, read in the lockstep: the final leaf moved 1,761,044 to
//!                    1,767,042 when it landed, and `page_figures` 1.7 a byte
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
//! Both return `RangeClaim`, and which one made a claim is already visible in `kind`, which each
//! hard-codes. That is also which key the escrow verifies the claim against. `fold` rejects a
//! `KIND_FINAL` claim as a left operand and `assert_root_shape` requires one at the end, so an
//! interior leaf can never be last and a final leaf can never be anywhere else.
//!
//! WHAT IS NOT DONE. `sweep::scan_reference` is a placeholder: the state passes through untouched,
//! so `refscan::finalize` publishes no reference. Everything else is real — the bytes are hashed,
//! every owned offset is tested for a currency figure, a currency mark and a payout label, and
//! `label` and `emph` are extracted from the leaf's own window.

pub mod absorb;
pub mod base64;
pub mod bound;
pub mod features;
pub mod sender;
mod tests;
pub mod sweep;

use invoice_claim::{
    boundary::{
        back_halo_commit, fwd_halo_commit, HALO_BACK, HALO_FWD, head_commit, LEAF_WINDOW, tail_commit,
    },
    CHUNK_BYTES,
    KIND_FINAL,
    KIND_INTERIOR,
    MAX_CHUNK_CANDIDATES,
    MAX_CHUNK_LABELS,
    max_minor,
    pack_digest,
    RangeClaim,
    refscan::REF_STATE_FIELDS,
};
use invoice_destination::scan::scan_upto as scan_destination;
use zkemail::partial_hash::{partial_sha256_var_end, partial_sha256_var_interstitial};

/// Everything the prover supplies about one chunk.
///
/// `window` is the only source of bytes. Its middle `CHUNK_BYTES` are the chunk; the `HALO_BACK`
/// before and `HALO_FWD` after are the neighbours' bytes, which this circuit commits to and `fold`
/// checks against the neighbours' own commitments.
///
/// There is no `kind`: which leaf circuit ran decides it, so it is not the prover's to pick.
pub struct LeafWitness {
    pub window: [u8; LEAF_WINDOW],
    /// Index of this chunk. The reduction cares only that the indices run contiguously from zero.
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
    /// Window index of an '@' this chunk owns, and the length of the domain after it. A zero
    /// length names no sender; see `sender`.
    pub sender_at: u32,
    pub sender_len: u32,
}

/// A chunk with more body after it. Compresses whole blocks and chains the midstate on.
///
/// `partial_sha256_var_interstitial` takes whole blocks only — a partial one cannot be compressed
/// until the padding is known — so an interior chunk is a whole run of them: `CHUNK_BYTES`, or
/// fewer where a base64 part begins inside the window, so that the leaf after it decodes from the
/// part's first bytes.
pub fn prove_interior(witness: LeafWitness) -> RangeClaim {
    assert(witness.byte_len != 0, "an interior chunk covers no byte");
    assert(witness.byte_len <= CHUNK_BYTES, "chunk longer than CHUNK_BYTES");
    assert(witness.byte_len % 64 == 0, "an interior chunk is not a whole block run");
    // The chunk and its forward halo are signed bytes: the halo is the next chunk's prefix that
    // `fold` checks against that chunk's own `head_commit`. Past the halo nothing is committed, so
    // a short chunk's window is zero there and no sweep can read a byte the proof does not bind.
    let window = seal(witness.window, witness.byte_len + HALO_FWD);
    let sha_state_out =
        partial_sha256_var_interstitial(witness.sha_state_in, chunk_of(window), witness.byte_len);
    claim(witness, window, KIND_INTERIOR, sha_state_out, [0, 0])
}

/// The last chunk of the body. Pads and finishes the hash.
///
/// The length inside the padding is `start_offset + byte_len`, both public inputs the range chain
/// has already pinned, so the digest covers exactly the bytes the leaves covered. Nothing else
/// ties the two together.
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
    claim(witness, sealed, KIND_FINAL, [0; 8], pack_digest(digest))
}

/// Everything a leaf publishes that does not depend on which end of the body it is.
fn claim(
    witness: LeafWitness,
    sealed: [u8; LEAF_WINDOW],
    kind: u32,
    sha_state_out: [u32; 8],
    body_digest: [Field; 2],
) -> RangeClaim {
    let (records, cand_count, currency_mask) =
        sweep::sweep_chunk(sealed, witness.start_offset, witness.byte_len);
    let ref_state_out = sweep::scan_reference(sealed, witness.byte_len, witness.ref_state_in);
    let inflate_bit_out = sweep::inflate_bits(sealed, witness.byte_len, witness.inflate_bit_in);
    // Owned by start offset, like a candidate: a label straddling the chunk edge is read whole by
    // the chunk holding its first byte, out of a forward halo sized for exactly that.
    let dest = scan_destination::<LEAF_WINDOW, HALO_BACK, HALO_BACK + CHUNK_BYTES, MAX_CHUNK_LABELS>(
        sealed,
        HALO_BACK + witness.byte_len,
    );
    let sender_commit = sender::sender_commit(
        sealed,
        HALO_BACK + witness.byte_len,
        witness.sender_at,
        witness.sender_len,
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
        kind,
        body_digest,
        head_commit: head_commit(sealed),
        fwd_halo_commit: fwd_halo_commit(sealed, witness.byte_len),
        tail_commit: tail_commit(sealed, witness.byte_len),
        back_halo_commit: back_halo_commit(sealed),
        cand_chain_in: witness.cand_chain_in,
        cand_chain_out: invoice_claim::candidate::replay(
            witness.cand_chain_in,
            records,
            cand_count,
        ),
        cand_count,
        max_minor: max,
        ref_state_in: witness.ref_state_in,
        ref_state_out,
        dest,
        inflate_bit_in: witness.inflate_bit_in,
        inflate_bit_out,
        // A swept chunk holds no stream; only a base64 leaf publishes a window.
        decoded_commit: 0,
        decoded_offset: 0,
        decoded_len: 0,
        sender_commit,
        currency_mask,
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
/// Zero from `HALO_BACK + keep` on. A final chunk keeps its bytes; an interior one its halo too.
fn seal(mut window: [u8; LEAF_WINDOW], keep: u32) -> [u8; LEAF_WINDOW] {
    let end = HALO_BACK + keep;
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
