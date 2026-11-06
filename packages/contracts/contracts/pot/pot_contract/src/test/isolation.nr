use crate::test::utils::{
    approve, cast, cast_pot, close_down, closing, contribute, deploy_pot, execute, join, link, META,
    MIN, no_invites, open, pay, pot_config, proposal, propose, refund, refund_everyone, run, shares,
    state, vendor_bill, wallet, World,
};
use aztec::protocol::address::AztecAddress;
use oxide_token_contract::OxideToken;

global OTHER_SECRET: Field = 0x908;

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn approvals_stay_in_their_pot() {
    let c = cast();
    let mut w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);

    let other = cast_pot(&mut w, OTHER_SECRET);
    open(w, other, MIN);
    join(w, other, w.bob, MIN);
    join(w, other, w.carol, MIN);
    propose(w, other.address, w.alice, p);
    execute(w, other.address, w.bob, p, [w.alice, w.bob]);
}

#[test(should_fail_with = "not invited")]
unconstrained fn invite_stays_in_its_pot() {
    let c = cast();
    let mut w = c.w;
    // A second pot of Alice's, inviting Bob, Carol and Eve.
    let mut invites = no_invites();
    invites[0] = link(w.bob);
    invites[1] = link(w.carol);
    invites[2] = link(w.eve);
    let config = pot_config(w, w.alice, 2, 4, invites);
    let other = deploy_pot(&mut w, OTHER_SECRET, config, invites);
    open(w, other, MIN);
    join(w, other, w.dave, MIN);
}

/// The pot holds its balance, and its shares are its members'.
unconstrained fn assert_pot_accounts(w: World, pot: AztecAddress) {
    let s = state(w, pot);
    assert_eq(wallet(w, pot), s.balance);
    let mut sum = 0;
    for account in [w.alice, w.bob, w.carol, w.dave, w.frank] {
        sum += shares(w, pot, account);
    }
    assert_eq(s.shares, sum);
}

#[test]
unconstrained fn pot_accounts_for_every_move() {
    let c = cast();
    let w = c.w;
    assert_pot_accounts(w, c.pot);
    join(w, c.setup, w.frank, 35);
    assert_pot_accounts(w, c.pot);
    contribute(w, c.pot, w.bob, 12);
    assert_pot_accounts(w, c.pot);

    // 107 in, pay the vendor 20 and Eve 7, close: 80 over 107 shares.
    let p = closing(pay(pay(proposal(w), w.vendor, 20), w.eve, 7));
    propose(w, c.pot, w.frank, p);
    approve(w, c.pot, w.carol, p);
    execute(w, c.pot, w.carol, p, [w.carol, w.frank]);
    assert_pot_accounts(w, c.pot);
    assert_eq(wallet(w, w.vendor), 20);

    close_down(w, c.pot);
    assert_pot_accounts(w, c.pot);
    for account in [w.frank, w.alice, w.bob, w.carol] {
        refund(w, c.pot, account);
        assert_pot_accounts(w, c.pot);
    }
    assert_eq(wallet(w, c.pot), 0);
}

// The pot refunds only what it was paid through its calls.
#[test]
unconstrained fn outside_transfer_changes_no_balance() {
    let c = cast();
    let w = c.w;
    w.env.call_private(w.eve, OxideToken::at(w.token).transfer(w.eve, c.pot, 10, META, 0));
    assert_eq(wallet(w, c.pot), 70);
    assert_eq(state(w, c.pot).balance, 60);

    run(w, c.pot, refund_everyone(w));
    close_down(w, c.pot);
    refund(w, c.pot, w.alice);
    refund(w, c.pot, w.bob);
    refund(w, c.pot, w.carol);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(wallet(w, c.pot), 10);
    assert_eq(wallet(w, w.eve), 90);
}
