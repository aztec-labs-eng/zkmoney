//! Commitments the attachment lanes hold one another to.
//!
//! Two proofs are one statement only where they publish the same value over the same bytes, so a
//! value compared across a seam has to be computed by one function on both sides of it. This crate
//! is those functions and the two seams they close:
//!
//!     decoded_commit    a window of the decoded attachment, `STREAM_WINDOW` wide
//!                       b64.decoded_commit == inflate.compressed_commit
//!     content_absorb    a page's inflated content, absorbed a pack at a time
//!                       page chain's final state == inflate.content_commit
//!
//! The first is one hash over a fixed window: the stream is at most `STREAM_WINDOW` bytes and one
//! base64 leaf holds it whole. The second is a chain, because one page is many page leaves and no
//! fixed window is what a leaf sees.
//!
//! `window_commit` is `pdf_text::stream::window_commit` byte for byte; `pdf_text` still carries its
//! own copy, and `tests::agrees_with_pdf_text` pins this one to a value that copy produced.

use poseidon::poseidon2::Poseidon2;

/// Bytes per field. 31 keeps the packing injective under BN254.
pub global PACK_BYTES: u32 = 31;

pub global DECODED_TAG: Field = 0x62363464; // "b64d"

/// State the content chain starts from. Distinct from every window tag, so a chain state and a
/// window commitment are never the same value over the same bytes.
pub global CONTENT_SEED: Field = 0x7064666373; // "pdfcs"

/// Bytes a stream window holds, on both sides of the base64/inflate seam.
///
/// One width rather than a generic: the base64 leaf commits to this many bytes at its window and
/// the inflate proof over the same, and a width chosen twice is a seam that closes by luck.
/// Covers every content stream in the invoice corpus but the 11,959-byte one, which is refused.
pub global STREAM_WINDOW: u32 = 4096;

/// Commit to a byte window and the length that is live in it.
///
/// Fixed shape: every slot is absorbed whether or not `len` reaches it, so two windows of the same
/// width compare byte for byte and a short one cannot be presented as a long one. Callers seal the
/// padding first, which is what makes two sides agree on the bytes past `len`.
pub fn window_commit<let N: u32>(tag: Field, bytes: [u8; N], len: u32) -> Field {
    let mut fields: [Field; N] = [0; N];
    for i in 0..N {
        fields[i] = bytes[i] as Field;
    }
    window_commit_fields(tag, fields, len)
}

/// The same over bytes already held as fields. Each must be below 256, or the packing is not the
/// one `window_commit` does; bytes computed rather than read owe that bound to their construction.
pub fn window_commit_fields<let N: u32>(tag: Field, bytes: [Field; N], len: u32) -> Field {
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
            acc = acc * 256 + b;
        }
        packed[2 + i] = acc;
    }
    Poseidon2::hash(packed, fields + 2)
}

/// A window of the decoded attachment, as the base64 leaf publishes it and the inflate proof
/// consumes it.
pub fn decoded_commit(bytes: [u8; STREAM_WINDOW], len: u32) -> Field {
    window_commit(DECODED_TAG, bytes, len)
}

pub fn decoded_commit_fields(bytes: [Field; STREAM_WINDOW], len: u32) -> Field {
    window_commit_fields(DECODED_TAG, bytes, len)
}

/// Absorb `window[0 .. len)` into a running content state, a pack at a time.
///
/// A chain of absorbs over adjacent windows reaches the state one absorb over their concatenation
/// reaches, provided every window but the last is a whole number of packs. Each pack is absorbed
/// with its own length, and a short pack is packed high as if its tail were zero, so the state
/// binds exactly the bytes below `len` and nothing the window holds past them or past `N`. A short
/// pack anywhere but the end is therefore a chain that does not close, and a chain that closes
/// packed the same bytes as the one absorb it is held against.
pub fn content_absorb<let N: u32>(state: Field, window: [u8; N], len: u32) -> Field {
    let mut s = state;
    for i in 0..(N + PACK_BYTES - 1) / PACK_BYTES {
        let from = i * PACK_BYTES;
        let live = from < len;
        let rest = if live { len - from } else { 0 };
        let pack_len = if rest > PACK_BYTES { PACK_BYTES } else { rest };
        // Bit `j` of `2^pack_len - 1` is set exactly for the bytes the pack holds, so one
        // decomposition masks all thirty-one rather than a comparison each.
        let mask: [bool; PACK_BYTES] = (POW2[pack_len] - 1).to_le_bits();
        let mut acc: Field = 0;
        for j in 0..PACK_BYTES {
            let k = from + j;
            let b = if k < N { window[k] as Field } else { 0 };
            acc = acc * 256 + b * mask[j] as Field;
        }
        let next = Poseidon2::hash([s, acc, pack_len as Field], 3);
        s = if live { next } else { s };
    }
    s
}

