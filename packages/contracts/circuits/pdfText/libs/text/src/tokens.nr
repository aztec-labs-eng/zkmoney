//! The tokeniser's transition, as a table read rather than a chain of comparisons.
//!
//! `scan.nr` and `figures.nr` are one grammar, and the grammar is what a page costs. Spelt as
//! branches it is scores of mode comparisons and byte predicates on every byte, each a field
//! equality with an inverse, and every write they guard is a conditional update. Here a byte
//! becomes a CLASS, the automaton's position becomes a STATE, and the whole transition - where the
//! byte goes and what it does there - is one row of a table indexed by the pair.
//!
//! A row pays for itself wherever it replaces three comparisons, which is what makes this shape
//! worth its own tables; `crate::CONTENT_MAX_LEN` measures the two prices that say so.
//!
//! # The state is wider than `mode`
//!
//! A byte inside a literal does different things at different depths of escape, and a byte inside a
//! hex string does different things with and without a nibble held. `mode` alone therefore does not
//! decide the transition, so the index is a STATE that folds `mode` with `esc`, `oct_n` and
//! `hex_have`. Nothing about `ScanState` changes: `state_of` reads the state out of the carried
//! fields at the start of a leaf and `mode_of` and `esc_of` write them back at its end, so what
//! crosses a cut is the same twenty-two fields it was, and the state itself is paid once a leaf
//! rather than once a byte.
//!
//! # The class is wider than the byte
//!
//! Three transitions read the byte AFTER the one being classified: `<<` and `>>` against a bare
//! `<` or `>`, an octal escape that runs on against one that ends, and the `ID` and `EI` that bound
//! an inline image. Rather than pay a lookahead comparison on every byte in every state, the
//! lookahead is folded into the class: `LOOKAHEAD` says what the next byte is worth and `CLASS`
//! splits the five classes that care. The synthetic `C_END` class is the position past the stream's
//! last byte, which is a delimiter to every open token; folding it in is what deletes the `& !end`
//! the branches used to carry.
//!
//! # What it does not cover
//!
//! The table decides the TRANSITION. What a closing name, number or operator MEANS is the caller's:
//! `scan.nr` runs a pen over it and `figures.nr` does not, and neither belongs in a shared table.
//! So a row says only "this byte keeps the token open" or "this byte closes it", and the caller
//! closes it its own way and says which container the close left it in.

use crate::scan::{
    M_ARR, M_DICT, M_HEX, M_IMG_EI, M_IMG_ID, M_LIT, M_NAME, M_NUM, M_OP, M_OUT, M_SKIP_DICT,
    M_SKIP_OUT,
};

// ---------------------------------------------------------------------------------- states
//
// The three containers keep `scan::M_*`'s numbering, so a carried `ret` indexes a row directly.

pub(crate) global Q_OUT: u32 = 0;
pub(crate) global Q_ARR: u32 = 1;
pub(crate) global Q_DICT: u32 = 2;
/// Inside a `(...)` string, outside any escape.
pub(crate) global Q_LIT: u32 = 3;
/// Just past the backslash.
pub(crate) global Q_LIT_ESC: u32 = 4;
/// One octal digit of an escape read, and two.
pub(crate) global Q_LIT_OCT1: u32 = 5;
pub(crate) global Q_LIT_OCT2: u32 = 6;
/// Inside a `<...>` string, with no nibble held and with one.
pub(crate) global Q_HEX: u32 = 7;
pub(crate) global Q_HEX_HI: u32 = 8;
pub(crate) global Q_NAME: u32 = 9;
pub(crate) global Q_NUM: u32 = 10;
pub(crate) global Q_OP: u32 = 11;
pub(crate) global Q_IMG_ID: u32 = 12;
pub(crate) global Q_IMG_EI: u32 = 13;
pub(crate) global Q_SKIP_D: u32 = 14;
pub(crate) global Q_SKIP_O: u32 = 15;
/// The byte opened an inline image, so it opens nothing else. An all-zero row.
pub(crate) global Q_NONE: u32 = 16;

