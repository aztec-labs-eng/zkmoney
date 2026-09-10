//! One left-to-right pass over a page's content stream, emitting what the show-text operators draw.
//!
//! # Why one pass
//!
//! The reference tokenises by jumping: sticky regexes, `indexOf('>')`, `skipDictionary`,
//! `skipInlineImage`. A circuit cannot jump, so every one of those becomes a state a byte-wide
//! automaton is already in when it reaches the byte. The automaton is what the page costs: each
//! byte is classified once, and no shape that reads a byte reads it a second time.
//!
//! # Why the drawn text is emitted before its operator is seen
//!
//! `(Total due) Tj` draws at the `Tj`, and the string is long gone by then. Buffering it would cost
//! a shift register as wide as the longest string on the page, paid on every byte. Instead the
//! prover states, per operand run, which operator closes it, and the run's strings are drawn as
//! they are scanned. Nothing trusts that: `assert_hint` at the operator recomputes the answer from
//! the bytes and fails unless the two agree. The prover therefore has no choice about what is
//! drawn, which is the property that matters — a prover who could decline to draw a run would
//! decline to draw the real total and offer a smaller figure that the invoice also prints.
//!
//! # What a run may hold
//!
//! A show operator draws its LAST operand. Rather than keep every operand, a run carrying more than
//! one show operand draws nothing and the page is read as if the operator were not a show operator
//! at all. That is a refusal to guess, not a choice: the shape is a function of the bytes, so two
//! provers reading the same page reach the same text. Real producers write one operand.

use crate::{CONTENT_MAX_LEN, MAX_CODES, MAX_RUNS, TEXT_MAX_LEN};
use crate::font::{decode, find_font, FontTable, MAX_FONTS, NAME_MAX_LEN, NAME_OVERLONG};

// Tokeniser modes. `M_SKIP_*` consume the second byte of a `<<` or `>>` and say where to return.
pub(crate) global M_OUT: u8 = 0;
pub(crate) global M_ARR: u8 = 1;
pub(crate) global M_DICT: u8 = 2;
pub(crate) global M_LIT: u8 = 3;
pub(crate) global M_HEX: u8 = 4;
pub(crate) global M_NAME: u8 = 5;
pub(crate) global M_NUM: u8 = 6;
pub(crate) global M_OP: u8 = 7;
pub(crate) global M_IMG_ID: u8 = 8;
pub(crate) global M_IMG_EI: u8 = 9;
pub(crate) global M_SKIP_DICT: u8 = 10;
pub(crate) global M_SKIP_OUT: u8 = 11;

// The last operand a run closed with, which is what decides whether a show operator has anything
// to draw.
pub(crate) global T_NONE: u8 = 0;
pub(crate) global T_STR: u8 = 1;
pub(crate) global T_ARR: u8 = 2;
pub(crate) global T_OTHER: u8 = 3;

// The one move the operand stack makes in a byte. A byte closes at most one token, so a site that
// would shift the stack records the move and the shift runs once, after every token has been read.
global OPS_HOLD: u8 = 0;
global OPS_OTHER: u8 = 1;
global OPS_NUM: u8 = 2;
global OPS_CLEAR: u8 = 3;

/// What the operator closing an operand run turns out to be.
pub global H_NONE: u8 = 0;
/// `Tj` or `TJ`: draw where the pen already is.
pub global H_TJ: u8 = 1;
/// `'` or `"`: move to the next line first.
pub global H_QUOTE: u8 = 2;

// Operators, packed big-endian. Anything longer than `OP_MAX_LEN` packs to a value none of these
// can take, so a long word in a content stream is an operator that does nothing.
pub(crate) global OP_MAX_LEN: u32 = 4;
pub(crate) global OP_TJ_LOWER: Field = 0x546a; // Tj
pub(crate) global OP_TJ_UPPER: Field = 0x544a; // TJ
pub(crate) global OP_TF: Field = 0x5466; // Tf
pub(crate) global OP_TD_LOWER: Field = 0x5464; // Td
pub(crate) global OP_TD_UPPER: Field = 0x5444; // TD
pub(crate) global OP_TM: Field = 0x546d; // Tm
pub(crate) global OP_TL: Field = 0x544c; // TL
pub(crate) global OP_TSTAR: Field = 0x542a; // T*
pub(crate) global OP_BT: Field = 0x4254; // BT
pub(crate) global OP_BI: Field = 0x4249; // BI
pub(crate) global OP_QUOTE: Field = 0x27; // '
pub(crate) global OP_DQUOTE: Field = 0x22; // "
/// Packing a longer operator saturates here, above any `OP_MAX_LEN`-byte packing.
pub(crate) global OP_OVERLONG: Field = 0x100000000;

