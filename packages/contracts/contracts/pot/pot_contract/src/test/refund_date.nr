use crate::test::utils::{
    approve, balance, Cast, cast, contribute, execute, join, MIN, propose, settlement, wallet,
    withdraw, withdraw_as,
};

unconstrained fn past_refund_date() -> Cast {
    let c = cast();
    c.w.env.mine_block_at(c.setup.config.refund_at + 1);
    c
}

#[test]
unconstrained fn anyone_sends_balances_home() {
    let c = past_refund_date();
    let w = c.w;
    withdraw_as(w, c.pot, w.eve, w.alice, 20);
    withdraw_as(w, c.pot, w.eve, w.bob, 20);
    withdraw_as(w, c.pot, w.eve, w.carol, 20);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(wallet(w, w.carol), 100);
    assert_eq(wallet(w, w.eve), 100);
    assert_eq(wallet(w, c.pot), 0);
}

#[test]
unconstrained fn unsettled_game_refunds_buy_ins() {
    let c = cast();
    let w = c.w;
    propose(w, c.pot, w.alice, settlement(c));
    w.env.mine_block_at(c.setup.config.refund_at);
    withdraw(w, c.pot, w.alice, 20);
    withdraw(w, c.pot, w.bob, 20);
    withdraw(w, c.pot, w.carol, 20);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(wallet(w, w.carol), 100);
}

#[test(should_fail_with = "refund date has passed")]
unconstrained fn no_join_after_refund_date() {
    let c = past_refund_date();
    join(c.w, c.setup, c.w.dave, 0, MIN);
}

#[test(should_fail_with = "refund date has passed")]
unconstrained fn no_contribution_after_refund_date() {
    let c = past_refund_date();
    contribute(c.w, c.pot, c.w.bob, 10);
}

#[test(should_fail_with = "refund date has passed")]
unconstrained fn no_run_after_refund_date() {
    let c = cast();
    let w = c.w;
    let mut p = settlement(c);
    p.valid_until = c.setup.config.refund_at + 10;
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    w.env.mine_block_at(c.setup.config.refund_at + 1);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}

#[test]
unconstrained fn withdrawal_works_after_refund_date() {
    let c = past_refund_date();
    let w = c.w;
    withdraw(w, c.pot, w.bob, 20);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(balance(w, c.pot, w.bob), 0);
}

#[test(should_fail_with = "refund date has passed")]
unconstrained fn contribution_fails_at_the_refund_date() {
    let c = cast();
    c.w.env.mine_block_at(c.setup.config.refund_at);
    contribute(c.w, c.pot, c.w.bob, 10);
}

#[test]
unconstrained fn anyone_withdraws_at_the_refund_date() {
    let c = cast();
    let w = c.w;
    w.env.mine_block_at(c.setup.config.refund_at);
    withdraw_as(w, c.pot, w.eve, w.bob, 20);
    assert_eq(wallet(w, w.bob), 100);
}

#[test]
unconstrained fn silent_member_still_refunded() {
    let c = past_refund_date();
    let w = c.w;
    withdraw_as(w, c.pot, w.bob, w.carol, 20);
    assert_eq(wallet(w, w.carol), 100);
    assert_eq(balance(w, c.pot, w.carol), 0);
}
