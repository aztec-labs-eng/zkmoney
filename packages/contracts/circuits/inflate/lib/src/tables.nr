//! RFC 1951's fixed tables, plus the two lookups the bit checks are built on.
//!
//! Every table here is a compile-time constant, so indexing one by a witness is a plain read and
//! the values it returns need no constraining.

/// Literal/length alphabet: 0-255 literals, 256 end-of-block, 257-285 lengths, 286-287 unused.
pub global LIT_SYMBOLS: u32 = 288;

/// Distance alphabet. 30 and 31 exist in the fixed table and are never legal.
pub global DIST_SYMBOLS: u32 = 32;

/// Code-length alphabet a dynamic block's header is written in.
pub global CL_SYMBOLS: u32 = 19;

/// No DEFLATE code is longer than this, which is what bounds a reversal to fifteen bits.
pub global MAX_CODE_BITS: u32 = 15;

/// `2^i`, up to the width of the widest window a check ever opens.
pub global POW2: [Field; 57] = build_pow2();

/// `b >> r` for every byte `b` and every offset `r` inside a byte, indexed by `b * 8 + r`.
///
/// This is what lets a window open at an arbitrary bit offset without a division: the first byte's
/// unwanted low bits are dropped by a read, not by a witnessed quotient and a range check.
pub global SHIFT_BYTE: [Field; 2048] = build_shift_byte();

/// The low eight bits of a fifteen-bit value reversed, as the low half of `reverse15`.
pub global REV8: [Field; 256] = build_rev8();

/// The high seven bits of a fifteen-bit value reversed, as the high half of `reverse15`.
pub global REV7: [Field; 128] = build_rev7();

/// Output bytes each literal/length symbol emits before its extra bits: one for a literal.
pub global RUN_BASE: [Field; LIT_SYMBOLS] = build_run_base();

/// Extra-bit width following each literal/length symbol. Zero for a literal, which is what lets the
/// length and distance fields be checked at width zero rather than branched around.
pub global LEN_EXTRA_BITS: [u32; LIT_SYMBOLS] = build_len_extra_bits();

/// One for a symbol that carries a distance, zero otherwise.
pub global IS_MATCH: [Field; LIT_SYMBOLS] = build_is_match();

/// Distance each distance symbol starts at.
///
/// An integer, not a field element: the plaintext walk uses a distance as an array index once per
/// output byte, and converting there would cost more than the rest of the step.
pub global DIST_BASE: [u32; DIST_SYMBOLS] = build_dist_base();

/// Extra-bit width following each distance symbol.
pub global DIST_EXTRA_BITS: [u32; DIST_SYMBOLS] = build_dist_extra_bits();

/// The order a dynamic header writes code-length code lengths in.
pub global CL_ORDER: [u32; CL_SYMBOLS] =
    [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/// Entries each code-length symbol writes before its extra bits. One for the literal lengths 0-15.
pub global CL_RUN_BASE: [Field; CL_SYMBOLS] =
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3, 3, 11];

/// Extra-bit width following each code-length symbol.
pub global CL_EXTRA_BITS: [u32; CL_SYMBOLS] =
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 7];

/// The length a code-length symbol spells out directly. Zero for the three that repeat.
pub global CL_LITERAL: [Field; CL_SYMBOLS] =
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0, 0, 0];

/// One for a code-length symbol that repeats the previous length, zero otherwise.
pub global CL_COPIES_PREVIOUS: [Field; CL_SYMBOLS] =
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0];

/// Code lengths of the BTYPE=01 literal/length alphabet, RFC 1951 3.2.6.
pub global FIXED_LIT_BITS: [u32; LIT_SYMBOLS] = build_fixed_lit_bits();

/// Code lengths of the BTYPE=01 distance alphabet: five bits for every symbol.
pub global FIXED_DIST_BITS: [u32; DIST_SYMBOLS] = [5; DIST_SYMBOLS];

fn build_pow2() -> [Field; 57] {
    let mut out: [Field; 57] = [0; 57];
    out[0] = 1;
    for i in 1..57 {
        out[i] = out[i - 1] * 2;
    }
    out
}

fn build_shift_byte() -> [Field; 2048] {
    let mut out: [Field; 2048] = [0; 2048];
    for byte in 0..256 {
        for offset in 0..8 {
            out[byte * 8 + offset] = ((byte as u32) >> (offset as u32)) as Field;
        }
    }
    out
}

fn build_rev8() -> [Field; 256] {
    let mut out: [Field; 256] = [0; 256];
    for value in 0..256 {
        let mut flipped: u32 = 0;
        for bit in 0..8 {
            flipped += (((value as u32) >> (bit as u32)) & 1) * ((1 as u32) << ((7 - bit) as u32));
        }
        out[value] = flipped as Field;
    }
    out
}

fn build_rev7() -> [Field; 128] {
    let mut out: [Field; 128] = [0; 128];
    for value in 0..128 {
        let mut flipped: u32 = 0;
        for bit in 0..7 {
            flipped += (((value as u32) >> (bit as u32)) & 1) * ((1 as u32) << ((6 - bit) as u32));
        }
        out[value] = flipped as Field;
    }
    out
}

global LENGTH_BASE: [u32; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];

global LENGTH_EXTRA: [u32; 29] =
    [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];

fn build_run_base() -> [Field; LIT_SYMBOLS] {
    let mut out: [Field; LIT_SYMBOLS] = [0; LIT_SYMBOLS];
    for symbol in 0..256 {
        out[symbol] = 1;
    }
    for i in 0..29 {
        out[257 + i] = LENGTH_BASE[i] as Field;
    }
    out
}

fn build_len_extra_bits() -> [u32; LIT_SYMBOLS] {
    let mut out: [u32; LIT_SYMBOLS] = [0; LIT_SYMBOLS];
    for i in 0..29 {
        out[257 + i] = LENGTH_EXTRA[i];
    }
    out
}

fn build_is_match() -> [Field; LIT_SYMBOLS] {
    let mut out: [Field; LIT_SYMBOLS] = [0; LIT_SYMBOLS];
    for i in 0..29 {
        out[257 + i] = 1;
    }
    out
}

fn build_dist_base() -> [u32; DIST_SYMBOLS] {
    let bases: [u32; 30] = [
        1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
        2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
    ];
    let mut out: [u32; DIST_SYMBOLS] = [0; DIST_SYMBOLS];
    for i in 0..30 {
        out[i] = bases[i];
    }
    out
}

fn build_dist_extra_bits() -> [u32; DIST_SYMBOLS] {
    let widths: [u32; 30] = [
        0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12,
        13, 13,
    ];
    let mut out: [u32; DIST_SYMBOLS] = [0; DIST_SYMBOLS];
    for i in 0..30 {
        out[i] = widths[i];
    }
    out
}

fn build_fixed_lit_bits() -> [u32; LIT_SYMBOLS] {
    let mut out: [u32; LIT_SYMBOLS] = [0; LIT_SYMBOLS];
    for symbol in 0..LIT_SYMBOLS {
        out[symbol] = if symbol < 144 {
            8
        } else if symbol < 256 {
            9
        } else if symbol < 280 {
            7
        } else {
            8
        };
    }
    out
}
