// The checks of a request, without a chain: `approve` is pure.
use crate::{
    config::RelayEntry,
    policy::approve,
    test::utils::{
        ADAPTER, adapter_entry, ADAPTER_SELECTOR, params_for, REQUEST_COST, sweep_entry,
        SWEEP_SELECTOR, SWEEPER,
    },
};
use aztec::protocol::address::EthAddress;
use relay_ledger_contract::relay::RelayParams;

global DEADLINE: u64 = 1_000_000;

fn sweep_params() -> RelayParams {
    params_for(SWEEPER, SWEEP_SELECTOR, DEADLINE, 1)
}

fn adapter_params() -> RelayParams {
    params_for(ADAPTER, ADAPTER_SELECTOR, DEADLINE, 1)
}

#[test]
fn approves_a_listed_call_at_its_cost() {
    assert_eq(approve(sweep_params(), sweep_entry()), REQUEST_COST);
}

#[test]
fn counts_both_tips_in_the_cost() {
    let mut params = adapter_params();
    params.latency_tip = 1_000_000;
    params.latency_deadline = DEADLINE;
    assert_eq(approve(params, adapter_entry()), REQUEST_COST + 1_000_000);
}

#[test(should_fail_with = "target does not match the entry")]
fn fails_on_another_target() {
    let _ = approve(
        params_for(ADAPTER, SWEEP_SELECTOR, DEADLINE, 1),
        sweep_entry(),
    );
}

#[test(should_fail_with = "selector does not match the entry")]
fn fails_on_another_selector() {
    let _ = approve(
        params_for(SWEEPER, ADAPTER_SELECTOR, DEADLINE, 1),
        sweep_entry(),
    );
}

#[test(should_fail_with = "entry not configured")]
fn fails_on_an_empty_entry() {
    let entry = RelayEntry {
        target: EthAddress::zero(),
        selector: 0,
        max_gas_limit: 0,
        max_tip_gas: 0,
        max_latency_tip_gas: 0,
    };
    let mut params = params_for(0, 0, DEADLINE, 1);
    params.gas_limit = 0;
    params.relay_tip = 0;
    let _ = approve(params, entry);
}

#[test(should_fail_with = "gas limit above the entry's")]
fn fails_on_a_gas_limit_above_the_cap() {
    let mut params = sweep_params();
    params.gas_limit = 300_001;
    let _ = approve(params, sweep_entry());
}

#[test]
fn a_tip_at_the_cap_passes() {
    let mut params = sweep_params();
    params.relay_tip = 500_000;
    let _ = approve(params, sweep_entry());
}

#[test(should_fail_with = "relay tip above the entry's")]
fn fails_on_a_relay_tip_above_the_cap() {
    let mut params = sweep_params();
    params.relay_tip = 500_001;
    let _ = approve(params, sweep_entry());
}

#[test(should_fail_with = "latency tip above the entry's")]
fn fails_on_a_latency_tip_where_the_entry_allows_none() {
    let mut params = sweep_params();
    params.latency_tip = 1;
    params.latency_deadline = DEADLINE;
    let _ = approve(params, sweep_entry());
}

#[test(should_fail_with = "latency deadline after the deadline")]
fn fails_on_a_latency_deadline_after_the_deadline() {
    let mut params = adapter_params();
    params.latency_tip = 1;
    params.latency_deadline = DEADLINE + 1;
    let _ = approve(params, adapter_entry());
}

#[test]
fn a_latency_deadline_without_a_tip_is_not_checked() {
    let mut params = adapter_params();
    params.latency_deadline = DEADLINE + 1;
    let _ = approve(params, adapter_entry());
}
