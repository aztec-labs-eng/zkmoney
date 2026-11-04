use crate::{
    Pot,
    test::utils::{
        approve, balance, cast, contribute, execute, META, propose, settlement, wallet, withdraw,
    },
};
use aztec::test::helpers::test_environment::CallPrivateOptions;

#[test]
unconstrained fn member_tops_up() {
    let c = cast();
    let w = c.w;
    contribute(w, c.pot, w.bob, 10);
    assert_eq(balance(w, c.pot, w.bob), 30);
    assert_eq(wallet(w, c.pot), 70);
    assert_eq(wallet(w, w.bob), 70);
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn non_member_cannot_contribute() {
    let c = cast();
    contribute(c.w, c.pot, c.w.dave, 10);
}

#[test(should_fail_with = "Unknown auth witness for message hash")]
unconstrained fn contribution_needs_the_contributor() {
    let c = cast();
    let w = c.w;
    // Bob's account is scoped in, so only his consent is missing.
    let _ = w.env.call_private_opts(
        w.eve,
        CallPrivateOptions::new().with_additional_scopes([c.pot, w.bob]),
        Pot::at(c.pot).contribute(w.bob, 10, META, 1),
    );
}

#[test]
unconstrained fn late_contribution_stays_withdrawable() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    withdraw(w, c.pot, w.bob, 15);
    assert_eq(wallet(w, w.bob), 95);

    contribute(w, c.pot, w.bob, 5);
    assert_eq(balance(w, c.pot, w.bob), 5);
    withdraw(w, c.pot, w.bob, 5);
    assert_eq(balance(w, c.pot, w.bob), 0);
    assert_eq(wallet(w, w.bob), 95);
}
