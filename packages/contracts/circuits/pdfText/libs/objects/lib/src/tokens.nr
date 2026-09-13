//! Tokens of PDF syntax at witnessed offsets, checked against the bytes.
//!
//! A byte-wide automaton pays its whole dispatch on every byte, and a dictionary's bytes are
//! mostly the inside of tokens. So the prover states where each token is and what it is, and the
//! bytes settle it: a token's bytes have to be of its class from its first byte to its last, the
//! byte after it has to be one that would have ended it, and every byte between two tokens has
//! to be white space. That is all one pass over the bytes checks. The grammar then walks the
//! tokens, which are a fraction of the bytes, and `tokenize` derives the list as a hint so the
//! prover never writes it.
//!
//! What the tiling refuses: a name split in two (the byte after the first half would continue
//! it), a number split, a string ended early (the depth check), a bracket hidden in a comment (a
//! comment's interior holds no line end, so the comment really did run to where it is said to).

use crate::bytes::{ALPHA, DIGIT, HEX_OK, HEX_VAL, NUM_BYTE, PACK_MAX, REGULAR, SPACE};

pub global T_NONE: u8 = 0;
/// `/Name`. `val` is the bytes after the slash packed big-endian, zero past `PACK_MAX` bytes.
pub global T_NAME: u8 = 1;
/// `[-+.0-9]+`. `val` is the value of a non-negative integer, `NUM_BAD` otherwise.
pub global T_NUM: u8 = 2;
/// A bare word: `R`, `obj`, `true`, `beginbfchar`. `val` is the word packed.
pub global T_WORD: u8 = 3;
/// `(...)`, with nesting and escapes. `val` is zero.
pub global T_LIT: u8 = 4;
/// `<...>` with no white space inside. `val` is the hex value, up to sixteen digits.
pub global T_HEX: u8 = 5;
pub global T_DOPEN: u8 = 6;
pub global T_DCLOSE: u8 = 7;
pub global T_AOPEN: u8 = 8;
pub global T_ACLOSE: u8 = 9;
/// `%` to the end of its line, the line end included.
pub global T_COMMENT: u8 = 10;
pub global T_BOPEN: u8 = 11;
pub global T_BCLOSE: u8 = 12;

/// A number that is not a non-negative integer the reader can hold.
pub global NUM_BAD: Field = 0xffffffff;

/// Longest token the walk reads bytes out of. A longer string or comment is still checked as a
/// whole, since the check is per byte.
pub struct Tokens<let T: u32> {
    pub kind: [u8; T],
    pub at: [u32; T],
    pub len: [u32; T],
    pub val: [Field; T],
    pub count: u32,
}

fn is_word_byte(c: u8) -> bool {
    ALPHA[c as u32] | DIGIT[c as u32]
}

global KINDS: u32 = 13;

/// Per kind, whether a byte may open the token.
fn first_ok(kind: u8, c: u8) -> bool {
    if kind == T_NAME {
        c == 47
    } else if kind == T_NUM {
        NUM_BYTE[c as u32]
    } else if kind == T_WORD {
        ALPHA[c as u32]
    } else if kind == T_LIT {
        c == 40
    } else if (kind == T_HEX) | (kind == T_DOPEN) {
        c == 60
    } else if kind == T_DCLOSE {
        c == 62
    } else if kind == T_AOPEN {
        c == 91
    } else if kind == T_ACLOSE {
        c == 93
    } else if kind == T_COMMENT {
        c == 37
    } else if kind == T_BOPEN {
        c == 123
    } else if kind == T_BCLOSE {
        c == 125
    } else {
        false
    }
}

