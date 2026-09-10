//! The scan, without the signature. Ed25519 costs ~40s a proof, so the field-locating rules are
//! tested on their own here and the full statement is tested against real signed vectors from
//! `packages/backend/invoice-scanner/test/dueAttestation.test.ts`.

use super::{
    ADDRESS_MAX_LEN, assert_disposable, BODY_MAX_LEN, CURRENCY_KEY, IBAN_MAX_LEN,
    INSTRUCTION_ADDRESS_KEY, minor_units_at, pack_le, sole_offset, sole_offset_after, sole_value,
    to_lower, value_at,
};

global IBAN_KEY: [u8; 8] = [0x22, 0x49, 0x42, 0x41, 0x4e, 0x22, 0x3a, 0x22];
global IBAN_REFUSAL: str<39> = "the body does not name exactly one IBAN";
global ADDRESS_KEY: [u8; 11] = [0x22, 0x61, 0x64, 0x64, 0x72, 0x65, 0x73, 0x73, 0x22, 0x3a, 0x22];

/// The instruction block DUE serialises for a crypto-funded transfer, and the payer's own wallet
/// above it. Both spell `"address":"`, which is the whole reason the key is a path.
fn two_addresses<let N: u32>(instructions: [u8; N]) -> BoundedVec<u8, BODY_MAX_LEN> {
    let mut vec: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
    vec.extend_from_array(
        "{\"source\":{\"details\":{\"address\":\"0xdeadBeef00000000000000000000000000000001\",\"schema\":\"evm\"}},"
            .as_bytes(),
    );
    vec.extend_from_array(instructions);
    vec.extend_from_array("}".as_bytes());
    vec
}

global FUNDING: [u8; 134] = "\"transferInstructions\":{\"details\":{\"address\":\"0x497aCEa602Ef2C0f80a229F963a2335fA4A6AAbF\",\"schema\":\"evm\"},\"kind\":\"disposable_account\"}"
    .as_bytes();

/// The refusal `main` passes, so a case here fails the way the statement does.
fn address_offset(vec: BoundedVec<u8, BODY_MAX_LEN>) -> u32 {
    sole_offset(
        vec,
        INSTRUCTION_ADDRESS_KEY,
        "the body does not name exactly one deposit address",
    )
}

fn body<let N: u32>(bytes: [u8; N]) -> BoundedVec<u8, BODY_MAX_LEN> {
    let mut vec: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
    vec.extend_from_array(bytes);
    vec
}

fn text<let N: u32, let MAX: u32>(bytes: [u8; N]) -> [u8; MAX] {
    let mut out: [u8; MAX] = [0; MAX];
    for i in 0..N {
        out[i] = bytes[i];
    }
    out
}

#[test]
// A key at offset 0 is the case a scan loses when a guard eats the first position. It cannot occur
// in a real event, whose first byte is `{`, but losing it means the loop is off by one everywhere.
fn finds_a_key_at_offset_zero() {
    let vec = body("\"IBAN\":\"DE89370400440532013000\"".as_bytes());
    assert(sole_offset(vec, IBAN_KEY, IBAN_REFUSAL) == 0);

    let (value, len) = sole_value::<8, IBAN_MAX_LEN, _>(vec, IBAN_KEY, IBAN_REFUSAL);
    assert(len == 22);
    assert(value == text("DE89370400440532013000".as_bytes()));
}

#[test]
fn finds_a_key_at_the_end_of_the_body() {
    let vec = body("{\"a\":1,\"IBAN\":\"GB33BUKB20201555555555\"}".as_bytes());
    let (value, len) = sole_value::<8, IBAN_MAX_LEN, _>(vec, IBAN_KEY, IBAN_REFUSAL);
    assert(len == 22);
    assert(value == text("GB33BUKB20201555555555".as_bytes()));
}

#[test]
fn reads_the_deposit_address() {
    let vec = body("{\"details\":{\"schema\":\"evm\",\"address\":\"0x2Fdb8B341f6c26Ee\"}}".as_bytes());
    let (value, len) = sole_value::<11, ADDRESS_MAX_LEN, _>(vec, ADDRESS_KEY, "no sole address");
    assert(len == 18);
    assert(value == text("0x2Fdb8B341f6c26Ee".as_bytes()));
}

#[test]
// `"bankAddress":"` ends in the same bytes as `"address":"` but for the opening quote, which is
// why the key carries one. Without it a SWIFT recipient's bank address would be a second match.
fn does_not_match_inside_a_longer_name() {
    let vec = body(
        "{\"bankAddress\":\"Frankfurt\",\"address\":\"0xabc123\"}".as_bytes(),
    );
    let (value, len) = sole_value::<11, ADDRESS_MAX_LEN, _>(vec, ADDRESS_KEY, "no sole address");
    assert(len == 8);
    assert(value == text("0xabc123".as_bytes()));
}

