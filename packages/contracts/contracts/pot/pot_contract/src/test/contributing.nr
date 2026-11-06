use crate::{Pot, test::utils::{cast, contribute, META, run, shares, state, vendor_bill, wallet}};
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

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn non_member_cannot_contribute() {
    let c = cast();
    contribute(c.w, c.pot, c.w.dave, 10);
}

#[test(should_fail_with = "Unknown auth witness for message hash")]
unconstrained fn contribution_needs_the_contributor() {
    let c = cast();
    let w = c.w;
    // Bob's account is scoped in, so only his consent is missing.
    let _ = w.env.call_private_opts(
        w.eve,
        CallPrivateOptions::new().with_additional_scopes([c.pot, w.bob]),
        Pot::at(c.pot).contribute(w.bob, 10, META, 1),
    );
}

#[test(should_fail_with = "pot is closed")]
unconstrained fn no_contribution_after_close() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, vendor_bill(w));
    contribute(w, c.pot, w.bob, 5);
}