/// Per kind, whether a byte may continue the token past its first. Strings and comments are
/// settled by their own state; a bracket has no interior.
fn inner_ok(kind: u8, c: u8) -> bool {
    if kind == T_NAME {
        // Escaped PDF names are unsupported: treating /Encr#79pt as an unknown key would hide it.
        REGULAR[c as u32] & (c != 35)
    } else if kind == T_NUM {
        NUM_BYTE[c as u32]
    } else if kind == T_WORD {
        is_word_byte(c)
    } else if kind == T_HEX {
        HEX_OK[c as u32] | (c == 62)
    } else if kind == T_LIT {
        true
    } else if kind == T_COMMENT {
        true
    } else if (kind == T_DOPEN) | (kind == T_DCLOSE) {
        c == (if kind == T_DOPEN { 60 } else { 62 })
    } else {
        false
    }
}

/// Whether a byte would have continued the previous token, so that a scalar cannot be cut short.
fn continues(prev: u8, c: u8) -> bool {
    ((prev == T_NAME) & REGULAR[c as u32])
        | ((prev == T_NUM) & NUM_BYTE[c as u32])
        | ((prev == T_WORD) & is_word_byte(c))
}

/// The digit or byte a token's value accumulates, and the radix.
fn value_of(kind: u8, c: u8) -> (Field, Field) {
    if kind == T_NUM {
        (if DIGIT[c as u32] { c as Field - 48 } else { 0 }, 10)
    } else if kind == T_HEX {
        (HEX_VAL[c as u32] as Field, 16)
    } else if (kind == T_NAME) | (kind == T_WORD) {
        (c as Field, 256)
    } else {
        (0, 0)
    }
}

/// The length a bracket token has, or zero for a token of any length.
fn fixed_len(kind: u8) -> u32 {
    if (kind == T_DOPEN) | (kind == T_DCLOSE) {
        2
    } else if (kind == T_AOPEN) | (kind == T_ACLOSE) | (kind == T_BOPEN) | (kind == T_BCLOSE) {
        1
    } else {
        0
    }
}

global COLUMNS: [(u8, u8); 13] = [
    (T_NONE, 0), (T_NAME, 0), (T_NUM, 0), (T_WORD, 0), (T_LIT, 0), (T_HEX, 0), (T_DOPEN, 0),
    (T_DCLOSE, 0), (T_AOPEN, 0), (T_ACLOSE, 0), (T_COMMENT, 0), (T_BOPEN, 0), (T_BCLOSE, 0),
];

comptime fn by_kind_and_byte<T>(f: fn(u8, u8) -> T, zero: T) -> [T; 13 * 256] {
    let mut t = [zero; 13 * 256];
    for k in 0..13 {
        for c in 0..256 {
            t[k * 256 + c] = f(k as u8, c as u8);
        }
    }
    t
}

comptime fn value_digit(kind: u8, c: u8) -> Field {
    value_of(kind, c).0
}

global FIRST_OK: [bool; 13 * 256] = comptime { by_kind_and_byte(first_ok, false) };
global INNER_OK: [bool; 13 * 256] = comptime { by_kind_and_byte(inner_ok, false) };
global CONTINUES: [bool; 13 * 256] = comptime { by_kind_and_byte(continues, false) };
global VALUE: [Field; 13 * 256] = comptime { by_kind_and_byte(value_digit, 0) };

