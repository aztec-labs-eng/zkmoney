//! Agreement with `invoice-scanner/src/pay/{fields,payoutAttestation}.ts` on worked vectors.
//!
//! Every expected value below was printed by that TypeScript. Two sides that pack the same string
//! into different slots produce two numbers the escrow reports as a proof mismatch, so the vectors
//! are committed rather than rediscovered.

use crate::hash::{
    deposit_address_hash, field_from_hex, pack_address, pack_le, payout_commitment, sealed,
    separator,
};
use crate::{ADDRESS_MAX_LEN, INTENT_ID_MAX_LEN, REFERENCE_LEN};

/// `ibanHash("DE89370400440532013000")`.
global IBAN_HASH: Field = 0x25e702fbabdc50820331db210dec66c390a1cc68aef59ac9164517b053cb4945;
/// `payoutCommitment("intent-nordwind", { iban: "DE89370400440532013000" })`.
global COMMITMENT: Field = 0x1fc858095a00f0fab2f236bd99b654a498da19b4d783020a298bb291c03478b3;

fn intent() -> BoundedVec<u8, INTENT_ID_MAX_LEN> {
    BoundedVec::from_array("intent-nordwind".as_bytes())
}

/// The lowercase of a checksummed address, which is the form the service hashes.
fn address() -> BoundedVec<u8, ADDRESS_MAX_LEN> {
    BoundedVec::from_array("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984".as_bytes())
}

#[test]
fn separators_match_the_service() {
    assert_eq(separator("eip/iban".as_bytes()), 0x6e6162692f706965);
    assert_eq(separator("eip/payout".as_bytes()), 0x74756f7961702f706965);
    assert_eq(separator("eip/deposit".as_bytes()), 0x7469736f7065642f706965);
}

/// The bound fixes the field count, so a short value keeps the slots a long one would fill.
#[test]
fn a_bounded_string_packs_into_the_slots_the_service_uses() {
    let packed = pack_le(sealed(intent()));
    assert_eq(packed[0], 0x646e697764726f6e2d746e65746e69);
    assert_eq(packed[1], 0);
    assert_eq(packed[2], 0);
}

#[test]
fn the_commitment_matches_the_service() {
    assert_eq(payout_commitment(intent(), IBAN_HASH), COMMITMENT);
}

/// A different intent to the same account is a different reference, which is what stops one
/// transfer standing in for another to the same supplier.
#[test]
fn the_commitment_binds_the_intent_as_well_as_the_account() {
    let other: BoundedVec<u8, INTENT_ID_MAX_LEN> = BoundedVec::from_array("intent-other".as_bytes());
    assert(payout_commitment(other, IBAN_HASH) != COMMITMENT);
    assert(payout_commitment(intent(), IBAN_HASH + 1) != COMMITMENT);
}

#[test]
fn the_deposit_address_hash_matches_the_service() {
    let packed = pack_address(address());
    assert_eq(packed[0], 0x61646235323966323637316431666235666135643538613034383966317830);
    assert_eq(packed[1], 0x3438396631303234636464);
    assert_eq(packed[2], 0);
    assert_eq(
        deposit_address_hash(address().len() as Field, packed),
        0x1eb99e4d8fae7d3bca02a4497787f43337aaf75c19bc5b27a664b0aa7e306d44,
    );
}

#[test]
fn a_reference_names_the_field_the_service_wrote() {
    let text: BoundedVec<u8, REFERENCE_LEN> = BoundedVec::from_array(
        "0x1fc858095a00f0fab2f236bd99b654a498da19b4d783020a298bb291c03478b3".as_bytes(),
    );
    assert_eq(field_from_hex(text), COMMITMENT);
}

/// The commitment plus the modulus is the same residue and a different string. Only the string the
/// service mints opens the reference.
#[test(should_fail_with = "reference is not a field element")]
fn a_reference_over_the_modulus_is_refused() {
    let text: BoundedVec<u8, REFERENCE_LEN> = BoundedVec::from_array(
        "0x502ca67c3b3291246b427c741b37ad01c10e01fd513c729b6d6da825b03478b4".as_bytes(),
    );
    let _ = field_from_hex(text);
}

#[test(should_fail_with = "reference holds a byte no lowercase hex digit may hold")]
fn an_uppercase_reference_is_refused() {
    let text: BoundedVec<u8, REFERENCE_LEN> = BoundedVec::from_array(
        "0x1FC858095A00F0FAB2F236BD99B654A498DA19B4D783020A298BB291C03478B3".as_bytes(),
    );
    let _ = field_from_hex(text);
}

#[test(should_fail_with = "reference is not a 32-byte hex field")]
fn a_short_reference_is_refused() {
    let text: BoundedVec<u8, REFERENCE_LEN> = BoundedVec::from_array("0x11b297c0".as_bytes());
    let _ = field_from_hex(text);
}