global Q_ROWS: u32 = 17;

// Next-state sentinels, above every row so they cannot be mistaken for one.
/// Back to the container the string returned to.
global Q_RET: u8 = 17;
/// Out of the literal if its outermost `(` just closed, else still inside it.
global Q_LITPOP: u8 = 18;
/// Out of the dictionary if its outermost `<<` just closed, else still inside it.
global Q_DICTPOP: u8 = 19;
global Q_SLOTS: u32 = 20;

// ---------------------------------------------------------------------------------- classes

global C_OTHER: u8 = 0;
global C_SPACE: u8 = 1;
global C_NUL: u8 = 2;
/// An octal digit whose successor is not one, and one whose successor is.
global C_OCT: u8 = 3;
global C_OCT_MORE: u8 = 4;
global C_DIG: u8 = 5;
/// A hex letter, and every other letter.
global C_HEXA: u8 = 6;
global C_ALPHA: u8 = 7;
/// `I` before a `D`, and `E` before an `I`: the two words that bound an inline image.
global C_I_D: u8 = 8;
global C_E_I: u8 = 9;
global C_STAR: u8 = 10;
global C_APOS: u8 = 11;
global C_DQUOTE: u8 = 12;
pub(crate) global C_MINUS: u32 = 13;
pub(crate) global C_PLUS: u32 = 14;
pub(crate) global C_DOT: u32 = 15;
global C_LPAREN: u8 = 16;
global C_RPAREN: u8 = 17;
/// A bare `<` and a `<<`; a bare `>` and a `>>`.
global C_LT: u8 = 18;
global C_LT2: u8 = 19;
global C_GT: u8 = 20;
global C_GT2: u8 = 21;
global C_LBRACK: u8 = 22;
global C_RBRACK: u8 = 23;
global C_SLASH: u8 = 24;
global C_BSLASH: u8 = 25;
/// `{`, `}` and `%`: no token opens with them and no name holds them.
global C_BRACE: u8 = 26;
/// The position past the stream's last byte.
global C_END: u8 = 27;

global NC: u32 = 32;

// What the byte after this one is worth.
global LA_NONE: u8 = 0;
global LA_LT: u8 = 1;
global LA_GT: u8 = 2;
global LA_OCT: u8 = 3;
global LA_D: u8 = 4;
global LA_I: u8 = 5;
global LA_SLOTS: u32 = 8;

// ------------------------------------------------------------------------------ scalar phase

/// The byte keeps the name, number or operator open.
pub(crate) global SC_KEEP: u8 = 1;
/// The byte closes it. The caller says what closing means.
pub(crate) global SC_CLOSE: u8 = 2;

// -------------------------------------------------------------------------------- open phase

pub(crate) global O_NONE: u8 = 0;
/// Open a `(...)` string, a `<...>` string, or a number, each returning to the container.
pub(crate) global O_LIT: u8 = 1;
pub(crate) global O_HEX: u8 = 2;
pub(crate) global O_NUM: u8 = 3;
/// A `<<` one deeper inside a dictionary, and the first one outside any.
pub(crate) global O_DINC: u8 = 4;
pub(crate) global O_DSET: u8 = 5;
pub(crate) global O_DDEC: u8 = 6;
pub(crate) global O_ARR: u8 = 7;
pub(crate) global O_NAME: u8 = 8;
pub(crate) global O_OP: u8 = 9;
/// `]`: the array just read is an operand.
pub(crate) global O_ACLS: u8 = 10;

// ------------------------------------------------------------------------------ string phase

