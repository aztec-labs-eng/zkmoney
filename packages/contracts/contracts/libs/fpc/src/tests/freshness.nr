use crate::{assert_fresh_app_attest_approval, assert_fresh_quote};

use aztec::{
    context::{inputs::PrivateContextInputs, PrivateContext},
    protocol::{abis::block_header::BlockHeader, traits::Empty},
};
use date::Date;

fn pack_date(date: Date) -> u64 {
    date.year as u64 * 10000 + date.month as u64 * 100 + date.day as u64
}

fn normal_anchor_ts() -> u64 {
    Date::new(2026, 3, 8).to_timestamp() + 43200
}

fn context_at(anchor_ts: u64) -> PrivateContext {
    let mut header = BlockHeader::empty();
    header.global_variables.timestamp = anchor_ts;

    let mut inputs = PrivateContextInputs::empty();
    inputs.anchor_block_header = header;

    PrivateContext::new(inputs, 0)
}

#[test]
fn quote_accepts_one_hour_ttl() {
    let anchor_ts = normal_anchor_ts();
    let mut context = context_at(anchor_ts);

    let valid_until = anchor_ts + 3600;
    assert_fresh_quote(&mut context, valid_until);
    assert_eq(context.expiration_timestamp, valid_until);
}

#[test(should_fail_with = "quote expired")]
fn quote_rejects_expired_quote() {
    let anchor_ts = normal_anchor_ts();
    let mut context = context_at(anchor_ts);

    assert_fresh_quote(&mut context, anchor_ts);
}

#[test(should_fail_with = "quote ttl too large")]
fn quote_rejects_overlong_ttl() {
    let anchor_ts = normal_anchor_ts();
    let mut context = context_at(anchor_ts);

    assert_fresh_quote(&mut context, anchor_ts + 3601);
}

#[test]
fn sponsor_accepts_anchor_date_and_sets_one_hour_expiry() {
    let anchor_ts = normal_anchor_ts();
    let anchor_date = Date::from_timestamp(anchor_ts);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(anchor_date));
    assert_eq(context.expiration_timestamp, anchor_ts + 3600);
}

#[test(should_fail_with = "invalid sponsor date")]
fn sponsor_rejects_yesterday() {
    let anchor_ts = normal_anchor_ts();
    let yesterday = Date::from_timestamp(anchor_ts - 86400);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(yesterday));
}

#[test(should_fail_with = "invalid sponsor date")]
fn sponsor_rejects_tomorrow() {
    let anchor_ts = normal_anchor_ts();
    let tomorrow = Date::from_timestamp(anchor_ts + 86400);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(tomorrow));
}

#[test]
fn sponsor_expiry_is_capped_at_end_of_utc_day() {
    let anchor_date = Date::new(2026, 3, 8);
    let anchor_day_start = anchor_date.to_timestamp();
    let anchor_ts = anchor_day_start + 86300;
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(anchor_date));
    assert_eq(context.expiration_timestamp, anchor_day_start + 86399);
}
