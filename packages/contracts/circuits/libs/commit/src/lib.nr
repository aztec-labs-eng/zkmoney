//! Commitments the attachment lanes hold one another to.
//!
//! Two proofs are one statement only where they publish the same value over the same bytes, so a
//! value compared across a seam has to be computed by one function on both sides of it. This crate
//! is those functions and the two seams they close:
//!
//!     decoded_commit    a window of the decoded attachment, `STREAM_WINDOW` wide
//!                       b64.decoded_commit, the body-window join
//!     page_stream_commit
//!                       a page's compressed content stream, `PAGE_STREAM_WINDOW` wide
//!                       objects visit's compressed_at == inflate.compressed_commit
//!     content_absorb    a page's inflated content, absorbed a pack at a time
//!                       page chain's final state == inflate.content_commit
//!     file_absorb       every byte of the decoded attachment, across leaves that decode
//!                       unequal numbers of them
//!                       flushed body chain == objects root's file_commit
//!
//! The first two are one hash over a fixed window each: a base64 leaf holds a `STREAM_WINDOW`
//! whole, and the objects visit and every inflate link hold a `PAGE_STREAM_WINDOW` whole. The
//! third is a chain, because one page is many page leaves and no fixed window is what a leaf sees.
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

/// Bytes the base64 leaf's decoded window holds.
///
/// One width rather than a generic: a width chosen twice is a seam that closes by luck.
pub global STREAM_WINDOW: u32 = 4096;

/// Bytes a page's compressed content stream window holds, on both sides of the objects/inflate
/// seam: the objects visit commits to this many bytes of the file at the stream and every inflate
/// link over the same. Covers every content stream in the invoice corpus, the 11,959-byte one
/// included.
pub global PAGE_STREAM_WINDOW: u32 = 12288;

pub global PAGE_STREAM_TAG: Field = 0x7067737472; // "pgstr"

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

/// A window of the decoded attachment, as the base64 leaf publishes it.
pub fn decoded_commit(bytes: [u8; STREAM_WINDOW], len: u32) -> Field {
    window_commit(DECODED_TAG, bytes, len)
}

pub fn decoded_commit_fields(bytes: [Field; STREAM_WINDOW], len: u32) -> Field {
    window_commit_fields(DECODED_TAG, bytes, len)
}

