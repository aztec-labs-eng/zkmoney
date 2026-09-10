//! What a glyph code means, and how far it moves the pen.
//!
//! The order is `/ToUnicode`, then `/Differences`, then WinAnsi. Only the last of those is decided
//! here. The first two are per-font tables the producer wrote into the file, and reaching them
//! means inflating a `/ToUnicode` stream and walking a `/Differences` array, so they arrive as a
//! committed table of resolved rows and `assert_sorted` is what makes reading it honest. A code
//! with no row falls to WinAnsi, which is why absence has to be proven rather than assumed.
//!
//! Rows carry bytes in the eight-bit encoding the classifier reads, not code points: `zkEmail`'s
//! `classify.nr` matches '£' as 0xa3 and '€' as 0x80, which is Windows-1252. The lane that builds
//! the table projects a CMap's UTF-16 destination into that encoding, and `WINANSI` below is the
//! same projection applied to the codes no table covers.
//!
//! # The row layout, for the lane that builds the table
//!
//! A row covers the codes `key ..= key + span` of one font, and `table_commit` binds every field of
//! every slot, so the builder and this file have to agree on all of this:
//!
//!   - A code whose destination is its own WinAnsi projection needs no row: `decode` reaches the
//!     same bytes through the fallback. An identity `bfrange` over a whole plane is therefore no
//!     rows at all, but for the four Windows-1252 code points above Latin-1 (`€ ’ – —`).
//!   - Consecutive codes whose destinations are consecutive single bytes are one row with a `span`;
//!     so are consecutive codes with no eight-bit form, as one row with `out_len` 0. A range row
//!     draws `out[0] + (code - key)`, so `out[0] + span` must stay a byte.
//!   - A destination longer than `GLYPH_OUT_MAX` gets a row with `has_out` and `out_len` 0, which
//!     the reader counts as unmapped. Without a row the code would fall to WinAnsi and draw a byte
//!     the page never printed.
//!   - A font is found by a hinted slot whose name equals the one asked for, so slots need no
//!     order; a resource name is packed big-endian into one field, up to `NAME_MAX_LEN` bytes. A
//!     `Tf` naming a font the table does not hold refuses the page: a content stream names only
//!     the fonts its `/Resources` holds, and the table is those.
//!   - Rows are sorted strictly by `key` and ranges do not overlap. A range must stay inside its
//!     font's code space; that is the builder's, not checked here.
//!
//! # What a lookup is allowed to cost
//!
//! Every content byte pays for one lookup whether or not it draws, because a circuit takes both
//! sides of every branch. So a row is shaped for reading rather than for building: it carries its
//! sort key whole instead of the font and the code that make it, the neighbourhood is two
//! comparisons rather than four because a slot at or below the code IS the slot the code would sit
//! after, and the fallback is one table read rather than the dozen byte predicates that spell out
//! the same map. A range costs the lookup one subtraction and one comparison more than a single
//! code did, and buys the table a bound of 512 rows over a corpus that needs 262 with ranges and
//! 2,045 without. A font lookup is one slot read and one equality: every content byte pays for it,
//! so a scan of every slot is not affordable there.

use poseidon::poseidon2::Poseidon2;

/// Fonts one page's `/Resources` may name. The Xero invoice in the corpus names 13 on one page.
pub global MAX_FONTS: u32 = 24;

/// Resolved glyph rows one page may carry, over all its fonts. The corpus needs 262 under the
/// layout above; the widest page before ranges needed 2,045.
pub global MAX_GLYPH_ROWS: u32 = 512;

/// Bytes one glyph may decode to. Three covers the ligature destinations a CMap writes ("ffi"); a
/// longer destination has a row that decodes to nothing rather than a truncated one.
pub global GLYPH_OUT_MAX: u32 = 3;

/// Bytes of a resource name that fix a font's identity, packed big-endian into one field. Thirty-one
/// keeps the packing injective under BN254; real names are `/F4`, `/TT2`, `/TimesNewRoman,Bold`.
pub global NAME_MAX_LEN: u32 = 31;

/// Name a longer resource name packs to, plus its length. Above any `NAME_MAX_LEN`-byte packing, so
/// an overlong name matches no font rather than colliding with one. Also what an empty name is.
pub global NAME_OVERLONG: Field = 0x100000000000000000000000000000000000000000000000000000000000000;

/// What a glyph advances when the font declines to say, in thousandths of an em.
pub global DEFAULT_ADV: u32 = 500;

/// Ceiling on a row's advance, in thousandths of an em. Bounds the pen arithmetic.
pub global ADV_MAX: u32 = 10_000;

/// Widest range one row may cover: a font's whole two-byte code space.
pub global SPAN_MAX: u32 = 65535;

/// Sort key past every real glyph row, so the last row's `next_key` has something to be.
pub global KEY_END: u64 = 0x100000000;