pub(crate) global S_NONE: u8 = 0;
/// A byte of a literal that is itself, one that opens a nested `(`, and one that closes it.
pub(crate) global S_LIT_BYTE: u8 = 1;
pub(crate) global S_LIT_OPEN: u8 = 2;
pub(crate) global S_LIT_CLOSE: u8 = 3;
/// The backslash, and a byte after one that is not an octal digit.
pub(crate) global S_ESC_BEGIN: u8 = 4;
pub(crate) global S_ESC_BYTE: u8 = 5;
/// An octal digit that completes the escape, and one that does not.
pub(crate) global S_OCT_LAST: u8 = 6;
pub(crate) global S_OCT_MORE: u8 = 7;
/// The first nibble of a hex byte, and the second.
pub(crate) global S_HEX_HOLD: u8 = 8;
pub(crate) global S_HEX_PAIR: u8 = 9;
/// The `>` that closes a hex string, on an even count of nibbles and on an odd one.
pub(crate) global S_HEX_END: u8 = 10;
pub(crate) global S_HEX_ENDPAD: u8 = 11;
/// The stream's end, which closes any open string.
pub(crate) global S_STR_END: u8 = 12;
/// An `ID` or an `EI`, if the caller's `alone` test agrees it stands on its own.
pub(crate) global S_IMG_HIT: u8 = 13;

// --------------------------------------------------------------------------------- the tables

comptime fn base_class(c: u8) -> u8 {
    if c == 0 {
        C_NUL
    } else if (c == 32) | (c == 0xa0) | ((c >= 9) & (c <= 13)) {
        C_SPACE
    } else if (c >= 48) & (c <= 55) {
        C_OCT
    } else if (c == 56) | (c == 57) {
        C_DIG
    } else if ((c >= 65) & (c <= 70)) | ((c >= 97) & (c <= 102)) {
        C_HEXA
    } else if ((c >= 65) & (c <= 90)) | ((c >= 97) & (c <= 122)) {
        C_ALPHA
    } else if c == 42 {
        C_STAR
    } else if c == 39 {
        C_APOS
    } else if c == 34 {
        C_DQUOTE
    } else if c == 45 {
        C_MINUS as u8
    } else if c == 43 {
        C_PLUS as u8
    } else if c == 46 {
        C_DOT as u8
    } else if c == 40 {
        C_LPAREN
    } else if c == 41 {
        C_RPAREN
    } else if c == 60 {
        C_LT
    } else if c == 62 {
        C_GT
    } else if c == 91 {
        C_LBRACK
    } else if c == 93 {
        C_RBRACK
    } else if c == 47 {
        C_SLASH
    } else if c == 92 {
        C_BSLASH
    } else if (c == 123) | (c == 125) | (c == 37) {
        C_BRACE
    } else {
        C_OTHER
    }
}

/// The class of a byte given what follows it. The five splits a lookahead makes: `<<` from `<`,
/// `>>` from `>`, an octal run that continues from one that ends, and the `ID` and `EI` a byte of
/// image samples would otherwise spell.
comptime fn class_with(c: u8, la: u8) -> u8 {
    if (c == 60) & (la == LA_LT) {
        C_LT2
    } else if (c == 62) & (la == LA_GT) {
        C_GT2
    } else if ((c >= 48) & (c <= 55)) & (la == LA_OCT) {
        C_OCT_MORE
    } else if (c == 73) & (la == LA_D) {
        C_I_D
    } else if (c == 69) & (la == LA_I) {
        C_E_I
    } else {
        base_class(c)
    }
}

comptime fn build_class() -> [u8; 256 * LA_SLOTS] {
    let mut t: [u8; 256 * LA_SLOTS] = [0; 256 * LA_SLOTS];
    for c in 0..256 {
        for la in 0..LA_SLOTS {
            t[c * LA_SLOTS + la] = class_with(c as u8, la as u8);
        }
    }
    t
}

comptime fn lookahead_of(c: u8) -> u8 {
    if c == 60 {
        LA_LT
    } else if c == 62 {
        LA_GT
    } else if (c >= 48) & (c <= 55) {
        LA_OCT
    } else if c == 68 {
        LA_D
    } else if c == 73 {
        LA_I
    } else {
        LA_NONE
    }
}

comptime fn build_lookahead() -> [u8; 256] {
    let mut t: [u8; 256] = [0; 256];
    for c in 0..256 {
        t[c] = lookahead_of(c as u8);
    }
    t
}

global CLASS: [u8; 256 * LA_SLOTS] = comptime { build_class() };
global LOOKAHEAD: [u8; 256] = comptime { build_lookahead() };

