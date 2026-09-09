//! ISO 13616: what makes a run of characters an account number rather than a run of characters.
//!
//! The check digits are why the IBAN is the field a payout can be read from an invoice at all. A
//! misread is self-detecting, so the failure mode of a bad scan is a refusal rather than money at
//! the wrong bank. `parseIban` in `packages/mail-core/src/payout.ts` is the reference, and the
//! country table is its table: the country's own fixed length is what ends a number written into a
//! line of prose, where nothing else delimits one.

use crate::bytes::{is_digit, is_upper};
use crate::{IBAN_MAX_LEN, hash::iban_hash};

global NUM_COUNTRIES: u32 = 35;

/// SEPA, which is the rail. A country outside it is not payable by this route in any case.
/// Two-letter codes packed big-endian, with the total length ISO 13616 fixes for each.
global COUNTRY_CODE: [u32; NUM_COUNTRIES] = [
    0x4154, 0x4245, 0x4247, 0x4348, 0x4359, 0x435a, 0x4445, 0x444b, 0x4545, 0x4553, 0x4649, 0x4652,
    0x4742, 0x4752, 0x4852, 0x4855, 0x4945, 0x4953, 0x4954, 0x4c49, 0x4c54, 0x4c55, 0x4c56, 0x4d43,
    0x4d54, 0x4e4c, 0x4e4f, 0x504c, 0x5054, 0x524f, 0x5345, 0x5349, 0x534b, 0x534d, 0x5641,
];
global COUNTRY_LEN: [u32; NUM_COUNTRIES] = [
    20, 16, 22, 21, 28, 24, 22, 18, 20, 24, 18, 27, 22, 27, 21, 28, 22, 26, 27, 21, 20, 20, 21, 27,
    31, 18, 15, 28, 25, 24, 24, 19, 24, 27, 22,
];

/// The length ISO 13616 fixes for a country, and whether the rail knows it at all.
pub fn country_length(c0: u8, c1: u8) -> (bool, u32) {
    let code = c0 as u32 * 256 + c1 as u32;
    let mut known = false;
    let mut len: u32 = 0;
    for i in 0..NUM_COUNTRIES {
        let hit = code == COUNTRY_CODE[i];
        known = known | hit;
        len = if hit { COUNTRY_LEN[i] } else { len };
    }
    (known, len)
}

/// ISO 13616 mod-97: move the first four characters to the end, letters to digits, remainder 1.
///
/// `chars` is zero past `len`, and a byte that is neither a digit nor an upper-case letter
/// contributes zero, so the loop bound may run past the value without the arithmetic underflowing.
pub fn mod97(chars: [u8; IBAN_MAX_LEN], len: u32) -> u32 {
    let mut rem: u32 = 0;
    for i in 0..IBAN_MAX_LEN {
        if (i >= 4) & (i < len) {
            rem = absorb(rem, chars[i]);
        }
    }
    for i in 0..4 {
        rem = absorb(rem, chars[i]);
    }
    rem
}

/// One character into the running remainder. A letter is two digits, `A` being 10.
fn absorb(rem: u32, c: u8) -> u32 {
    let letter = is_upper(c);
    let base: u32 = if letter { 55 } else { 48 };
    // Selected before the subtraction, so a byte in neither class contributes zero instead of
    // wrapping an unsigned difference.
    let raw: u32 = if letter | is_digit(c) { c as u32 } else { base };
    let value = raw - base;

    // Held in `10 ..= 35` for both classes so the tens digit is a comparison rather than a division.
    let held = if letter { value } else { value + 10 };
    let tens = if held >= 30 {
        3
    } else if held >= 20 {
        2
    } else {
        1
    };
    let units = held - tens * 10;

    let first = (rem * 10 + (if letter { tens } else { value })) % 97;
    let second = (first * 10 + units) % 97;
    if letter {
        second
    } else {
        first
    }
}

/// The IBAN at the head of a collected run, as `iban_hash`, or zero when the run holds none.
///
/// `chars` is the run with its spaces and hyphens already dropped and its letters upper-cased —
/// `ibanPrefix`'s packing — and `count` is how many characters of it are real. The country's own
/// length is what says where the number ends, so text following it in the same run is never read as
/// part of it.
pub fn iban_of(chars: [u8; IBAN_MAX_LEN], count: u32) -> Field {
    let (known, len) = country_length(chars[0], chars[1]);

    let mut value = chars;
    for i in 0..IBAN_MAX_LEN {
        if i >= len {
            value[i] = 0;
        }
    }

    let shape = is_upper(chars[0])
        & is_upper(chars[1])
        & is_digit(chars[2])
        & is_digit(chars[3]);
    let ok = known & (count >= len) & shape & (mod97(value, len) == 1);

    if ok {
        iban_hash(value, len)
    } else {
        0
    }
}
