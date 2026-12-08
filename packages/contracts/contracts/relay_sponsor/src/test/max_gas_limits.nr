use crate::{
    config::CHANGE_DELAY,
    RelaySponsor,
    test::utils::{
        ADAPTER, ADAPTER_SELECTOR, ALLOWANCE, allowance_of, MAX_GAS_LIMIT, params_for, relay,
        REQUEST_COST, Setup, setup, subscribe, sweep_params, SWEEP_SELECTOR, SWEEPER,
    },
};
use aztec::protocol::address::EthAddress;

/// The admin increases the gas limit of the function `selector` of `target`.
unconstrained fn increase_max_gas_limit(
    setup: Setup,
    target: Field,
    selector: u32,
    max_gas_limit: u64,
) {
    setup.env.call_public(
        setup.admin,
        RelaySponsor::at(setup.sponsor).increase_max_gas_limit(
            EthAddress::from_field(target),
            selector,
            max_gas_limit,
        ),
    );
}

unconstrained fn get_max_gas_limit(setup: Setup, target: Field, selector: u32) -> u64 {
    setup.env.execute_utility(RelaySponsor::at(setup.sponsor).get_max_gas_limit(
        EthAddress::from_field(target),
        selector,
    ))
}

/// Alice requests a call of the function `selector` of `target`.
unconstrained fn relay_call(setup: Setup, target: Field, selector: u32) {
    let params = params_for(target, selector, setup.env.last_block_timestamp() + 3600, 1);
    let _ = relay(setup, params);
}

unconstrained fn wait_for_the_change(setup: Setup) {
    setup.env.mine_block_at(setup.env.last_block_timestamp() + CHANGE_DELAY);
}

#[test]
unconstrained fn pays_for_a_function_once_its_gas_limit_takes_effect() {
    let setup = setup();
    subscribe(setup, setup.alice);

    increase_max_gas_limit(setup, ADAPTER, ADAPTER_SELECTOR, MAX_GAS_LIMIT);
    assert_eq(get_max_gas_limit(setup, ADAPTER, ADAPTER_SELECTOR), 0);
    wait_for_the_change(setup);

    assert_eq(get_max_gas_limit(setup, ADAPTER, ADAPTER_SELECTOR), MAX_GAS_LIMIT);
    relay_call(setup, ADAPTER, ADAPTER_SELECTOR);
    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - REQUEST_COST);
}

#[test(should_fail_with = "call is not sponsored")]
unconstrained fn fails_on_a_function_before_its_gas_limit_takes_effect() {
    let setup = setup();
    subscribe(setup, setup.alice);
    increase_max_gas_limit(setup, ADAPTER, ADAPTER_SELECTOR, MAX_GAS_LIMIT);

    relay_call(setup, ADAPTER, ADAPTER_SELECTOR);
}

#[test]
unconstrained fn an_increased_gas_limit_takes_effect_after_the_delay() {
    let setup = setup();
    subscribe(setup, setup.alice);

    increase_max_gas_limit(setup, SWEEPER, SWEEP_SELECTOR, MAX_GAS_LIMIT + 1);
    assert_eq(get_max_gas_limit(setup, SWEEPER, SWEEP_SELECTOR), MAX_GAS_LIMIT);
    wait_for_the_change(setup);

    assert_eq(get_max_gas_limit(setup, SWEEPER, SWEEP_SELECTOR), MAX_GAS_LIMIT + 1);
    let mut params = sweep_params(setup, 1);
    params.gas_limit = MAX_GAS_LIMIT + 1;
    let _ = relay(setup, params);
    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - 3_100_010);
}

#[test(should_fail_with = "gas limit can only increase")]
unconstrained fn fails_to_decrease_a_gas_limit() {
    let setup = setup();

    increase_max_gas_limit(setup, SWEEPER, SWEEP_SELECTOR, MAX_GAS_LIMIT - 1);
}

#[test(should_fail_with = "gas limit can only increase")]
unconstrained fn fails_to_decrease_a_pending_gas_limit() {
    let setup = setup();
    increase_max_gas_limit(setup, ADAPTER, ADAPTER_SELECTOR, MAX_GAS_LIMIT);

    increase_max_gas_limit(setup, ADAPTER, ADAPTER_SELECTOR, MAX_GAS_LIMIT - 1);
}

#[test(should_fail_with = "call is not sponsored")]
unconstrained fn a_request_for_no_gas_fails_on_a_function_with_no_gas_limit() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let mut params = params_for(
        ADAPTER,
        ADAPTER_SELECTOR,
        setup.env.last_block_timestamp() + 3600,
        1,
    );
    params.gas_limit = 0;

    let _ = relay(setup, params);
}

#[test(should_fail_with = "gas limit above the cap")]
unconstrained fn fails_on_a_gas_limit_above_the_cap() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let mut params = sweep_params(setup, 1);
    params.gas_limit = MAX_GAS_LIMIT + 1;

    let _ = relay(setup, params);
}

#[test(should_fail_with = "caller is not the admin")]
unconstrained fn fails_to_increase_a_gas_limit_as_another_account() {
    let setup = setup();

    setup.env.call_public(
        setup.alice,
        RelaySponsor::at(setup.sponsor).increase_max_gas_limit(
            EthAddress::from_field(ADAPTER),
            ADAPTER_SELECTOR,
            MAX_GAS_LIMIT,
        ),
    );
}
