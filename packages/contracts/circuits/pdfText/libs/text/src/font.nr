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
//! the table projects a CMap's UTF-16 destination into that encoding, and `default_decode` below is
//! the same projection applied to the codes no table covers.

use poseidon::poseidon2::Poseidon2;

/// Fonts one page's `/Resources` may name. The Xero invoice in the corpus names 13 on one page.
pub global MAX_FONTS: u32 = 24;

/// Resolved glyph rows one page may carry, over all its fonts.
pub global MAX_GLYPH_ROWS: u32 = 256;

/// Bytes one glyph may decode to. Two covers the ligature destinations a CMap writes ("fi"); a
/// longer destination has no row rather than a truncated one.
pub global GLYPH_OUT_MAX: u32 = 2;

/// Bytes of a resource name that fix a font's identity, packed big-endian. Real names are `/F4`,
/// `/TT2`, `/G3`. Seven so a packed name and the overlong marker both stay inside `u64`, which is
/// what keeps the sorted lookup off `Field` comparisons.
pub global NAME_MAX_LEN: u32 = 7;

/// Name a longer resource name packs to. Above any `NAME_MAX_LEN`-byte packing, so an overlong
/// name matches no font rather than colliding with one.
pub global NAME_OVERLONG: u64 = 0x100000000000000;

/// What a glyph advances when the font declines to say, in thousandths of an em.
pub global DEFAULT_ADV: u32 = 500;

/// Ceiling on a row's advance, in thousandths of an em. Bounds the pen arithmetic.
pub global ADV_MAX: u32 = 10_000;

/// Sort key past every real glyph row, so the last row's `next_key` has something to be.
pub global KEY_END: u64 = 0x100000000;

/// A font named in one page's `/Resources`.
pub struct FontDef {
    /// Resource name packed big-endian, `NAME_OVERLONG + len` past `NAME_MAX_LEN` bytes.
    pub name: u64,
    /// Bytes per glyph code. A composite font addresses a two-byte CID, and reading it one byte at
    /// a time looks up a code the CMap has never heard of for every glyph on the page.
    pub width: u32,
    /// `fonts[i + 1].name`, so a miss needs one slot read rather than two. `assert_sorted` pins it.
    pub next_name: u64,
}

/// One code's resolved meaning under one font.
pub struct GlyphRow {
    /// Slot in `FontTable::fonts`.
    pub font: u32,
    pub code: u32,
    /// Windows-1252 bytes, zero-padded.
    pub out: [u8; GLYPH_OUT_MAX],
    pub out_len: u32,
    /// Advance in thousandths of an em.
    pub adv: u32,
    /// The row supplies `out`. False for a row carrying only a `/Widths` entry, whose code still
    /// decodes through WinAnsi.
    pub has_out: bool,
    /// Sort key of the following row. `assert_sorted` pins it.
    pub next_key: u64,
}

/// The page's decoders, as one sorted table.
pub struct FontTable {
    /// Sorted strictly ascending by `name`. Slots past `font_count` are ignored.
    pub fonts: [FontDef; MAX_FONTS],
    pub font_count: u32,
    /// Sorted strictly ascending by `(font, code)`. Rows past `row_count` are ignored.
    pub rows: [GlyphRow; MAX_GLYPH_ROWS],
    pub row_count: u32,
}

/// Slot value meaning "below every row in the table", which is the one neighbourhood no row can
/// witness from the left.
pub global SLOT_NONE: u32 = 0xffffffff;

