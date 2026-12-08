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

/// Caps below the tip of 100,000 that `params_for` sets.
fn lower_caps() -> TipCaps {
    TipCaps { max_relay_tip: 50_000, max_latency_tip: 0 }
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
unconstrained fn new_caps_take_effect_after_the_delay() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let sponsor = RelaySponsor::at(setup.sponsor);

    setup.env.call_public(setup.admin, sponsor.set_tip_caps(lower_caps()));

    // The caps that the sponsor was deployed with hold until the delay has passed.
    assert_eq(get_tip_caps(setup), tip_caps());
    sweep_with_tip(setup, 100_000, 1);
    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - REQUEST_COST);

    setup.env.mine_block_at(setup.env.last_block_timestamp() + CHANGE_DELAY);

    assert_eq(get_tip_caps(setup), lower_caps());
    sweep_with_tip(setup, 50_000, 2);
    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - REQUEST_COST - 2_050_000);
}

#[test(should_fail_with = "relay tip above the cap")]
unconstrained fn fails_on_a_relay_tip_above_the_new_cap() {
    let setup = setup();
    subscribe(setup, setup.alice);
    setup.env.call_public(setup.admin, RelaySponsor::at(setup.sponsor).set_tip_caps(lower_caps()));
    setup.env.mine_block_at(setup.env.last_block_timestamp() + CHANGE_DELAY);

    sweep_with_tip(setup, 50_001, 1);
}

#[test(should_fail_with = "caller is not the admin")]
unconstrained fn fails_to_set_the_tip_caps_as_another_account() {
    let setup = setup();

    setup.env.call_public(setup.alice, RelaySponsor::at(setup.sponsor).set_tip_caps(lower_caps()));
}
