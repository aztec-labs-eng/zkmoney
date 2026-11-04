use crate::test::utils::{
    approve, balance, cast, change, contribute, execute, pay, proposal, propose, refund_everyone,
    wallet, withdraw,
};

#[test]
unconstrained fn refund_everyone_returns_each_balance() {
    let c = cast();
    let w = c.w;
    contribute(w, c.pot, w.bob, 10);
    contribute(w, c.pot, w.carol, 5);
    let p = refund_everyone(w);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.carol, p);
    execute(w, c.pot, w.carol, p, [w.alice, w.carol]);

    withdraw(w, c.pot, w.alice, 20);
    withdraw(w, c.pot, w.bob, 30);
    withdraw(w, c.pot, w.carol, 25);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(wallet(w, w.carol), 100);
    assert_eq(wallet(w, c.pot), 0);
}

#[test]
unconstrained fn refund_after_a_payment() {
    let c = cast();
    let w = c.w;
    let bar = pay(
        change(change(proposal(w), w.alice, 0, 15), w.bob, 0, 15),
        w.bar,
        30,
    );
    propose(w, c.pot, w.alice, bar);
    approve(w, c.pot, w.bob, bar);
    execute(w, c.pot, w.bob, bar, [w.alice, w.bob]);

    let mut p = refund_everyone(w);
    p.salt = 2;
    propose(w, c.pot, w.bob, p);
    approve(w, c.pot, w.carol, p);
    execute(w, c.pot, w.carol, p, [w.bob, w.carol]);

    assert_eq(balance(w, c.pot, w.alice), 5);
    assert_eq(balance(w, c.pot, w.bob), 5);
    assert_eq(balance(w, c.pot, w.carol), 20);
    withdraw(w, c.pot, w.alice, 5);
    withdraw(w, c.pot, w.bob, 5);
    withdraw(w, c.pot, w.carol, 20);
    assert_eq(wallet(w, w.alice), 85);
    assert_eq(wallet(w, w.bob), 85);
    assert_eq(wallet(w, w.carol), 100);
    assert_eq(wallet(w, c.pot), 0);
}
