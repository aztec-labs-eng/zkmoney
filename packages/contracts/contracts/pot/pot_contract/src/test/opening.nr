use crate::{
    Pot,
    test::utils::{
        authorize_transfer, balance, cast_pot, cast_rows, DAY, deploy_pot, FRANK_SECRET, is_member,
        join, META, MIN, now, open, open_with, pot_config, POT_SECRET, row, scoped, state, TAG,
        wallet, World, world,
    },
};
use aztec::protocol::traits::ToField;
use pot_lib::config::compute_link_invitee;

#[test]
unconstrained fn creator_opens_pot_with_buy_in() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open(w, setup, MIN);
    let pot = setup.address;

    assert_eq(wallet(w, pot), 20);
    assert_eq(wallet(w, w.alice), 80);
    assert_eq(balance(w, pot, w.alice), 20);
    assert(is_member(w, pot, w.alice));
    let s = state(w, pot);
    assert_eq(s.members, 1);
    assert(!s.closed);
    for invitee in [
        w.bob.to_field(),
        w.carol.to_field(),
        w.dave.to_field(),
        compute_link_invitee(FRANK_SECRET),
    ] {
        let r = row(w, pot, invitee);
        assert(r.exists);
        assert(!r.claimed);
    }
    assert(!row(w, pot, w.eve.to_field()).exists);
}

#[test(should_fail_with = "below the minimum contribution")]
unconstrained fn open_below_minimum_fails() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open(w, setup, 10);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn pot_opens_once() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open(w, setup, MIN);
    open(w, setup, MIN);
}

unconstrained fn open_bad(threshold: u8, max_members: u8, min: u128, refund_in: u64) {
    let mut w = world();
    let (mut invitees, mut labels) = cast_rows(w);
    // A cap of 5 takes four rows; any other cap takes as many as it can hold.
    if max_members != 5 {
        for i in 0..15 {
            if i + 1 < max_members as u32 {
                invitees[i] = 0x1000 + i as Field;
                labels[i] = 0;
            } else {
                invitees[i] = 0;
                labels[i] = 0;
            }
        }
    }
    let mut config = pot_config(
        w,
        w.alice,
        threshold,
        max_members,
        now(w) + refund_in,
        invitees,
        labels,
    );
    config.min_contribution = min;
    let setup = deploy_pot(&mut w, POT_SECRET, config, invitees, labels);
    open(w, setup, 20);
}

#[test(should_fail_with = "threshold must be at least two")]
unconstrained fn open_rejects_threshold_of_one() {
    open_bad(1, 5, MIN, 30 * DAY);
}

#[test(should_fail_with = "threshold above the member cap")]
unconstrained fn open_rejects_threshold_above_cap() {
    open_bad(6, 5, MIN, 30 * DAY);
}

#[test(should_fail_with = "member cap above 16")]
unconstrained fn open_rejects_cap_above_sixteen() {
    open_bad(2, 17, MIN, 30 * DAY);
}

#[test(should_fail_with = "minimum contribution required")]
unconstrained fn open_rejects_zero_minimum() {
    open_bad(2, 5, 0, 30 * DAY);
}

#[test(should_fail_with = "refund date has passed")]
unconstrained fn open_rejects_past_refund_date() {
    open_bad(2, 5, MIN, 0);
}

unconstrained fn open_with_rows(w: World, invitees: [Field; 15], labels: [Field; 15]) {
    let mut w = w;
    let config = pot_config(w, w.alice, 2, 5, now(w) + 30 * DAY, invitees, labels);
    let setup = deploy_pot(&mut w, POT_SECRET, config, invitees, labels);
    open(w, setup, MIN);
}

#[test(should_fail_with = "missing row")]
unconstrained fn open_rejects_three_rows_for_five() {
    let w = world();
    let (mut invitees, mut labels) = cast_rows(w);
    invitees[3] = 0;
    labels[3] = 0;
    open_with_rows(w, invitees, labels);
}

#[test(should_fail_with = "row past the member cap")]
unconstrained fn open_rejects_five_rows_for_five() {
    let w = world();
    let (mut invitees, mut labels) = cast_rows(w);
    invitees[4] = w.eve.to_field();
    labels[4] = 1;
    open_with_rows(w, invitees, labels);
}

#[test(should_fail_with = "repeated row")]
unconstrained fn open_rejects_a_repeated_tag_row() {
    let w = world();
    let (mut invitees, labels) = cast_rows(w);
    invitees[1] = w.dave.to_field();
    open_with_rows(w, invitees, labels);
}

#[test(should_fail_with = "repeated row")]
unconstrained fn open_rejects_a_repeated_link_row() {
    let w = world();
    let (mut invitees, labels) = cast_rows(w);
    invitees[2] = compute_link_invitee(FRANK_SECRET);
    open_with_rows(w, invitees, labels);
}

#[test(should_fail_with = "config does not match this pot")]
unconstrained fn open_rejects_a_minimum_the_address_does_not_commit_to() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    let mut config = setup.config;
    config.min_contribution = 10;
    open_with(w, setup, config, setup.invitees, setup.labels, MIN);
}

#[test(should_fail_with = "rows do not match this pot")]
unconstrained fn open_rejects_a_row_the_address_does_not_commit_to() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    let mut invitees = setup.invitees;
    invitees[2] = w.eve.to_field();
    open_with(w, setup, setup.config, invitees, setup.labels, MIN);
}

#[test(should_fail_with = "Unknown auth witness for message hash")]
unconstrained fn opening_needs_the_creator() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    let pot = setup.address;
    // Eve sends Alice's opening; Alice's account is scoped in, so only her consent is missing.
    let _ = w.env.call_private_opts(
        w.eve,
        aztec::test::helpers::test_environment::CallPrivateOptions::new().with_additional_scopes([
            pot, w.alice,
        ]),
        Pot::at(pot).open(setup.config, setup.invitees, setup.labels, TAG, MIN, META, 1),
    );
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn joining_fails_before_open() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    join(w, setup.address, w.bob, 0, MIN);
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn contributing_fails_before_open() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    authorize_transfer(w, w.alice, setup.address, 10, 5);
    let _ = w.env.call_private_opts(
        w.alice,
        scoped(setup.address),
        Pot::at(setup.address).contribute(w.alice, 10, META, 5),
    );
}
