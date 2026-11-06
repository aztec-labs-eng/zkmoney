use crate::{
    Pot,
    test::utils::{
        authorize_transfer, cast_invites, cast_pot, deploy_pot, invite_claimed, is_member, join,
        link, META, MIN, no_invites, open, open_with, pot_config, POT_SECRET, scoped, shares, state,
        TAG, wallet, World, world,
    },
};
use pot_lib::{config::compute_link_invitee, MAX_INVITES, shares::MAX_MEMBER_SHARES};

#[test]
unconstrained fn creator_opens_pot_with_buy_in() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open(w, setup, MIN);
    let pot = setup.address;

    assert_eq(wallet(w, pot), 20);
    assert_eq(wallet(w, w.alice), 80);
    assert_eq(shares(w, pot, w.alice), 20);
    assert(is_member(w, pot, w.alice));
    let s = state(w, pot);
    assert_eq(s.members, 1);
    assert(!s.closed_down);
    assert_eq(s.shares, 20);
    assert_eq(s.balance, 20);
    for invitee in setup.invites {
        if invitee != 0 {
            assert(!invite_claimed(w, pot, invitee));
        }
    }
}

#[test(should_fail_with = "below the minimum contribution")]
unconstrained fn open_below_minimum_fails() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open(w, setup, 10);
}

#[test(should_fail_with = "shares above the member cap")]
unconstrained fn open_above_the_share_cap_fails() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open(w, setup, MAX_MEMBER_SHARES + 1);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn pot_opens_once() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open(w, setup, MIN);
    open(w, setup, MIN);
}

unconstrained fn open_bad(threshold: u8, max_members: u8, min: u128) {
    let mut w = world();
    let mut invites = cast_invites(w);
    // A cap of 5 takes four invites; any other cap takes as many as it can hold.
    if max_members != 5 {
        invites = no_invites();
        for i in 0..MAX_INVITES {
            if i + 1 < max_members as u32 {
                invites[i] = compute_link_invitee(0x1000 + i as Field);
            }
        }
    }
    let mut config = pot_config(w, w.alice, threshold, max_members, invites);
    config.min_contribution = min;
    let setup = deploy_pot(&mut w, POT_SECRET, config, invites);
    open(w, setup, 20);
}

#[test(should_fail_with = "threshold must be at least two")]
unconstrained fn open_rejects_threshold_of_one() {
    open_bad(1, 5, MIN);
}

#[test(should_fail_with = "threshold above the member cap")]
unconstrained fn open_rejects_threshold_above_cap() {
    open_bad(6, 5, MIN);
}

#[test(should_fail_with = "member cap above 11")]
unconstrained fn open_rejects_cap_above_eleven() {
    open_bad(2, 12, MIN);
}

#[test(should_fail_with = "minimum contribution required")]
unconstrained fn open_rejects_zero_minimum() {
    open_bad(2, 5, 0);
}

unconstrained fn open_with_invites(w: World, invites: [Field; MAX_INVITES]) {
    let mut w = w;
    let config = pot_config(w, w.alice, 2, 5, invites);
    let setup = deploy_pot(&mut w, POT_SECRET, config, invites);
    open(w, setup, MIN);
}

#[test(should_fail_with = "missing invite")]
unconstrained fn open_rejects_three_invites_for_five() {
    let w = world();
    let mut invites = cast_invites(w);
    invites[3] = 0;
    open_with_invites(w, invites);
}

#[test(should_fail_with = "invite past the member cap")]
unconstrained fn open_rejects_five_invites_for_five() {
    let w = world();
    let mut invites = cast_invites(w);
    invites[4] = link(w.eve);
    open_with_invites(w, invites);
}

#[test(should_fail_with = "repeated invite")]
unconstrained fn open_rejects_a_repeated_invite() {
    let w = world();
    let mut invites = cast_invites(w);
    invites[2] = invites[1];
    open_with_invites(w, invites);
}

#[test(should_fail_with = "invites do not match this pot")]
unconstrained fn open_rejects_an_invite_the_config_does_not_hash() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    let mut invites = setup.invites;
    invites[2] = link(w.eve);
    open_with(w, setup, setup.config, invites, MIN);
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
        Pot::at(pot).open(setup.config, setup.invites, TAG, MIN, META, 1),
    );
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn joining_fails_before_open() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    join(w, setup, w.bob, MIN);
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn contributing_fails_before_open() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    authorize_transfer(w, w.alice, setup.address, 10, 5);
    let _ = w.env.call_private_opts(
        w.alice,
        scoped(setup.address),
        Pot::at(setup.address).contribute(w.alice, 10, META, 5, 0),
    );
}
