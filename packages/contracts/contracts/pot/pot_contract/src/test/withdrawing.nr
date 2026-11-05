use crate::test::utils::{
    approve, balance, Cast, cast, execute, propose, settlement, wallet, withdraw, withdraw_as,
};

/// After the settlement: Alice 45, Bob 15, Carol 0, closed.
unconstrained fn settled() -> Cast {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    c
}

#[test]
unconstrained fn members_withdraw_after_close() {
    let c = settled();
    let w = c.w;
    withdraw(w, c.pot, w.alice, 45);
    withdraw(w, c.pot, w.bob, 15);
    assert_eq(wallet(w, w.alice), 125);
    assert_eq(wallet(w, w.bob), 95);
    assert_eq(wallet(w, w.carol), 80);
    assert_eq(wallet(w, c.pot), 0);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn no_withdrawal_while_open() {
    let c = cast();
    withdraw(c.w, c.pot, c.w.bob, 20);
}

#[test(should_fail_with = "amount exceeds balance")]
unconstrained fn no_withdrawal_past_balance() {
    let c = settled();
    withdraw(c.w, c.pot, c.w.bob, 16);
}

#[test]
unconstrained fn withdrawal_in_parts() {
    let c = settled();
    let w = c.w;
    withdraw(w, c.pot, w.alice, 20);
    assert_eq(balance(w, c.pot, w.alice), 25);
    withdraw(w, c.pot, w.alice, 25);
    assert_eq(balance(w, c.pot, w.alice), 0);
    assert_eq(wallet(w, w.alice), 125);
}

#[test]
unconstrained fn anyone_sends_a_balance_to_its_member() {
    let c = settled();
    let w = c.w;
    withdraw_as(w, c.pot, w.relayer, w.alice, 45);
    assert_eq(wallet(w, w.alice), 125);
    assert_eq(wallet(w, w.relayer), 0);
    assert_eq(balance(w, c.pot, w.alice), 0);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn nobody_sends_a_balance_while_open() {
    let c = cast();
    withdraw_as(c.w, c.pot, c.w.carol, c.w.bob, 20);
}
