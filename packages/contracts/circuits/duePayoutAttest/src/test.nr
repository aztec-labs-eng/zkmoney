//! The scan, without the signature. Ed25519 costs ~40s a proof, so the field-locating rules are
//! tested on their own here and the full statement is tested against real signed vectors from
//! `packages/backend/invoice-scanner/test/dueAttestation.test.ts`.

use super::{BODY_MAX_LEN, IBAN_MAX_LEN, ADDRESS_MAX_LEN, sole_offset, sole_value, pack_le, to_lower};

global IBAN_KEY: [u8; 8] = [0x22, 0x49, 0x42, 0x41, 0x4e, 0x22, 0x3a, 0x22];
global ADDRESS_KEY: [u8; 11] = [0x22, 0x61, 0x64, 0x64, 0x72, 0x65, 0x73, 0x73, 0x22, 0x3a, 0x22];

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
    assert(sole_offset(vec, IBAN_KEY) == 0);

    let (value, len) = sole_value::<8, IBAN_MAX_LEN>(vec, IBAN_KEY);
    assert(len == 22);
    assert(value == text("DE89370400440532013000".as_bytes()));
}

#[test]
fn finds_a_key_at_the_end_of_the_body() {
    let vec = body("{\"a\":1,\"IBAN\":\"GB33BUKB20201555555555\"}".as_bytes());
    let (value, len) = sole_value::<8, IBAN_MAX_LEN>(vec, IBAN_KEY);
    assert(len == 22);
    assert(value == text("GB33BUKB20201555555555".as_bytes()));
}

#[test]
fn reads_the_funding_address() {
    let vec =
        body("{\"details\":{\"schema\":\"evm\",\"address\":\"0x2Fdb8B341f6c26Ee\"}}".as_bytes());
    let (value, len) = sole_value::<11, ADDRESS_MAX_LEN>(vec, ADDRESS_KEY);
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
    let (value, len) = sole_value::<11, ADDRESS_MAX_LEN>(vec, ADDRESS_KEY);
    assert(len == 8);
    assert(value == text("0xabc123".as_bytes()));
}

#[test(should_fail_with = "key does not occur exactly once in the signed body")]
fn refuses_a_second_occurrence() {
    let vec = body("{\"IBAN\":\"DE89\",\"x\":{\"IBAN\":\"FR14\"}}".as_bytes());
    let _ = sole_value::<8, IBAN_MAX_LEN>(vec, IBAN_KEY);
}

#[test(should_fail_with = "key does not occur exactly once in the signed body")]
fn refuses_a_missing_key() {
    let vec = body("{\"schema\":\"bank_us\"}".as_bytes());
    let _ = sole_value::<8, IBAN_MAX_LEN>(vec, IBAN_KEY);
}

#[test(should_fail_with = "value has a byte outside the charset")]
// A backslash would let an escaped quote sit inside the value and move its end. It is not
// alphanumeric, so the charset check is what closes that.
fn refuses_an_escape_in_the_value() {
    let vec = body("{\"IBAN\":\"DE89\\\"evil\"}".as_bytes());
    let _ = sole_value::<8, IBAN_MAX_LEN>(vec, IBAN_KEY);
}

#[test(should_fail_with = "value is empty")]
fn refuses_an_empty_value() {
    let vec = body("{\"IBAN\":\"\"}".as_bytes());
    let _ = sole_value::<8, IBAN_MAX_LEN>(vec, IBAN_KEY);
}

#[test(should_fail_with = "value is not terminated within its bound")]
fn refuses_a_value_over_its_bound() {
    // 35 alphanumeric bytes with the bound at 34.
    let vec = body("{\"IBAN\":\"AAAAAAAAAABBBBBBBBBBCCCCCCCCCCDDDDD\"}".as_bytes());
    let _ = sole_value::<8, IBAN_MAX_LEN>(vec, IBAN_KEY);
}

#[test]
// A value that exactly fills the bound still terminates, so the bound is usable to its last byte.
fn accepts_a_value_that_fills_the_bound() {
    let vec = body("{\"IBAN\":\"AAAAAAAAAABBBBBBBBBBCCCCCCCCCCDDDD\"}".as_bytes());
    let (_, len) = sole_value::<8, IBAN_MAX_LEN>(vec, IBAN_KEY);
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
