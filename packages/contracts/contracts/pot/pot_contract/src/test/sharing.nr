// Refunds split what is left by shares, so each share bears the same part of every payout.
use crate::test::utils::{
    cast, close_down, contribute, expire, join, MIN, pay, refund, run, state, wallet,
};

#[test]
unconstrained fn expiry_returns_each_contribution() {
    let c = cast();
    let w = c.w;
    contribute(w, c.pot, w.bob, 10);
    contribute(w, c.pot, w.carol, 5);
    expire(w, c.pot);

    close_down(w, c.pot);
    refund(w, c.pot, w.alice);
    refund(w, c.pot, w.bob);
    refund(w, c.pot, w.carol);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(wallet(w, w.carol), 100);
    assert_eq(wallet(w, c.pot), 0);
}

// Bob holds 40 of 80 shares, so he bears half the 40 spent.
#[test]
unconstrained fn payments_are_shared_by_contribution() {
    let c = cast();
    let w = c.w;
    contribute(w, c.pot, w.bob, 20);
    run(w, c.pot, pay(w, w.vendor, 40));
    assert_eq(state(w, c.pot).balance, 40);

    expire(w, c.pot);
    close_down(w, c.pot);
    refund(w, c.pot, w.alice);
    refund(w, c.pot, w.bob);
    refund(w, c.pot, w.carol);
    assert_eq(wallet(w, w.alice), 90);
    assert_eq(wallet(w, w.bob), 80);
    assert_eq(wallet(w, w.carol), 90);
    assert_eq(wallet(w, c.pot), 0);
}

// Dave joins after the vendor is paid 30 and bears part of it: 50 over 80 shares, 12.5 each.
#[test]
unconstrained fn late_joiner_shares_earlier_payouts() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, pay(w, w.vendor, 30));
    join(w, c.setup, w.dave, MIN);
    expire(w, c.pot);

    close_down(w, c.pot);
    refund(w, c.pot, w.alice);
    refund(w, c.pot, w.bob);
    refund(w, c.pot, w.carol);
    refund(w, c.pot, w.dave);
    assert_eq(wallet(w, w.alice), 92);
    assert_eq(wallet(w, w.bob), 92);
    assert_eq(wallet(w, w.carol), 92);
    assert_eq(wallet(w, w.dave), 92);
    assert_eq(wallet(w, c.pot), 2);
}