/// A font named in one page's `/Resources`.
pub struct FontDef {
    /// Resource name packed big-endian, `NAME_OVERLONG + len` past `NAME_MAX_LEN` bytes. Zero in a
    /// slot past `font_count`, which no name packs to.
    pub name: Field,
    /// Bytes per glyph code. A composite font addresses a two-byte CID, and reading it one byte at
    /// a time looks up a code the CMap has never heard of for every glyph on the page.
    pub width: u32,
}

/// The resolved meaning of the codes `key ..= key + span` under one font.
pub struct GlyphRow {
    /// `row_key` of the font slot and the first code this row resolves. The key rather than its two
    /// halves, so a lookup reads one value and compares it once.
    pub key: u64,
    /// Codes past `key` this row also covers, each drawing `out[0]` one further on.
    pub span: u32,
    /// Windows-1252 bytes, zero-padded.
    pub out: [u8; GLYPH_OUT_MAX],
    pub out_len: u32,
    /// Advance in thousandths of an em.
    pub adv: u32,
    /// The row supplies `out`. False for a row carrying only a `/Widths` entry, whose code still
    /// decodes through WinAnsi.
    pub has_out: bool,
    /// Key of the following row. `assert_sorted` pins it.
    pub next_key: u64,
}

/// The page's decoders, as one sorted table.
pub struct FontTable {
    /// Distinct by `name`. Slots past `font_count` carry name zero.
    pub fonts: [FontDef; MAX_FONTS],
    pub font_count: u32,
    /// Sorted strictly ascending by `key`. Rows past `row_count` are ignored.
    pub rows: [GlyphRow; MAX_GLYPH_ROWS],
    pub row_count: u32,
}

/// Slot value meaning "below every row in the table", which is the one neighbourhood no row can
/// witness from the left. Any slot the count does not reach says the same thing.
pub global SLOT_NONE: u32 = 0xffffffff;

/// A font slot, selected or not.
pub struct Hit {
    pub found: bool,
    pub slot: u32,
    /// `fonts[slot].width`, so selecting a font reads the slot once.
    pub width: u32,
}

/// One glyph's meaning.
pub struct Glyph {
    pub out: [u8; GLYPH_OUT_MAX],
    pub out_len: u32,
    pub adv: u32,
}

/// Row sort key. A code is at most two bytes, so the shift separates the two components.
pub fn row_key(font: u32, code: u32) -> u64 {
    font as u64 * 65536 + code as u64
}

/// Constrain the table to be sorted and self-consistent, once per page.
///
/// Sortedness is what makes an absent code provably absent: a lookup that misses shows one slot
/// whose range ends below the target and whose successor's key is above it, and no other row can
/// sit between them. Without it a prover would answer every lookup with "not in the table" and
/// read a Type 3 subset font as WinAnsi, which turns its digits into punctuation.
pub fn assert_sorted(t: FontTable) {
    assert(t.font_count <= MAX_FONTS, "more fonts than the page table holds");
    assert(t.row_count <= MAX_GLYPH_ROWS, "more glyph rows than the page table holds");

    for i in 0..MAX_FONTS {
        let f = t.fonts[i];
        if i < t.font_count {
            assert(f.name != 0, "a named font slot carries no name");
            assert((f.width == 1) | (f.width == 2), "a glyph code is one or two bytes");
        } else {
            assert(f.name == 0, "a font slot past the count carries a name");
        }
        // Distinct, so a name cannot appear twice and be read two ways.
        for j in (i + 1)..MAX_FONTS {
            assert((j >= t.font_count) | (f.name != t.fonts[j].name), "a font is named twice");
        }
    }

    // One bound covers both halves of a key: under this the high half is a live font slot and the
    // low half is a two-byte code.
    let key_limit = t.font_count as u64 * 65536;
    for i in 0..MAX_GLYPH_ROWS {
        let r = t.rows[i];
        if i < t.row_count {
            assert(r.span <= SPAN_MAX, "glyph row spans more than a font's codes");
            let last = r.key + r.span as u64;
            assert(last < key_limit, "glyph row names no font");
            assert(r.out_len <= GLYPH_OUT_MAX, "glyph row decodes to more bytes than it holds");
            assert((r.span == 0) | (r.out_len <= 1), "a range row draws one byte or none");
            assert(
                (r.out_len != 1) | (r.out[0] as u32 + r.span < 256),
                "a range row runs past the last byte",
            );
            assert(r.adv <= ADV_MAX, "glyph advance is outside the pen's range");
            let next = if i + 1 < t.row_count {
                t.rows[i + 1].key
            } else {
                KEY_END
            };
            assert(r.next_key == next, "glyph row does not name its successor");
            assert(last < next, "glyph rows are not sorted by key");
        }
    }
}

