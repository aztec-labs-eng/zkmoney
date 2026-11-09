use crate::test::utils::{
    approve, Cast, cast, cast_pot, close_down, contribute, execute, join, MIN, open, POT_SECRET,
    propose, refund, vendor_bill, world,
};

unconstrained fn expired() -> Cast {
    let c = cast();
    c.w.env.mine_block_at(c.setup.config.expires_at);
    c
}

#[test(should_fail_with = "pot has not expired")]
unconstrained fn no_close_down_just_before_expiry() {
    let c = cast();
    c.w.env.mine_block_at(c.setup.config.expires_at - 1);
    close_down(c.w, c.pot);
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn no_refund_at_expiry_before_close_down() {
    let c = expired();
    refund(c.w, c.pot, c.w.bob);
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
