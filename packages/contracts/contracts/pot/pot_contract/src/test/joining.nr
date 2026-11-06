use crate::{
    Pot,
    test::utils::{
        cast, close_down, invite_claimed, is_member, join, join_with, link, META, MIN, run, secret,
        shares, state, TAG, vendor_bill, wallet,
    },
};
use aztec::test::helpers::test_environment::CallPrivateOptions;
use pot_lib::shares::MAX_MEMBER_SHARES;

#[test]
unconstrained fn friend_claims_invite() {
    let c = cast();
    let w = c.w;
    join(w, c.setup, w.dave, MIN);
    assert(is_member(w, c.pot, w.dave));
    let s = state(w, c.pot);
    assert_eq(s.members, 4);
    assert_eq(s.shares, 80);
    assert_eq(s.balance, 80);
    assert_eq(shares(w, c.pot, w.dave), 20);
    assert_eq(wallet(w, w.dave), 80);
    assert_eq(wallet(w, c.pot), 80);
    assert(invite_claimed(w, c.pot, link(w.dave)));
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn invite_adds_one_member() {
    let c = cast();
    let w = c.w;
    join(w, c.setup, w.frank, MIN);
    join_with(w, c.setup, w.eve, secret(w.frank), MIN);
}

#[test(should_fail_with = "not invited")]
unconstrained fn wrong_link_secret_fails() {
    let c = cast();
    join(c.w, c.setup, c.w.eve, MIN);
}

#[test(should_fail_with = "below the minimum contribution")]
unconstrained fn join_below_minimum_fails() {
    let c = cast();
    join(c.w, c.setup, c.w.dave, 10);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn member_claims_one_invite() {
    let c = cast();
    join_with(c.w, c.setup, c.w.bob, secret(c.w.frank), MIN);
}

// Closing down burned every unclaimed invite.
#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn closed_down_pot_refuses_joins() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, vendor_bill(w));
    close_down(w, c.pot);
    join(w, c.setup, w.dave, MIN);
}

#[test(should_fail_with = "shares above the member cap")]
unconstrained fn join_cannot_pass_the_share_cap() {
    let c = cast();
    join(c.w, c.setup, c.w.dave, MAX_MEMBER_SHARES + 1);
}

#[test(should_fail_with = "invites do not match this pot")]
unconstrained fn join_needs_the_pots_invites() {
    let c = cast();
    let w = c.w;
    // Eve adds herself to the invites she presents.
    let mut invites = c.setup.invites;
    invites[4] = link(w.eve);
    let _ = w.env.call_private_opts(
        w.eve,
        CallPrivateOptions::new().with_additional_scopes([c.pot]),
        Pot::at(c.pot).join(secret(w.eve), invites, TAG, MIN, META, 0),
    );
}
