// `close_down` counts every member's shares and burns every unclaimed invite.
use crate::test::utils::{
    Cast, cast, close_down, expire, invite_claimed, link, run, shares, state, vendor_bill,
};

/// The vendor bill ran and the pot expired: 30 left over 60 shares.
unconstrained fn expired() -> Cast {
    let c = cast();
    run(c.w, c.pot, vendor_bill(c.w));
    expire(c.w, c.pot);
    c
}

#[test]
unconstrained fn close_down_burns_the_unclaimed_invites() {
    let c = expired();
    let w = c.w;
    close_down(w, c.pot);
    assert(invite_claimed(w, c.pot, link(w.dave)));
    assert(invite_claimed(w, c.pot, link(w.frank)));
    let s = state(w, c.pot);
    assert(s.closed_down);
    assert_eq(s.shares, 60);
    assert_eq(s.balance, 30);
    assert_eq(shares(w, c.pot, w.carol), 20);
}

#[test(should_fail_with = "pot has not expired")]
unconstrained fn open_pot_does_not_close_down() {
    let c = cast();
    close_down(c.w, c.pot);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn pot_closes_down_once() {
    let c = expired();
    close_down(c.w, c.pot);
    close_down(c.w, c.pot);
}
