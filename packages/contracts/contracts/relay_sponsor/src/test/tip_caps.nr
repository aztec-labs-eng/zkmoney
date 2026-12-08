use crate::{
    config::{CHANGE_DELAY, TipCaps},
    RelaySponsor,
    test::utils::{
        ALLOWANCE, allowance_of, relay, REQUEST_COST, Setup, setup, subscribe, sweep_params,
        tip_caps,
    },
};

/// Alice requests a sweep that tips the relayer `relay_tip`.
unconstrained fn sweep_with_tip(setup: Setup, relay_tip: u128, salt: Field) {
    let mut params = sweep_params(setup, salt);
    params.relay_tip = relay_tip;
    let _ = relay(setup, params);
}

unconstrained fn get_tip_caps(setup: Setup) -> TipCaps {
    setup.env.execute_utility(RelaySponsor::at(setup.sponsor).get_tip_caps())
}

/// Caps above the ones that the sponsor is deployed with. Only the relay tip cap is higher.
fn higher_caps() -> TipCaps {
    TipCaps { max_relay_tip: 600_000, max_latency_tip: 1_000_000 }
}

/// The admin increases the tip caps to `tip_caps`.
unconstrained fn increase_tip_caps(setup: Setup, tip_caps: TipCaps) {
    setup.env.call_public(setup.admin, RelaySponsor::at(setup.sponsor).increase_tip_caps(tip_caps));
}

#[test]
unconstrained fn a_relay_tip_at_the_cap_passes() {
    let setup = setup();
    subscribe(setup, setup.alice);

    sweep_with_tip(setup, 500_000, 1);

    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - 2_500_000);
}

#[test]
unconstrained fn takes_both_tips_from_the_allowance() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let mut params = sweep_params(setup, 1);
    params.latency_tip = 1_000_000;
    params.latency_deadline = params.deadline;

    let _ = relay(setup, params);

    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - REQUEST_COST - 1_000_000);
}

#[test(should_fail_with = "latency tip above the cap")]
unconstrained fn fails_on_a_latency_tip_above_the_cap() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let mut params = sweep_params(setup, 1);
    params.latency_tip = 1_000_001;
    params.latency_deadline = params.deadline;

    let _ = relay(setup, params);
}

#[test(should_fail_with = "latency deadline after the deadline")]
unconstrained fn fails_on_a_latency_deadline_after_the_deadline() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let mut params = sweep_params(setup, 1);
    params.latency_tip = 1;
    params.latency_deadline = params.deadline + 1;

    let _ = relay(setup, params);
}

#[test]
unconstrained fn a_latency_deadline_without_a_tip_is_not_checked() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let mut params = sweep_params(setup, 1);
    params.latency_deadline = params.deadline + 1;

    let _ = relay(setup, params);

    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - REQUEST_COST);
}

#[test]
unconstrained fn increased_caps_take_effect_after_the_delay() {
    let setup = setup();
    subscribe(setup, setup.alice);

    increase_tip_caps(setup, higher_caps());
    assert_eq(get_tip_caps(setup), tip_caps());
    setup.env.mine_block_at(setup.env.last_block_timestamp() + CHANGE_DELAY);

    assert_eq(get_tip_caps(setup), higher_caps());
    sweep_with_tip(setup, 600_000, 1);
    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - 2_600_000);
}

#[test(should_fail_with = "relay tip above the cap")]
unconstrained fn fails_on_a_tip_above_the_cap_before_the_increase_takes_effect() {
    let setup = setup();
    subscribe(setup, setup.alice);
    increase_tip_caps(setup, higher_caps());

    sweep_with_tip(setup, 500_001, 1);
}

#[test(should_fail_with = "tip caps can only increase")]
unconstrained fn fails_to_decrease_the_relay_tip_cap() {
    let setup = setup();

    increase_tip_caps(
        setup,
        TipCaps { max_relay_tip: 499_999, max_latency_tip: 1_000_000 },
    );
}

#[test(should_fail_with = "tip caps can only increase")]
unconstrained fn fails_to_decrease_the_latency_tip_cap() {
    let setup = setup();

    increase_tip_caps(
        setup,
        TipCaps { max_relay_tip: 500_000, max_latency_tip: 999_999 },
    );
}

#[test(should_fail_with = "tip caps can only increase")]
unconstrained fn fails_to_decrease_pending_tip_caps() {
    let setup = setup();
    increase_tip_caps(setup, higher_caps());

    increase_tip_caps(setup, tip_caps());
}

#[test(should_fail_with = "caller is not the admin")]
unconstrained fn fails_to_increase_the_tip_caps_as_another_account() {
    let setup = setup();

    setup.env.call_public(
        setup.alice,
        RelaySponsor::at(setup.sponsor).increase_tip_caps(higher_caps()),
    );
}
