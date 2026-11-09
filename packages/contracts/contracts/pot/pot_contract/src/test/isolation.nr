use crate::test::utils::{
    approve, cast, close_down, contribute, execute, expire, join, META, pay, propose, refund,
    shares, state, wallet, World,
};
use aztec::protocol::address::AztecAddress;
use oxide_token_contract::OxideToken;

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

    // 107 in, pay the vendor 27: 80 over 107 shares.
    let p = pay(w, w.vendor, 27);
    propose(w, c.pot, w.frank, p);
    approve(w, c.pot, w.carol, p);
    execute(w, c.pot, w.carol, p, [w.carol, w.frank]);
    assert_pot_accounts(w, c.pot);
    assert_eq(wallet(w, w.vendor), 27);

    expire(w, c.pot);
    close_down(w, c.pot);
    assert_pot_accounts(w, c.pot);
    for account in [w.frank, w.alice, w.bob, w.carol] {
        refund(w, c.pot, account);
        assert_eq(shares(w, c.pot, account), 0);
    }
    // 26 + 14 + 23 + 14: each refund rounds down.
    assert_eq(wallet(w, c.pot), 3);
}

// The pot refunds only what it was paid through its calls.
#[test]
unconstrained fn outside_transfer_changes_no_balance() {
    let c = cast();
    let w = c.w;
    w.env.call_private(w.eve, OxideToken::at(w.token).transfer(w.eve, c.pot, 10, META, 0));
    assert_eq(wallet(w, c.pot), 70);
    assert_eq(state(w, c.pot).balance, 60);

    expire(w, c.pot);
    close_down(w, c.pot);
    refund(w, c.pot, w.alice);
    refund(w, c.pot, w.bob);
    refund(w, c.pot, w.carol);
    assert_eq(wallet(w, w.alice), 100);
    assert_eq(wallet(w, c.pot), 10);
    assert_eq(wallet(w, w.eve), 90);
}
