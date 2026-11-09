use crate::test::utils::{
    cast_invites, cast_pot, deploy_pot, invite_claimed, is_member, open_with, pot_config,
    POT_SECRET, state, wallet, world,
};

#[test]
unconstrained fn opening_adds_no_member() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open_with(w, setup, setup.config, setup.invites);
    let pot = setup.address;

    assert_eq(wallet(w, pot), 0);
    assert_eq(wallet(w, w.alice), 100);
    assert(!is_member(w, pot, w.alice));
    let s = state(w, pot);
    assert_eq(s.members, 0);
    assert_eq(s.shares, 0);
    for invitee in setup.invites {
        if invitee != 0 {
            assert(!invite_claimed(w, pot, invitee));
        }
    }
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn pot_opens_once() {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open_with(w, setup, setup.config, setup.invites);
    open_with(w, setup, setup.config, setup.invites);
}

// `pot_lib`'s config tests hold every rule; this shows `open` checks them.
#[test(should_fail_with = "repeated invite")]
unconstrained fn open_rejects_a_repeated_invite() {
    let mut w = world();
    let mut invites = cast_invites(w);
    invites[2] = invites[1];
    let config = pot_config(w, 2, 5);
    let setup = deploy_pot(&mut w, POT_SECRET, config, invites);
    open_with(w, setup, config, invites);
}
