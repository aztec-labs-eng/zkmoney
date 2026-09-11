//! The whole statement, on webhooks a committed key really signed.
//!
//! Every expected value comes from `invoice-scanner/src/pay/payoutAttestation.ts` by way of the
//! generator, so a case passing here is the circuit and the service agreeing about one delivery
//! rather than the circuit agreeing with itself.

use crate::{attest, PayoutClaim, vectors};
use crate::webhook::WebhookWitness;

fn attested(witness: WebhookWitness) -> PayoutClaim {
    attest(witness, vectors::intent_id(), vectors::IBAN_HASH)
}

fn assert_binds(claim: PayoutClaim) {
    assert_eq(claim.commitment, vectors::COMMITMENT);
    assert_eq(claim.iban_hash, vectors::IBAN_HASH);
    assert_eq(claim.deposit_address_len, vectors::ADDRESS_LEN);
    assert_eq(claim.deposit_address, vectors::ADDRESS_PACKED);
    assert_eq(claim.deposit_address_hash, vectors::ADDRESS_HASH);
    assert_eq(claim.destination_minor, vectors::DESTINATION_MINOR);
    assert_eq(claim.destination_currency, vectors::DESTINATION_CURRENCY);
    assert_eq(claim.source_amount, vectors::SOURCE_AMOUNT);
    assert_eq(claim.source_currency, vectors::SOURCE_CURRENCY);
    assert_eq(claim.source_rail, vectors::SOURCE_RAIL);
    assert(claim.bridge_key_hash != 0, "the signing key has no public name");
}

/// What Bridge asks to be sent, at the funding token's eighteen places, in its own currency and rail.
#[test]
fn the_source_amount_is_read_off_the_deposit_instructions() {
    let claim = attested(vectors::compact());
    assert_eq(claim.source_amount, vectors::FUNDED_MINOR * 10000000000000000);
    assert_eq(claim.source_currency, 0x75736463);
    assert_eq(claim.source_rail, 0x657468657265756d);
}

/// A figure at USDC's six places is read exactly, not rounded to the payee's two.
#[test]
fn a_six_place_source_amount_is_read_exactly() {
    let claim = attested(vectors::six_places());
    assert_eq(claim.source_amount, 313760001000000000000);
    assert_eq(claim.destination_minor, vectors::DESTINATION_MINOR);
}

#[test(should_fail_with = "the deposit address is not in the deposit instructions")]
fn an_address_outside_the_deposit_instructions_is_refused() {
    let _ = attested(vectors::address_outside_deposit());
}

#[test(should_fail_with = "the deposit instructions name no amount")]
fn deposit_instructions_without_an_amount_are_refused() {
    let _ = attested(vectors::no_deposit_amount());
}

#[test(should_fail_with = "the signed event must carry exactly one set of deposit instructions")]
fn a_second_set_of_deposit_instructions_is_refused() {
    let _ = attested(vectors::two_deposits());
}

#[test]
fn a_signed_event_binds_the_address_to_the_account() {
    assert_binds(attested(vectors::compact()));
}

/// Formatting is not the statement. A pretty-printed delivery proves the same thing.
#[test]
fn a_pretty_printed_event_proves_the_same_statement() {
    let compact = attested(vectors::compact());
    let pretty = attested(vectors::pretty());
    assert_binds(pretty);
    assert_eq(pretty.bridge_key_hash, compact.bridge_key_hash);
}

/// The registry admits a key by this hash, so a rotation has to be visible as a different one.
#[test]
fn a_rotated_key_has_a_different_public_name() {
    let rotated = attested(vectors::rotated());
    assert_binds(rotated);
    assert(rotated.bridge_key_hash != attested(vectors::compact()).bridge_key_hash);
}

#[test(should_fail_with = "the signed reference does not bind this invoice to this account")]
fn a_reference_minted_for_another_invoice_is_refused() {
    let _ = attested(vectors::other_invoice());
}

/// The escrow requires this to equal the invoice proof's, and it is the commitment that pins it:
/// naming a different account opens a different reference.
#[test(should_fail_with = "the signed reference does not bind this invoice to this account")]
fn another_account_under_the_same_reference_is_refused() {
    let _ = attest(
        vectors::compact(),
        vectors::intent_id(),
        vectors::IBAN_HASH + 1,
    );
}

#[test(should_fail_with = "the signed reference does not bind this invoice to this account")]
fn another_intent_under_the_same_reference_is_refused() {
    let other: BoundedVec<u8, crate::INTENT_ID_MAX_LEN> =
        BoundedVec::from_array("intent-other".as_bytes());
    let _ = attest(vectors::compact(), other, vectors::IBAN_HASH);
}

#[test(should_fail_with = "the signed event must name exactly one deposit address")]
fn a_second_deposit_address_is_refused() {
    let _ = attested(vectors::two_addresses());
}

/// A body edited after signing is what the whole scheme exists to catch.
#[test(should_fail)]
fn a_swapped_address_does_not_verify() {
    let _ = attested(vectors::swapped_address());
}

/// The funding side is a different figure in a different currency. Only the payee's is published.
#[test]
fn the_destination_amount_is_read_and_not_the_funding_amount() {
    let claim = attested(vectors::compact());
    assert_eq(claim.destination_minor, vectors::DESTINATION_MINOR);
    assert(claim.destination_minor != vectors::FUNDED_MINOR);
    assert_eq(claim.destination_currency, crate::amount::CUR_EUR);
}

/// Bridge writes `10.0` for ten, and a dollar payout is a dollar payout.
#[test]
fn a_dollar_amount_is_read_at_two_places() {
    let claim = attested(vectors::dollars());
    assert_eq(claim.destination_minor, 1000);
    assert_eq(claim.destination_currency, crate::amount::CUR_USD);
}

#[test(should_fail_with = "the signed event must carry exactly one destination")]
fn a_second_destination_is_refused() {
    let _ = attested(vectors::two_destinations());
}

#[test(should_fail_with = "the destination names no amount")]
fn a_destination_without_an_amount_is_refused() {
    let _ = attested(vectors::no_destination_amount());
}
