use crate::test::utils::{approve_hash, cast, execute, pay, propose, run, shares, state, wallet};

#[test]
unconstrained fn pays_an_outsider_from_the_pot() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, pay(w, w.vendor, 30));
    assert_eq(wallet(w, w.vendor), 30);
    assert_eq(wallet(w, c.pot), 30);
    let s = state(w, c.pot);
    assert_eq(s.balance, 30);
    assert_eq(s.shares, 60);
    assert_eq(shares(w, c.pot, w.alice), 20);
    assert_eq(shares(w, c.pot, w.bob), 20);
    assert_eq(shares(w, c.pot, w.carol), 20);
}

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

// The token refuses to move more than the pot holds.
#[test(should_fail_with = "Balance too low")]
unconstrained fn payment_cannot_exceed_the_pot() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, pay(w, w.vendor, 61));
}

#[test(should_fail_with = "Balance too low")]
unconstrained fn spent_pot_cannot_pay_again() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, pay(w, w.vendor, 40));
    let mut p = pay(w, w.vendor, 21);
    p.salt = 2;
    run(w, c.pot, p);
}

#[test(should_fail_with = "Balance too low")]
unconstrained fn approved_overspend_cannot_run() {
    let c = cast();
    let w = c.w;
    let p = pay(w, w.vendor, 61);
    approve_hash(w, c.pot, w.alice, p.hash());
    approve_hash(w, c.pot, w.bob, p.hash());
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}

#[test(should_fail_with = "the pot cannot pay itself")]
unconstrained fn pot_cannot_pay_itself() {
    let c = cast();
    let w = c.w;
    propose(w, c.pot, w.alice, pay(w, c.pot, 20));
}
