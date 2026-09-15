//! The glyph table IS the file's own: every row of a font comes from its `/ToUnicode` or its
//! `/Differences`, and every code either of those maps is drawn as they say.
//!
//! `pdf_text::font::assert_sorted` makes the table honest to read; this makes it honest to hold.
//! The rule is the reference's: a code the CMap maps takes the CMap's destination, a code only
//! `/Differences` names takes its glyph name's code point, both projected into Windows-1252, and a
//! name outside the glyph list draws nothing rather than falling to WinAnsi. Every other code has
//! no row and falls to WinAnsi in `pdf_text::font::decode`.
//!
//! # The layout `font.nr` reads, and the argument
//!
//! A row covers `key ..= key + span` and a code whose destination is its own WinAnsi projection
//! needs no row, since the fallback draws the same bytes. So the codes a font's rows cover are
//! exactly its mapped codes that draw something other than WinAnsi would. Three counts close it:
//! the CMap's rows are enumerated by a hint in ascending code and number the sum of the ranges'
//! sizes, so the ranges are exhausted and no code is cited twice (overlapping ranges cannot be
//! exhausted by distinct codes and have no proof); every `/Differences` entry is either shown at
//! a CMap row or shown between two, so coverage is the bytes' decision; and the codes needing a
//! row each cite the table row holding them, with the rows' sizes summing to their number, so
//! with distinct codes the citation is a bijection onto the rows' code sets.
//!
//! `derive_rows` writes the layout canonically - identity codes dropped, consecutive codes with
//! consecutive single bytes or with nothing merged into one range - and the page lane's table
//! builder has to write the same for the two commitments to agree. `justify` asks only that the
//! table is faithful; a table both lanes hold and both prove is one statement either way.

use crate::cmap::{CMap, RANGES_MAX};
use crate::dict::{DIFF_MAX, Dict};
use crate::names::{glyph_name, glyph_slot, name_bytes, NAME_BYTES, project, project_units};
use pdf_text::font::{
    DEFAULT_ADV, default_decode, FontTable, GLYPH_OUT_MAX, GlyphRow, KEY_END, MAX_GLYPH_ROWS, row_key,
};

/// Rows one font's CMap may expand to, and rows one font may hold in the table.
pub global ROWS_PER_FONT_MAX: u32 = 128;

/// Below every CMap row, for a `/Differences` code under the first.
pub global BELOW_FIRST: u32 = 0xffffffff;

/// Where each of a font's codes comes from and sits. A hint, checked by `justify`.
pub struct FontRows {
    /// CMap rows in ascending code: the range each cites and the offset into it.
    pub cmap_r: [u32; ROWS_PER_FONT_MAX],
    pub cmap_k: [u32; ROWS_PER_FONT_MAX],
    pub n_cmap: u32,
    /// Per CMap row, the table row holding its code, when it needs one.
    pub cmap_at: [u32; ROWS_PER_FONT_MAX],
    /// Per `/Differences` entry: whether the CMap covers its code, the CMap row it sits at or the
    /// one it sits after, its glyph-list slot and bytes, and the table row holding its code.
    pub diff_covered: [bool; DIFF_MAX],
    pub diff_cmap: [u32; DIFF_MAX],
    pub diff_slot: [u32; DIFF_MAX],
    pub diff_bytes: [[u8; NAME_BYTES]; DIFF_MAX],
    pub diff_at: [u32; DIFF_MAX],
    pub row_start: u32,
    pub row_end: u32,
}

pub fn no_rows() -> FontRows {
    FontRows {
        cmap_r: [0; ROWS_PER_FONT_MAX],
        cmap_k: [0; ROWS_PER_FONT_MAX],
        n_cmap: 0,
        cmap_at: [0; ROWS_PER_FONT_MAX],
        diff_covered: [false; DIFF_MAX],
        diff_cmap: [BELOW_FIRST; DIFF_MAX],
        diff_slot: [0xffffffff; DIFF_MAX],
        diff_bytes: [[0; NAME_BYTES]; DIFF_MAX],
        diff_at: [0; DIFF_MAX],
        row_start: 0,
        row_end: 0,
    }
}

/// Whether the fallback already draws what the code maps to, so the code needs no row.
fn is_identity(code: u32, out: [u8; GLYPH_OUT_MAX], len: u32) -> bool {
    let (fb, fb_len) = default_decode(code);
    (len == fb_len) & ((len == 0) | (out[0] == fb))
}

