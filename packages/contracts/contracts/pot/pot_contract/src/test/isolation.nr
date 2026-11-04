use crate::test::utils::{
    approve, balance, cast, cast_pot, change, contribute, DAY, deploy_pot, execute, FRANK_SECRET,
    join, META, MIN, no_rows, now, open, pay, pot_config, proposal, propose, refund_everyone,
    settlement, wallet, withdraw, World,
};
use aztec::protocol::{address::AztecAddress, traits::ToField};
use oxide_token_contract::OxideToken;
use pot_lib::config::compute_link_invitee;

global OTHER_SECRET: Field = 0x908;

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn approvals_stay_in_their_pot() {
    let c = cast();
    let mut w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);

    let other = cast_pot(&mut w, OTHER_SECRET);
    open(w, other, MIN);
    join(w, other.address, w.bob, 0, MIN);
    join(w, other.address, w.carol, 0, MIN);
    propose(w, other.address, w.alice, p);
    execute(w, other.address, w.bob, p, [w.alice, w.bob]);
}

/// A second pot of Alice's naming Bob, Carol, Eve, and a link of its own.
unconstrained fn other_pot(w: &mut World) -> AztecAddress {
    let (mut invitees, mut labels) = no_rows();
    invitees[0] = w.bob.to_field();
    invitees[1] = w.carol.to_field();
    invitees[2] = w.eve.to_field();
    invitees[3] = compute_link_invitee(FRANK_SECRET + 1);
    for i in 0..4 {
        labels[i] = 1 + i as Field;
    }
    let config = pot_config(*w, w.alice, 2, 5, now(*w) + 30 * DAY, invitees, labels);
    let setup = deploy_pot(w, OTHER_SECRET, config, invitees, labels);
    open(*w, setup, MIN);
    setup.address
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn tag_row_stays_in_its_pot() {
    let c = cast();
    let mut w = c.w;
    let other = other_pot(&mut w);
    join(w, other, w.dave, 0, MIN);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn link_row_stays_in_its_pot() {
    let c = cast();
    let mut w = c.w;
    let other = other_pot(&mut w);
    join(w, other, w.frank, FRANK_SECRET, MIN);
}

unconstrained fn assert_pot_holds_every_balance(w: World, pot: AztecAddress) {
    let mut sum = 0;
    for account in [w.alice, w.bob, w.carol, w.dave, w.frank] {
        sum += balance(w, pot, account);
    }
    assert_eq(wallet(w, pot), sum);
}

#[test]
unconstrained fn pot_holds_every_balance() {
    let c = cast();
    let w = c.w;
    assert_pot_holds_every_balance(w, c.pot);
    join(w, c.pot, w.frank, FRANK_SECRET, 35);
    assert_pot_holds_every_balance(w, c.pot);
    contribute(w, c.pot, w.bob, 12);
    assert_pot_holds_every_balance(w, c.pot);

    // Alice +10, Bob -12, Frank -18, pay the Bar 20, close.
    let mut p = pay(
        change(
            change(change(proposal(w), w.alice, 10, 0), w.bob, 0, 12),
            w.frank,
            0,
            18,
        ),
        w.bar,
        20,
    );
    p.close = true;
    propose(w, c.pot, w.frank, p);
    approve(w, c.pot, w.carol, p);
    execute(w, c.pot, w.carol, p, [w.carol, w.frank]);
    assert_pot_holds_every_balance(w, c.pot);
    assert_eq(wallet(w, w.bar), 20);

    withdraw(w, c.pot, w.alice, 13);
    assert_pot_holds_every_balance(w, c.pot);
    withdraw(w, c.pot, w.frank, 17);
    assert_pot_holds_every_balance(w, c.pot);
    assert_eq(balance(w, c.pot, w.alice), 17);
    assert_eq(balance(w, c.pot, w.frank), 0);
}

#[test]
unconstrained fn outside_transfer_changes_no_balance() {
    let c = cast();
    let w = c.w;
    w.env.call_private(w.eve, OxideToken::at(w.token).transfer(w.eve, c.pot, 10, META, 0));
    assert_eq(wallet(w, c.pot), 70);
    assert_eq(balance(w, c.pot, w.alice), 20);
    assert_eq(balance(w, c.pot, w.bob), 20);
    assert_eq(balance(w, c.pot, w.carol), 20);

    let p = refund_everyone(w);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    withdraw(w, c.pot, w.alice, 20);
    withdraw(w, c.pot, w.bob, 20);
    withdraw(w, c.pot, w.carol, 20);
    assert_eq(wallet(w, c.pot), 10);
    assert_eq(wallet(w, w.eve), 90);
}