/// Commit to the table a page was read under.
///
/// The lane that resolves `/ToUnicode` and `/Differences` publishes the same value over the table
/// it derived, and the two proofs are one statement only where these agree. Every slot is absorbed
/// whether or not the counts reach it, so a slot cannot be changed between the two proofs.
pub fn table_commit(t: FontTable) -> Field {
    let mut packed: [Field; MAX_FONTS + MAX_GLYPH_ROWS + 3] = [0; MAX_FONTS + MAX_GLYPH_ROWS + 3];
    packed[0] = TABLE_TAG;
    packed[1] = t.font_count as Field;
    packed[2] = t.row_count as Field;
    for i in 0..MAX_FONTS {
        packed[3 + i] = t.fonts[i].name * 4 + t.fonts[i].width as Field;
    }
    for i in 0..MAX_GLYPH_ROWS {
        let r = t.rows[i];
        let out = (r.out[0] as Field * 256 + r.out[1] as Field) * 256 + r.out[2] as Field;
        let head = (r.key as Field * 65536 + r.span as Field) * 16777216 + out;
        packed[3 + MAX_FONTS + i] =
            ((head * 4 + r.out_len as Field) * 16384 + r.adv as Field) * 2 + r.has_out as Field;
    }
    Poseidon2::hash(packed, MAX_FONTS + MAX_GLYPH_ROWS + 3)
}

global TABLE_TAG: Field = 0x666f6e7473; // "fonts"

/// The font slot a resource name selects, against a witnessed slot.
///
/// `slot` is a hint and nothing trusts it: when `select` the slot must be live and carry the name,
/// and `assert_sorted` has made names distinct, so there is no other slot it could have been. A
/// name no slot carries has no witness, which is what refuses a `Tf` outside the page's fonts.
pub fn find_font(t: FontTable, name: Field, slot: u32, select: bool) -> Hit {
    let live = slot < t.font_count;
    let i = if live { slot } else { 0 };
    let f = t.fonts[i];
    assert(!select | (live & (f.name == name)), "Tf names a font the table does not hold");
    Hit { found: select, slot: i, width: f.width }
}

/// The row a glyph code resolves through, against a witnessed slot, with the WinAnsi fallback
/// applied where the table has no row.
///
/// `slot` is a hint and nothing trusts it: a hit is checked by the range and a miss by the sorted
/// neighbourhood, so a wrong hint makes the page unprovable rather than misread.
pub fn decode(t: FontTable, font: u32, code: u32, slot: u32) -> Glyph {
    let live = slot < t.row_count;
    let i = if live { slot } else { 0 };
    let r = t.rows[i];
    let key = row_key(font, code);
    let at_or_above = r.key <= key;
    let inside = live & at_or_above & (key < r.next_key);
    // A code below every row has no slot to sit above, so it witnesses the first one instead.
    let ahead = (t.row_count == 0) | (!live & !at_or_above);
    assert(inside | ahead, "glyph row does not witness the code it was asked for");
    let delta = if at_or_above { key - r.key } else { 0 };
    let found = inside & (delta <= r.span as u64);

    let (fb, fb_len) = default_decode(code);
    let take_out = found & r.has_out;
    // Inside a range the row's first byte is shifted by the code's distance from `key`; every
    // other row has span zero.
    let shift = if found { delta as u32 } else { 0 };
    let first = (r.out[0] as u32 + shift) as u8;
    Glyph {
        out: if take_out { [first, r.out[1], r.out[2]] } else { [fb, 0, 0] },
        out_len: if take_out { r.out_len } else { fb_len },
        adv: if found { r.adv } else { DEFAULT_ADV },
    }
}

/// WinAnsi, as far as the reference reads it, projected back into its own eight-bit encoding.
///
/// A code above a byte has no eight-bit form and draws nothing, which is a composite font whose
/// `/ToUnicode` the table did not carry.
pub fn default_decode(code: u32) -> (u8, u32) {
    let lo = code as u8;
    let out = if code == lo as u32 {
        WINANSI[lo as u32]
    } else {
        0
    };
    // Every code this encoding draws draws a byte of its own, so the table's zero is already the
    // whole of "draws nothing" and no second table has to say it.
    (out, (out != 0) as u32)
}

/// What each of the 256 eight-bit codes draws.
///
/// Printable ASCII is itself, and 0xa0 to 0xff is Latin-1. Tab and the two line breaks are
/// structure a producer wrote into the string, and dropping them runs two labelled lines together.
/// The four Windows-1252 codes the reference names are the ones that carry money: the euro sign,
/// the typographic apostrophe, and the en and em dashes it flattens to a hyphen.
global WINANSI: [u8; 256] = [
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x09, 0x0a, 0x00, 0x00, 0x0d, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f,
    0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f,
    0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f,
    0x50, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f,
    0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x6f,
    0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x7b, 0x7c, 0x7d, 0x7e, 0x00,
    0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x92, 0x00, 0x00, 0x00, 0x2d, 0x2d, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf,
    0xb0, 0xb1, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xbb, 0xbc, 0xbd, 0xbe, 0xbf,
    0xc0, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xcb, 0xcc, 0xcd, 0xce, 0xcf,
    0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xdb, 0xdc, 0xdd, 0xde, 0xdf,
    0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xeb, 0xec, 0xed, 0xee, 0xef,
    0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff,
];
