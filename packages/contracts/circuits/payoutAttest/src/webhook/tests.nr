//! The scan, on hand-written buffers.
//!
//! `SignedEvent` is built straight rather than through `verify_webhook`, so these cases cost no
//! RSA and can say what a malformed body does. Signature verification is exercised by the vectors
//! in `crate::tests`.

use crate::hash::sealed;
use crate::SIGNED_MAX_LEN;
use crate::webhook::{
    count_token, flat_object, lowercased, member, padded, SignedEvent, string_value,
};

fn event_of<let N: u32>(text: [u8; N]) -> SignedEvent {
    let bytes: BoundedVec<u8, SIGNED_MAX_LEN> = BoundedVec::from_array(text);
    SignedEvent { key_hash: 0, bytes: padded(sealed(bytes)), len: bytes.len() }
}

fn address_of(event: SignedEvent) -> BoundedVec<u8, 32> {
    let key = "\"to_address\":".as_bytes();
    let (count, at) = count_token(event, key);
    assert_eq(count, 1);
    string_value(event, at + key.len())
}

fn text(value: BoundedVec<u8, 32>) -> [u8; 32] {
    value.storage()
}

/// The first field of a buffer is a field like any other. A guard that consumes the token's own
/// starting offset makes a value at zero invisible, and a body whose first key is the one being
/// read would then bind whatever came next.
#[test]
fn a_key_at_offset_zero_is_found() {
    let event = event_of(
        "\"to_address\":\"0xfeed\",\"state\":\"awaiting_funds\"}".as_bytes(),
    );
    let value = address_of(event);
    assert_eq(value.len(), 6);
    assert_eq(text(value)[0], 0x30);
    assert_eq(text(value)[5], 0x64);
}

#[test]
fn a_key_at_the_very_end_is_found() {
    let event = event_of("{\"id\":\"tr_1\",\"to_address\":\"0xfeed\"}".as_bytes());
    assert_eq(address_of(event).len(), 6);
}

#[test]
fn whitespace_between_the_colon_and_the_value_is_skipped() {
    let event = event_of("{\n  \"to_address\": \"0xfeed\"\n}".as_bytes());
    assert_eq(address_of(event).len(), 6);
}

/// Two addresses in one signed event is a body this circuit will not choose between.
#[test]
fn a_repeated_key_is_counted() {
    let event = event_of("{\"to_address\":\"0xfeed\",\"b\":{\"to_address\":\"0xdead\"}}".as_bytes());
    let (count, _) = count_token(event, "\"to_address\":".as_bytes());
    assert_eq(count, 2);
}

#[test]
fn an_absent_key_is_counted() {
    let event = event_of("{\"id\":\"tr_1\"}".as_bytes());
    let (count, _) = count_token(event, "\"to_address\":".as_bytes());
    assert_eq(count, 0);
}

/// The token has to be the whole key. A longer name that ends in the same bytes is a different key.
#[test]
fn a_key_the_token_is_only_a_suffix_of_is_not_a_match() {
    let event = event_of("{\"source_to_address\":\"0xfeed\"}".as_bytes());
    let (count, _) = count_token(event, "\"to_address\":".as_bytes());
    assert_eq(count, 0);
}

/// Bytes past the signed length are the prover's; sealing them is what stops a token planted there
/// from counting.
#[test]
fn bytes_past_the_signed_length_hold_nothing() {
    let mut event = event_of("{\"to_address\":\"0xfeed\"}".as_bytes());
    event.bytes[event.len] = 0x22;
    event.len = 5;
    let (count, _) = count_token(event, "\"to_address\":".as_bytes());
    assert_eq(count, 0);
}

#[test(should_fail_with = "value is not a JSON string")]
fn a_value_that_is_not_a_string_is_refused() {
    let event = event_of("{\"to_address\":null}".as_bytes());
    let _ = address_of(event);
}

#[test(should_fail_with = "value carries an escape")]
fn an_escaped_value_is_refused() {
    let event = event_of("{\"to_address\":\"0x\\u0066eed\"}".as_bytes());
    let _ = address_of(event);
}

