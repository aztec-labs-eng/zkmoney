use crate::HotPotato;
use super::grabs::{
    assert_books_balance, balance, FEE_BPS, game, PRICE, SEED, settle, setup, Setup, TIMER, wait_until,
};
use aztec::{
    authwit::auth::compute_inner_authwit_hash,
    hash::hash_args,
    protocol::{address::AztecAddress, traits::ToField},
    test::helpers::test_environment::{CallPrivateOptions, DeployOptions, ExecuteUtilityOptions},
};
use doubler_bet::DoublerBet::{self, Hint, STAKE, SWEEP, Terms, terms_hash, TRANSFER_META_LEN};
use mock_oxide_token::MockOxideToken;
use oxide_token_contract::OxideToken;

global META: [Field; TRANSFER_META_LEN] = [0; TRANSFER_META_LEN];

/// A DoublerBet one-time account for `owner` that pays `price` into the game, funded with exactly that. It holds no
/// key the relayer has, and its `heads` term means nothing to this game.
unconstrained fn holder(s: Setup, owner: AztecAddress, price: u128, secret: Field) -> AztecAddress {
    let terms = Terms { owner, game: s.game, token: s.token, pot: price, heads: false, blinding: secret + 1 };
    let mut env = s.env;
    let bet = env
        .deploy_opts(
            DeployOptions::new().with_secret(secret).with_immutables_hash(terms_hash(terms)),
            "@doubler_bet/DoublerBet",
        )
        .without_initializer();
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(bet), DoublerBet::at(bet).store_terms(terms));
    s.env.call_private(s.admin, MockOxideToken::at(s.token).mint(bet, price));
    bet
}

unconstrained fn hint(s: Setup, bet: AztecAddress, inner_hash: Field, kind: u8, caller: AztecAddress, amount: u128, nonce: Field) {
    let h = Hint { kind, caller, amount, meta: META, nonce, transfer_nonce: 0 };
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(bet), DoublerBet::at(bet).store_hint(inner_hash, h));
}

/// The relayer grabs for `bet`, which approves only the price going to the game.
unconstrained fn grab_from(s: Setup, bet: AztecAddress, price: u128, last_block: u32, at: u64) -> u32 {
    let nonce = 0x57a4e;
    let stake = OxideToken::at(s.token).transfer(bet, s.game, price, META, nonce);
    hint(s, bet, compute_inner_authwit_hash([s.game.to_field(), stake.selector.to_field(), hash_args(stake.args)]), STAKE, s.game, price, nonce);
    s.env.set_next_block_timestamp(at);
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.game, bet]),
        HotPotato::at(s.game).grab(bet, price, last_block, nonce),
    );
    s.env.last_block_number()
}

/// The relayer moves `amount` from `bet` to `to`.
unconstrained fn sweep(s: Setup, bet: AztecAddress, to: AztecAddress, amount: u128) {
    let call = OxideToken::at(s.token).transfer(bet, to, amount, META, 3);
    hint(s, bet, compute_inner_authwit_hash([s.relayer.to_field(), call.selector.to_field(), hash_args(call.args)]), SWEEP, s.relayer, amount, 3);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([bet]), call);
}

#[test]
unconstrained fn one_time_accounts_grab_and_the_winner_sweeps_home() {
    let s = setup();
    let alice_bet = holder(s, s.alice, PRICE, 0xa11ce);
    let first = grab_from(s, alice_bet, PRICE, 0, s.start);
    assert_eq(game(s).holder, alice_bet);
    assert_eq(balance(s, alice_bet), 0);

    let bob_bet = holder(s, s.bob, 1100, 0xb0b);
    let second = grab_from(s, bob_bet, 1100, first, s.start + 60);
    assert_eq(game(s).holder, bob_bet);
    assert_books_balance(s);

    settle(s, second, s.start + 60 + TIMER);
    let pot = SEED + PRICE + 1100;
    let won = pot - pot * FEE_BPS / 10000;
    assert_eq(balance(s, bob_bet), won);
    assert_eq(balance(s, alice_bet), 0);
    sweep(s, bob_bet, s.bob, won);
    assert_eq(balance(s, bob_bet), 0);
    assert_eq(balance(s, s.bob), 100000 + won);
}

/// A one-time account approves only the price it was made for: after another grab raised it, it pays nothing more.
#[test(should_fail_with = "the stake is the pot")]
unconstrained fn a_one_time_account_pays_only_its_price() {
    let s = setup();
    let bet = holder(s, s.bob, PRICE, 0xb0b);
    s.env.call_private(s.admin, MockOxideToken::at(s.token).mint(bet, 1000));
    let first = grab_from(s, holder(s, s.alice, PRICE, 0xa11ce), PRICE, 0, s.start);
    let _ = grab_from(s, bet, 1100, first, s.start + 10);
}

#[test(should_fail_with = "not this bet's call")]
unconstrained fn a_holder_sweeps_only_to_its_owner() {
    let s = setup();
    let bet = holder(s, s.alice, PRICE, 0xa11ce);
    wait_until(s, s.start);
    sweep(s, bet, s.relayer, PRICE);
}