/// Pen positions are in billionths of a text-space unit, and every number a content stream carries
/// is read as thousandths. Those two together are why no displacement needs a division: a glyph
/// advance is `adv * size * scale` exactly, with all three in thousandths.
pub global NUM_SCALE: i64 = 1000;

/// Largest integer part a content-stream number may carry. A page coordinate is bounded by the
/// media box and a font size by legibility; a larger number is not a number this reads.
global NUM_INT_MAX: u64 = 1_000_000;

/// Bounds that keep the pen inside `i64` however the stream is written. A stream that exceeds them
/// has no witness rather than a wrapped position.
global SIZE_FX_MAX: i64 = 1_000_000;
global SCALE_FX_MAX: i64 = 10_000;
global PEN_MAX: i64 = 100_000_000_000_000_000;

/// How far from the last glyph a run must begin to read as a word gap, in thousandths of an em.
/// The reference's `SPACE_GAP`.
global SPACE_GAP: i64 = 200;

/// The string token being scanned, literal or hex. Shared with `figures.nr`.
pub(crate) struct StringToken {
    pub(crate) lit_depth: u32,
    /// 0 outside an escape, 1 just past the backslash, 2 inside an octal run.
    pub(crate) esc: u8,
    pub(crate) oct: u32,
    pub(crate) oct_n: u32,
    pub(crate) hex_hi: u32,
    pub(crate) hex_have: bool,
}

pub(crate) global NO_STRING: StringToken =
    StringToken { lit_depth: 0, esc: 0, oct: 0, oct_n: 0, hex_hi: 0, hex_have: false };

impl StringToken {
    pub(crate) fn literal() -> Self {
        StringToken { lit_depth: 1, esc: 0, oct: 0, oct_n: 0, hex_hi: 0, hex_have: false }
    }

    pub(crate) fn hex() -> Self {
        NO_STRING
    }
}

/// The scan's whole state. One value in, one value out, per byte.
struct Scan {
    mode: u8,
    /// Where a literal, hex string or number returns to: `M_OUT`, `M_ARR` or `M_DICT`.
    ret: u8,
    st: StringToken,
    dict_depth: u32,
    num_neg: bool,
    num_int: u64,
    num_frac: u64,
    num_fdigits: u32,
    num_dot: bool,
    num_first: bool,
    num_bad: bool,
    /// Name or operator bytes packed big-endian.
    acc: Field,
    acc_len: u32,
    /// The last six operands, most recent first, with a non-number reading as zero. `Tm` reaches
    /// six back.
    op0: i64,
    op1: i64,
    op2: i64,
    op3: i64,
    op4: i64,
    op5: i64,
    /// This byte's move, and the value it pushes when that move is a number.
    ops_val: i64,
    ops_move: u8,
    last_name: Field,
    last_tok: u8,
    /// Show operands in this run: top-level strings and arrays.
    shown: u32,
    hint: u8,
    run_idx: u32,
    quote_moved: bool,
    /// Slot in the font table, or `MAX_FONTS` before any `Tf`, which reads as WinAnsi throughout.
    font: u32,
    font_width: u32,
    size_fx: i64,
    scale_fx: i64,
    /// One em, `size_fx * scale_fx`. Only `Tf` and `Tm` move it, so carrying it is what makes a
    /// displacement one multiplication.
    em_fx: i64,
    /// Leading, in the pen's own unit.
    lead_fx: i64,
    line_x: i64,
    line_y: i64,
    pen_x: i64,
    drawn_to: i64,
    drawn_y: i64,
    started: bool,
    next_line: bool,
    /// The string being scanned is drawn.
    drawing: bool,
    run_nonempty: bool,
    /// Advances of the current string's glyphs, in thousandths of an em.
    run_width: i64,
    code_hi: u32,
    code_have: bool,
    code_idx: u32,
    cursor: u32,
    unmapped: u32,
}

// ------------------------------------------------------------------------ byte classes
//
// Every class the automaton asks a byte about is one read of a 256-entry table, so a byte the
// grammar reaches from several branches is classified once rather than retested in each. `comptime`
// builds each table out of the predicate above it, so a table cannot drift from its definition.
//
// A read prices at about one field equality, so only a class worth two or more comparisons earns a
// table, and a bare `c == 40` stays a comparison. `is_alpha` has no table because nothing asks for
// it alone.

comptime fn table<T>(f: fn(u8) -> T, zero: T) -> [T; 256] {
    let mut t = [zero; 256];
    for c in 0..256 {
        t[c] = f(c as u8);
    }
    t
}

fn is_digit(c: u8) -> bool {
    (c >= 48) & (c <= 57)
}

pub(crate) global DIGIT: [bool; 256] = comptime { table(is_digit, false) };

