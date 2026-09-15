//! The currency alphabet the sweep reads, and the mask a range publishes over it.
//!
//! A leaf reports every mark it sees on a word boundary, beside a figure or not, as one bit per
//! currency. The folds OR the bits, so the root holds the set of currencies the whole document
//! names, which is what the escrow reads a bare figure's currency from.

/// ISO-4217 codes packed big-endian.
pub global CUR_GBP: Field = 0x474250;
pub global CUR_USD: Field = 0x555344;
pub global CUR_EUR: Field = 0x455552;

pub global MASK_GBP: u8 = 1;
pub global MASK_USD: u8 = 2;
pub global MASK_EUR: u8 = 4;
/// One past the widest mask, for range checks.
pub global MASK_END: u8 = 8;

/// The code a mask names, or zero unless exactly one bit is set.
pub fn single_currency(mask: u8) -> Field {
    if mask == MASK_GBP {
        CUR_GBP
    } else if mask == MASK_USD {
        CUR_USD
    } else if mask == MASK_EUR {
        CUR_EUR
    } else {
        0
    }
}

mod tests {
    use super::{CUR_EUR, CUR_GBP, CUR_USD, MASK_EUR, MASK_GBP, MASK_USD, single_currency};

    #[test]
    fn one_bit_names_its_code_and_any_other_mask_names_none() {
        assert_eq(single_currency(MASK_GBP), CUR_GBP);
        assert_eq(single_currency(MASK_USD), CUR_USD);
        assert_eq(single_currency(MASK_EUR), CUR_EUR);
        assert_eq(single_currency(0), 0);
        assert_eq(single_currency(MASK_GBP | MASK_EUR), 0);
        assert_eq(single_currency(7), 0);
    }
}