/// A witnessed slot and whether it holds what was asked for.
pub struct Hit {
    pub found: bool,
    pub slot: u32,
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
/// whose key is below the target and whose successor's key is above it, and no other row can sit
/// between them. Without it a prover would answer every lookup with "not in the table" and read a
/// Type 3 subset font as WinAnsi, which turns its digits into punctuation.
pub fn assert_sorted(t: FontTable) {
    assert(t.font_count <= MAX_FONTS, "more fonts than the page table holds");
    assert(t.row_count <= MAX_GLYPH_ROWS, "more glyph rows than the page table holds");

    for i in 0..MAX_FONTS {
        let f = t.fonts[i];
        if i < t.font_count {
            assert(f.name != 0, "a named font slot carries no name");
            assert((f.width == 1) | (f.width == 2), "a glyph code is one or two bytes");
            let next = if i + 1 < t.font_count {
                t.fonts[i + 1].name
            } else {
                NAME_OVERLONG * 2
            };
            assert(f.next_name == next, "font slot does not name its successor");
            // Strict, so a name cannot appear twice and be read two ways.
            assert(f.name < next, "fonts are not sorted by name");
        }
    }

    for i in 0..MAX_GLYPH_ROWS {
        let r = t.rows[i];
        if i < t.row_count {
            assert(r.font < t.font_count, "glyph row names no font");
            assert(r.code < 65536, "glyph code is wider than two bytes");
            assert(r.out_len <= GLYPH_OUT_MAX, "glyph row decodes to more bytes than it holds");
            assert(r.adv <= ADV_MAX, "glyph advance is outside the pen's range");
            let next = if i + 1 < t.row_count {
                row_key(t.rows[i + 1].font, t.rows[i + 1].code)
            } else {
                KEY_END
            };
            assert(r.next_key == next, "glyph row does not name its successor");
            assert(row_key(r.font, r.code) < next, "glyph rows are not sorted by (font, code)");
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
        packed[3 + i] = t.fonts[i].name as Field * 4 + t.fonts[i].width as Field;
    }
    for i in 0..MAX_GLYPH_ROWS {
        let r = t.rows[i];
        let out = r.out[0] as Field * 256 + r.out[1] as Field;
        let head = (r.font as Field * 65536 + r.code as Field) * 65536 + out;
        packed[3 + MAX_FONTS + i] =
            ((head * 4 + r.out_len as Field) * 16384 + r.adv as Field) * 2 + r.has_out as Field;
    }
    Poseidon2::hash(packed, MAX_FONTS + MAX_GLYPH_ROWS + 3)
}

global TABLE_TAG: Field = 0x666f6e7473; // "fonts"

/// The font slot a resource name selects, against a witnessed slot.
///
/// `slot` is a hint and nothing trusts it: a hit is checked by equality and a miss by the sorted
/// neighbourhood, so a wrong hint makes the page unprovable rather than misread.
pub fn find_font(t: FontTable, name: u64, slot: u32) -> Hit {
    let none = slot >= MAX_FONTS;
    let i = if none { 0 } else { slot };
    let f = t.fonts[i];
    let live = !none & (slot < t.font_count);
    let found = live & (f.name == name);
    let below = live & (name < f.next_name) & (f.name < name);
    // A name below every font's has no slot to sit above, so it witnesses the first one instead.
    let ahead = (t.font_count == 0) | (none & (name < f.name));
    assert(found | below | ahead, "font slot does not witness the name it was asked for");
    Hit { found, slot: i }
}

/// The same for a glyph code, with the WinAnsi fallback applied where the table has no row.
pub fn decode(t: FontTable, font: u32, code: u32, slot: u32) -> Glyph {
    let none = slot >= MAX_GLYPH_ROWS;
    let i = if none { 0 } else { slot };
    let r = t.rows[i];
    let live = !none & (slot < t.row_count);
    let key = row_key(font, code);
    let here = row_key(r.font, r.code);
    let found = live & (here == key);
    let below = live & (key < r.next_key) & (here < key);
    let ahead = (t.row_count == 0) | (none & (key < here));
    assert(found | below | ahead, "glyph row does not witness the code it was asked for");

    let (fb, fb_len) = default_decode(code);
    let take_out = found & r.has_out;
    Glyph {
        out: if take_out { r.out } else { [fb, 0] },
        out_len: if take_out { r.out_len } else { fb_len },
        adv: if found { r.adv } else { DEFAULT_ADV },
    }
}

/// WinAnsi, as far as the reference reads it, projected back into its own eight-bit encoding.
///
/// Printable ASCII is itself. The four Windows-1252 codes the reference names are the ones that
/// carry money: the euro sign, the typographic apostrophe and the two dashes it flattens to a
/// hyphen. Tab and the two line breaks are structure a producer wrote into the string, and
/// dropping them runs two labelled lines together. 0xa0 to 0xff is Latin-1 and is itself. A code
/// above a byte has no eight-bit form and decodes to nothing, which is a composite font whose
/// `/ToUnicode` the table did not carry.
pub fn default_decode(code: u32) -> (u8, u32) {
    let printable = (code >= 0x20) & (code < 0x7f);
    let latin = (code >= 0xa0) & (code < 0x100);
    let ws = (code == 0x09) | (code == 0x0a) | (code == 0x0d);
    let dash = (code == 0x96) | (code == 0x97);
    let named = (code == 0x80) | (code == 0x92);
    let itself = printable | latin | ws | named;

    let out = if itself {
        code as u8
    } else if dash {
        0x2d
    } else {
        0
    };
    (out, (itself | dash) as u32)
}