fn is_alpha(c: u8) -> bool {
    ((c >= 65) & (c <= 90)) | ((c >= 97) & (c <= 122))
}

fn is_octal(c: u8) -> bool {
    (c >= 48) & (c <= 55)
}

pub(crate) global OCTAL: [bool; 256] = comptime { table(is_octal, false) };

/// JS `\s` over eight-bit characters, which is what the reference's regexes match.
fn is_space(c: u8) -> bool {
    (c == 32) | (c == 0xa0) | ((c >= 9) & (c <= 13))
}

pub(crate) global SPACE: [bool; 256] = comptime { table(is_space, false) };

/// A byte a number token opens with and keeps.
fn is_num_byte(c: u8) -> bool {
    is_digit(c) | (c == 45) | (c == 43) | (c == 46)
}

pub(crate) global NUM_BYTE: [bool; 256] = comptime { table(is_num_byte, false) };

/// The byte an operator token opens with.
fn is_op_start(c: u8) -> bool {
    is_alpha(c) | (c == 42) | (c == 39) | (c == 34)
}

pub(crate) global OP_START: [bool; 256] = comptime { table(is_op_start, false) };

/// A byte an open operator token keeps.
fn is_op_byte(c: u8) -> bool {
    is_op_start(c) | is_digit(c)
}

pub(crate) global OP_BYTE: [bool; 256] = comptime { table(is_op_byte, false) };

/// `[^\s/[\]()<>{}%]`, plus the sealed zero so a name at the end of the stream closes.
fn is_name_byte(c: u8) -> bool {
    !is_space(c)
        & (c != 0)
        & (c != 47)
        & (c != 91)
        & (c != 93)
        & (c != 40)
        & (c != 41)
        & (c != 60)
        & (c != 62)
        & (c != 123)
        & (c != 125)
        & (c != 37)
}

pub(crate) global NAME_BYTE: [bool; 256] = comptime { table(is_name_byte, false) };

/// The decimal separators a figure may be split across.
fn is_sep(c: u8) -> bool {
    (c == 46) | (c == 44)
}

pub(crate) global SEP: [bool; 256] = comptime { table(is_sep, false) };

fn is_hex(c: u8) -> bool {
    is_digit(c) | ((c >= 65) & (c <= 70)) | ((c >= 97) & (c <= 102))
}

pub(crate) global HEX_OK: [bool; 256] = comptime { table(is_hex, false) };

/// A hex digit's value, and zero for every byte that is not one.
fn hex_digit(c: u8) -> u8 {
    if is_digit(c) {
        c - 48
    } else if (c >= 65) & (c <= 70) {
        c - 55
    } else if (c >= 97) & (c <= 102) {
        c - 87
    } else {
        0
    }
}

pub(crate) global HEX_VAL: [u8; 256] = comptime { table(hex_digit, 0) };

/// The escapes the reference names. Anything else after a backslash is itself.
fn escape_of(c: u8) -> u8 {
    if c == 110 {
        10
    } else if c == 114 {
        13
    } else if c == 116 {
        9
    } else if c == 98 {
        8
    } else if c == 102 {
        12
    } else {
        c
    }
}

pub(crate) global ESCAPE: [u8; 256] = comptime { table(escape_of, 0) };

/// Whether a space between these two bytes would break a figure in half. A decimal column is
/// right-aligned by drawing the integer part and the fraction as separate runs, and a figure with a
/// space through it is not a figure.
pub(crate) fn splits_a_figure(before: u8, after: u8) -> bool {
    (DIGIT[before as u32] & SEP[after as u32]) | (SEP[before as u32] & DIGIT[after as u32])
}

/// Everything one page's proof needs beyond the bytes and the font table.
pub struct PageWitness {
    /// The drawn text, which the sweep constrains byte for byte.
    pub text: BoundedVec<u8, TEXT_MAX_LEN>,
    /// Per operand run, the class of operator that closes it. `assert_hint` recomputes it.
    pub run_hints: [u8; MAX_RUNS],
    /// Per operand run, the font slot its `Tf` selects. Checked by name against the slot.
    pub font_hints: [u32; MAX_RUNS],
    /// Per drawn glyph code, the table row it resolves through. Checked against the sorted rows.
    pub glyph_hints: [u32; MAX_CODES],
}

/// What one page's content stream draws.
pub struct PageText {
    pub text: BoundedVec<u8, TEXT_MAX_LEN>,
    /// Glyph codes that decoded to nothing. Without it an unreadable page and an empty one are the
    /// same result, and a page whose figures are all unmapped is a font the reader could not
    /// follow rather than an invoice that prints no total.
    pub unmapped: u32,
}

