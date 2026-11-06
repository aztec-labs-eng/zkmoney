use crate::test::utils::{
    Cast, cast, close_down, expire, pay, refund, refund_as, run, shares, state, vendor_bill, wallet,
};

/// After the vendor bill and the expiry: 30 left over 60 shares, closed down.
unconstrained fn settled() -> Cast {
    let c = cast();
    run(c.w, c.pot, vendor_bill(c.w));
    expire(c.w, c.pot);
    close_down(c.w, c.pot);
    c
}

#[test]
unconstrained fn members_get_their_part_after_close_down() {
    let c = settled();
    let w = c.w;
    refund(w, c.pot, w.alice);
    refund(w, c.pot, w.bob);
    refund(w, c.pot, w.carol);
    assert_eq(wallet(w, w.alice), 90);
    assert_eq(wallet(w, w.bob), 90);
    assert_eq(wallet(w, w.carol), 90);
    assert_eq(wallet(w, c.pot), 0);
    let s = state(w, c.pot);
    assert_eq(s.shares, 0);
    assert_eq(s.balance, 0);
}

// 50 over 60 shares: 16.67 each. Each refund rounds down and the last takes the rest.
#[test]
unconstrained fn refunds_round_down_and_the_last_takes_the_rest() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, pay(w, w.vendor, 10));
    expire(w, c.pot);
    close_down(w, c.pot);
    refund(w, c.pot, w.alice);
    assert_eq(wallet(w, w.alice), 96);
    refund(w, c.pot, w.bob);
    assert_eq(wallet(w, w.bob), 97);
    refund(w, c.pot, w.carol);
    assert_eq(wallet(w, w.carol), 97);
    assert_eq(wallet(w, c.pot), 0);
}

#[test(should_fail_with = "pot is not closed down")]
unconstrained fn no_refund_while_open() {
    let c = cast();
    refund(c.w, c.pot, c.w.bob);
}

#[test(should_fail_with = "nothing to refund")]
unconstrained fn member_is_refunded_once() {
    let c = settled();
    refund(c.w, c.pot, c.w.bob);
    refund(c.w, c.pot, c.w.bob);
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn non_member_has_nothing_to_refund() {
    let c = settled();
    refund(c.w, c.pot, c.w.eve);
}

#[test]
unconstrained fn anyone_sends_a_refund_to_its_member() {
    let c = settled();
    let w = c.w;
    refund_as(w, c.pot, w.relayer, w.alice);
    assert_eq(wallet(w, w.alice), 90);
    assert_eq(wallet(w, w.relayer), 0);
    assert_eq(shares(w, c.pot, w.alice), 0);
}

#[test(should_fail_with = "pot is not closed down")]
unconstrained fn nobody_sends_a_refund_while_open() {
    let c = cast();
    refund_as(c.w, c.pot, c.w.carol, c.w.bob);
}

#[test]
unconstrained fn spent_pot_refunds_nothing() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, pay(w, w.vendor, 60));
    expire(w, c.pot);
    close_down(w, c.pot);
    refund(w, c.pot, w.alice);
    assert_eq(wallet(w, w.alice), 80);
    assert_eq(shares(w, c.pot, w.alice), 0);
    let s = state(w, c.pot);
    assert_eq(s.shares, 40);
    assert_eq(s.balance, 0);
}
