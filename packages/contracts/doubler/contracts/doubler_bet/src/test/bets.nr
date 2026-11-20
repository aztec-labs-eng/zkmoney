use crate::DoublerBet::{self, Hint, PAYOUT, PLAY, STAKE, SWEEP, Terms, terms_hash, TRANSFER_META_LEN};
use aztec::{
    authwit::auth::compute_inner_authwit_hash,
    hash::hash_args,
    protocol::{address::AztecAddress, traits::ToField},
    test::helpers::{
        authwit::add_private_authwit_from_call,
        test_environment::{CallPrivateOptions, DeployOptions, ExecuteUtilityOptions, TestEnvironment},
    },
};
use doubler_contract::{Doubler, test::vectors::{BEACONS, FIRST_ROUND}};
use mock_oxide_token::MockOxideToken;
use oxide_token_contract::OxideToken;

global SEED: u128 = 10;
global FEE_BPS: u128 = 500;
global TREASURY: u128 = 1000;
global SETTLE_DELAY: u64 = 81;
global PERIOD: u64 = 3;
global EXTRA: u128 = 5;
global HEADS: bool = true;
global META: [Field; TRANSFER_META_LEN] = [0; TRANSFER_META_LEN];

pub struct Setup {
    env: TestEnvironment,
    game: AztecAddress,
    token: AztecAddress,
    owner: AztecAddress,
    relayer: AztecAddress,
    bet: AztecAddress,
    terms: Terms,
    bet_time: u64,
}

/// A game with a SEED pot, and a bet account on it for `owner` holding the pot plus EXTRA. The relayer, which holds
/// no key of the owner's, sends every call.
unconstrained fn setup() -> Setup {
    let mut env = TestEnvironment::new();
    let admin = env.create_contract_account();
    let owner = env.create_contract_account();
    let relayer = env.create_light_account();

    let token = env.deploy("@mock_oxide_token/MockOxideToken").without_initializer();
    let game = env.deploy_opts(DeployOptions::new().with_secret(0xd0b1e5), "@doubler_contract/Doubler").without_initializer();
    env.call_private(admin, MockOxideToken::at(token).mint(admin, TREASURY));

    let bet_time = env.last_block_timestamp() + 1000;
    let genesis = bet_time + SETTLE_DELAY - (FIRST_ROUND - 1) * PERIOD;
    let fund = OxideToken::at(token).transfer(admin, game, TREASURY, META, 1);
    add_private_authwit_from_call(env, admin, game, fund);
    env.call_private_opts(
        admin,
        CallPrivateOptions::new().with_additional_scopes([game]),
        Doubler::at(game).open(token, admin, SEED, FEE_BPS, genesis, SETTLE_DELAY, admin, TREASURY, 1),
    );

    let terms = Terms { owner, game, token, pot: SEED, heads: HEADS, blinding: 0xb11d };
    let bet = env
        .deploy_opts(
            DeployOptions::new().with_secret(0xbe7).with_immutables_hash(terms_hash(terms)),
            "DoublerBet",
        )
        .without_initializer();
    env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(bet), DoublerBet::at(bet).store_terms(terms));
    env.call_private(admin, MockOxideToken::at(token).mint(bet, SEED + EXTRA));
    Setup { env, game, token, owner, relayer, bet, terms, bet_time }
}

unconstrained fn hint(s: Setup, inner_hash: Field, kind: u8, caller: AztecAddress, amount: u128, nonce: Field, transfer_nonce: Field) {
    let h = Hint { kind, caller, amount, meta: META, nonce, transfer_nonce };
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.bet), DoublerBet::at(s.bet).store_hint(inner_hash, h));
}