/// The closing quote of a value that exactly fills the bound sits one byte past it, so a scan that
/// only ever looks inside the bound reads a full-width value as unterminated.
#[test]
fn a_value_that_exactly_fills_the_bound_is_read() {
    let event = event_of(
        "{\"to_address\":\"0x0123456789abcdef0123456789abcd\"}".as_bytes(),
    );
    assert_eq(address_of(event).len(), 32);
}

#[test(should_fail_with = "value runs past its bound")]
fn a_value_with_no_closing_quote_is_refused() {
    let event = event_of("{\"to_address\":\"0xfeed".as_bytes());
    let _ = address_of(event);
}

#[test(should_fail_with = "value is empty")]
fn an_empty_value_is_refused() {
    let event = event_of("{\"to_address\":\"\"}".as_bytes());
    let _ = address_of(event);
}

#[test]
fn an_address_is_read_as_the_service_hashes_it() {
    let event = event_of("{\"to_address\":\"0xFeEd\"}".as_bytes());
    let value = lowercased(address_of(event));
    assert_eq(text(value)[2], 0x66);
    assert_eq(text(value)[3], 0x65);
}

/// The destination read: the object after the key, and the first `"amount":` inside it.
fn destination_amount(event: SignedEvent) -> BoundedVec<u8, 20> {
    let key = "\"destination\":".as_bytes();
    let (count, at) = count_token(event, key);
    assert_eq(count, 1);
    let object = flat_object(event, at + key.len());
    let amount_key = "\"amount\":".as_bytes();
    let (found, amount_at) = member(object, amount_key);
    assert(found, "the destination names no amount");
    string_value(event, amount_at + amount_key.len())
}

/// `"amount":` at the top of the event is the funding side. The member is the one under the key.
#[test]
fn a_member_is_read_from_inside_the_object_and_not_before_it() {
    let event = event_of(
        "{\"amount\":\"339.16\",\"destination\":{\"currency\":\"eur\",\"amount\":\"312.40\"},\"x\":1}"
            .as_bytes(),
    );
    let value = destination_amount(event);
    assert_eq(value.len(), 6);
    assert_eq(text20(value)[0], 0x33);
    assert_eq(text20(value)[5], 0x30);
}

/// A key after the closing brace belongs to the next object, however close it sits.
#[test(should_fail_with = "the destination names no amount")]
fn a_member_past_the_closing_brace_is_not_read() {
    let event = event_of("{\"destination\":{\"currency\":\"eur\"},\"amount\":\"312.40\"}".as_bytes());
    let _ = destination_amount(event);
}

#[test]
fn a_pretty_printed_object_is_read() {
    let event = event_of(
        "{\n  \"destination\": {\n    \"currency\": \"eur\",\n    \"amount\": \"5\"\n  }\n}"
            .as_bytes(),
    );
    assert_eq(destination_amount(event).len(), 1);
}

#[test]
fn an_object_whose_last_member_ends_at_the_brace_is_read() {
    let event = event_of("{\"destination\":{\"amount\":\"1\"}}".as_bytes());
    assert_eq(destination_amount(event).len(), 1);
}

#[test(should_fail_with = "object holds a nested object")]
fn a_nested_object_is_refused() {
    let event = event_of("{\"destination\":{\"bank\":{\"amount\":\"1\"},\"amount\":\"2\"}}"
        .as_bytes());
    let _ = destination_amount(event);
}

#[test(should_fail_with = "value is not a JSON object")]
fn a_destination_that_is_not_an_object_is_refused() {
    let event = event_of("{\"destination\":null}".as_bytes());
    let _ = destination_amount(event);
}

#[test(should_fail_with = "object runs past its bound")]
fn an_unclosed_object_is_refused() {
    let event = event_of("{\"destination\":{\"amount\":\"1\"".as_bytes());
    let _ = destination_amount(event);
}

#[test]
fn a_second_destination_is_counted() {
    let event = event_of(
        "{\"destination\":{\"amount\":\"1\"},\"changes\":{\"destination\":{\"amount\":\"2\"}}}"
            .as_bytes(),
    );
    let (count, _) = count_token(event, "\"destination\":".as_bytes());
    assert_eq(count, 2);
}

fn text20(value: BoundedVec<u8, 20>) -> [u8; 20] {
    value.storage()
}
