//! Read a `/ToUnicode` CMap and pin the ranges it declares.
//!
//! The reference reads `bfchar` and `bfrange` sections and nothing else, and so does this. A
//! `bfchar` line is a range of one; a `bfrange` line is a range whose destination counts up, or an
//! array form that is one range per element. Codespace ranges are read past: the reference takes
//! a code's width from the font's subtype, not from here.
//!
//! What comes out is the list of ranges in file order, derived as a hint and pinned token by
//! token. `table.nr` is what turns ranges into rows, because a range of a hundred codes cannot
//! emit a hundred rows on the token that closes it.

use crate::bytes::pack;
use crate::tokens::{T_ACLOSE, T_AOPEN, T_HEX, T_WORD, Tokens, tokenize, verify};

/// Ranges one CMap may declare: every `bfchar` line, `bfrange` line and array element.
pub global RANGES_MAX: u32 = 128;

/// The ranges a CMap declares.
pub struct CMap {
    pub lo: [u32; RANGES_MAX],
    pub hi: [u32; RANGES_MAX],
    /// Destination UTF-16 units packed big-endian, up to four.
    pub dst: [u64; RANGES_MAX],
    pub units: [u32; RANGES_MAX],
    pub count: u32,
}

pub fn empty() -> CMap {
    CMap { lo: [0; RANGES_MAX], hi: [0; RANGES_MAX], dst: [0; RANGES_MAX], units: [0; RANGES_MAX], count: 0 }
}

global S_NONE: u8 = 0;
global S_BFCHAR: u8 = 1;
global S_BFRANGE: u8 = 2;

global KW_BEGIN_BFCHAR: Field = comptime { pack("beginbfchar") };
global KW_END_BFCHAR: Field = comptime { pack("endbfchar") };
global KW_BEGIN_BFRANGE: Field = comptime { pack("beginbfrange") };
global KW_END_BFRANGE: Field = comptime { pack("endbfrange") };

/// Read the CMap in `bytes[0..len)`. `T` bounds its tokens.
pub fn scan<let C: u32, let T: u32>(bytes: [u8; C], len: u32, live: bool) -> CMap {
    assert(!live | (len <= C), "CMap longer than the reader holds");
    let mut cs: [u8; C] = [0; C];
    for i in 0..C {
        cs[i] = if i < len { bytes[i] } else { 0 };
    }
    // Safety: both hints are checked, by `verify` against the bytes and by `walk` against the tokens.
    let toks: Tokens<T> = unsafe { tokenize(cs, len, false) };
    let _ = verify(cs, toks, live);
    let mut m = unsafe { read(toks) };
    walk::<T, 1>(toks, &mut m, live);
    m
}

unconstrained fn read<let T: u32>(toks: Tokens<T>) -> CMap {
    let mut m = empty();
    walk::<T, 0>(toks, &mut m, false);
    m
}

/// The ranges of the CMap in `bytes[0..len)`, unchecked. For planning.
pub unconstrained fn read_at<let C: u32, let T: u32>(bytes: [u8; C], len: u32) -> CMap {
    let mut cs: [u8; C] = [0; C];
    for i in 0..C {
        cs[i] = if i < len { bytes[i] } else { 0 };
    }
    let toks: Tokens<T> = tokenize(cs, len, false);
    read(toks)
}

/// The grammar, over tokens. With `CHECK` set it asserts `m` at every range; otherwise it fills it.
fn walk<let T: u32, let CHECK: u32>(toks: Tokens<T>, m: &mut CMap, live: bool) {
    let mut section = S_NONE;
    let mut item: u32 = 0;
    let mut in_array = false;
    let mut lo: u32 = 0;
    let mut hi: u32 = 0;
    let mut j: u32 = 0;
    let mut r: u32 = 0;
    let mut ok = true;

    for k in 0..T {
        let on = k < toks.count;
        let kind = if on { toks.kind[k] } else { 0 };
        let val = toks.val[k];
        let len = toks.len[k];

        if kind == T_WORD {
            if val == KW_BEGIN_BFCHAR {
                section = S_BFCHAR;
                item = 0;
            } else if val == KW_BEGIN_BFRANGE {
                section = S_BFRANGE;
                item = 0;
            } else if (val == KW_END_BFCHAR) | (val == KW_END_BFRANGE) {
                ok = ok & (item == 0) & !in_array;
                section = S_NONE;
            }
        } else if kind == T_AOPEN {
            let array_form = (section == S_BFRANGE) & (item == 2);
            ok = ok & (array_form | (section == S_NONE));
            in_array = array_form;
            j = 0;
        } else if kind == T_ACLOSE {
            if in_array {
                in_array = false;
                item = 0;
            }
        } else if kind == T_HEX {
            let digits = len - 2;
            ok = ok & (digits % 2 == 0) & (digits <= 16) & (digits > 0);
            let units = digits / 4;
            let code = if digits <= 8 { val as u32 } else { 0 };
            let mut emit = false;
            if section == S_BFCHAR {
                if item == 0 {
                    lo = code;
                    hi = code;
                    item = 1;
                } else {
                    emit = true;
                    item = 0;
                }
            } else if section == S_BFRANGE {
                if in_array {
                    emit = true;
                } else if item == 0 {
                    lo = code;
                    item = 1;
                } else if item == 1 {
                    hi = code;
                    item = 2;
                } else {
                    emit = true;
                    item = 0;
                }
            }
            if emit {
                ok = ok & (r < RANGES_MAX);
                let ri = if r < RANGES_MAX { r } else { 0 };
                let (e_lo, e_hi) = if in_array { (lo + j, lo + j) } else { (lo, hi) };
                ok = ok & (e_hi >= e_lo);
                let dst = if digits <= 16 { val as u64 } else { 0 };
                if CHECK == 1 {
                    ok = ok
                        & ((*m).lo[ri] == e_lo)
                        & ((*m).hi[ri] == e_hi)
                        & ((*m).dst[ri] == dst)
                        & ((*m).units[ri] == units);
                } else {
                    (*m).lo[ri] = e_lo;
                    (*m).hi[ri] = e_hi;
                    (*m).dst[ri] = dst;
                    (*m).units[ri] = units;
                }
                r += 1;
                j += in_array as u32;
            }
        }
    }
    ok = ok & (section == S_NONE);
    if CHECK == 1 {
        ok = ok & (r == (*m).count);
        assert(!live | ok, "CMap is not what was stated");
    } else {
        (*m).count = r;
    }
}
