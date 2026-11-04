use crate::{
    Pot,
    test::utils::{
        approve, balance, cast, execute, FRANK_SECRET, is_member, join, META, MIN, propose, row,
        settlement, state, TAG, wallet,
    },
};
use aztec::protocol::traits::ToField;
use aztec::test::helpers::test_environment::CallPrivateOptions;

#[test]
unconstrained fn friend_claims_tag_row() {
    let c = cast();
    let w = c.w;
    join(w, c.pot, w.dave, 0, MIN);
    assert_eq(state(w, c.pot).members, 4);
    assert_eq(balance(w, c.pot, w.dave), 20);
    assert_eq(wallet(w, c.pot), 80);
    assert(row(w, c.pot, w.dave.to_field()).claimed);
}

#[test]
unconstrained fn friend_claims_link_row() {
    let c = cast();
    let w = c.w;
    join(w, c.pot, w.frank, FRANK_SECRET, MIN);
    assert(is_member(w, c.pot, w.frank));
    assert_eq(balance(w, c.pot, w.frank), 20);
    assert_eq(wallet(w, w.frank), 80);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn link_row_seats_one_person() {
    let c = cast();
    let w = c.w;
    join(w, c.pot, w.frank, FRANK_SECRET, MIN);
    join(w, c.pot, w.eve, FRANK_SECRET, MIN);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn tag_row_seats_only_its_account() {
    let c = cast();
    join(c.w, c.pot, c.w.eve, 0, MIN);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn wrong_link_secret_fails() {
    let c = cast();
    join(c.w, c.pot, c.w.eve, FRANK_SECRET + 1, MIN);
}

#[test(should_fail_with = "Unknown auth witness for message hash")]
unconstrained fn join_needs_the_joiner() {
    let c = cast();
    let w = c.w;
    // Dave's account is scoped in, so only his consent is missing.
    let _ = w.env.call_private_opts(
        w.eve,
        CallPrivateOptions::new().with_additional_scopes([c.pot, w.dave]),
        Pot::at(c.pot).join(w.dave, 0, TAG, MIN, META, 1),
    );
}

#[test(should_fail_with = "below the minimum contribution")]
unconstrained fn join_below_minimum_fails() {
    let c = cast();
    join(c.w, c.pot, c.w.dave, 0, 10);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn member_takes_one_row() {
    let c = cast();
    join(c.w, c.pot, c.w.bob, FRANK_SECRET, MIN);
}

#[test(should_fail_with = "pot is closed")]
unconstrained fn closed_pot_refuses_joins() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    join(w, c.pot, w.dave, 0, MIN);
}

#[test(should_fail_with = "the pot cannot be a member")]
unconstrained fn pot_cannot_take_a_row() {
    let c = cast();
    let w = c.w;
    // With Frank's link, Eve tries to seat the pot itself: its transfer to itself needs no authwit.
    let _ = w.env.call_private_opts(
        w.eve,
        CallPrivateOptions::new().with_additional_scopes([c.pot]),
        Pot::at(c.pot).join(c.pot, FRANK_SECRET, TAG, MIN, META, 0),
    );
}