global POW2: [Field; PACK_BYTES + 1] = build_pow2();

fn build_pow2() -> [Field; PACK_BYTES + 1] {
    let mut t: [Field; PACK_BYTES + 1] = [1; PACK_BYTES + 1];
    for i in 1..PACK_BYTES + 1 {
        t[i] = t[i - 1] * 2;
    }
    t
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

mod tests {
    use super::{
        content_absorb, CONTENT_SEED, decoded_commit, decoded_commit_fields, seal, STREAM_WINDOW,
        window_commit, window_commit_fields,
    };

    global CONTENT_TAG: Field = 0x70646663; // "pdfc", pdf_text's content tag

    fn ramp<let N: u32>() -> [u8; N] {
        let mut out: [u8; N] = [0; N];
        for i in 0..N {
            out[i] = (i * 7 + 3) as u8;
        }
        out
    }

    fn slice<let N: u32, let M: u32>(bytes: [u8; M], from: u32) -> [u8; N] {
        let mut out: [u8; N] = [0; N];
        for i in 0..N {
            out[i] = bytes[from + i];
        }
        out
    }

    /// `pdf_text::stream::window_commit(CONTENT_TAG, ramp::<70>(), 45)`, as that crate computed it.
    #[test]
    fn agrees_with_pdf_text() {
        assert_eq(
            window_commit(CONTENT_TAG, ramp::<70>(), 45),
            0x0ea930c2c9892aeface6ae87ccdfbfbe660aa66a2193a6dcfdd034e649b07cce,
        );
    }

    #[test]
    fn fields_and_bytes_are_one_construction() {
        let bytes: [u8; STREAM_WINDOW] = ramp();
        let mut fields: [Field; STREAM_WINDOW] = [0; STREAM_WINDOW];
        for i in 0..STREAM_WINDOW {
            fields[i] = bytes[i] as Field;
        }
        assert_eq(decoded_commit(bytes, 900), decoded_commit_fields(fields, 900));
        assert(decoded_commit(bytes, 900) != decoded_commit(bytes, 901));
        assert(decoded_commit(bytes, 900) != window_commit(CONTENT_TAG, bytes, 900));
    }

    #[test]
    fn a_short_window_is_not_a_long_one() {
        let long: [u8; 62] = ramp();
        let short: [u8; 31] = ramp();
        assert(window_commit(CONTENT_TAG, long, 31) != window_commit(CONTENT_TAG, short, 31));
    }

    #[test]
    fn seal_zeros_the_tail_only() {
        let sealed = seal([9, 9, 9, 9, 9], 2);
        assert_eq(sealed, [9, 9, 0, 0, 0]);
    }

    /// The chain property the page lane rests on: leaves cut on pack boundaries reach the state one
    /// absorb over the whole reaches, whatever width each leaf's window has.
    #[test]
    fn a_chain_cut_on_packs_is_one_absorb() {
        let whole: [u8; 100] = ramp();
        let one = content_absorb(CONTENT_SEED, whole, 100);
        let two = content_absorb(
            content_absorb(CONTENT_SEED, slice::<62, 100>(whole, 0), 62),
            slice::<38, 100>(whole, 62),
            38,
        );
        assert_eq(one, two);
        // Only the bytes below `len` count, not the window's width.
        let wide: [u8; 124] = ramp();
        assert_eq(content_absorb(CONTENT_SEED, wide, 100), one);
    }

    #[test]
    fn a_chain_cut_inside_a_pack_does_not_close() {
        let whole: [u8; 100] = ramp();
        let one = content_absorb(CONTENT_SEED, whole, 100);
        let two = content_absorb(
            content_absorb(CONTENT_SEED, slice::<50, 100>(whole, 0), 50),
            slice::<50, 100>(whole, 50),
            50,
        );
        assert(one != two);
    }

    /// A zero byte past the end is a different content, and so is a different seed.
    #[test]
    fn the_state_binds_the_length() {
        let mut bytes: [u8; 64] = ramp();
        let at_40 = content_absorb(CONTENT_SEED, bytes, 40);
        bytes[40] = 0;
        assert(content_absorb(CONTENT_SEED, bytes, 41) != at_40);
        assert(content_absorb(CONTENT_SEED, bytes, 62) != content_absorb(CONTENT_SEED, bytes, 63));
        assert(content_absorb(CONTENT_SEED + 1, bytes, 40) != at_40);
        assert(content_absorb(CONTENT_SEED, bytes, 0) == CONTENT_SEED);
    }
}