/// Read one page's content stream.
///
/// `content` is the inflated bytes of every content stream on the page, in `/Contents` order,
/// joined by a newline. The inflate lane owns producing them; see `crate::stream`.
pub fn show_text(
    content: BoundedVec<u8, CONTENT_MAX_LEN>,
    table: FontTable,
    w: PageWitness,
) -> PageText {
    let clen = content.len();
    assert(clen <= CONTENT_MAX_LEN, "content stream longer than CONTENT_MAX_LEN");
    // Two bytes of zero past the end so the one-byte lookahead never leaves the array and every
    // open token closes at the end of the stream.
    let mut cs: [u8; CONTENT_MAX_LEN + 2] = [0; CONTENT_MAX_LEN + 2];
    let raw = content.storage();
    for i in 0..CONTENT_MAX_LEN {
        cs[i] = if i < clen { raw[i] } else { 0 };
    }

    let ts = w.text.storage();
    let tlen = w.text.len();
    assert(tlen <= TEXT_MAX_LEN, "page draws more text than TEXT_MAX_LEN");

    let mut s = Scan {
        mode: M_OUT,
        ret: M_OUT,
        st: NO_STRING,
        dict_depth: 0,
        num_neg: false,
        num_int: 0,
        num_frac: 0,
        num_fdigits: 0,
        num_dot: false,
        num_first: true,
        num_bad: false,
        acc: 0,
        acc_len: 0,
        op0: 0,
        op1: 0,
        op2: 0,
        op3: 0,
        op4: 0,
        op5: 0,
        ops_val: 0,
        ops_move: OPS_HOLD,
        last_name: 0,
        last_tok: T_NONE,
        shown: 0,
        hint: w.run_hints[0],
        run_idx: 0,
        quote_moved: false,
        font: MAX_FONTS,
        font_width: 1,
        size_fx: 0,
        scale_fx: NUM_SCALE,
        em_fx: 0,
        lead_fx: 0,
        line_x: 0,
        line_y: 0,
        pen_x: 0,
        drawn_to: 0,
        drawn_y: 0,
        started: false,
        next_line: false,
        drawing: false,
        run_nonempty: false,
        run_width: 0,
        code_hi: 0,
        code_have: false,
        code_idx: 0,
        cursor: 0,
        unmapped: 0,
    };

    for i in 0..CONTENT_MAX_LEN {
        let c = cs[i];
        let ci = c as u32;
        let n1 = cs[i + 1];
        let n2 = cs[i + 2];
        // Past the stream's last byte. A delimiter to every open token, whatever the sealed byte is.
        let end = i >= clen;
        // Every branch below keys off the mode the byte ARRIVED in, so a token this byte opens is
        // not also read as a byte of itself.
        let m0 = s.mode;

        if m0 == M_SKIP_DICT {
            s.mode = M_DICT;
        } else if m0 == M_SKIP_OUT {
            s.mode = M_OUT;
        }

        // ------------------------------------------------------------------ scalar tokens
        let in_scalar = (m0 == M_NAME) | (m0 == M_NUM) | (m0 == M_OP);
        let keeps = (((m0 == M_NAME) & NAME_BYTE[ci])
            | ((m0 == M_NUM) & NUM_BYTE[ci])
            | ((m0 == M_OP) & OP_BYTE[ci]))
            & !end;
        let closing = in_scalar & !keeps;

        if in_scalar & keeps {
            if m0 == M_NUM {
                s = take_digit(s, c);
            } else {
                s.acc = if s.acc_len < op_cap(m0) {
                    s.acc * 256 + c as Field
                } else {
                    s.acc
                };
                s.acc_len += 1;
            }
        }
        if closing {
            if m0 == M_NAME {
                s.last_name = name_of(s.acc, s.acc_len);
                s.last_tok = T_OTHER;
                s = push_other(s);
                s.mode = M_OUT;
                s.ret = M_OUT;
            } else if m0 == M_NUM {
                s = close_number(s);
            } else {
                s = close_operator(s, table, w);
            }
        }

        // ------------------------------------------------------------------ containers
        let cmode = s.mode;
        let container = (closing | (m0 == M_OUT) | (m0 == M_ARR) | (m0 == M_DICT))
            & ((cmode == M_OUT) | (cmode == M_ARR) | (cmode == M_DICT));

        if container {
            let dict_open = (c == 60) & (n1 == 60);
            let dict_close = (c == 62) & (n1 == 62);

            if cmode == M_DICT {
                if dict_open {
                    s.dict_depth += 1;
                    s.mode = M_SKIP_DICT;
                } else if dict_close {
                    s.dict_depth -= 1;
                    s.mode = if s.dict_depth == 0 {
                        M_SKIP_OUT
                    } else {
                        M_SKIP_DICT
                    };
                } else if c == 40 {
                    s = open_literal(s, M_DICT);
                } else if c == 60 {
                    s = open_hex(s, M_DICT);
                }
            } else {
                // `M_OUT` and `M_ARR` share every shape but the four only the outer one opens.
                let out = cmode == M_OUT;
                if c == 40 {
                    s = open_literal(s, cmode);
                } else if out & dict_open {
                    s.dict_depth = 1;
                    s.mode = M_SKIP_DICT;
                } else if c == 60 {
                    s = open_hex(s, cmode);
                } else if NUM_BYTE[ci] {
                    s.mode = M_NUM;
                    s.ret = cmode;
                    s.num_neg = false;
                    s.num_int = 0;
                    s.num_frac = 0;
                    s.num_fdigits = 0;
                    s.num_dot = false;
                    s.num_first = true;
                    s.num_bad = false;
                    s = take_digit(s, c);
                } else if out & (c == 91) {
                    s.mode = M_ARR;
                } else if out & (c == 47) {
                    s.mode = M_NAME;
                    s.acc = 0;
                    s.acc_len = 0;
                } else if out & OP_START[ci] {
                    s.mode = M_OP;
                    s.acc = c as Field;
                    s.acc_len = 1;
                } else if !out & (c == 93) {
                    s.mode = M_OUT;
                    s.last_tok = T_ARR;
                    s.shown += 1;
                    s = push_other(s);
                }
            }

            // A run starts exactly where the block above opened a string.
            if (s.mode == M_LIT) | (s.mode == M_HEX) {
                s = open_run(s);
            }
        }

        // ------------------------------------------------------------------ strings and images
        let mut byte: u8 = 0;
        let mut have = false;
        let mut closes = false;

        if m0 == M_LIT {
            let (st, b, h, cl) = literal_byte(s.st, c, n1);
            s.st = st;
            byte = b;
            have = h & !end;
            closes = cl | end;
        } else if m0 == M_HEX {
            let (st, b, h, cl) = hex_byte(s.st, c);
            s.st = st;
            byte = b;
            have = h & !end;
            closes = cl | end;
        } else if m0 == M_IMG_ID {
            // `ID` standing alone, so image samples spelling one do not end the scan early.
            let prev = cs[if i > 0 { i - 1 } else { 0 }];
            if alone(prev, c, n1, n2, 73, 68) & (i > 0) {
                s.mode = M_IMG_EI;
            }
        } else if m0 == M_IMG_EI {
            let prev = cs[if i > 0 { i - 1 } else { 0 }];
            if alone(prev, c, n1, n2, 69, 73) & (i > 0) {
                s.mode = M_SKIP_OUT;
            }
        }

        if have & s.drawing {
            let (hi, held, code, complete) = take_code(s.font_width, s.code_hi, s.code_have, byte);
            s.code_hi = hi;
            s.code_have = held;
            if complete {
                s = draw_code(s, table, w, ts, code);
            }
        }

        if closes {
            s = close_run(s);
        }

        // The four push sites are reached under disjoint arrival modes and the operator that
        // clears the stack under a mode that excludes them, so this stands for all five.
        if s.ops_move != OPS_HOLD {
            let shift = s.ops_move != OPS_CLEAR;
            s.op5 = if shift { s.op4 } else { 0 };
            s.op4 = if shift { s.op3 } else { 0 };
            s.op3 = if shift { s.op2 } else { 0 };
            s.op2 = if shift { s.op1 } else { 0 };
            s.op1 = if shift { s.op0 } else { 0 };
            s.op0 = if s.ops_move == OPS_NUM { s.ops_val } else { 0 };
            s.ops_move = OPS_HOLD;
        }

        assert(
            (s.pen_x <= PEN_MAX)
                & (s.pen_x >= -PEN_MAX)
                & (s.line_x <= PEN_MAX)
                & (s.line_x >= -PEN_MAX)
                & (s.line_y <= PEN_MAX)
                & (s.line_y >= -PEN_MAX),
            "content stream drives the pen outside its range",
        );
    }

    assert(s.cursor == tlen, "page draws text the witness does not carry");
    // The run after the last operator has nothing to close it, so its hint is held here.
    assert(s.hint == H_NONE, "a run after the stream's last operator draws nothing");
    PageText { text: w.text, unmapped: s.unmapped }
}