/// A page's compressed content stream, as the objects visit publishes it out of the file and the
/// inflate proof over the bytes it walked.
pub fn page_stream_commit(bytes: [u8; PAGE_STREAM_WINDOW], len: u32) -> Field {
    window_commit(PAGE_STREAM_TAG, bytes, len)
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

/// Where the file sponge starts. Distinct from `CONTENT_SEED`, so a file's state and a page's are
/// never the same value over the same bytes.
pub global FILE_SEED: Field = 0x706466696c65; // "pdfile"

/// A pack the bytes so far did not fill: its value packed high-to-low, and how many bytes it holds.
///
/// The carry is what makes the sponge a function of the decoded bytes and not of where the body was
/// cut: a leaf absorbs whole packs at the attachment's own 31-byte boundaries and hands the
/// remainder on, so two bodies with the same attachment reach the same state whatever their chunks.
#[derive(Eq)]
pub struct Carry {
    pub value: Field,
    pub len: u32,
}

pub global NO_CARRY: Carry = Carry { value: 0, len: 0 };

/// Absorb `bytes[0 .. len)` after whatever the carry holds, and return the state and the new carry.
///
/// Bytes arrive as fields because a base64 leaf decodes them into fields; each must be below 256, as
/// `decoded_commit_fields` also requires.
pub fn file_absorb<let N: u32>(state: Field, carry: Carry, bytes: [Field; N], len: u32) -> (Field, Carry) {
    assert(carry.len < PACK_BYTES, "a carry holds less than a pack");
    let mut s = state;
    let mut acc = carry.value;
    let mut held = carry.len;
    for i in 0..N {
        let live = i < len;
        // A byte joins the open pack; the pack closes when it is full.
        let next_acc = acc * 256 + bytes[i];
        let next_held = held + 1;
        let full = next_held == PACK_BYTES;
        let absorbed = Poseidon2::hash([s, next_acc, PACK_BYTES as Field], 3);
        s = if live & full { absorbed } else { s };
        acc = if live { if full { 0 } else { next_acc } } else { acc };
        held = if live { if full { 0 } else { next_held } } else { held };
    }
    (s, Carry { value: acc, len: held })
}

/// The state a chain reaches once its last partial pack is absorbed. Both sides flush the same way,
/// so the body's chain and the objects lane's sponge over the same bytes are one value.
pub fn file_flush(state: Field, carry: Carry) -> Field {
    let closed = Poseidon2::hash([state, carry.value, carry.len as Field], 3);
    if carry.len == 0 {
        state
    } else {
        closed
    }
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
        Carry, content_absorb, CONTENT_SEED, decoded_commit, decoded_commit_fields, file_absorb,
        file_flush, FILE_SEED, NO_CARRY, page_stream_commit, PAGE_STREAM_WINDOW, seal,
        STREAM_WINDOW, window_commit, window_commit_fields,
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
    fn a_page_stream_window_binds_its_length_and_tag() {
        let bytes: [u8; PAGE_STREAM_WINDOW] = ramp();
        assert(page_stream_commit(bytes, 11959) != page_stream_commit(bytes, 11960));
        assert(page_stream_commit(bytes, 11959) != window_commit(CONTENT_TAG, bytes, 11959));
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

    fn fields<let N: u32>(from: u32, len: u32) -> [Field; N] {
        let mut out: [Field; N] = [0; N];
        for i in 0..N {
            let byte = ((from + i) * 7 + 3) % 256;
            out[i] = if i < len { byte as Field } else { 0 };
        }
        out
    }

    /// What the objects lane's `file` step computes over a whole file, as one absorb and a flush.
    fn whole<let N: u32>(len: u32) -> Field {
        let (s, carry) = file_absorb(FILE_SEED, NO_CARRY, fields::<N>(0, len), len);
        file_flush(s, carry)
    }

    /// The property the binding rests on: the same bytes reach the same state whatever the cut.
    #[test]
    fn a_file_chain_is_the_same_however_the_body_was_cut() {
        let one = whole::<100>(100);
        // Cut at 7, 40 and 100: none of them a pack boundary.
        let (a, ca) = file_absorb(FILE_SEED, NO_CARRY, fields::<7>(0, 7), 7);
        let (b, cb) = file_absorb(a, ca, fields::<33>(7, 33), 33);
        let (c, cc) = file_absorb(b, cb, fields::<60>(40, 60), 60);
        assert_eq(file_flush(c, cc), one);
        // And a cut that does fall on one.
        let (d, cd) = file_absorb(FILE_SEED, NO_CARRY, fields::<62>(0, 62), 62);
        let (e, ce) = file_absorb(d, cd, fields::<38>(62, 38), 38);
        assert_eq(file_flush(e, ce), one);
    }

    #[test]
    fn a_file_chain_binds_every_byte_and_the_length() {
        let hundred = whole::<100>(100);
        assert(hundred != whole::<100>(99));
        let mut changed: [Field; 100] = fields::<100>(0, 100);
        changed[73] += 1;
        let (s, carry) = file_absorb(FILE_SEED, NO_CARRY, changed, 100);
        assert(file_flush(s, carry) != hundred);
    }

    #[test]
    fn a_flush_of_nothing_is_the_state_itself() {
        let (s, carry) = file_absorb(FILE_SEED, NO_CARRY, fields::<62>(0, 62), 62);
        assert_eq(carry, Carry { value: 0, len: 0 });
        assert_eq(file_flush(s, carry), s);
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
