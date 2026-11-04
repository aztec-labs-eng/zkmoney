use crate::{
    Pot,
    test::utils::{
        approve, balance, Cast, cast, execute, propose, push, relay_withdraw, settlement, wallet,
        withdraw,
    },
};
use aztec::test::helpers::test_environment::CallPrivateOptions;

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

#[test(should_fail_with = "Unknown auth witness for message hash")]
unconstrained fn others_cannot_withdraw_a_balance() {
    let c = settled();
    let w = c.w;
    let _ = w.env.call_private_opts(
        w.carol,
        CallPrivateOptions::new().with_additional_scopes([c.pot, w.alice]),
        Pot::at(c.pot).withdraw(w.alice, 45, 1),
    );
}

#[test(should_fail_with = "refund date not reached")]
unconstrained fn no_push_before_refund_date() {
    let c = settled();
    push(c.w, c.pot, c.w.carol, c.w.alice, 45);
}

#[test]
unconstrained fn relayed_withdrawal_with_authwit() {
    let c = settled();
    let w = c.w;
    relay_withdraw(w, c.pot, w.alice, 45);
    assert_eq(wallet(w, w.alice), 125);
    assert_eq(balance(w, c.pot, w.alice), 0);
}
