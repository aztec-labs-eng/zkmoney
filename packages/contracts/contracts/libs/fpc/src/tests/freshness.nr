use crate::{assert_fresh_app_attest_approval, assert_fresh_quote, bounded_anchor_timestamp};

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
fn bounded_anchor_returns_the_anchor_and_sets_one_ttl_expiry() {
    let anchor_ts = normal_anchor_ts();
    let mut context = context_at(anchor_ts);

    assert_eq(bounded_anchor_timestamp(&mut context), anchor_ts);
    assert_eq(context.finish().expiration_timestamp, anchor_ts + 3600);
}

#[test]
fn quote_accepts_one_hour_ttl() {
    let anchor_ts = normal_anchor_ts();
    let mut context = context_at(anchor_ts);

    let valid_until = anchor_ts + 3600;
    assert_fresh_quote(&mut context, valid_until);
    assert_eq(context.finish().expiration_timestamp, valid_until);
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
    assert_eq(context.finish().expiration_timestamp, anchor_ts + 3600);
}

#[test(should_fail_with = "invalid authorization day")]
fn sponsor_rejects_yesterday() {
    let anchor_ts = normal_anchor_ts();
    let yesterday = Date::from_timestamp(anchor_ts - 86400);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(yesterday));
}

#[test(should_fail_with = "invalid authorization day")]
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
    assert_eq(context.finish().expiration_timestamp, anchor_day_start + 86399);
}

// --- UTC boundary tests ---

#[test]
fn sponsor_accepts_at_2259_utc_full_ttl() {
    let anchor_date = Date::new(2026, 3, 8);
    let anchor_ts = anchor_date.to_timestamp() + 82799; // 22:59:59
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(anchor_date));
    assert_eq(context.finish().expiration_timestamp, anchor_ts + 3600);
}

#[test]
fn sponsor_expiry_caps_at_2300_utc() {
    let anchor_date = Date::new(2026, 3, 8);
    let day_start = anchor_date.to_timestamp();
    let anchor_ts = day_start + 82800; // 23:00:00
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(anchor_date));
    assert_eq(context.finish().expiration_timestamp, day_start + 86399);
}

#[test]
fn sponsor_accepts_at_2359_utc_zero_slack() {
    let anchor_date = Date::new(2026, 3, 8);
    let anchor_ts = anchor_date.to_timestamp() + 86399; // 23:59:59
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(anchor_date));
    assert_eq(context.finish().expiration_timestamp, anchor_ts);
}

// --- Grace window: next day accepted in last hour ---

#[test]
fn sponsor_accepts_next_day_date_at_2359_utc() {
    let anchor_date = Date::new(2026, 3, 8);
    let anchor_ts = anchor_date.to_timestamp() + 86399; // 23:59:59 March 8
    let next_day = Date::new(2026, 3, 9);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(next_day));
    assert_eq(context.finish().expiration_timestamp, anchor_ts); // capped at end of anchor day
}

#[test]
fn sponsor_accepts_next_day_date_at_2300_utc() {
    let anchor_date = Date::new(2026, 3, 8);
    let day_start = anchor_date.to_timestamp();
    let anchor_ts = day_start + 82800; // 23:00:00 - first second of grace window
    let next_day = Date::new(2026, 3, 9);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(next_day));
    assert_eq(context.finish().expiration_timestamp, day_start + 86399);
}

#[test(should_fail_with = "invalid authorization day")]
fn sponsor_rejects_next_day_date_at_2259_utc() {
    let anchor_ts = Date::new(2026, 3, 8).to_timestamp() + 82799; // 22:59:59 - one second before grace
    let next_day = Date::new(2026, 3, 9);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(next_day));
}

// --- Grace window: previous day accepted in first hour ---

#[test]
fn sponsor_accepts_yesterday_at_midnight() {
    let anchor_ts = Date::new(2026, 3, 9).to_timestamp(); // 00:00:00 March 9
    let yesterday = Date::new(2026, 3, 8);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(yesterday));
    assert_eq(context.finish().expiration_timestamp, anchor_ts + 3600);
}

#[test]
fn sponsor_accepts_yesterday_at_0059_utc() {
    let new_day = Date::new(2026, 3, 9);
    let anchor_ts = new_day.to_timestamp() + 3599; // 00:59:59 - last second of grace window
    let yesterday = Date::new(2026, 3, 8);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(yesterday));
    assert_eq(context.finish().expiration_timestamp, anchor_ts + 3600);
}

#[test(should_fail_with = "invalid authorization day")]
fn sponsor_rejects_yesterday_at_0100_utc() {
    let anchor_ts = Date::new(2026, 3, 9).to_timestamp() + 3600; // 01:00:00 - one second past grace
    let yesterday = Date::new(2026, 3, 8);
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(yesterday));
}

// --- Anchor date still works at midnight ---

#[test]
fn sponsor_accepts_new_day_at_midnight() {
    let new_day = Date::new(2026, 3, 9);
    let anchor_ts = new_day.to_timestamp(); // 00:00:00 March 9
    let mut context = context_at(anchor_ts);

    assert_fresh_app_attest_approval(&mut context, pack_date(new_day));
    assert_eq(context.finish().expiration_timestamp, anchor_ts + 3600);
}
