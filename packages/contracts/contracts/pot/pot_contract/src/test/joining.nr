use crate::{
    Pot,
    test::utils::{
        approve, balance, cast, DAY, deploy_pot, execute, FRANK_SECRET, invite_claimed, is_member,
        join, META, MIN, no_invites, now, open, pot_config, POT_SECRET, PotSetup, propose,
        settlement, state, TAG, wallet, World, world,
    },
};
use aztec::protocol::traits::ToField;
use aztec::test::helpers::test_environment::CallPrivateOptions;
use pot_lib::config::{Invite, LINK_INVITE, TAG_INVITE};

/// Alice's 2-of-2 pot, opened, whose one invite is `invite`.
unconstrained fn open_inviting(w: &mut World, invite: Invite) -> PotSetup {
    let mut invites = no_invites();
    invites[0] = invite;
    let config = pot_config(*w, w.alice, 2, 2, now(*w) + 30 * DAY, invites);
    let setup = deploy_pot(w, POT_SECRET, config, invites);
    open(*w, setup, MIN);
    setup
}

#[test]
unconstrained fn friend_claims_tag_invite() {
    let c = cast();
    let w = c.w;
    join(w, c.setup, w.dave, 0, MIN);
    assert_eq(state(w, c.pot).members, 4);
    assert_eq(balance(w, c.pot, w.dave), 20);
    assert_eq(wallet(w, c.pot), 80);
    assert(invite_claimed(w, c.pot, w.dave.to_field()));
}

#[test]
unconstrained fn friend_claims_link_invite() {
    let c = cast();
    let w = c.w;
    join(w, c.setup, w.frank, FRANK_SECRET, MIN);
    assert(is_member(w, c.pot, w.frank));
    assert_eq(balance(w, c.pot, w.frank), 20);
    assert_eq(wallet(w, w.frank), 80);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn link_invite_seats_one_person() {
    let c = cast();
    let w = c.w;
    join(w, c.setup, w.frank, FRANK_SECRET, MIN);
    join(w, c.setup, w.eve, FRANK_SECRET, MIN);
}

#[test(should_fail_with = "not invited")]
unconstrained fn tag_invite_seats_only_its_account() {
    let c = cast();
    join(c.w, c.setup, c.w.eve, 0, MIN);
}

#[test(should_fail_with = "not invited")]
unconstrained fn wrong_link_secret_fails() {
    let c = cast();
    join(c.w, c.setup, c.w.eve, FRANK_SECRET + 1, MIN);
}

#[test(should_fail_with = "not invited")]
unconstrained fn link_secret_cannot_claim_a_tag_invite() {
    let mut w = world();
    let invitee = Invite::link(FRANK_SECRET, 0).invitee;
    let setup = open_inviting(&mut w, Invite { kind: TAG_INVITE, invitee, label: 0 });
    join(w, setup, w.frank, FRANK_SECRET, MIN);
}

#[test(should_fail_with = "not invited")]
unconstrained fn account_cannot_claim_a_link_invite() {
    let mut w = world();
    let invitee = w.dave.to_field();
    let setup = open_inviting(&mut w, Invite { kind: LINK_INVITE, invitee, label: 0 });
    join(w, setup, w.dave, 0, MIN);
}

#[test(should_fail_with = "Unknown auth witness for message hash")]
unconstrained fn join_needs_the_joiner() {
    let c = cast();
    let w = c.w;
    // Dave's account is scoped in, so only his consent is missing.
    let _ = w.env.call_private_opts(
        w.eve,
        CallPrivateOptions::new().with_additional_scopes([c.pot, w.dave]),
        Pot::at(c.pot).join(w.dave, 0, c.setup.invites, TAG, MIN, META, 1),
    );
}

#[test(should_fail_with = "below the minimum contribution")]
unconstrained fn join_below_minimum_fails() {
    let c = cast();
    join(c.w, c.setup, c.w.dave, 0, 10);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn member_claims_one_invite() {
    let c = cast();
    join(c.w, c.setup, c.w.bob, FRANK_SECRET, MIN);
}

#[test(should_fail_with = "pot is closed")]
unconstrained fn closed_pot_refuses_joins() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    join(w, c.setup, w.dave, 0, MIN);
}

#[test(should_fail_with = "the pot cannot be a member")]
unconstrained fn pot_cannot_claim_an_invite() {
    let c = cast();
    let w = c.w;
    // With Frank's link, Eve tries to seat the pot itself: its transfer to itself needs no authwit.
    let _ = w.env.call_private_opts(
        w.eve,
        CallPrivateOptions::new().with_additional_scopes([c.pot]),
        Pot::at(c.pot).join(c.pot, FRANK_SECRET, c.setup.invites, TAG, MIN, META, 0),
    );
}

#[test(should_fail_with = "invites do not match this pot")]
unconstrained fn join_needs_the_pots_invites() {
    let c = cast();
    let w = c.w;
    // Eve adds herself to the invites she presents.
    let mut invites = c.setup.invites;
    invites[4] = Invite::tag(w.eve, 0);
    let _ = w.env.call_private_opts(
        w.eve,
        CallPrivateOptions::new().with_additional_scopes([c.pot]),
        Pot::at(c.pot).join(w.eve, 0, invites, TAG, MIN, META, 0),
    );
}