/// Bytes of a name or operator that still change its packed value.
pub(crate) fn op_cap(mode: u8) -> u32 {
    if mode == M_NAME {
        NAME_MAX_LEN
    } else {
        OP_MAX_LEN
    }
}

/// A resource name, saturated past `NAME_MAX_LEN` so an overlong one matches no font. An empty
/// name saturates too, so it never matches the zero a slot past the count carries.
pub(crate) fn name_of(acc: Field, acc_len: u32) -> Field {
    if (acc_len == 0) | (acc_len > NAME_MAX_LEN) {
        NAME_OVERLONG + acc_len as Field
    } else {
        acc
    }
}

fn push_number(mut s: Scan, v: i64) -> Scan {
    s.ops_val = v;
    s.ops_move = OPS_NUM;
    s
}

/// An operand that is not a number, which reads as zero.
fn push_other(mut s: Scan) -> Scan {
    s.ops_move = OPS_OTHER;
    s
}

fn open_literal(mut s: Scan, ret: u8) -> Scan {
    s.mode = M_LIT;
    s.ret = ret;
    s.st = StringToken::literal();
    s
}

fn open_hex(mut s: Scan, ret: u8) -> Scan {
    s.mode = M_HEX;
    s.ret = ret;
    s.st = StringToken::hex();
    s
}

