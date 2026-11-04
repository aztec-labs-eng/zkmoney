use crate::test::utils::{approve, balance, cast, change, execute, pay, proposal, propose, wallet};

#[test]
unconstrained fn pays_an_outsider() {
    let c = cast();
    let w = c.w;
    let p = pay(
        change(change(proposal(w), w.alice, 0, 15), w.bob, 0, 15),
        w.bar,
        30,
    );
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    assert_eq(wallet(w, w.bar), 30);
    assert_eq(wallet(w, c.pot), 30);
    assert_eq(balance(w, c.pot, w.alice), 5);
    assert_eq(balance(w, c.pot, w.bob), 5);
    assert_eq(balance(w, c.pot, w.carol), 20);
}

#[test]
unconstrained fn member_leaves_early() {
    let c = cast();
    let w = c.w;
    let p = pay(change(proposal(w), w.bob, 0, 20), w.bob, 20);
    propose(w, c.pot, w.bob, p);
    approve(w, c.pot, w.alice, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(balance(w, c.pot, w.bob), 0);
    assert_eq(wallet(w, c.pot), 40);
}

#[test(should_fail_with = "proposal must preserve the sum of balances")]
unconstrained fn payment_needs_matching_debits() {
    let c = cast();
    let w = c.w;
    let p = pay(change(proposal(w), w.alice, 0, 20), w.bar, 30);
    propose(w, c.pot, w.alice, p);
}

#[test(should_fail_with = "the pot cannot pay itself")]
unconstrained fn pot_cannot_pay_itself() {
    let c = cast();
    let w = c.w;
    let p = pay(change(proposal(w), w.alice, 0, 20), c.pot, 20);
    propose(w, c.pot, w.alice, p);
}
