use crate::test::utils::{
    approve, balance, change, closing, DAY, deploy_pot, execute, invite_claimed, join, link, MIN,
    new_member, no_invites, now, open, pot_config, POT_SECRET, proposal, propose, wallet, withdraw,
    World, world,
};
use aztec::protocol::address::AztecAddress;
use pot_lib::{config::compute_link_invitee, MAX_INVITES, MAX_MEMBERS, proposal::Proposal};

#[test]
unconstrained fn full_pot_opens() {
    let mut w = world();
    let mut invites = no_invites();
    for i in 0..MAX_INVITES {
        invites[i] = compute_link_invitee(0x1000 + i as Field);
    }
    let config = pot_config(w, w.alice, 2, MAX_MEMBERS as u8, now(w) + 30 * DAY, invites);
    let setup = deploy_pot(&mut w, POT_SECRET, config, invites);
    open(w, setup, MIN);
    for i in 0..MAX_INVITES {
        assert(!invite_claimed(w, setup.address, invites[i]));
    }
}

/// Alice and ten more members, each in with 20.
unconstrained fn full_pot(threshold: u8) -> (World, AztecAddress, [AztecAddress; MAX_MEMBERS]) {
    let mut w = world();
    let mut members = [AztecAddress::zero(); MAX_MEMBERS];
    members[0] = w.alice;
    members[1] = w.bob;
    members[2] = w.carol;
    members[3] = w.dave;
    members[4] = w.frank;
    members[5] = w.eve;
    for i in 6..MAX_MEMBERS {
        members[i] = new_member(&mut w);
    }
    let mut invites = no_invites();
    for i in 0..MAX_INVITES {
        invites[i] = link(members[i + 1]);
    }
    let config = pot_config(w, w.alice, threshold, MAX_MEMBERS as u8, now(w) + 30 * DAY, invites);
    let setup = deploy_pot(&mut w, POT_SECRET, config, invites);
    open(w, setup, MIN);
    for i in 1..MAX_MEMBERS {
        join(w, setup, members[i], MIN);
    }
    (w, setup.address, members)
}

#[test]
unconstrained fn full_settlement_runs() {
    let (w, pot, members) = full_pot(2);
    // Alice +10, everyone else -1.
    let mut p = proposal(w);
    for i in 0..MAX_MEMBERS {
        p = if i == 0 {
            change(p, members[i], 10, 0)
        } else {
            change(p, members[i], 0, 1)
        };
    }
    p = closing(p);
    propose(w, pot, w.alice, p);
    approve(w, pot, w.bob, p);
    execute(w, pot, w.bob, p, [w.alice, w.bob]);

    assert_eq(balance(w, pot, w.alice), 30);
    withdraw(w, pot, w.alice, 30);
    assert_eq(wallet(w, w.alice), 110);
    for i in 1..MAX_MEMBERS {
        assert_eq(balance(w, pot, members[i]), 19);
        withdraw(w, pot, members[i], 19);
        assert_eq(wallet(w, members[i]), 99);
    }
    assert_eq(wallet(w, pot), 0);
}

unconstrained fn approved_by_everyone() -> (World, AztecAddress, [AztecAddress; MAX_MEMBERS], Proposal) {
    let (w, pot, members) = full_pot(MAX_MEMBERS as u8);
    let p = change(change(proposal(w), w.alice, 1, 0), w.bob, 0, 1);
    propose(w, pot, w.alice, p);
    for i in 1..MAX_MEMBERS {
        approve(w, pot, members[i], p);
    }
    (w, pot, members, p)
}

#[test]
unconstrained fn eleven_approvals_run() {
    let (w, pot, members, p) = approved_by_everyone();
    execute(w, pot, w.eve, p, members);
    assert_eq(balance(w, pot, w.alice), 21);
    assert_eq(balance(w, pot, w.bob), 19);
}

#[test(should_fail_with = "not enough approvals")]
unconstrained fn ten_approvals_do_not() {
    let (w, pot, members, p) = approved_by_everyone();
    let mut ten = [AztecAddress::zero(); MAX_MEMBERS - 1];
    for i in 0..MAX_MEMBERS - 1 {
        ten[i] = members[i];
    }
    execute(w, pot, w.eve, p, ten);
}
