use crate::{
    Pot,
    test::utils::{
        authorize_transfer, cast, contribute, META, relay_contribute, shares, state, TRANSFER_CAP,
        wallet,
    },
};
use aztec::test::helpers::test_environment::CallPrivateOptions;

#[test]
unconstrained fn member_tops_up() {
    let c = cast();
    let w = c.w;
    contribute(w, c.pot, w.bob, 10);
    assert_eq(shares(w, c.pot, w.bob), 30);
    assert_eq(wallet(w, c.pot), 70);
    assert_eq(wallet(w, w.bob), 70);
    let s = state(w, c.pot);
    assert_eq(s.shares, 70);
    assert_eq(s.balance, 70);
}

#[test]
unconstrained fn relayer_sends_a_contribution() {
    let c = cast();
    let w = c.w;
    relay_contribute(w, c.pot, w.bob, 10);
    assert_eq(shares(w, c.pot, w.bob), 30);
    assert_eq(wallet(w, w.bob), 70);
    assert_eq(wallet(w, w.relayer), 0);
}

#[test(should_fail_with = "Unknown auth witness for message hash")]
unconstrained fn contribution_needs_the_contributor() {
    let c = cast();
    let w = c.w;
    // Bob's account is scoped in and his transfer is approved, so only his consent to the
    // contribution is missing.
    authorize_transfer(w, w.bob, c.pot, 10, 1);
    let _ = w.env.call_private_opts(
        w.eve,
        CallPrivateOptions::new().with_additional_scopes([c.pot, w.bob]),
        Pot::at(c.pot).contribute(w.bob, 10, META, 1, 1),
    );
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn non_member_cannot_contribute() {
    let c = cast();
    contribute(c.w, c.pot, c.w.dave, 10);
}

// One transfer refunds them all.
#[test]
unconstrained fn member_tops_up_to_the_cap() {
    let c = cast();
    contribute(c.w, c.pot, c.w.bob, TRANSFER_CAP - 20);
    assert_eq(shares(c.w, c.pot, c.w.bob), TRANSFER_CAP);
}

#[test(should_fail_with = "shares above the transfer cap")]
unconstrained fn contribution_cannot_pass_the_transfer_cap() {
    let c = cast();
    contribute(c.w, c.pot, c.w.bob, TRANSFER_CAP - 20 + 1);
}