/// Start a drawn run. A dictionary's strings are never drawn, which is what keeps `<</MCID 0>>`
/// from painting its own contents onto the page.
fn open_run(mut s: Scan) -> Scan {
    s.drawing = (s.hint != H_NONE) & (s.ret != M_DICT);
    if s.drawing {
        if (s.hint == H_QUOTE) & !s.quote_moved {
            s.line_y -= s.lead_fx;
            s.pen_x = s.line_x;
            s.next_line = true;
            s.quote_moved = true;
        }
        s.run_nonempty = false;
        s.run_width = 0;
        s.code_have = false;
        s.code_hi = 0;
    }
    s
}

/// Close a drawn run: the pen advances by every glyph the run held, mapped or not.
fn close_run(mut s: Scan) -> Scan {
    if s.drawing {
        s.pen_x += s.run_width * s.em_fx;
        s.drawn_to = s.pen_x;
    }
    s.drawing = false;
    if s.ret == M_OUT {
        s.last_tok = T_STR;
        s.shown += 1;
        s = push_other(s);
    }
    s.mode = s.ret;
    s
}

/// One byte of a `(...)` string, honouring escapes and nesting.
pub(crate) fn literal_byte(mut s: StringToken, c: u8, n1: u8) -> (StringToken, u8, bool, bool) {
    let mut byte: u8 = 0;
    let mut have = false;
    let mut closes = false;

    if s.esc == 0 {
        if c == 92 {
            s.esc = 1;
            s.oct = 0;
            s.oct_n = 0;
        } else if c == 40 {
            s.lit_depth += 1;
            byte = c;
            have = true;
        } else if c == 41 {
            s.lit_depth -= 1;
            closes = s.lit_depth == 0;
            if !closes {
                byte = c;
                have = true;
            }
        } else {
            // Any other byte is itself, a NUL included: a composite font's two-byte codes are
            // written into literal strings as `(\0A\0r)`.
            byte = c;
            have = true;
        }
    } else {
        // An octal escape runs to three digits or to the first byte that is not one, and the
        // one-byte lookahead is what says which without reading the byte twice.
        let d = OCTAL[c as u32];
        let start = s.esc == 1;
        if d {
            let v = if start {
                c as u32 - 48
            } else {
                s.oct * 8 + c as u32 - 48
            };
            let n = if start { 1 } else { s.oct_n + 1 };
            s.oct = v;
            s.oct_n = n;
            if (n == 3) | !OCTAL[n1 as u32] {
                assert(v < 256, "octal escape is wider than a byte");
                byte = v as u8;
                have = true;
                s.esc = 0;
            } else {
                s.esc = 2;
            }
        } else {
            byte = ESCAPE[c as u32];
            have = true;
            s.esc = 0;
        }
    }
    (s, byte, have, closes)
}

/// One byte of a `<...>` string. Non-hex bytes are dropped and an odd final nibble is padded, both
/// of which is what the reference's strip-then-pair does.
pub(crate) fn hex_byte(mut s: StringToken, c: u8) -> (StringToken, u8, bool, bool) {
    let mut byte: u8 = 0;
    let mut have = false;
    let mut closes = false;
    let v = HEX_VAL[c as u32] as u32;
    let ok = HEX_OK[c as u32];

    if c == 62 {
        if s.hex_have {
            byte = (s.hex_hi * 16) as u8;
            have = true;
        }
        closes = true;
    } else if ok {
        if s.hex_have {
            byte = (s.hex_hi * 16 + v) as u8;
            have = true;
            s.hex_have = false;
        } else {
            s.hex_hi = v;
            s.hex_have = true;
        }
    }
    (s, byte, have, closes)
}

