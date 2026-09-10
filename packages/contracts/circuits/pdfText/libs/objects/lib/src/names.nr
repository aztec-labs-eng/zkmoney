//! What a glyph name or a CMap destination draws, in the eight-bit encoding the classifier reads.
//!
//! `pdf_text::font::WINANSI` is this projection applied to the codes no table covers. Applied
//! here to a code point, it is the same function, so a page reaches one text whether a byte came
//! through `/ToUnicode`, `/Differences` or the fallback.

use crate::bytes::{HEX_OK, HEX_VAL};
use crate::glyphlist::{GLYPH_COUNT, GLYPHS};
use pdf_text::font::GLYPH_OUT_MAX;

/// The Windows-1252 byte a code point draws, or zero for none. Zero is never drawn.
pub fn project(cp: u32) -> u8 {
    let control = (cp == 9) | (cp == 10) | (cp == 13);
    let ascii = (cp >= 0x20) & (cp < 0x7f);
    let latin1 = (cp >= 0xa0) & (cp <= 0xff);
    if control | ascii | latin1 {
        cp as u8
    } else if cp == 0x20ac {
        0x80
    } else if cp == 0x2019 {
        0x92
    } else if (cp == 0x2013) | (cp == 0x2014) {
        0x2d
    } else {
        0
    }
}

/// What a CMap destination of `units` UTF-16 code units draws: up to `GLYPH_OUT_MAX` bytes, or
/// nothing.
///
/// A surrogate pair, a destination longer than the row holds, or a unit with no eight-bit form
/// draws nothing at all rather than part of itself.
pub fn project_units(dst: u64, units: u32) -> ([u8; GLYPH_OUT_MAX], u32) {
    let u = [((dst / 4294967296) % 65536) as u32, ((dst / 65536) % 65536) as u32, (dst % 65536) as u32];
    let surrogate = |x: u32| (x >= 0xd800) & (x < 0xe000);
    let mut out: [u8; GLYPH_OUT_MAX] = [0; GLYPH_OUT_MAX];
    let mut ok = (units >= 1) & (units <= GLYPH_OUT_MAX);
    for i in 0..GLYPH_OUT_MAX {
        // The units sit at the low end of `dst`: unit `i` of `units` is `u[3 - units + i]`.
        let at = if i < units { 3 - units + i } else { 0 };
        let b = project(u[at]);
        if i < units {
            ok = ok & (b != 0) & !surrogate(u[at]);
            out[i] = b;
        }
    }
    if ok { (out, units) } else { ([0; GLYPH_OUT_MAX], 0) }
}

/// Bytes of a name the glyph list packs: eight in the first half, seven in the second.
pub global NAME_BYTES: u32 = 16;

global POW256: [Field; 16] = [
    1, 256, 65536, 16777216, 4294967296, 1099511627776, 281474976710656, 72057594037927936,
    18446744073709551616, 4722366482869645213696, 1208925819614629174706176,
    309485009821345068724781056, 79228162514264337593543950336, 20282409603651670423947251286016,
    5192296858534827628530496329220096, 1329227995784915872903807060280344576,
];

/// The code point a `/Differences` name draws, or none.
///
/// `bytes` restate the name the dictionary scan packed; the recomposition pins them. A `uniXXXX`
/// name is read from its digits. Any other name is looked up in the sorted glyph list against
/// `slot`, a hint: a hit is an equality and a miss is the sorted neighbourhood, so a name outside
/// the list is provably outside it rather than declared so.
pub fn glyph_name(packed: Field, len: u32, bytes: [u8; NAME_BYTES], slot: u32, live: bool) -> (u32, bool) {
    let short = len <= 15;
    let mut padded: Field = 0;
    for i in 0..15 {
        padded = padded * 256 + bytes[i] as Field;
    }
    let shift = if short { 15 - len } else { 0 };
    assert(!live | !short | (packed * POW256[shift] == padded), "glyph name bytes are not the name");
    assert(!live | (bytes[15] == 0), "glyph name bytes run past the name");

    let mut hi: u64 = 0;
    for i in 0..8 {
        hi = hi * 256 + bytes[i] as u64;
    }
    let mut lo: u64 = 0;
    for i in 8..15 {
        lo = lo * 256 + bytes[i] as u64;
    }

    let uni = short
        & (len == 7)
        & (bytes[0] == 117)
        & (bytes[1] == 110)
        & (bytes[2] == 105)
        & HEX_OK[bytes[3] as u32]
        & HEX_OK[bytes[4] as u32]
        & HEX_OK[bytes[5] as u32]
        & HEX_OK[bytes[6] as u32];
    let uni_cp = ((HEX_VAL[bytes[3] as u32] as u32) * 4096)
        + ((HEX_VAL[bytes[4] as u32] as u32) * 256)
        + ((HEX_VAL[bytes[5] as u32] as u32) * 16)
        + (HEX_VAL[bytes[6] as u32] as u32);

    let live = slot < GLYPH_COUNT;
    let i = if live { slot } else { 0 };
    let (g_hi, g_lo, g_cp) = GLYPHS[i];
    let last = i + 1 == GLYPH_COUNT;
    let (n_hi, n_lo, _) = if last { (0xffffffffffffffff, 0xffffffffffffffff, 0) } else { GLYPHS[i + 1] };
    let at_or_above = (g_hi < hi) | ((g_hi == hi) & (g_lo <= lo));
    let below_next = (hi < n_hi) | ((hi == n_hi) & (lo < n_lo));
    let inside = live & at_or_above & below_next;
    let ahead = !live & !at_or_above;
    assert(!live | !short | uni | inside | ahead, "glyph slot does not witness the name");
    let hit = inside & (g_hi == hi) & (g_lo == lo);

    if uni {
        (uni_cp, true)
    } else if short & hit {
        (g_cp, true)
    } else {
        (0, false)
    }
}

/// The slot a name sits at, or the slot it would sit after. A hint for `glyph_name`.
pub unconstrained fn glyph_slot(bytes: [u8; NAME_BYTES]) -> u32 {
    let mut hi: u64 = 0;
    for i in 0..8 {
        hi = hi * 256 + bytes[i] as u64;
    }
    let mut lo: u64 = 0;
    for i in 8..15 {
        lo = lo * 256 + bytes[i] as u64;
    }
    let mut slot: u32 = 0xffffffff;
    for i in 0..GLYPH_COUNT {
        let (g_hi, g_lo, _) = GLYPHS[i];
        if (g_hi < hi) | ((g_hi == hi) & (g_lo <= lo)) {
            slot = i;
        }
    }
    slot
}

/// The bytes of a packed name, for `glyph_name`. A hint.
pub unconstrained fn name_bytes(packed: Field, len: u32) -> [u8; NAME_BYTES] {
    let mut out: [u8; NAME_BYTES] = [0; NAME_BYTES];
    if len <= 15 {
        let mut v = packed;
        for i in 0..len {
            let b = v.to_le_bytes::<32>()[0];
            out[len - 1 - i] = b;
            v = (v - b as Field) / 256;
        }
    }
    out
}