// The predicates the grammar asks a byte, over classes rather than bytes.

comptime fn cls_digit(cls: u8) -> bool {
    (cls == C_OCT) | (cls == C_OCT_MORE) | (cls == C_DIG)
}

comptime fn cls_alpha(cls: u8) -> bool {
    (cls == C_HEXA) | (cls == C_ALPHA) | (cls == C_I_D) | (cls == C_E_I)
}

/// `E` is a hex letter whatever follows it; `I` is not one.
comptime fn cls_hex(cls: u8) -> bool {
    cls_digit(cls) | (cls == C_HEXA) | (cls == C_E_I)
}

comptime fn cls_op_start(cls: u8) -> bool {
    cls_alpha(cls) | (cls == C_STAR) | (cls == C_APOS) | (cls == C_DQUOTE)
}

comptime fn cls_op_byte(cls: u8) -> bool {
    cls_op_start(cls) | cls_digit(cls)
}

comptime fn cls_num_byte(cls: u8) -> bool {
    cls_digit(cls) | (cls == C_MINUS as u8) | (cls == C_PLUS as u8) | (cls == C_DOT as u8)
}

/// `[^\s/[\]()<>{}%]`, plus NUL and the stream's end, which close a name rather than extend it.
comptime fn cls_name_byte(cls: u8) -> bool {
    !((cls == C_SPACE)
        | (cls == C_NUL)
        | (cls == C_SLASH)
        | (cls == C_LBRACK)
        | (cls == C_RBRACK)
        | (cls == C_LPAREN)
        | (cls == C_RPAREN)
        | (cls == C_LT)
        | (cls == C_LT2)
        | (cls == C_GT)
        | (cls == C_GT2)
        | (cls == C_BRACE)
        | (cls == C_END))
}

// Row fields, in the order the flat table holds them.
global F_NEXT: u32 = 0;
global F_SCAL: u32 = 1;
global F_OPEN: u32 = 2;
global F_STR: u32 = 3;
global NF: u32 = 4;

/// `[next, scal, open, str]` for one container outside a dictionary. The order is the reference's:
/// a `(` before a `<<`, and a `<<` before a bare `<`.
comptime fn container_row(q: u8, cls: u8) -> [u8; NF] {
    let out = q == Q_OUT as u8;
    if cls == C_LPAREN {
        [Q_LIT as u8, 0, O_LIT, S_NONE]
    } else if out & (cls == C_LT2) {
        [Q_SKIP_D as u8, 0, O_DSET, S_NONE]
    } else if (cls == C_LT) | (cls == C_LT2) {
        [Q_HEX as u8, 0, O_HEX, S_NONE]
    } else if cls_num_byte(cls) {
        [Q_NUM as u8, 0, O_NUM, S_NONE]
    } else if out & (cls == C_LBRACK) {
        [Q_ARR as u8, 0, O_ARR, S_NONE]
    } else if out & (cls == C_SLASH) {
        [Q_NAME as u8, 0, O_NAME, S_NONE]
    } else if out & cls_op_start(cls) {
        [Q_OP as u8, 0, O_OP, S_NONE]
    } else if !out & (cls == C_RBRACK) {
        [Q_OUT as u8, 0, O_ACLS, S_NONE]
    } else {
        [q, 0, O_NONE, S_NONE]
    }
}

/// Inside a dictionary nothing is an operand, so only the brackets and the two strings matter.
comptime fn dict_row(cls: u8) -> [u8; NF] {
    if cls == C_LT2 {
        [Q_SKIP_D as u8, 0, O_DINC, S_NONE]
    } else if cls == C_GT2 {
        [Q_DICTPOP, 0, O_DDEC, S_NONE]
    } else if cls == C_LPAREN {
        [Q_LIT as u8, 0, O_LIT, S_NONE]
    } else if cls == C_LT {
        [Q_HEX as u8, 0, O_HEX, S_NONE]
    } else {
        [Q_DICT as u8, 0, O_NONE, S_NONE]
    }
}

