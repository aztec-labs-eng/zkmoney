// A 3-of-5 pot holds only Alice and Bob.
use crate::test::utils::{
    approve, cast_invites, close_down, deploy_pot, execute, join, link, MIN, no_invites, open,
    pot_config, POT_SECRET, PotSetup, propose, refund, refund_everyone, shares, state, wallet,
    World, world,
};

unconstrained fn under_filled() -> (World, PotSetup) {
    let mut w = world();
    let invites = cast_invites(w);
    let config = pot_config(w, w.alice, 3, 5, invites);
    let setup = deploy_pot(&mut w, POT_SECRET, config, invites);
    open(w, setup, MIN);
    join(w, setup, w.bob, MIN);
    (w, setup)
}

#[test(should_fail_with = "not enough approvals")]
unconstrained fn under_filled_pot_cannot_run() {
    let (w, setup) = under_filled();
    let pot = setup.address;
    let p = refund_everyone(w);
    propose(w, pot, w.alice, p);
    approve(w, pot, w.bob, p);
    execute(w, pot, w.bob, p, [w.alice, w.bob]);
}

#[test]
unconstrained fn under_filled_pot_refunds_at_expiry() {
    let (w, setup) = under_filled();
    let pot = setup.address;
    w.env.mine_block_at(setup.config.expires_at);
    close_down(w, pot);
    refund(w, pot, w.alice);
    refund(w, pot, w.bob);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(wallet(w, w.bob), 100);
    assert_eq(wallet(w, pot), 0);
}

#[test(should_fail_with = "not enough approvals")]
unconstrained fn newcomer_must_approve_too() {
    let (w, setup) = under_filled();
    let pot = setup.address;
    let p = refund_everyone(w);
    propose(w, pot, w.alice, p);
    approve(w, pot, w.bob, p);
    join(w, setup, w.carol, MIN);
    execute(w, pot, w.bob, p, [w.alice, w.bob]);
}

#[test]
unconstrained fn newcomer_approval_completes_the_run() {
    let (w, setup) = under_filled();
    let pot = setup.address;
    let p = refund_everyone(w);
    propose(w, pot, w.alice, p);
    approve(w, pot, w.bob, p);
    join(w, setup, w.carol, MIN);
    approve(w, pot, w.carol, p);
    execute(w, pot, w.carol, p, [w.alice, w.bob, w.carol]);
    assert(state(w, pot).closed);
}

#[test]
unconstrained fn lone_creator_gets_buy_in_back_at_expiry() {
    let mut w = world();
    let mut invites = no_invites();
    invites[0] = link(w.bob);
    let config = pot_config(w, w.alice, 2, 2, invites);
    let setup = deploy_pot(&mut w, POT_SECRET, config, invites);
    let pot = setup.address;
    open(w, setup, MIN);

    w.env.mine_block_at(setup.config.expires_at);
    close_down(w, pot);
    refund(w, pot, w.alice);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(shares(w, pot, w.alice), 0);
    assert_eq(wallet(w, pot), 0);
}