/// Assemble a glyph code out of string bytes, one or two at a time. Returns the high byte and
/// whether one is held, then the code and whether it is complete.
pub(crate) fn take_code(width: u32, code_hi: u32, code_have: bool, b: u8) -> (u32, bool, u32, bool) {
    let wide = width == 2;
    let complete = !wide | code_have;
    let code = if wide {
        code_hi * 256 + b as u32
    } else {
        b as u32
    };
    if wide & !code_have {
        (b as u32, true, code, complete)
    } else {
        (code_hi, false, code, complete)
    }
}

/// Draw one glyph: the separator its run opens with, its bytes, and its advance.
fn draw_code(
    mut s: Scan,
    table: FontTable,
    w: PageWitness,
    ts: [u8; TEXT_MAX_LEN],
    code: u32,
) -> Scan {
    assert(s.code_idx < MAX_CODES, "page draws more glyphs than MAX_CODES");
    let slot = w.glyph_hints[if s.code_idx < MAX_CODES {
        s.code_idx
    } else {
        0
    }];
    s.code_idx += 1;

    let g = decode(table, s.font, code, slot);
    s.run_width += g.adv as i64;
    if g.out_len == 0 {
        s.unmapped += 1;
    } else {
        if !s.run_nonempty {
            if s.started {
                // Taken either way round. A run starting BEHIND the pen was positioned, not
                // continued: the next cell of a table row, drawn left of where the last one ended.
                // A rule that only looks forward cannot see it, so the cells glue and a currency in
                // a column header arrives with no word boundary after it.
                let d = s.pen_x - s.drawn_to;
                let far = SPACE_GAP * s.em_fx;
                let gap = if s.em_fx > 0 {
                    (d > far) | (-d > far)
                } else {
                    d != 0
                };
                let last = ts[if s.cursor > 0 { s.cursor - 1 } else { 0 }];
                if s.next_line | (s.line_y != s.drawn_y) {
                    s = put(s, ts, 10);
                } else if gap & !splits_a_figure(last, g.out[0]) {
                    s = put(s, ts, 32);
                }
            }
            s.started = true;
            s.next_line = false;
            s.drawn_y = s.line_y;
            s.run_nonempty = true;
        }
        s = put(s, ts, g.out[0]);
        if g.out_len > 1 {
            s = put(s, ts, g.out[1]);
        }
        if g.out_len > 2 {
            s = put(s, ts, g.out[2]);
        }
    }
    s
}

/// One byte of drawn text, against the witness that carries it.
fn put(mut s: Scan, ts: [u8; TEXT_MAX_LEN], b: u8) -> Scan {
    assert(s.cursor < TEXT_MAX_LEN, "page draws more text than TEXT_MAX_LEN");
    let at = if s.cursor < TEXT_MAX_LEN { s.cursor } else { 0 };
    assert(ts[at] == b, "text is not what the show operators draw");
    s.cursor += 1;
    s
}

/// One digit, sign or point of a number. A malformed run is refused at the close rather than read
/// as some number the stream never carried.
fn take_digit(mut s: Scan, c: u8) -> Scan {
    let first = s.num_first;
    s.num_first = false;
    if c == 45 {
        s.num_neg = first;
        s.num_bad = s.num_bad | !first;
    } else if c == 43 {
        s.num_bad = s.num_bad | !first;
    } else if c == 46 {
        s.num_bad = s.num_bad | s.num_dot;
        s.num_dot = true;
    } else {
        let d = c as u64 - 48;
        if s.num_dot {
            if s.num_fdigits < 3 {
                s.num_frac = s.num_frac * 10 + d;
                s.num_fdigits += 1;
            }
        } else {
            s.num_bad = s.num_bad | (s.num_int >= NUM_INT_MAX);
            s.num_int = if s.num_int < NUM_INT_MAX {
                s.num_int * 10 + d
            } else {
                s.num_int
            };
        }
    }
    s
}

/// Push a number as an operand, or apply it as a kern when it sits inside a drawn array.
fn close_number(mut s: Scan) -> Scan {
    assert(!s.num_bad, "content stream number is not a number");
    assert(s.num_int <= NUM_INT_MAX, "content stream number is outside the pen's range");
    let scaled = if s.num_fdigits == 0 {
        s.num_frac
    } else if s.num_fdigits == 1 {
        s.num_frac * 100
    } else if s.num_fdigits == 2 {
        s.num_frac * 10
    } else {
        s.num_frac
    };
    let mag = (s.num_int * NUM_SCALE as u64 + scaled) as i64;
    let value = if s.num_neg { -mag } else { mag };

    if s.ret == M_OUT {
        s.last_tok = T_OTHER;
        s = push_number(s, value);
    } else if (s.ret == M_ARR) & s.drawing_run() {
        // A kern is a gap only against the font size, so it is the pen that moves and
        // `draw_code`'s threshold that decides whether the gap reads as a space.
        let k = if s.num_neg {
            -(s.num_int as i64)
        } else {
            s.num_int as i64
        };
        s.pen_x -= k * s.em_fx;
    }
    s.mode = s.ret;
    s
}

