//! The seam with the lane that inflates a PDF's Flate streams.
//!
//! Two proofs, one statement. The inflate lane proves that some raw stream inflates to bytes it
//! commits to; this lane proves those bytes draw a text it commits to. Neither is worth anything
//! alone: an unbound content stream is a prover writing the page, and an unbound text is a prover
//! writing the total. `stream_commit` is the value both sides publish, and it is the only thing
//! that makes them one statement, so it has to be computed the same way on both sides of the seam
//! and over the WHOLE window rather than the used prefix.
//!
//! What the inflate lane owes this one, per page:
//!
//!   1. `content_commit` over the inflated bytes of every `/Contents` stream on the page,
//!      concatenated in `/Contents` order with a single `\n` between them, and the byte length.
//!      Concatenating is not a convenience: a page whose text is split across streams draws it
//!      across the split, and a lane that proved one stream at a time would let the prover choose
//!      which of them to show.
//!   2. `fonts_commit` over the resolved glyph table, which needs the `/ToUnicode` CMaps inflated
//!      as well. `font::table_commit` is that value.
//!
//! What this lane owes the tree above it: `text_commit` over the drawn text, which is the body the
//! classifier scans.

use poseidon::poseidon2::Poseidon2;

/// Bytes per field. 31 keeps the packing injective under BN254.
global PACK_BYTES: u32 = 31;

global CONTENT_TAG: Field = 0x70646663; // "pdfc"
global TEXT_TAG: Field = 0x70646674; // "pdft"

/// Commit to a byte window and the length that is live in it.
///
/// Fixed shape: every slot is absorbed whether or not `len` reaches it, so two windows of the same
/// type are compared byte for byte and a short one cannot be presented as a long one. Callers seal
/// the padding first, which is what makes the two sides agree on the bytes past `len`.
pub fn window_commit<let N: u32>(tag: Field, bytes: [u8; N], len: u32) -> Field {
    let fields = (N + PACK_BYTES - 1) / PACK_BYTES;
    let mut packed: [Field; (N + PACK_BYTES - 1) / PACK_BYTES + 2] =
        [0; (N + PACK_BYTES - 1) / PACK_BYTES + 2];
    packed[0] = tag;
    packed[1] = len as Field;
    for i in 0..fields {
        let mut acc: Field = 0;
        for j in 0..PACK_BYTES {
            let k = i * PACK_BYTES + j;
            let b = if k < N { bytes[k] } else { 0 };
            acc = acc * 256 + b as Field;
        }
        packed[2 + i] = acc;
    }
    Poseidon2::hash(packed, fields + 2)
}

pub fn content_commit<let N: u32>(bytes: [u8; N], len: u32) -> Field {
    window_commit(CONTENT_TAG, bytes, len)
}

pub fn text_commit<let N: u32>(bytes: [u8; N], len: u32) -> Field {
    window_commit(TEXT_TAG, bytes, len)
}

/// Zero everything past `len`, so a commitment covers the live bytes and nothing the prover chose.
pub fn seal<let N: u32>(mut bytes: [u8; N], len: u32) -> [u8; N] {
    for i in 0..N {
        if i >= len {
            bytes[i] = 0;
        }
    }
    bytes
}