/// Check `t` tiles `win[0..end)` and return `end`, the byte past the last token.
///
/// Bytes from `end` on are not read: a stream's data follows its dictionary's `>>`.
pub fn verify<let W: u32, let T: u32>(win: [u8; W], t: Tokens<T>, live: bool) -> u32 {
    assert(!live | (t.count <= T), "more tokens than the reader holds");
    assert(!live | (t.count > 0), "no tokens");
    let _ = COLUMNS;
    let mut cs: [u8; W + 1] = [0; W + 1];
    for i in 0..W {
        cs[i] = win[i];
    }
    let last_i = if t.count > 0 { t.count - 1 } else { 0 };
    let end = t.at[last_i] + t.len[last_i];
    assert(!live | (end <= W), "tokens run past the window");

    let mut ok = true;
    let mut k: u32 = 0;
    // Everything about the current token, loaded when the previous one ends.
    let mut kind = t.kind[0];
    let mut at = t.at[0];
    let mut stop = t.at[0] + t.len[0];
    let mut len = t.len[0];
    let mut want = t.val[0];
    let mut radix: Field = value_of(t.kind[0], 0).1;
    let mut inside = false;
    let mut checked = true;
    let mut acc: Field = 0;
    let mut bad = false;
    let mut depth: u32 = 0;
    let mut esc = false;
    let mut prev_kind = T_NONE;
    let mut prev_stop: u32 = 0;
    ok = ok & (t.len[0] > 0);

    for i in 0..W {
        let c = cs[i];
        let ci = c as u32;
        let col = kind as u32 * 256 + ci;
        let first = checked & (i == at);
        inside = inside | first;
        let last = inside & (i + 1 == stop);

        // The byte after a scalar token is one that would have ended it.
        let after = checked & (i == prev_stop);
        ok = ok & !(after & CONTINUES[prev_kind as u32 * 256 + ci]);
        // Between tokens: white space only.
        ok = ok & (!checked | inside | SPACE[ci]);

        // Inside: the byte is of the token's class.
        ok = ok & (!first | FIRST_OK[col]);
        ok = ok & (!inside | first | INNER_OK[col]);

        // Strings and comments settle where they end by their own bytes.
        if inside & (kind == T_LIT) {
            if first {
                depth = 1;
                esc = false;
            } else if esc {
                esc = false;
            } else if c == 92 {
                esc = true;
            } else if c == 40 {
                depth += 1;
            } else if c == 41 {
                depth = if depth > 0 { depth - 1 } else { 0 };
            }
            ok = ok & ((depth == 0) == last);
        }
        let eol = (c == 10) | (c == 13);
        ok = ok & (!inside | (kind != T_COMMENT) | first | (eol == last));
        ok = ok & (!inside | (kind != T_HEX) | first | ((c == 62) == last));

        // The value: every byte but a skipped opener or closer, in the token's radix.
        let skip_first = (kind == T_NAME) | (kind == T_HEX);
        let skip_last = kind == T_HEX;
        let takes = inside & !(first & skip_first) & !(last & skip_last);
        let digit = VALUE[col];
        acc = if takes { acc * radix + digit } else { acc };
        bad = bad | (takes & (kind == T_NUM) & !DIGIT[ci]);

        if last {
            let body = len - (skip_first as u32) - (skip_last as u32);
            let got = if kind == T_NUM {
                if bad | (body > 9) { NUM_BAD } else { acc }
            } else if kind == T_HEX {
                if body <= 16 { acc } else { 0 }
            } else if (kind == T_NAME) | (kind == T_WORD) {
                if body <= PACK_MAX { acc } else { 0 }
            } else {
                0
            };
            ok = ok & (want == got);
            let fixed = fixed_len(kind);
            ok = ok & ((fixed == 0) | (len == fixed));
            prev_kind = kind;
            prev_stop = stop;
            k += 1;
            checked = k != t.count;
            let kk = if k < T { k } else { 0 };
            kind = t.kind[kk];
            let next_at = t.at[kk];
            let next_len = t.len[kk];
            // Tokens are in order, do not overlap, and are not empty.
            ok = ok & (!checked | ((next_at >= stop) & (next_len > 0)));
            at = next_at;
            len = next_len;
            stop = next_at + next_len;
            want = t.val[kk];
            inside = false;
            acc = 0;
            bad = false;
        }
        radix = value_of(kind, 0).1;
    }
    ok = ok & (k == t.count);
    assert(!live | ok, "tokens do not tile the bytes");
    end
}

