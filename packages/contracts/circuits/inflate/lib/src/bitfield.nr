//! Reading one field of bits out of the compressed stream.
//!
//! Every check in this crate is the same shape: the `w` bits of the stream at some offset are such
//! and such. Nothing here searches or decides, because the prover has already said where each field
//! sits and how wide it is. That is the whole reason proving compression is cheap.

use crate::tables::{POW2, SHIFT_BYTE};

/// Bits a window holds. Wide enough for the 48 bits of the widest token plus a byte's alignment.
pub global WINDOW_BITS: u32 = 56;

/// Widest extra field DEFLATE has, which is a distance's.
global MAX_EXTRA_BITS: u32 = 13;

/// Split a bit offset into the byte holding it and the offset inside that byte.
///
/// Witnessed and checked rather than divided, because a division by eight costs more than the
/// window it feeds and this runs once per token.
pub fn locate(at: u32) -> (u32, u32) {
    // Safety: the pair is checked to rebuild `at`, and the three-bit bound on the offset leaves
    // only one pair that can.
    let (byte, offset) = unsafe { position(at) };
    let offset_field = offset as Field;
    offset_field.assert_max_bit_size::<3>();
    assert(at as Field == byte as Field * 8 + offset_field, "bit offset does not split");
    (byte, offset)
}

/// Open `BYTES` bytes of `c` at bit offset `at`, as one integer with that bit lowest.
///
/// The first byte's earlier bits are dropped by a lookup rather than a shift, which is what keeps
/// a window to a handful of reads.
pub fn open<let N: u32, let BYTES: u32>(c: [u8; N], at: u32) -> Field {
    let (byte, offset) = locate(at);
    let head = SHIFT_BYTE[c[byte] as u32 * 8 + offset];
    let mut tail: Field = 0;
    for i in 1..BYTES {
        tail += c[byte + i] as Field * POW2[8 * (i - 1)];
    }
    head + tail * POW2[8 - offset]
}

/// Assert the low `width` bits of `window` are `expected`, and return what is left above them.
///
/// `expected` must already be below `2^width`. Every value passed here is a derived Huffman code,
/// and `huffman::derive` refuses lengths that would let one exceed that.
///
/// `guard` is zero for a check that must not fire, which is how the loops skip their padding
/// without a branch.
pub fn take(window: Field, width: u32, expected: Field, guard: Field) -> Field {
    let scale = POW2[width];
    // Safety: `rest` is pinned by the equation below, and its range check is what makes the split
    // of `window` into `expected` and `rest` the only one.
    let rest = unsafe { above(window, scale) };
    rest.assert_max_bit_size::<WINDOW_BITS>();
    assert(guard * (window - expected - rest * scale) == 0, "field is not the stream's bits");
    rest
}

/// Read the low `width` bits of `window` as a value, and return it with what is left above them.
///
/// The value is the prover's, so it is bounded here: `width` is not a constant, so the bound is a
/// second range check on the value scaled up to the widest extra field DEFLATE has.
pub fn take_extra(window: Field, width: u32) -> (Field, Field) {
    let scale = POW2[width];
    // Safety: both halves are pinned by the equation, and the three range checks below leave the
    // split unique.
    let (value, rest) = unsafe { split(window, scale) };
    rest.assert_max_bit_size::<WINDOW_BITS>();
    value.assert_max_bit_size::<MAX_EXTRA_BITS>();
    (value * POW2[MAX_EXTRA_BITS - width]).assert_max_bit_size::<MAX_EXTRA_BITS>();
    assert(window == value + rest * scale, "extra bits do not reconstruct the window");
    (value, rest)
}

/// Read the low `WIDTH` bits of `window` as a value whose width is known at compile time.
pub fn take_fixed<let WIDTH: u32>(window: Field) -> (Field, Field) {
    // Safety: as `take_extra`, except the value's bound is exact because `WIDTH` is a constant.
    let (value, rest) = unsafe { split(window, POW2[WIDTH]) };
    rest.assert_max_bit_size::<WINDOW_BITS>();
    value.assert_max_bit_size::<WIDTH>();
    assert(window == value + rest * POW2[WIDTH], "field does not reconstruct the window");
    (value, rest)
}

unconstrained fn position(at: u32) -> (u32, u32) {
    (at / 8, at % 8)
}

unconstrained fn above(window: Field, scale: Field) -> Field {
    let (_, rest) = split(window, scale);
    rest
}

unconstrained fn split(window: Field, scale: Field) -> (Field, Field) {
    let whole = window as u64;
    let divisor = scale as u64;
    ((whole % divisor) as Field, (whole / divisor) as Field)
}
