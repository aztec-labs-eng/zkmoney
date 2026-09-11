use crate::amount::{CUR_EUR, CUR_GBP, CUR_USD, currency_code, minor_units};

fn amount<let N: u32>(text: str<N>) -> Field {
    let v: BoundedVec<u8, 20> = BoundedVec::from_array(text.as_bytes());
    minor_units(v)
}

fn code<let N: u32>(text: str<N>) -> Field {
    let v: BoundedVec<u8, 3> = BoundedVec::from_array(text.as_bytes());
    currency_code(v)
}

#[test]
fn a_decimal_is_read_at_two_places() {
    assert_eq(amount("312.40"), 31240);
    assert_eq(amount("287.85"), 28785);
    assert_eq(amount("0.05"), 5);
}

/// Bridge writes `10.0` for ten. The three spellings are one amount.
#[test]
fn trailing_zeros_do_not_change_the_amount() {
    assert_eq(amount("10"), 1000);
    assert_eq(amount("10.0"), 1000);
    assert_eq(amount("10.00"), 1000);
    assert_eq(amount("10.5"), 1050);
    assert_eq(amount("10.500"), 1050);
}

#[test]
fn a_value_that_fills_the_bound_is_read() {
    assert_eq(amount("12345678901234567.89"), 1234567890123456789);
}

#[test(should_fail_with = "amount is finer than minor units")]
fn a_third_place_is_refused() {
    let _ = amount("10.505");
}

#[test(should_fail_with = "amount is not a decimal")]
fn a_letter_is_refused() {
    let _ = amount("1O.00");
}

#[test(should_fail_with = "amount is not a decimal")]
fn a_sign_is_refused() {
    let _ = amount("-10.00");
}

#[test(should_fail_with = "amount has two points")]
fn two_points_are_refused() {
    let _ = amount("1.0.0");
}

#[test(should_fail_with = "amount has no whole part")]
fn a_leading_point_is_refused() {
    let _ = amount(".50");
}

#[test(should_fail_with = "amount ends in a point")]
fn a_trailing_point_is_refused() {
    let _ = amount("10.");
}

#[test(should_fail_with = "amount has no whole part")]
fn an_empty_amount_is_refused() {
    let v: BoundedVec<u8, 20> = BoundedVec::new();
    let _ = minor_units(v);
}

#[test]
fn a_code_is_packed_as_the_leaves_pack_it() {
    assert_eq(code("eur"), CUR_EUR);
    assert_eq(code("EUR"), CUR_EUR);
    assert_eq(code("usd"), CUR_USD);
    assert_eq(code("gbp"), CUR_GBP);
    assert_eq(CUR_GBP, 0x474250);
}

#[test(should_fail_with = "currency is not one the leaves read")]
fn a_code_the_leaves_never_read_is_refused() {
    let _ = code("mxn");
}

#[test(should_fail_with = "currency is not a three-letter code")]
fn a_short_code_is_refused() {
    let _ = code("eu");
}