comptime fn lit_row(cls: u8) -> [u8; NF] {
    if cls == C_END {
        [Q_RET, 0, O_NONE, S_STR_END]
    } else if cls == C_BSLASH {
        [Q_LIT_ESC as u8, 0, O_NONE, S_ESC_BEGIN]
    } else if cls == C_LPAREN {
        [Q_LIT as u8, 0, O_NONE, S_LIT_OPEN]
    } else if cls == C_RPAREN {
        [Q_LITPOP, 0, O_NONE, S_LIT_CLOSE]
    } else {
        // Any other byte is itself, a NUL included: a composite font's two-byte codes are written
        // into literal strings as `(\0A\0r)`.
        [Q_LIT as u8, 0, O_NONE, S_LIT_BYTE]
    }
}

/// An escape reading octal digits. `more` is where a digit that is not the escape's last goes;
/// passing `Q_LIT` says this digit is the third, which ends the escape whatever follows it.
comptime fn oct_row(cls: u8, more: u8) -> [u8; NF] {
    if cls == C_END {
        [Q_RET, 0, O_NONE, S_STR_END]
    } else if cls == C_OCT {
        [Q_LIT as u8, 0, O_NONE, S_OCT_LAST]
    } else if cls == C_OCT_MORE {
        if more == Q_LIT as u8 {
            [Q_LIT as u8, 0, O_NONE, S_OCT_LAST]
        } else {
            [more, 0, O_NONE, S_OCT_MORE]
        }
    } else {
        [Q_LIT as u8, 0, O_NONE, S_ESC_BYTE]
    }
}

comptime fn hex_row(cls: u8, have: bool) -> [u8; NF] {
    let held = if have { Q_HEX_HI as u8 } else { Q_HEX as u8 };
    if cls == C_END {
        [Q_RET, 0, O_NONE, S_STR_END]
    } else if (cls == C_GT) | (cls == C_GT2) {
        if have {
            [Q_RET, 0, O_NONE, S_HEX_ENDPAD]
        } else {
            [Q_RET, 0, O_NONE, S_HEX_END]
        }
    } else if cls_hex(cls) {
        if have {
            [Q_HEX as u8, 0, O_NONE, S_HEX_PAIR]
        } else {
            [Q_HEX_HI as u8, 0, O_NONE, S_HEX_HOLD]
        }
    } else {
        // Non-hex bytes are dropped, which is what the reference's strip-then-pair does.
        [held, 0, O_NONE, S_NONE]
    }
}

comptime fn scalar_row(q: u8, cls: u8) -> [u8; NF] {
    let keeps = if q == Q_NAME as u8 {
        cls_name_byte(cls)
    } else if q == Q_NUM as u8 {
        cls_num_byte(cls)
    } else {
        cls_op_byte(cls)
    };
    // A closing byte is read again under the container the close leaves, so this row's next state
    // is the one the caller does not read.
    [q, if keeps { SC_KEEP } else { SC_CLOSE }, O_NONE, S_NONE]
}

comptime fn img_row(q: u8, cls: u8, hit: u8, to: u8) -> [u8; NF] {
    if cls == hit {
        [to, 0, O_NONE, S_IMG_HIT]
    } else {
        [q, 0, O_NONE, S_NONE]
    }
}

comptime fn state_row(q: u8, cls: u8) -> [u8; NF] {
    if (q == Q_OUT as u8) | (q == Q_ARR as u8) {
        container_row(q, cls)
    } else if q == Q_DICT as u8 {
        dict_row(cls)
    } else if q == Q_LIT as u8 {
        lit_row(cls)
    } else if q == Q_LIT_ESC as u8 {
        oct_row(cls, Q_LIT_OCT1 as u8)
    } else if q == Q_LIT_OCT1 as u8 {
        oct_row(cls, Q_LIT_OCT2 as u8)
    } else if q == Q_LIT_OCT2 as u8 {
        oct_row(cls, Q_LIT as u8)
    } else if q == Q_HEX as u8 {
        hex_row(cls, false)
    } else if q == Q_HEX_HI as u8 {
        hex_row(cls, true)
    } else if (q == Q_NAME as u8) | (q == Q_NUM as u8) | (q == Q_OP as u8) {
        scalar_row(q, cls)
    } else if q == Q_IMG_ID as u8 {
        img_row(q, cls, C_I_D, Q_IMG_EI as u8)
    } else if q == Q_IMG_EI as u8 {
        img_row(q, cls, C_E_I, Q_SKIP_O as u8)
    } else if q == Q_SKIP_D as u8 {
        [Q_DICT as u8, 0, O_NONE, S_NONE]
    } else if q == Q_SKIP_O as u8 {
        [Q_OUT as u8, 0, O_NONE, S_NONE]
    } else {
        [Q_NONE as u8, 0, O_NONE, S_NONE]
    }
}

