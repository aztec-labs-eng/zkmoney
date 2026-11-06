use crate::test::utils::{cast, contribute, shares, state, wallet};
use pot_lib::shares::MAX_MEMBER_SHARES;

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

#[test(should_fail_with = "shares above the member cap")]
unconstrained fn contribution_cannot_pass_the_member_cap() {
    let c = cast();
    contribute(c.w, c.pot, c.w.bob, MAX_MEMBER_SHARES - 20 + 1);
}
