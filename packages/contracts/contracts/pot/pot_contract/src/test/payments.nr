use crate::test::utils::{cast, pay, propose, run, shares, state, wallet};

#[test]
unconstrained fn pays_one_proposal_after_another() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, pay(w, w.vendor, 25));
    let mut p = pay(w, w.eve, 35);
    p.salt = 2;
    run(w, c.pot, p);
    assert_eq(wallet(w, w.vendor), 25);
    assert_eq(wallet(w, w.eve), 135);
    assert_eq(wallet(w, c.pot), 0);
    assert_eq(state(w, c.pot).balance, 0);
}

// A payment to a member changes no shares: it is the pot's, like any other.
#[test]
unconstrained fn pays_a_member_like_anyone_else() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, pay(w, w.bob, 20));
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(shares(w, c.pot, w.bob), 20);
    assert_eq(state(w, c.pot).balance, 40);
}

#[test(should_fail_with = "the pot cannot pay itself")]
unconstrained fn pot_cannot_pay_itself() {
    let c = cast();
    let w = c.w;
    propose(w, c.pot, w.alice, pay(w, c.pot, 20));
}