/// The relayer bets the bet account's pot on `heads`, with the hints the wallet would store.
unconstrained fn play(s: Setup, heads: bool) -> u32 {
    let call = Doubler::at(s.game).play(s.bet, s.terms.pot, heads, 2, 1);
    hint(s, compute_inner_authwit_hash([s.relayer.to_field(), call.selector.to_field(), hash_args(call.args)]), PLAY, s.relayer, 0, 1, 2);
    let stake = OxideToken::at(s.token).transfer(s.bet, s.game, s.terms.pot, META, 2);
    hint(s, compute_inner_authwit_hash([s.game.to_field(), stake.selector.to_field(), hash_args(stake.args)]), STAKE, s.game, s.terms.pot, 2, 0);
    s.env.set_next_block_timestamp(s.bet_time);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.game, s.bet]), call);
    s.env.last_block_number()
}

unconstrained fn transfer_out(s: Setup, to: AztecAddress, amount: u128, kind: u8) {
    let call = OxideToken::at(s.token).transfer(s.bet, to, amount, META, 3);
    hint(s, compute_inner_authwit_hash([s.relayer.to_field(), call.selector.to_field(), hash_args(call.args)]), kind, s.relayer, amount, 3, 0);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.bet]), call);
}

/// Settles the bet's flip, which BEACONS[0] makes a win, paying it to `to` (zero for the bet account).
unconstrained fn settle(s: Setup, bet_block: u32, to: AztecAddress, payout_nonce: Field) {
    let b = BEACONS[0];
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.game, s.bet]),
        Doubler::at(s.game).settle(bet_block, b.round, b.sig_x, b.sig_y, b.c, b.c_inv, b.s_idx, to, payout_nonce),
    );
}

unconstrained fn balance(s: Setup, owner: AztecAddress) -> u128 {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(owner), MockOxideToken::at(s.token).balance_of(owner))
}

#[test]
unconstrained fn a_bet_plays_without_a_signature_and_sweeps_to_its_owner() {
    let s = setup();
    let bet_block = play(s, HEADS);
    assert_eq(balance(s, s.bet), EXTRA);
    let g = s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.game), Doubler::at(s.game).get_game());
    assert_eq(g.player, s.bet);

    settle(s, bet_block, AztecAddress::zero(), 0);
    let held = balance(s, s.bet);
    std::println(f"bet account holds {held} after the flip");
    transfer_out(s, s.owner, held, SWEEP);
    assert_eq(balance(s, s.bet), 0);
    assert_eq(balance(s, s.owner), held);
}

#[test]
unconstrained fn a_win_pays_the_owner_directly() {
    let s = setup();
    let bet_block = play(s, HEADS);
    hint(s, Doubler::payout_inner_hash(s.owner, 7), PAYOUT, s.game, 0, 7, 0);
    settle(s, bet_block, s.owner, 7);
    assert_eq(balance(s, s.bet), EXTRA);
    assert_eq(balance(s, s.owner), 2 * SEED - SEED * FEE_BPS / 10000);
}

#[test(should_fail_with = "not this bet's call")]
unconstrained fn a_win_pays_nobody_but_the_owner() {
    let s = setup();
    let bet_block = play(s, HEADS);
    hint(s, Doubler::payout_inner_hash(s.relayer, 7), PAYOUT, s.game, 0, 7, 0);
    settle(s, bet_block, s.relayer, 7);
}

#[test(should_fail_with = "not this bet's call")]
unconstrained fn a_bet_pays_nobody_but_its_owner() {
    let s = setup();
    transfer_out(s, s.relayer, EXTRA, SWEEP);
}

#[test(should_fail_with = "not this bet's call")]
unconstrained fn a_bet_makes_only_its_own_call() {
    let s = setup();
    let _ = play(s, !HEADS);
}

#[test(should_fail_with = "only the game takes the stake")]
unconstrained fn only_the_game_takes_the_stake() {
    let s = setup();
    transfer_out(s, s.game, SEED, STAKE);
}

#[test(should_fail_with = "terms do not match")]
unconstrained fn terms_must_match_the_address() {
    let s = setup();
    let mut other = s.terms;
    other.owner = s.relayer;
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.bet), DoublerBet::at(s.bet).store_terms(other));
}