impl Scan {
    /// Whether the run this number sits in is drawn. A number inside an array the closing operator
    /// turns out not to be `TJ` moves nothing.
    fn drawing_run(self) -> bool {
        self.hint != H_NONE
    }
}

/// Close an operator token and apply it.
fn close_operator(mut s: Scan, table: FontTable, w: PageWitness) -> Scan {
    let op = if s.acc_len <= OP_MAX_LEN {
        s.acc
    } else {
        OP_OVERLONG + s.acc_len as Field
    };
    let is_tj = (op == OP_TJ_LOWER) | (op == OP_TJ_UPPER);
    let is_q = (op == OP_QUOTE) | (op == OP_DQUOTE);
    let shape = if op == OP_TJ_UPPER {
        s.last_tok == T_ARR
    } else {
        s.last_tok == T_STR
    };
    let draws = (is_tj | is_q) & shape & (s.shown == 1);
    let want = if draws {
        if is_tj {
            H_TJ
        } else {
            H_QUOTE
        }
    } else {
        H_NONE
    };
    assert(s.hint == want, "run hint is not the show operator that closes it");

    // The last two operands in the pen's unit, twice over. `Tm` names a position on the page, so it
    // takes them as they are written; every other positioning operator displaces in text space, so
    // it takes them through the text matrix. Lifting by `NUM_SCALE` rather than its square is what
    // keeps the scaled pair a multiplication instead of a division.
    let py = s.op0 * 1_000_000;
    let px = s.op1 * 1_000_000;
    let sy = s.op0 * NUM_SCALE * s.scale_fx;
    let sx = s.op1 * NUM_SCALE * s.scale_fx;

    let hit = find_font(
        table,
        s.last_name,
        w.font_hints[if s.run_idx < MAX_RUNS { s.run_idx } else { 0 }],
        op == OP_TF,
    );
    if op == OP_TF {
        if hit.found {
            s.font = hit.slot;
            s.font_width = hit.width;
        }
        s.size_fx = s.op0;
        assert(
            (s.size_fx <= SIZE_FX_MAX) & (s.size_fx >= -SIZE_FX_MAX),
            "font size is outside the pen's range",
        );
    } else if op == OP_BI {
        s.mode = M_IMG_ID;
    } else if op == OP_BT {
        s.scale_fx = NUM_SCALE;
        s.line_x = 0;
        s.line_y = 0;
        s.pen_x = 0;
    } else if op == OP_TM {
        let a = if s.op5 < 0 { -s.op5 } else { s.op5 };
        s.scale_fx = if a == 0 { NUM_SCALE } else { a };
        assert(s.scale_fx <= SCALE_FX_MAX, "text matrix scale is outside the pen's range");
        s.line_x = px;
        s.line_y = py;
        s.pen_x = s.line_x;
    } else if (op == OP_TD_LOWER) | (op == OP_TD_UPPER) {
        if op == OP_TD_UPPER {
            s.lead_fx = -sy;
        }
        s.line_x += sx;
        s.line_y += sy;
        s.pen_x = s.line_x;
    } else if op == OP_TL {
        s.lead_fx = sy;
    } else if op == OP_TSTAR {
        s.line_y -= s.lead_fx;
        s.pen_x = s.line_x;
        s.next_line = true;
    } else if is_q & !s.quote_moved {
        // `'` and `"` open a line whether or not they had a string to draw.
        s.line_y -= s.lead_fx;
        s.pen_x = s.line_x;
        s.next_line = true;
    }

    s.em_fx = s.size_fx * s.scale_fx;

    s.ops_move = OPS_CLEAR;
    s.last_name = 0;
    s.last_tok = T_NONE;
    s.shown = 0;
    s.quote_moved = false;
    s.run_idx += 1;
    assert(s.run_idx < MAX_RUNS, "content stream carries more operators than MAX_RUNS");
    s.hint = w.run_hints[if s.run_idx < MAX_RUNS { s.run_idx } else { 0 }];
    if s.mode != M_IMG_ID {
        s.mode = M_OUT;
    }
    s.ret = M_OUT;
    s
}

/// A two-letter word standing on its own, which is how an inline image's `ID` and `EI` are found
/// among bytes that are image samples rather than operators.
pub(crate) fn alone(prev: u8, c: u8, n1: u8, n2: u8, a: u8, b: u8) -> bool {
    SPACE[prev as u32] & (c == a) & (n1 == b) & (SPACE[n2 as u32] | (n2 == 0))
}
