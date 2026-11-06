use crate::test::utils::{
    Cast, cast, closing, contribute, DAY, join, MIN, now, pay, proposal, run, shares, state,
    vendor_bill, wallet, withdraw, withdraw_as,
};

/// After the vendor bill: 30 left over 60 shares, closed.
unconstrained fn settled() -> Cast {
    let c = cast();
    run(c.w, c.pot, vendor_bill(c.w));
    c
}

#[test]
unconstrained fn members_withdraw_their_part_after_close() {
    let c = settled();
    let w = c.w;
    withdraw(w, c.pot, w.alice);
    withdraw(w, c.pot, w.bob);
    withdraw(w, c.pot, w.carol);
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
    run(w, c.pot, closing(pay(proposal(w), w.vendor, 10)));
    withdraw(w, c.pot, w.alice);
    assert_eq(wallet(w, w.alice), 96);
    withdraw(w, c.pot, w.bob);
    assert_eq(wallet(w, w.bob), 97);
    withdraw(w, c.pot, w.carol);
    assert_eq(wallet(w, w.carol), 97);
    assert_eq(wallet(w, c.pot), 0);
}

#[test(should_fail_with = "pot is open")]
unconstrained fn no_withdrawal_while_open() {
    let c = cast();
    withdraw(c.w, c.pot, c.w.bob);
}

#[test(should_fail_with = "nothing to withdraw")]
unconstrained fn member_withdraws_once() {
    let c = settled();
    withdraw(c.w, c.pot, c.w.bob);
    withdraw(c.w, c.pot, c.w.bob);
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn non_member_has_nothing_to_withdraw() {
    let c = settled();
    withdraw(c.w, c.pot, c.w.eve);
}

#[test]
unconstrained fn anyone_sends_a_refund_to_its_member() {
    let c = settled();
    let w = c.w;
    withdraw_as(w, c.pot, w.relayer, w.alice);
    assert_eq(wallet(w, w.alice), 90);
    assert_eq(wallet(w, w.relayer), 0);
    assert_eq(shares(w, c.pot, w.alice), 0);
}

#[test(should_fail_with = "pot is open")]
unconstrained fn nobody_sends_a_refund_while_open() {
    let c = cast();
    withdraw_as(c.w, c.pot, c.w.carol, c.w.bob);
}

#[test]
unconstrained fn spent_pot_refunds_nothing() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, closing(pay(proposal(w), w.vendor, 60)));
    withdraw(w, c.pot, w.alice);
    assert_eq(wallet(w, w.alice), 80);
    assert_eq(shares(w, c.pot, w.alice), 0);
    let s = state(w, c.pot);
    assert_eq(s.shares, 40);
    assert_eq(s.balance, 0);
}

// No date lets the funds out: only a closing proposal does.
#[test(should_fail_with = "pot is open")]
unconstrained fn no_withdrawal_a_year_on() {
    let c = cast();
    c.w.env.mine_block_at(now(c.w) + 365 * DAY);
    withdraw(c.w, c.pot, c.w.bob);
}

// 90 in, 30 paid: 60 over 90 shares, so Dave's 20 refund 13.
#[test]
unconstrained fn pot_runs_a_year_on() {
    let c = cast();
    let w = c.w;
    w.env.mine_block_at(now(w) + 365 * DAY);
    join(w, c.setup, w.dave, MIN);
    contribute(w, c.pot, w.bob, 10);
    run(w, c.pot, vendor_bill(w));
    withdraw(w, c.pot, w.dave);
    assert_eq(wallet(w, w.dave), 93);
}
