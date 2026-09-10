//! A chunk of the signed body proven to be base64, and therefore proven to hold no answer.
//!
//! The signed body of a real invoice is mostly a base64-encoded attachment, and every currency
//! figure the classifier recognises needs a `.` or a `,` — neither of which is a base64 character.
//! So a range proven to be base64 needs no sweep. It still needs the hash, because `bh=` covers
//! every byte of the body and nothing may be appended to or dropped from the preimage.
//!
//! That trade is what moves the ceiling. A sweep leaf pays 197.95 gates for each byte it owns and a
//! base64 leaf 112.37, and the base64 leaf's fixed cost is a fifth of the sweep leaf's, so one slot
//! holds 13,184 bytes against 4,096 — see `invoice_claim::B64_CHUNK_BYTES` for the measurements.
//!
//! `invoice_claim::boundary` carries the argument that this is the SAME verdict the sweep would have
//! reached at every offset the range owns, for figures, for payout destinations, and for what the
//! reference scanner still owes. Read it before changing the alphabet below: it is the one place the
//! three readers' reach is reconciled against `HALO_FWD`.
//!
//! # The alphabet, exactly
//!
//! Sixty-six byte values are admitted, and each is admitted for a reason:
//!
//!     A-Z a-z 0-9 + /   the base64 alphabet of RFC 4648 §4, less its padding
//!     CR LF             MIME wraps an encoded payload at 76 characters, so a run holds line breaks
//!
//! `=` is the ONE base64 character refused, and refusing it is load-bearing rather than tidy:
//! `invoice_destination::scan` introduces a label's value with a run of `[ \t:=]`, so admitting `=`
//! would make `iban=GB29NWBK60161331926819` a payout destination read out of a range nothing swept.
//! What `=` encodes is the one or two padding bytes at the very end of a payload, so a range that
//! stops short of them costs a boundary move, and boundary moves are free.
//!
//! Nothing else is admitted. Not space or tab, which are in that same gap class; not `.` or `,`,
//! which every figure shape needs; not `£`, `$` or `€`; and not the zero byte, which is what a read
//! off the end of the body returns.
//!
//! # What the planner owes, and what it cannot get wrong
//!
//! The alphabet is PROVEN, not witnessed, so which range is base64 is as free a choice as where a
//! boundary goes. A prover who labelled a text region as base64 would have to produce text with no
//! separator, no space and no colon in it, which is not text. So the planner is liveness only, the
//! way `plan.ts` already is — a wrong range is an unprovable leaf, never a hidden figure. MIME part
//! headers need no special handling for the same reason: `name="invoice.pdf"` carries a dot, a quote
//! and a space, and this leaf refuses all three.
//!
//! Two liveness rules follow from the alphabet covering the forward halo as well as the chunk. The
//! run must extend `HALO_FWD` bytes past the chunk's last owned byte, and the leaf can therefore
//! never be the body's last — off-body bytes read as zero, which is not admitted.

use invoice_claim::{
    B64_CHUNK_BYTES,
    boundary::{
        B64_LEAF_WINDOW, back_halo_commit, fwd_halo_commit, HALO_BACK, HALO_FWD, head_commit,
        tail_commit,
    },
    KIND_BASE64,
    RangeClaim,
    refscan::REF_STATE_FIELDS,
};
use invoice_destination::DEST_NONE;
use zkemail::partial_hash::partial_sha256_var_interstitial;

/// Everything the prover supplies about one base64 chunk.
///
/// The same shape as `LeafWitness` over a wider window. There is no `kind`: this circuit hard-codes
/// `KIND_BASE64`, which is also the key the escrow verifies the claim against.
pub struct B64LeafWitness {
    pub window: [u8; B64_LEAF_WINDOW],
    /// Index of this chunk. The reduction cares only that the indices run contiguously from zero.
    pub first_index: u32,
    /// Body offset of the chunk's first byte.
    pub start_offset: u32,
    /// Bytes of `window` that are this chunk's. Whole SHA blocks, so a run shorter than
    /// `B64_CHUNK_BYTES` still hashes every byte it owns.
    pub byte_len: u32,
    pub sha_state_in: [u32; 8],
    pub cand_chain_in: Field,
    pub ref_state_in: [Field; REF_STATE_FIELDS],
    pub inflate_bit_in: u32,
}

