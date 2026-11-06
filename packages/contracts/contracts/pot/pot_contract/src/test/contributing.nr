use crate::test::utils::{cast, contribute, run, shares, state, vendor_bill, wallet};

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

#[test(should_fail_with = "pot is closed")]
unconstrained fn no_contribution_after_close() {
    let c = cast();
    let w = c.w;
    run(w, c.pot, vendor_bill(w));
    contribute(w, c.pot, w.bob, 5);
}
