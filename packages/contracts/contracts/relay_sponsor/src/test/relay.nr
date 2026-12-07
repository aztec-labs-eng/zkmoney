use crate::{
    RelaySponsor,
    test::utils::{
        ADAPTER_SELECTOR, ALLOWANCE, allowance_of, EMPTY_ENTRY, FUNDING, ledger_balance, params_for,
        REFILL_PERIOD, REQUEST_COST, Setup, setup, subscribe, SWEEP, SWEEP_SELECTOR, SWEEPER,
    },
};
use aztec::protocol::address::AztecAddress;
use relay_ledger_contract::relay::{RelayParams, RelayRequest};

unconstrained fn deadline(setup: Setup) -> u64 {
    setup.env.last_block_timestamp() + 3600
}

unconstrained fn sweep_params(setup: Setup, salt: Field) -> RelayParams {
    params_for(SWEEPER, SWEEP_SELECTOR, deadline(setup), salt)
}

/// `sender` requests a sweep that `user` pays for.
unconstrained fn sweep(
    setup: Setup,
    sender: AztecAddress,
    user: AztecAddress,
    salt: Field,
) -> Field {
    setup.env.call_private(
        sender,
        RelaySponsor::at(setup.sponsor).relay_16_fields(
            user,
            sweep_params(setup, salt),
            [0; 16],
            SWEEP,
        ),
    )
}

/// A sweep that costs 200,000.
unconstrained fn cheap_sweep_params(setup: Setup, salt: Field) -> RelayParams {
    let mut params = sweep_params(setup, salt);
    params.gas_limit = 10_000;
    params
}

/// The ledger's request for `params`. It names this contract as the app that pays.
fn request_of(setup: Setup, params: RelayParams) -> RelayRequest {
    RelayRequest {
        app: setup.sponsor,
        target: params.target,
        selector: params.selector,
        args_hash: params.args_hash,
        has_precondition: params.precondition_message.is_some(),
        gas_limit: params.gas_limit,
        max_aztec_per_gas: params.max_aztec_per_gas,
        relay_tip: params.relay_tip,
        deadline: params.deadline,
        latency_tip: params.latency_tip,
        latency_deadline: params.latency_deadline,
        salt: params.salt,
    }
}

#[test]
unconstrained fn pays_for_a_listed_call() {
    let setup = setup();
    subscribe(setup, setup.alice);
    assert_eq(ledger_balance(setup), FUNDING);
    let params = sweep_params(setup, 1);

    let request_id = sweep(setup, setup.alice, setup.alice, 1);

    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - REQUEST_COST);
    assert_eq(ledger_balance(setup), FUNDING - REQUEST_COST);
    assert_eq(request_id, request_of(setup, params).id());
}

#[test]
unconstrained fn pays_for_a_call_with_a_precondition() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let mut params = sweep_params(setup, 1);
    params.precondition_message = Option::some(42);

    let request_id = setup.env.call_private(
        setup.alice,
        RelaySponsor::at(setup.sponsor).relay_16_fields(setup.alice, params, [0; 16], SWEEP),
    );

    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - REQUEST_COST);
    assert_eq(request_id, request_of(setup, params).id());
}

#[test]
unconstrained fn pays_for_every_args_size() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let sponsor = RelaySponsor::at(setup.sponsor);
    let alice = setup.alice;

    let _ = setup.env.call_private(
        alice,
        sponsor.relay_16_fields(alice, cheap_sweep_params(setup, 1), [7; 16], SWEEP),
    );
    let _ = setup.env.call_private(
        alice,
        sponsor.relay_32_fields(alice, cheap_sweep_params(setup, 2), [7; 32], SWEEP),
    );
    let _ = setup.env.call_private(
        alice,
        sponsor.relay_64_fields(alice, cheap_sweep_params(setup, 3), [7; 64], SWEEP),
    );
    let _ = setup.env.call_private(
        alice,
        sponsor.relay_128_fields(alice, cheap_sweep_params(setup, 4), [7; 128], SWEEP),
    );
    let _ = setup.env.call_private(
        alice,
        sponsor.relay_256_fields(alice, cheap_sweep_params(setup, 5), [7; 256], SWEEP),
    );
    let _ = setup.env.call_private(
        alice,
        sponsor.relay_512_fields(alice, cheap_sweep_params(setup, 6), [7; 512], SWEEP),
    );
    let _ = setup.env.call_private(
        alice,
        sponsor.relay_1024_fields(alice, cheap_sweep_params(setup, 7), [7; 1024], SWEEP),
    );
    let _ = setup.env.call_private(
        alice,
        sponsor.relay_2048_fields(alice, cheap_sweep_params(setup, 8), [7; 2048], SWEEP),
    );

    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - 8 * 200_000);
    assert_eq(ledger_balance(setup), FUNDING - 8 * 200_000);
}