#[test(should_fail_with = "the body does not name exactly one IBAN")]
fn refuses_a_second_occurrence() {
    let vec = body("{\"IBAN\":\"DE89\",\"x\":{\"IBAN\":\"FR14\"}}".as_bytes());
    let _ = sole_value::<8, IBAN_MAX_LEN, _>(vec, IBAN_KEY, IBAN_REFUSAL);
}

#[test(should_fail_with = "the body does not name exactly one IBAN")]
fn refuses_a_missing_key() {
    let vec = body("{\"schema\":\"bank_us\"}".as_bytes());
    let _ = sole_value::<8, IBAN_MAX_LEN, _>(vec, IBAN_KEY, IBAN_REFUSAL);
}

#[test(should_fail_with = "value has a byte outside the charset")]
// A backslash would let an escaped quote sit inside the value and move its end. It is not
// alphanumeric, so the charset check is what closes that.
fn refuses_an_escape_in_the_value() {
    let vec = body("{\"IBAN\":\"DE89\\\"evil\"}".as_bytes());
    let _ = sole_value::<8, IBAN_MAX_LEN, _>(vec, IBAN_KEY, IBAN_REFUSAL);
}

#[test(should_fail_with = "value is empty")]
fn refuses_an_empty_value() {
    let vec = body("{\"IBAN\":\"\"}".as_bytes());
    let _ = sole_value::<8, IBAN_MAX_LEN, _>(vec, IBAN_KEY, IBAN_REFUSAL);
}

#[test(should_fail_with = "value is not terminated within its bound")]
fn refuses_a_value_over_its_bound() {
    // 35 alphanumeric bytes with the bound at 34.
    let vec = body(
        "{\"IBAN\":\"AAAAAAAAAABBBBBBBBBBCCCCCCCCCCDDDDD\"}".as_bytes(),
    );
    let _ = sole_value::<8, IBAN_MAX_LEN, _>(vec, IBAN_KEY, IBAN_REFUSAL);
}

#[test]
// A value that exactly fills the bound still terminates, so the bound is usable to its last byte.
fn accepts_a_value_that_fills_the_bound() {
    let vec = body(
        "{\"IBAN\":\"AAAAAAAAAABBBBBBBBBBCCCCCCCCCCDDDD\"}".as_bytes(),
    );
    let (_, len) = sole_value::<8, IBAN_MAX_LEN, _>(vec, IBAN_KEY, IBAN_REFUSAL);
    assert(len == 34);
}

#[test]
fn packs_little_endian_thirty_one_to_a_field() {
    let mut bytes: [u8; IBAN_MAX_LEN] = [0; IBAN_MAX_LEN];
    bytes[0] = 1;
    bytes[1] = 2;
    let fields: [Field; 2] = pack_le(bytes);
    assert(fields[0] == 1 + 2 * 256);
    assert(fields[1] == 0);

    // Byte 31 opens the second field, which is what fixes the boundary between them.
    let mut spill: [u8; IBAN_MAX_LEN] = [0; IBAN_MAX_LEN];
    spill[31] = 3;
    let spilled: [Field; 2] = pack_le(spill);
    assert(spilled[0] == 0);
    assert(spilled[1] == 3);
}

#[test]
fn lowercases_only_ascii_upper() {
    assert(to_lower(0x41) == 0x61);
    assert(to_lower(0x5a) == 0x7a);
    assert(to_lower(0x30) == 0x30);
    assert(to_lower(0x7a) == 0x7a);
}

#[test]
// Two `"address":"` keys, one answer. The path key reads the deposit address and walks past the
// payer's own wallet, which is what the bare key could only refuse over.
fn reads_the_deposit_address_past_the_senders_own() {
    let vec = two_addresses(FUNDING);
    let at = address_offset(vec);
    let (value, len) = value_at::<ADDRESS_MAX_LEN>(vec, at + INSTRUCTION_ADDRESS_KEY.len());
    assert(len == 42);
    assert(value == text("0x497aCEa602Ef2C0f80a229F963a2335fA4A6AAbF".as_bytes()));
    assert_disposable(vec, at);
}

#[test(should_fail_with = "the body does not name exactly one disposable account")]
// A kind DUE keeps an address under rather than issuing one per transfer. Nullifying that address
// would burn the account, so the read is refused before it becomes a replay bound.
fn refuses_an_address_under_another_kind() {
    let vec = two_addresses(
        "\"transferInstructions\":{\"details\":{\"address\":\"0x497aCEa602Ef2C0f80a229F963a2335fA4A6AAbF\",\"schema\":\"evm\"},\"kind\":\"treasury\"}"
            .as_bytes(),
    );
    assert_disposable(vec, address_offset(vec));
}

#[test(should_fail_with = "the deposit address is not under the disposable account")]
// One object holds the address and another holds the kind. Both scans find their key exactly once,
// and the pair still is not a disposable account.
fn refuses_a_kind_outside_the_instruction_object() {
    let mut vec: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
    vec.extend_from_array(
        "{\"transferInstructions\":{\"details\":{\"address\":\"0x497aCEa602Ef2C0f80a229F963a2335fA4A6AAbF\",\"schema\":\"evm\"}},\"pad\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\",\"other\":{\"kind\":\"disposable_account\"}}"
            .as_bytes(),
    );
    assert_disposable(vec, address_offset(vec));
}

