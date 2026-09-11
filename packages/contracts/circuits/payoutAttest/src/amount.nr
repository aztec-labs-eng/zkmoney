//! What the transfer delivers, as the leaves would write it: minor units, and an ISO-4217 code.
//!
//! Bridge writes the destination amount as a decimal string and the currency in lowercase. The
//! invoice leaves publish a figure as minor units beside its code packed big-endian, so a payout
//! that can be held to an invoice has to say the same two numbers the same way. Only the three
//! codes the leaves' sweep reads are accepted, and all three carry two places.

mod tests;

global DOT: u8 = 0x2e;

/// ISO-4217 codes packed big-endian, as `invoice_leaf::sweep` packs a figure's.
pub global CUR_GBP: Field = 0x474250;
pub global CUR_USD: Field = 0x555344;
pub global CUR_EUR: Field = 0x455552;

/// Minor units of a decimal string at two places. `10`, `10.0`, `10.00` and `10.000` are one
/// amount; a non-zero digit past the second place is a refusal, since no minor unit carries it.
pub fn minor_units<let MAX: u32>(text: BoundedVec<u8, MAX>) -> Field {
    let bytes = text.storage();
    let mut whole: Field = 0;
    let mut fraction: Field = 0;
    let mut places: u32 = 0;
    let mut digits: u32 = 0;
    let mut dotted = false;
    let mut inside = true;
    for i in 0..MAX {
        inside = inside & (i != text.len());
        let byte = bytes[i];
        if inside {
            if byte == DOT {
                assert(!dotted, "amount has two points");
                assert(digits != 0, "amount has no whole part");
                dotted = true;
            } else {
                assert((byte >= 0x30) & (byte <= 0x39), "amount is not a decimal");
                let digit = (byte - 0x30) as Field;
                if dotted {
                    if places < 2 {
                        fraction = fraction * 10 + digit;
                    } else {
                        assert(digit == 0, "amount is finer than minor units");
                    }
                    places += 1;
                } else {
                    whole = whole * 10 + digit;
                    digits += 1;
                }
            }
        }
    }
    assert(digits != 0, "amount has no whole part");
    assert(!dotted | (places != 0), "amount ends in a point");
    let scaled = if places == 1 { fraction * 10 } else { fraction };
    whole * 100 + scaled
}

/// Base units of a decimal string at `PLACES` places: Bridge's source amount, in the funding token.
pub fn base_units<let MAX: u32, let PLACES: u32>(text: BoundedVec<u8, MAX>) -> Field {
    let bytes = text.storage();
    let mut whole: Field = 0;
    let mut fraction: Field = 0;
    let mut places: u32 = 0;
    let mut digits: u32 = 0;
    let mut dotted = false;
    let mut inside = true;
    for i in 0..MAX {
        inside = inside & (i != text.len());
        let byte = bytes[i];
        if inside {
            if byte == DOT {
                assert(!dotted, "amount has two points");
                assert(digits != 0, "amount has no whole part");
                dotted = true;
            } else {
                assert((byte >= 0x30) & (byte <= 0x39), "amount is not a decimal");
                let digit = (byte - 0x30) as Field;
                if dotted {
                    if places < PLACES {
                        fraction = fraction * 10 + digit;
                    } else {
                        assert(digit == 0, "amount is finer than base units");
                    }
                    places += 1;
                } else {
                    whole = whole * 10 + digit;
                    digits += 1;
                }
            }
        }
    }
    assert(digits != 0, "amount has no whole part");
    assert(!dotted | (places != 0), "amount ends in a point");
    let mut unit: Field = 1;
    let mut pad: Field = 1;
    for i in 0..PLACES {
        unit *= 10;
        if i >= places {
            pad *= 10;
        }
    }
    whole * unit + fraction * pad
}

/// A short code lowercased and packed big-endian: `usdc`, `ethereum`.
pub fn lower_code<let MAX: u32>(text: BoundedVec<u8, MAX>) -> Field {
    std::static_assert(MAX <= 31, "a code is one field");
    let bytes = text.storage();
    let mut packed: Field = 0;
    for i in 0..MAX {
        if i < text.len() {
            let byte = bytes[i];
            let lower = if (byte >= 0x41) & (byte <= 0x5a) {
                byte + 32
            } else {
                byte
            };
            packed = packed * 256 + lower as Field;
        }
    }
    packed
}

/// A three-letter code, packed big-endian in upper case. Bridge writes `eur`; the leaves read `EUR`.
pub fn currency_code(text: BoundedVec<u8, 3>) -> Field {
    assert(text.len() == 3, "currency is not a three-letter code");
    let bytes = text.storage();
    let mut packed: Field = 0;
    for i in 0..3 {
        let byte = bytes[i];
        let upper = if (byte >= 0x61) & (byte <= 0x7a) {
            byte - 32
        } else {
            byte
        };
        packed = packed * 256 + upper as Field;
    }
    assert(
        (packed == CUR_GBP) | (packed == CUR_USD) | (packed == CUR_EUR),
        "currency is not one the leaves read",
    );
    packed
}