/// Check one code against the table row said to hold it. Returns whether it did.
fn cites(t: FontTable, f: u32, h: FontRows, code: u32, out: [u8; GLYPH_OUT_MAX], len: u32, at: u32) -> bool {
    let ri = if at < MAX_GLYPH_ROWS { at } else { 0 };
    let row = t.rows[ri];
    let key = row_key(f, code);
    let in_range = (at >= h.row_start) & (at < h.row_end) & (at < MAX_GLYPH_ROWS);
    let at_or_above = row.key <= key;
    let delta = if at_or_above { key - row.key } else { 0 };
    let inside = at_or_above & (delta <= row.span as u64);
    let first = (row.out[0] as u32 + delta as u32) as u8;
    let drawn = if row.out_len == 1 {
        (len == 1) & (out[0] == first)
    } else if row.out_len == 0 {
        len == 0
    } else {
        (len == row.out_len) & (out == row.out)
    };
    in_range & inside & row.has_out & (row.adv == DEFAULT_ADV) & drawn & (code < 65536)
}

/// Assert the table's rows `[h.row_start, h.row_end)` are exactly font `f`'s, by the rule above.
pub fn justify(t: FontTable, f: u32, m: CMap, d: Dict, h: FontRows, live: bool) {
    let mut ok = true;
    let mut needing: u32 = 0;

    // ------------------------------------------------------------------ CMap rows
    let mut cmap_code: [u32; ROWS_PER_FONT_MAX] = [0; ROWS_PER_FONT_MAX];
    let mut prev: u32 = 0;
    ok = ok & (h.n_cmap <= ROWS_PER_FONT_MAX);
    for j in 0..ROWS_PER_FONT_MAX {
        let on = j < h.n_cmap;
        let r = if h.cmap_r[j] < RANGES_MAX { h.cmap_r[j] } else { 0 };
        ok = ok & (!on | (h.cmap_r[j] < m.count));
        let k = h.cmap_k[j];
        let code = m.lo[r] + k;
        ok = ok & (!on | (code <= m.hi[r]));
        ok = ok & (!on | (j == 0) | (code > prev));
        let (out, len) = project_units(m.dst[r] + k as u64, m.units[r]);
        cmap_code[j] = code;
        prev = code;
        let needs = on & !is_identity(code, out, len);
        ok = ok & (!needs | cites(t, f, h, code, out, len, h.cmap_at[j]));
        needing += needs as u32;
    }
    let mut span: u32 = 0;
    for r in 0..RANGES_MAX {
        span += if r < m.count { m.hi[r] - m.lo[r] + 1 } else { 0 };
    }
    ok = ok & (span == h.n_cmap);

    // ------------------------------------------------------------------ /Differences
    let last_cmap = if h.n_cmap > 0 { h.n_cmap - 1 } else { 0 };
    for e in 0..DIFF_MAX {
        let on = e < d.diff_count;
        let code = d.diff_code[e];
        let (cp, mapped) = glyph_name(d.diff_name[e], d.diff_len[e], h.diff_bytes[e], h.diff_slot[e], live & on);
        let b = if mapped { project(cp) } else { 0 };
        let out: [u8; GLYPH_OUT_MAX] = [b, 0, 0];
        let len = (b != 0) as u32;
        let at = h.diff_cmap[e];
        let covered = h.diff_covered[e];
        let ai = if at < ROWS_PER_FONT_MAX { at } else { 0 };
        let at_code = cmap_code[ai];
        let next_code = cmap_code[if ai + 1 < ROWS_PER_FONT_MAX { ai + 1 } else { 0 }];
        let hit = (at < h.n_cmap) & (at_code == code);
        let below = (at == BELOW_FIRST) & ((h.n_cmap == 0) | (code < cmap_code[0]));
        let between = (at < h.n_cmap) & (at_code < code) & ((at == last_cmap) | (code < next_code));
        ok = ok & (!on | (if covered { hit } else { below | between }));
        let needs = on & !covered & !is_identity(code, out, len);
        ok = ok & (!needs | cites(t, f, h, code, out, len, h.diff_at[e]));
        needing += needs as u32;
    }

    // ------------------------------------------------------------------ the rows' sizes
    ok = ok & (h.row_start <= h.row_end) & (h.row_end <= t.row_count);
    let n_rows = h.row_end - h.row_start;
    ok = ok & (n_rows <= ROWS_PER_FONT_MAX);
    let mut covered: u32 = 0;
    for i in 0..ROWS_PER_FONT_MAX {
        let on = i < n_rows;
        let idx = h.row_start + i;
        let ri = if idx < MAX_GLYPH_ROWS { idx } else { 0 };
        covered += if on { t.rows[ri].span + 1 } else { 0 };
    }
    ok = ok & (covered == needing);
    assert(!live | ok, "glyph table rows are not the font's own");
}

