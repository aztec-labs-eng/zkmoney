// `close_down` finalizes every member's shares and burns every unclaimed invite.
use crate::test::utils::{
    Cast, cast, close_down, close_down_with, expire, invite_claimed, link, roster, run, shares,
    state, vendor_bill,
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

#[test(should_fail_with = "pot is closed down")]
unconstrained fn pot_closes_down_once() {
    let c = expired();
    close_down(c.w, c.pot);
    close_down(c.w, c.pot);
}

// Leaving Carol out burns her claimed invite.
#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn close_down_cannot_leave_a_member_out() {
    let c = expired();
    let mut members = roster(c.w, c.pot);
    members[2] = std::mem::zeroed();
    close_down_with(c.w, c.pot, members);
}

#[test(should_fail_with = "member listed under another invite")]
unconstrained fn close_down_takes_each_member_under_their_invite() {
    let c = expired();
    let mut members = roster(c.w, c.pot);
    members[1] = c.w.carol;
    members[2] = c.w.bob;
    close_down_with(c.w, c.pot, members);
}

#[test(should_fail_with = "the creator comes first")]
unconstrained fn close_down_starts_with_the_creator() {
    let c = expired();
    let mut members = roster(c.w, c.pot);
    members[0] = c.w.bob;
    members[1] = c.w.alice;
    close_down_with(c.w, c.pot, members);
}

#[test(should_fail_with = "member past the invites")]
unconstrained fn close_down_lists_nobody_past_the_invites() {
    let c = expired();
    let mut members = roster(c.w, c.pot);
    members[6] = c.w.alice;
    close_down_with(c.w, c.pot, members);
}
