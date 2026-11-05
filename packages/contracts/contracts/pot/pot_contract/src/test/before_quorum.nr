// A 3-of-5 pot holds only Alice and Bob.
use crate::test::utils::{
    approve, balance, cast_invites, DAY, deploy_pot, execute, join, MIN, no_invites, now, open,
    pot_config, POT_SECRET, PotSetup, propose, refund_everyone, state, wallet, withdraw, World,
    world,
};
use pot_lib::config::Invite;

unconstrained fn under_filled() -> (World, PotSetup) {
    let mut w = world();
    let invites = cast_invites(w);
    let config = pot_config(w, w.alice, 3, 5, now(w) + 30 * DAY, invites);
    let setup = deploy_pot(&mut w, POT_SECRET, config, invites);
    open(w, setup, MIN);
    join(w, setup, w.bob, 0, MIN);
    (w, setup)
}

#[test]
unconstrained fn under_filled_pot_runs_with_everyone() {
    let (w, setup) = under_filled();
    let pot = setup.address;
    let p = refund_everyone(w);
    propose(w, pot, w.alice, p);
    approve(w, pot, w.bob, p);
    execute(w, pot, w.bob, p, [w.alice, w.bob]);
    assert(state(w, pot).closed);
}

#[test(should_fail_with = "not enough approvals")]
unconstrained fn under_filled_pot_needs_everyone() {
    let (w, setup) = under_filled();
    let pot = setup.address;
    let p = refund_everyone(w);
    propose(w, pot, w.alice, p);
    execute(w, pot, w.alice, p, [w.alice]);
}

#[test(should_fail_with = "not enough approvals")]
unconstrained fn newcomer_must_approve_too() {
    let (w, setup) = under_filled();
    let pot = setup.address;
    let p = refund_everyone(w);
    propose(w, pot, w.alice, p);
    approve(w, pot, w.bob, p);
    join(w, setup, w.carol, 0, MIN);
    execute(w, pot, w.bob, p, [w.alice, w.bob]);
}

#[test]
unconstrained fn newcomer_approval_completes_the_run() {
    let (w, setup) = under_filled();
    let pot = setup.address;
    let p = refund_everyone(w);
    propose(w, pot, w.alice, p);
    approve(w, pot, w.bob, p);
    join(w, setup, w.carol, 0, MIN);
    approve(w, pot, w.carol, p);
    execute(w, pot, w.carol, p, [w.alice, w.bob, w.carol]);
    assert(state(w, pot).closed);
}

#[test]
unconstrained fn lone_creator_gets_buy_in_back() {
    let mut w = world();
    let mut invites = no_invites();
    invites[0] = Invite::tag(w.bob, 1);
    let config = pot_config(w, w.alice, 2, 2, now(w) + 30 * DAY, invites);
    let setup = deploy_pot(&mut w, POT_SECRET, config, invites);
    let pot = setup.address;
    open(w, setup, MIN);

    let p = refund_everyone(w);
    propose(w, pot, w.alice, p);
    execute(w, pot, w.alice, p, [w.alice]);
    withdraw(w, pot, w.alice, 20);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(balance(w, pot, w.alice), 0);
    assert_eq(wallet(w, pot), 0);
}
