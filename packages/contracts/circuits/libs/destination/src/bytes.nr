//! Byte classes the scan tests, over the eight-bit characters the body is read as.

pub fn is_digit(c: u8) -> bool {
    (c >= 48) & (c <= 57)
}

pub fn is_upper(c: u8) -> bool {
    (c >= 65) & (c <= 90)
}

pub fn is_alpha(c: u8) -> bool {
    is_upper(c) | ((c >= 97) & (c <= 122))
}

pub fn is_alnum(c: u8) -> bool {
    is_digit(c) | is_alpha(c)
}

/// Space or tab. The labels are matched along a line, so a newline ends a value rather than sitting
/// inside one.
pub fn is_blank(c: u8) -> bool {
    (c == 32) | (c == 9)
}

pub fn lower(c: u8) -> u8 {
    if is_upper(c) {
        c + 32
    } else {
        c
    }
}

pub fn upper(c: u8) -> u8 {
    if (c >= 97) & (c <= 122) {
        c - 32
    } else {
        c
    }
}