#[test(should_fail_with = "allowance exhausted")]
unconstrained fn fails_once_the_allowance_runs_out() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let _ = sweep(setup, setup.alice, setup.alice, 1);
    let _ = sweep(setup, setup.alice, setup.alice, 2);
    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - 2 * REQUEST_COST);

    let _ = sweep(setup, setup.alice, setup.alice, 3);
}

/// Subscribes Alice and spends her allowance down to less than a sweep costs. Returns when her first period started.
unconstrained fn subscribe_and_spend(setup: Setup) -> u64 {
    let subscribed_at = setup.env.last_block_timestamp();
    subscribe(setup, setup.alice);
    let _ = sweep(setup, setup.alice, setup.alice, 1);
    let _ = sweep(setup, setup.alice, setup.alice, 2);
    subscribed_at
}

#[test]
unconstrained fn refills_once_the_period_has_passed() {
    let setup = setup();
    let subscribed_at = subscribe_and_spend(setup);

    setup.env.mine_block_at(subscribed_at + REFILL_PERIOD);
    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE);
    let _ = sweep(setup, setup.alice, setup.alice, 3);

    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - REQUEST_COST);
}

#[test(should_fail_with = "allowance exhausted")]
unconstrained fn fails_to_refill_before_the_period_has_passed() {
    let setup = setup();
    let subscribed_at = subscribe_and_spend(setup);

    setup.env.mine_block_at(subscribed_at + REFILL_PERIOD - 1);
    let _ = sweep(setup, setup.alice, setup.alice, 3);
}

#[test]
unconstrained fn a_long_wait_refills_one_allowance() {
    let setup = setup();
    let subscribed_at = subscribe_and_spend(setup);

    setup.env.mine_block_at(subscribed_at + 3 * REFILL_PERIOD);
    let _ = sweep(setup, setup.alice, setup.alice, 3);
    let _ = sweep(setup, setup.alice, setup.alice, 4);

    // The second period started at the refill, so there is no other allowance to take.
    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE - 2 * REQUEST_COST);
}

#[test(should_fail)]
unconstrained fn fails_for_a_user_who_did_not_subscribe() {
    let setup = setup();
    let _ = sweep(setup, setup.bob, setup.bob, 1);
}

#[test(should_fail)]
unconstrained fn fails_to_spend_the_allowance_of_another_user() {
    let setup = setup();
    subscribe(setup, setup.alice);

    let _ = sweep(setup, setup.bob, setup.alice, 1);
}

#[test(should_fail_with = "selector does not match the entry")]
unconstrained fn fails_on_a_function_that_the_entry_does_not_list() {
    let setup = setup();
    subscribe(setup, setup.alice);
    let params = params_for(SWEEPER, ADAPTER_SELECTOR, deadline(setup), 1);

    let _ = setup.env.call_private(
        setup.alice,
        RelaySponsor::at(setup.sponsor).relay_16_fields(setup.alice, params, [0; 16], SWEEP),
    );
}

#[test(should_fail_with = "entry not configured")]
unconstrained fn fails_on_an_empty_entry_slot() {
    let setup = setup();
    subscribe(setup, setup.alice);

    let _ = setup.env.call_private(
        setup.alice,
        RelaySponsor::at(setup.sponsor).relay_16_fields(
            setup.alice,
            sweep_params(setup, 1),
            [0; 16],
            EMPTY_ENTRY,
        ),
    );
}

#[test(should_fail)]
unconstrained fn fails_on_an_entry_index_out_of_range() {
    let setup = setup();
    subscribe(setup, setup.alice);

    let _ = setup.env.call_private(
        setup.alice,
        RelaySponsor::at(setup.sponsor).relay_16_fields(
            setup.alice,
            sweep_params(setup, 1),
            [0; 16],
            8,
        ),
    );
}