comptime fn build_rows() -> [u8; Q_ROWS * NC * NF] {
    let mut t: [u8; Q_ROWS * NC * NF] = [0; Q_ROWS * NC * NF];
    for q in 0..Q_ROWS {
        for cls in 0..NC {
            let row = state_row(q as u8, cls as u8);
            let at = (q * NC + cls) * NF;
            for f in 0..NF {
                t[at + f] = row[f];
            }
        }
    }
    t
}

global ROWS: [u8; Q_ROWS * NC * NF] = comptime { build_rows() };

/// Whether a class is a digit, which is the one thing a number's value needs the class for.
comptime fn build_digit_class() -> [bool; NC] {
    let mut t: [bool; NC] = [false; NC];
    for cls in 0..NC {
        t[cls] = cls_digit(cls as u8);
    }
    t
}

global DIGIT_CLASS: [bool; NC] = comptime { build_digit_class() };

// The carried fields a state stands for, on the way back out.

comptime fn mode_for(q: u8) -> u8 {
    if q == Q_ARR as u8 {
        M_ARR
    } else if q == Q_DICT as u8 {
        M_DICT
    } else if (q >= Q_LIT as u8) & (q <= Q_LIT_OCT2 as u8) {
        M_LIT
    } else if (q == Q_HEX as u8) | (q == Q_HEX_HI as u8) {
        M_HEX
    } else if q == Q_NAME as u8 {
        M_NAME
    } else if q == Q_NUM as u8 {
        M_NUM
    } else if q == Q_OP as u8 {
        M_OP
    } else if q == Q_IMG_ID as u8 {
        M_IMG_ID
    } else if q == Q_IMG_EI as u8 {
        M_IMG_EI
    } else if q == Q_SKIP_D as u8 {
        M_SKIP_DICT
    } else if q == Q_SKIP_O as u8 {
        M_SKIP_OUT
    } else {
        M_OUT
    }
}

comptime fn esc_for(q: u8) -> u8 {
    if q == Q_LIT_ESC as u8 {
        1
    } else if (q == Q_LIT_OCT1 as u8) | (q == Q_LIT_OCT2 as u8) {
        2
    } else {
        0
    }
}

comptime fn build_mode_of() -> [u8; Q_SLOTS] {
    let mut t: [u8; Q_SLOTS] = [0; Q_SLOTS];
    for q in 0..Q_SLOTS {
        t[q] = mode_for(q as u8);
    }
    t
}

comptime fn build_esc_of() -> [u8; Q_SLOTS] {
    let mut t: [u8; Q_SLOTS] = [0; Q_SLOTS];
    for q in 0..Q_SLOTS {
        t[q] = esc_for(q as u8);
    }
    t
}

global MODE_OF: [u8; Q_SLOTS] = comptime { build_mode_of() };
global ESC_OF: [u8; Q_SLOTS] = comptime { build_esc_of() };

