use crate::test::utils::{
    approve, Cast, cast, cast_pot, close_down, contribute, execute, invite_claimed, join, link, MIN,
    open, pay, POT_SECRET, proposal, propose, refund, refund_as, run, state, vendor_bill, wallet,
    world,
};

unconstrained fn expired() -> Cast {
    let c = cast();
    c.w.env.mine_block_at(c.setup.config.expires_at);
    c
}

#[test]
unconstrained fn anyone_refunds_everyone_at_expiry() {
    let c = expired();
    let w = c.w;
    close_down(w, c.pot);
    refund_as(w, c.pot, w.eve, w.alice);
    refund_as(w, c.pot, w.eve, w.bob);
    refund_as(w, c.pot, w.eve, w.carol);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(wallet(w, w.carol), 100);
    assert_eq(wallet(w, w.eve), 100);
    assert_eq(wallet(w, c.pot), 0);
    let s = state(w, c.pot);
    assert(s.closed);
    assert_eq(s.shares, 0);
    assert_eq(s.balance, 0);
}

// 30 paid without closing: 30 left over 60 shares.
#[test]
unconstrained fn expiry_refunds_what_is_left() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, pay(proposal(w), w.vendor, 30));
    w.env.mine_block_at(c.setup.config.expires_at);
    close_down(w, c.pot);
    refund(w, c.pot, w.alice);
    refund(w, c.pot, w.bob);
    refund(w, c.pot, w.carol);
    assert_eq(wallet(w, w.alice), 90);
    assert_eq(wallet(w, w.bob), 90);
    assert_eq(wallet(w, w.carol), 90);
    assert_eq(wallet(w, c.pot), 0);
}

#[test]
unconstrained fn unrun_proposal_pays_nothing_at_expiry() {
    let c = cast();
    let w = c.w;
    propose(w, c.pot, w.alice, vendor_bill(w));
    w.env.mine_block_at(c.setup.config.expires_at);
    close_down(w, c.pot);
    refund(w, c.pot, w.bob);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(wallet(w, w.vendor), 0);
}

#[test(should_fail_with = "pot is open")]
unconstrained fn no_close_down_just_before_expiry() {
    let c = cast();
    c.w.env.mine_block_at(c.setup.config.expires_at - 1);
    close_down(c.w, c.pot);
}

#[test(should_fail_with = "pot is not closed down")]
unconstrained fn no_refund_at_expiry_before_close_down() {
    let c = expired();
    refund(c.w, c.pot, c.w.bob);
}

#[test]
unconstrained fn anyone_closes_down_an_expired_pot() {
    let c = expired();
    let w = c.w;
    close_down(w, c.pot);
    refund(w, c.pot, w.bob);
    assert(state(w, c.pot).closed);
    assert(invite_claimed(w, c.pot, link(w.dave)));
    assert(invite_claimed(w, c.pot, link(w.frank)));
    refund(w, c.pot, w.carol);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(wallet(w, w.carol), 100);
    assert_eq(wallet(w, c.pot), 20);
}

#[test]
unconstrained fn pot_closed_by_a_proposal_closes_down_after_expiry() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, vendor_bill(w));
    w.env.mine_block_at(c.setup.config.expires_at);
    close_down(w, c.pot);
    refund(w, c.pot, w.bob);
    assert_eq(wallet(w, w.bob), 90);
}

#[test(should_fail_with = "pot has expired")]
unconstrained fn no_open_at_expiry() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    w.env.mine_block_at(setup.config.expires_at);
    open(w, setup, MIN);
}

#[test(should_fail_with = "pot has expired")]
unconstrained fn no_join_at_expiry() {
    let c = expired();
    join(c.w, c.setup, c.w.dave, MIN);
}

#[test(should_fail_with = "pot has expired")]
unconstrained fn no_contribution_at_expiry() {
    let c = expired();
    contribute(c.w, c.pot, c.w.bob, 10);
}

// Approved before the expiry, valid past it.
#[test(should_fail_with = "pot has expired")]
unconstrained fn no_run_at_expiry() {
    let c = cast();
    let w = c.w;
    let mut p = vendor_bill(w);
    p.valid_until = c.setup.config.expires_at + 10;
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    w.env.mine_block_at(c.setup.config.expires_at);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}