/// One of the sixty-six byte values this leaf admits. See the module header for why each is here and
/// why `=` is not.
///
/// Three range tests and four equalities, which is the cheapest form measured. Folding `A-Z` onto
/// `a-z` with `c | 32` to save a range test costs 1.0 gates per body byte more than it saves, because
/// a bitwise operation on a `u8` decomposes it. `tests::base64` pins this against the alphabet
/// spelled out, at all 256 values, so a cheaper form is a safe thing to try.
pub fn admitted(c: u8) -> bool {
    let upper = (c >= 65) & (c <= 90);
    let lower = (c >= 97) & (c <= 122);
    let digit = (c >= 48) & (c <= 57);
    upper | lower | digit | (c == 43) | (c == 47) | (c == 13) | (c == 10)
}

/// A base64 chunk, hashed and proven, claiming no figure and no destination.
pub fn prove_base64(witness: B64LeafWitness) -> RangeClaim {
    assert(witness.byte_len != 0, "a base64 chunk covers no byte");
    assert(witness.byte_len <= B64_CHUNK_BYTES, "chunk longer than B64_CHUNK_BYTES");
    // Whole blocks, so the alphabet's span and the hash's agree. `partial_sha256_var_interstitial`
    // drops a trailing partial block, which would leave owned bytes unhashed but still claimed.
    assert(witness.byte_len % 64 == 0, "a base64 chunk is not a whole block run");

    assert_alphabet(witness.window);

    // Nothing is sealed. A base64 chunk cannot be the body's last — `assert_alphabet` refuses the
    // zeros a read off the end returns — so every byte of the window is a signed byte, and the
    // forward halo is the next chunk's prefix that `fold` checks against its `head_commit`.
    let sha_state_out = partial_sha256_var_interstitial(
        witness.sha_state_in,
        chunk_of(witness.window),
        witness.byte_len,
    );

    // Every chained value this leaf does not move is published as the value that entered it, and
    // every reduced one as the empty reduction. All of them are written here rather than taken from
    // the witness, so a base64 leaf cannot contribute a figure, a destination or a scanner
    // advance it has not earned — and `boundary.nr` is where each zero is argued.
    RangeClaim {
        first_index: witness.first_index,
        chunk_count: 1,
        start_offset: witness.start_offset,
        byte_len: witness.byte_len,
        sha_state_in: witness.sha_state_in,
        sha_state_out,
        kind: KIND_BASE64,
        body_digest: [0, 0],
        head_commit: head_commit(witness.window),
        fwd_halo_commit: fwd_halo_commit(witness.window, witness.byte_len),
        tail_commit: tail_commit(witness.window, witness.byte_len),
        back_halo_commit: back_halo_commit(witness.window),
        cand_chain_in: witness.cand_chain_in,
        cand_chain_out: witness.cand_chain_in,
        cand_count: 0,
        max_minor: 0,
        ref_state_in: witness.ref_state_in,
        ref_state_out: witness.ref_state_in,
        dest: DEST_NONE,
        inflate_bit_in: witness.inflate_bit_in,
        inflate_bit_out: witness.inflate_bit_in,
    }
}

/// Every byte of the window from the chunk's first onwards is admitted.
///
/// What the claim NEEDS is `body[start_offset .. start_offset + byte_len + HALO_FWD)`: the chunk, and
/// the forward halo because that is where the readers this leaf skips would look — a figure's
/// separator sits up to 11 bytes past its first digit and a payout label's value up to `DEST_REACH`,
/// both inside `HALO_FWD`. The back halo is deliberately not covered: the two bytes `scan_at` reads
/// behind an owned offset can only ever refuse a match.
///
/// A chunk shorter than `B64_CHUNK_BYTES` leaves a tail of window past that span which no reader
/// touches — not the hash, which compresses whole blocks up to `byte_len`, and not any of the four
/// commitments. It is asserted anyway, unconditionally, because a bound tested per byte costs a u32
/// comparison and buys the prover nothing: the tail is its own to choose, so it fills it with an
/// admitted byte and the assertion is free. `witness.ts` pads it with `A` for exactly this reason.
fn assert_alphabet(window: [u8; B64_LEAF_WINDOW]) {
    // From `HALO_BACK`, a comptime bound, so the back halo is not visited at all.
    for i in HALO_BACK..B64_LEAF_WINDOW {
        assert(admitted(window[i]), "a base64 chunk holds a byte outside the alphabet");
    }
}

fn chunk_of(window: [u8; B64_LEAF_WINDOW]) -> [u8; B64_CHUNK_BYTES] {
    let mut chunk: [u8; B64_CHUNK_BYTES] = [0; B64_CHUNK_BYTES];
    for i in 0..B64_CHUNK_BYTES {
        chunk[i] = window[HALO_BACK + i];
    }
    chunk
}