/// The state a `mode` and its sub-state stand for. `sub` separates the three escape depths of a
/// literal and the held nibble of a hex string; every other mode has one state.
comptime fn build_state_in() -> [u8; 16 * 4] {
    let mut t: [u8; 16 * 4] = [0; 16 * 4];
    for m in 0..16 {
        for sub in 0..4 {
            let q = if m == M_LIT as u32 {
                if sub == 0 {
                    Q_LIT
                } else if sub == 1 {
                    Q_LIT_ESC
                } else if sub == 2 {
                    Q_LIT_OCT1
                } else {
                    Q_LIT_OCT2
                }
            } else if m == M_HEX as u32 {
                if sub == 0 {
                    Q_HEX
                } else {
                    Q_HEX_HI
                }
            } else if m == M_ARR as u32 {
                Q_ARR
            } else if m == M_DICT as u32 {
                Q_DICT
            } else if m == M_NAME as u32 {
                Q_NAME
            } else if m == M_NUM as u32 {
                Q_NUM
            } else if m == M_OP as u32 {
                Q_OP
            } else if m == M_IMG_ID as u32 {
                Q_IMG_ID
            } else if m == M_IMG_EI as u32 {
                Q_IMG_EI
            } else if m == M_SKIP_DICT as u32 {
                Q_SKIP_D
            } else if m == M_SKIP_OUT as u32 {
                Q_SKIP_O
            } else {
                Q_OUT
            };
            t[m * 4 + sub] = q as u8;
        }
    }
    t
}

global STATE_IN: [u8; 16 * 4] = comptime { build_state_in() };

// ---------------------------------------------------------------------------------- reading it

/// The class of the byte at a position, with the next byte's lookahead folded in. `end` says the
/// position is past the stream's last byte, which is a delimiter to every open token.
pub(crate) fn class_of(c: u8, n1: u8, end: bool) -> u32 {
    let la = LOOKAHEAD[n1 as u32] as u32;
    let cls = CLASS[c as u32 * LA_SLOTS + la] as u32;
    if end {
        C_END as u32
    } else {
        cls
    }
}

/// The state the carried fields stand for. Paid once at the head of a leaf.
pub(crate) fn state_of(mode: u8, esc: u8, oct_n: u32, hex_have: bool) -> u32 {
    let sub = if mode == M_LIT {
        if esc == 2 {
            if oct_n == 2 {
                3
            } else {
                2
            }
        } else {
            esc as u32
        }
    } else {
        hex_have as u32
    };
    STATE_IN[mode as u32 * 4 + sub] as u32
}

/// What this byte does to a name, number or operator open in this state.
pub(crate) fn scal_of(q: u32, cls: u32) -> u8 {
    ROWS[(q * NC + cls) * NF + F_SCAL]
}

/// Where the byte goes, and what it opens or draws on the way.
pub(crate) struct Row {
    pub(crate) next: u8,
    pub(crate) open: u8,
    pub(crate) str_act: u8,
}

pub(crate) fn row_of(q: u32, cls: u32) -> Row {
    let at = (q * NC + cls) * NF;
    Row { next: ROWS[at + F_NEXT], open: ROWS[at + F_OPEN], str_act: ROWS[at + F_STR] }
}

/// The state a row names, with the three sentinels resolved against the depths that decide them.
/// Both depths are the ones this byte leaves.
pub(crate) fn resolve(next: u8, ret: u8, lit_depth: u32, dict_depth: u32) -> u32 {
    if next == Q_RET {
        ret as u32
    } else if next == Q_LITPOP {
        if lit_depth == 0 {
            ret as u32
        } else {
            Q_LIT
        }
    } else if next == Q_DICTPOP {
        if dict_depth == 0 {
            Q_SKIP_O
        } else {
            Q_SKIP_D
        }
    } else {
        next as u32
    }
}

pub(crate) fn mode_of(q: u32) -> u8 {
    MODE_OF[q]
}

pub(crate) fn esc_of(q: u32) -> u8 {
    ESC_OF[q]
}

pub(crate) fn is_digit_class(cls: u32) -> bool {
    DIGIT_CLASS[cls]
}

#[test]
fn the_containers_keep_the_modes_numbering() {
    // A carried `ret` indexes a container's row directly, which holds only while these agree.
    assert_eq(Q_OUT, M_OUT as u32);
    assert_eq(Q_ARR, M_ARR as u32);
    assert_eq(Q_DICT, M_DICT as u32);
}