// ------------------------------------------------------------------------ hints

/// Whether the code before `j` sorts after `c`. `&` does not short-circuit, so `j == 0` is settled
/// before `codes[j - 1]` is read.
unconstrained fn shifts(codes: [u32; ROWS_PER_FONT_MAX], j: u32, c: u32) -> bool {
    if j == 0 { false } else { codes[j - 1] > c }
}

/// One font's mapped codes in ascending order, with what each draws. A hint.
unconstrained fn font_codes(
    m: CMap,
    d: Dict,
) -> ([u32; ROWS_PER_FONT_MAX], [[u8; GLYPH_OUT_MAX]; ROWS_PER_FONT_MAX], [u32; ROWS_PER_FONT_MAX], u32) {
    let mut codes: [u32; ROWS_PER_FONT_MAX] = [0; ROWS_PER_FONT_MAX];
    let mut outs: [[u8; GLYPH_OUT_MAX]; ROWS_PER_FONT_MAX] = [[0; GLYPH_OUT_MAX]; ROWS_PER_FONT_MAX];
    let mut lens: [u32; ROWS_PER_FONT_MAX] = [0; ROWS_PER_FONT_MAX];
    let mut n: u32 = 0;
    for r in 0..m.count {
        let mut c = m.lo[r];
        while (c <= m.hi[r]) & (n < ROWS_PER_FONT_MAX) {
            let (out, len) = project_units(m.dst[r] + (c - m.lo[r]) as u64, m.units[r]);
            codes[n] = c;
            outs[n] = out;
            lens[n] = len;
            n += 1;
            c += 1;
        }
    }
    let cmap_n = n;
    for e in 0..d.diff_count {
        let code = d.diff_code[e];
        let mut covered = false;
        for j in 0..cmap_n {
            covered = covered | (codes[j] == code);
        }
        if !covered & (n < ROWS_PER_FONT_MAX) {
            let bytes = name_bytes(d.diff_name[e], d.diff_len[e]);
            let (cp, mapped) = glyph_name(d.diff_name[e], d.diff_len[e], bytes, glyph_slot(bytes), true);
            let b = if mapped { project(cp) } else { 0 };
            codes[n] = code;
            outs[n] = [b, 0, 0];
            lens[n] = (b != 0) as u32;
            n += 1;
        }
    }
    // Insertion sort by code.
    for i in 1..ROWS_PER_FONT_MAX {
        if i < n {
            let c = codes[i];
            let o = outs[i];
            let l = lens[i];
            let mut j = i;
            while shifts(codes, j, c) {
                codes[j] = codes[j - 1];
                outs[j] = outs[j - 1];
                lens[j] = lens[j - 1];
                j -= 1;
            }
            codes[j] = c;
            outs[j] = o;
            lens[j] = l;
        }
    }
    (codes, outs, lens, n)
}