/// Derive the token list from the bytes. A hint: `verify` is what makes it true.
///
/// Stops after the token that brings the container depth back to zero, so a dictionary's tokens
/// end at its `>>` and a stream's data is never read as tokens. A window holding no container
/// (a CMap) is tokenised to its live length.
pub unconstrained fn tokenize<let W: u32, let T: u32>(win: [u8; W], len: u32, until_closed: bool) -> Tokens<T> {
    // `&` does not short-circuit, so every read past the window goes through this.
    let byte = |i: u32| if i < W { win[i] } else { 0 };
    let mut t = Tokens { kind: [T_NONE; T], at: [0; T], len: [0; T], val: [0; T], count: 0 };
    let mut i: u32 = 0;
    let mut depth: u32 = 0;
    let mut opened = false;
    let stop = if len < W { len } else { W };
    let mut done = false;
    while (i < stop) & !done & (t.count < T) {
        let c = byte(i);
        let ci = c as u32;
        let mut kind = T_NONE;
        let mut n: u32 = 1;
        let mut val: Field = 0;
        if SPACE[ci] {
            i += 1;
        } else {
            if c == 37 {
                kind = T_COMMENT;
                while (i + n < stop) & (byte(i + n - 1) != 10) & (byte(i + n - 1) != 13) {
                    n += 1;
                }
            } else if (c == 60) & (byte(i + 1) == 60) {
                kind = T_DOPEN;
                n = 2;
                depth += 1;
                opened = true;
            } else if (c == 62) & (byte(i + 1) == 62) {
                kind = T_DCLOSE;
                n = 2;
                depth = if depth > 0 { depth - 1 } else { 0 };
            } else if c == 91 {
                kind = T_AOPEN;
                depth += 1;
                opened = true;
            } else if c == 93 {
                kind = T_ACLOSE;
                depth = if depth > 0 { depth - 1 } else { 0 };
            } else if c == 123 {
                kind = T_BOPEN;
            } else if c == 125 {
                kind = T_BCLOSE;
            } else if c == 60 {
                kind = T_HEX;
                let mut h: u64 = 0;
                let mut digits: u32 = 0;
                while (i + n < stop) & (byte(i + n) != 62) {
                    if digits < 16 {
                        h = h * 16 + HEX_VAL[byte(i + n) as u32] as u64;
                    }
                    digits += 1;
                    n += 1;
                }
                n += 1;
                val = if digits <= 16 { h as Field } else { 0 };
            } else if c == 40 {
                kind = T_LIT;
                let mut d: u32 = 1;
                let mut e = false;
                while (i + n < stop) & (d > 0) {
                    let b = byte(i + n);
                    if e {
                        e = false;
                    } else if b == 92 {
                        e = true;
                    } else if b == 40 {
                        d += 1;
                    } else if b == 41 {
                        d -= 1;
                    }
                    n += 1;
                }
            } else if c == 47 {
                kind = T_NAME;
                let mut acc: Field = 0;
                while (i + n < stop) & REGULAR[byte(i + n) as u32] {
                    if n <= PACK_MAX {
                        acc = acc * 256 + byte(i + n) as Field;
                    }
                    n += 1;
                }
                val = if n - 1 <= PACK_MAX { acc } else { 0 };
            } else if NUM_BYTE[ci] {
                kind = T_NUM;
                let mut v: u32 = 0;
                let mut bad = false;
                n = 0;
                while (i + n < stop) & NUM_BYTE[byte(i + n) as u32] {
                    let b = byte(i + n);
                    if DIGIT[b as u32] & (v < 100_000_000) {
                        v = v * 10 + (b as u32 - 48);
                    } else {
                        bad = true;
                    }
                    n += 1;
                }
                val = if bad { NUM_BAD } else { v as Field };
            } else if ALPHA[ci] {
                kind = T_WORD;
                let mut acc: Field = 0;
                n = 0;
                while (i + n < stop) & is_word_byte(byte(i + n)) {
                    if n < PACK_MAX {
                        acc = acc * 256 + byte(i + n) as Field;
                    }
                    n += 1;
                }
                val = if n <= PACK_MAX { acc } else { 0 };
            } else {
                // Not PDF syntax. Leave it for `verify` to refuse.
                kind = T_WORD;
            }
            t.kind[t.count] = kind;
            t.at[t.count] = i;
            t.len[t.count] = n;
            t.val[t.count] = val;
            t.count += 1;
            i += n;
            done = until_closed & opened & (depth == 0);
        }
    }
    t
}
