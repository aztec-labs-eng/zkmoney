use crate::test::utils::{ALLOWANCE, allowance_of, is_subscribed, setup, subscribe, subscribe_from};

#[test]
unconstrained fn subscribes_with_a_full_allowance() {
    let setup = setup();
    assert(!is_subscribed(setup, setup.alice));
    assert_eq(allowance_of(setup, setup.alice), 0);

    subscribe(setup, setup.alice);

    assert(is_subscribed(setup, setup.alice));
    assert_eq(allowance_of(setup, setup.alice), ALLOWANCE);
    assert(!is_subscribed(setup, setup.bob));
    assert_eq(allowance_of(setup, setup.bob), 0);
}

#[test(should_fail_with = "Key validation request denied")]
unconstrained fn fails_to_subscribe_a_user_without_their_keys() {
    let setup = setup();

    subscribe_from(setup, setup.bob, setup.alice);
}

#[test(should_fail)]
unconstrained fn fails_to_subscribe_twice() {
    let setup = setup();
    subscribe(setup, setup.alice);

    subscribe(setup, setup.alice);
}