/// Fill the table's rows for fonts `0..font_count` from their CMaps and `/Differences`, in the
/// canonical layout. A hint.
pub unconstrained fn derive_rows<let F: u32>(
    mut t: FontTable,
    font_count: u32,
    maps: [CMap; F],
    dicts: [Dict; F],
) -> FontTable {
    let mut n: u32 = 0;
    for f in 0..F {
        if f < font_count {
            let (codes, outs, lens, count) = font_codes(maps[f], dicts[f]);
            let mut i: u32 = 0;
            while i < count {
                if is_identity(codes[i], outs[i], lens[i]) {
                    i += 1;
                } else {
                    // Extend a range while the next code follows and draws one byte further, or
                    // nothing again.
                    let mut span: u32 = 0;
                    let mut more = lens[i] <= 1;
                    while more & (i + span + 1 < count) {
                        let j = i + span + 1;
                        let next = codes[j] == codes[i] + span + 1;
                        let same_kind = lens[j] == lens[i];
                        let follows = (lens[i] == 0)
                            | ((outs[j][0] as u32 == outs[i][0] as u32 + span + 1) & (outs[i][0] as u32 + span + 1 < 256));
                        more = next & same_kind & follows & !is_identity(codes[j], outs[j], lens[j]);
                        if more {
                            span += 1;
                        }
                    }
                    if n < MAX_GLYPH_ROWS {
                        t.rows[n] = GlyphRow {
                            key: row_key(f, codes[i]),
                            span,
                            out: outs[i],
                            out_len: lens[i],
                            adv: DEFAULT_ADV,
                            has_out: true,
                            next_key: KEY_END,
                        };
                        n += 1;
                    }
                    i += span + 1;
                }
            }
        }
    }
    t.row_count = n;
    for i in 0..MAX_GLYPH_ROWS {
        t.rows[i].next_key = if i + 1 < n { t.rows[i + 1].key } else { KEY_END };
    }
    t
}

/// The row of `t` whose range holds `key`, or `MAX_GLYPH_ROWS`.
unconstrained fn row_holding(t: FontTable, key: u64) -> u32 {
    let mut at = MAX_GLYPH_ROWS;
    for i in 0..t.row_count {
        let r = t.rows[i];
        if (r.key <= key) & (key <= r.key + r.span as u64) {
            at = i;
        }
    }
    at
}

/// The citations `justify` checks for font `f`. A hint.
pub unconstrained fn hints(t: FontTable, f: u32, m: CMap, d: Dict) -> FontRows {
    let mut h = no_rows();
    // CMap rows: expand, then sort by code, keeping the range and offset each came from.
    let mut codes: [u32; ROWS_PER_FONT_MAX] = [0; ROWS_PER_FONT_MAX];
    let mut n: u32 = 0;
    for r in 0..m.count {
        let mut k: u32 = 0;
        while (m.lo[r] + k <= m.hi[r]) & (n < ROWS_PER_FONT_MAX) {
            codes[n] = m.lo[r] + k;
            h.cmap_r[n] = r;
            h.cmap_k[n] = k;
            n += 1;
            k += 1;
        }
    }
    for i in 1..ROWS_PER_FONT_MAX {
        if i < n {
            let c = codes[i];
            let r = h.cmap_r[i];
            let k = h.cmap_k[i];
            let mut j = i;
            while shifts(codes, j, c) {
                codes[j] = codes[j - 1];
                h.cmap_r[j] = h.cmap_r[j - 1];
                h.cmap_k[j] = h.cmap_k[j - 1];
                j -= 1;
            }
            codes[j] = c;
            h.cmap_r[j] = r;
            h.cmap_k[j] = k;
        }
    }
    h.n_cmap = n;
    for j in 0..n {
        h.cmap_at[j] = row_holding(t, row_key(f, codes[j]));
    }

    for e in 0..d.diff_count {
        let code = d.diff_code[e];
        let bytes = name_bytes(d.diff_name[e], d.diff_len[e]);
        h.diff_bytes[e] = bytes;
        h.diff_slot[e] = glyph_slot(bytes);
        let mut at = BELOW_FIRST;
        let mut covered = false;
        for j in 0..n {
            if codes[j] == code {
                covered = true;
                at = j;
            } else if (codes[j] < code) & !covered {
                at = j;
            }
        }
        h.diff_covered[e] = covered;
        h.diff_cmap[e] = at;
        h.diff_at[e] = row_holding(t, row_key(f, code));
    }

    // The font's rows are the contiguous run of keys in its range.
    let lo_key = row_key(f, 0);
    let hi_key = row_key(f + 1, 0);
    let mut start = 0;
    let mut end = 0;
    let mut seen = false;
    for i in 0..t.row_count {
        let k = t.rows[i].key;
        if (k >= lo_key) & (k < hi_key) {
            if !seen {
                start = i;
                seen = true;
            }
            end = i + 1;
        }
    }
    if !seen {
        // Empty: place it where the previous font's rows ended.
        for i in 0..t.row_count {
            if t.rows[i].key < lo_key {
                start = i + 1;
                end = i + 1;
            }
        }
    }
    h.row_start = start;
    h.row_end = end;
    h
}
