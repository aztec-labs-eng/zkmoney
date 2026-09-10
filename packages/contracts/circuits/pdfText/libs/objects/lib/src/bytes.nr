//! Byte classes the object grammar asks about, each one table read.

comptime fn table<T>(f: fn(u8) -> T, zero: T) -> [T; 256] {
    let mut t = [zero; 256];
    for c in 0..256 {
        t[c] = f(c as u8);
    }
    t
}

pub fn is_digit(c: u8) -> bool {
    (c >= 48) & (c <= 57)
}

pub global DIGIT: [bool; 256] = comptime { table(is_digit, false) };

/// PDF white space, plus the zero a read past the source returns.
fn is_space(c: u8) -> bool {
    (c == 32) | (c == 0) | (c == 9) | (c == 10) | (c == 12) | (c == 13)
}

pub global SPACE: [bool; 256] = comptime { table(is_space, false) };

fn is_delim(c: u8) -> bool {
    (c == 40)
        | (c == 41)
        | (c == 60)
        | (c == 62)
        | (c == 91)
        | (c == 93)
        | (c == 123)
        | (c == 125)
        | (c == 47)
        | (c == 37)
}

/// A byte a name or bare keyword keeps.
fn is_regular(c: u8) -> bool {
    !is_space(c) & !is_delim(c)
}

pub global REGULAR: [bool; 256] = comptime { table(is_regular, false) };

fn is_alpha(c: u8) -> bool {
    ((c >= 65) & (c <= 90)) | ((c >= 97) & (c <= 122))
}

pub global ALPHA: [bool; 256] = comptime { table(is_alpha, false) };

fn is_num_byte(c: u8) -> bool {
    is_digit(c) | (c == 45) | (c == 43) | (c == 46)
}

pub global NUM_BYTE: [bool; 256] = comptime { table(is_num_byte, false) };

fn is_hex(c: u8) -> bool {
    is_digit(c) | ((c >= 65) & (c <= 70)) | ((c >= 97) & (c <= 102))
}

pub global HEX_OK: [bool; 256] = comptime { table(is_hex, false) };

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

pub global HEX_VAL: [u8; 256] = comptime { table(hex_digit, 0) };

/// Bytes a packed name or keyword keeps. Above this a name saturates and matches nothing.
pub global PACK_MAX: u32 = 31;

/// Pack a string constant the way the scanners pack a token, for the key and keyword tables.
pub comptime fn pack<let N: u32>(s: str<N>) -> Field {
    let b = s.as_bytes();
    let mut acc: Field = 0;
    for i in 0..N {
        acc = acc * 256 + b[i] as Field;
    }
    acc
}

/// Read a run of ASCII digits from `at`, up to `MAX` of them. Returns the value and the count.
///
/// Stops at the first non-digit. A run longer than `MAX` is refused rather than truncated.
pub fn digits<let N: u32, let MAX: u32>(bytes: [u8; N], at: u32, live: bool) -> (u32, u32) {
    let mut value: u32 = 0;
    let mut count: u32 = 0;
    let mut open = true;
    for i in 0..MAX {
        let c = bytes[at + i];
        let d = DIGIT[c as u32];
        open = open & d;
        if open {
            value = value * 10 + (c as u32 - 48);
            count += 1;
        }
    }
    assert(!live | !(open & DIGIT[bytes[at + MAX] as u32]), "number is longer than the reader holds");
    (value, count)
}