#[test(should_fail_with = "the body does not name exactly one deposit address")]
// The fiat path carries no deposit address at all: `transferInstructions.details` holds a bank
// account, so the path key matches nothing and there is nothing to pin.
fn refuses_a_transfer_with_no_deposit_address() {
    let vec = two_addresses(
        "\"transferInstructions\":{\"details\":{\"accountNumber\":\"000026346\",\"schema\":\"bank_uk\"},\"kind\":\"details\"}"
            .as_bytes(),
    );
    let _ = address_offset(vec);
}

// ---- the amount a supplier is paid ------------------------------------------------------------

/// `"x":"<amount>"`, so the value starts where a key would leave it.
fn amount_body<let N: u32>(amount: [u8; N]) -> (BoundedVec<u8, BODY_MAX_LEN>, u32) {
    let mut out: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
    for b in [0x22, 0x78, 0x22, 0x3a, 0x22] {
        out.push(b);
    }
    let at = out.len();
    for b in amount {
        out.push(b);
    }
    out.push(0x22);
    (out, at)
}

fn minor<let N: u32>(amount: [u8; N]) -> Field {
    let (vec, at) = amount_body(amount);
    minor_units_at(vec, at)
}

#[test]
fn reads_a_two_decimal_amount() {
    // "101.95"
    assert_eq(minor([0x31, 0x30, 0x31, 0x2e, 0x39, 0x35]), 10195);
}

/// Fewer decimals than the currency has are scaled up, never taken as written.
#[test]
fn scales_a_shorter_amount_up() {
    // "101.9" and "100"
    assert_eq(minor([0x31, 0x30, 0x31, 0x2e, 0x39]), 10190);
    assert_eq(minor([0x31, 0x30, 0x30]), 10000);
}

#[test]
fn reads_an_amount_under_one_unit() {
    // "0.07"
    assert_eq(minor([0x30, 0x2e, 0x30, 0x37]), 7);
}

/// Truncating here would publish a number the supplier is not paid, so it refuses instead.
#[test(should_fail_with = "an amount carries more decimals than the currency has")]
fn refuses_more_decimals_than_the_currency_has() {
    // "1.234"
    let _ = minor([0x31, 0x2e, 0x32, 0x33, 0x34]);
}

#[test(should_fail_with = "an amount carries more than one point")]
fn refuses_two_points() {
    // "1.2.3"
    let _ = minor([0x31, 0x2e, 0x32, 0x2e, 0x33]);
}

#[test(should_fail_with = "an amount is digits and at most one point")]
fn refuses_a_byte_that_is_not_a_digit() {
    // "1,95", the comma a European locale would write
    let _ = minor([0x31, 0x2c, 0x39, 0x35]);
}

// ---- the currency of that amount ---------------------------------------------------------------

/// A source currency and a destination one, which is why the key cannot be read from the body.
fn two_currencies() -> BoundedVec<u8, BODY_MAX_LEN> {
    let mut out: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
    for b in [0x7b, 0x22, 0x73, 0x22, 0x3a, 0x7b] {
        out.push(b);
    }
    for b in CURRENCY_KEY {
        out.push(b);
    }
    for b in [0x55, 0x53, 0x44, 0x22, 0x7d, 0x2c] {
        out.push(b);
    }
    for b in [0x22, 0x64, 0x22, 0x3a, 0x7b] {
        out.push(b);
    }
    for b in CURRENCY_KEY {
        out.push(b);
    }
    for b in [0x45, 0x55, 0x52, 0x22, 0x7d] {
        out.push(b);
    }
    out
}

/// Where the destination object starts: the source object and its currency, then the comma.
global DESTINATION_AT: u32 = 6 + 12 + 6;

#[test]
fn reads_the_currency_past_the_sources_own() {
    let vec = two_currencies();
    let at = sole_offset_after(vec, CURRENCY_KEY, DESTINATION_AT, "one currency");
    let (bytes, len): ([u8; 3], u32) = value_at(vec, at + CURRENCY_KEY.len());
    assert_eq(len, 3);
    assert_eq(bytes, [0x45, 0x55, 0x52]);
}

/// Scoped uniqueness, not none: a further occurrence past the destination is still a choice, and a
/// choice is what this refuses.
#[test(should_fail_with = "one currency")]
fn refuses_a_second_currency_past_the_destination() {
    let mut vec = two_currencies();
    for b in CURRENCY_KEY {
        vec.push(b);
    }
    for b in [0x47, 0x42, 0x50, 0x22] {
        vec.push(b);
    }
    let _ = sole_offset_after(vec, CURRENCY_KEY, DESTINATION_AT, "one currency");
}
