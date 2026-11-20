use crate::DoublerBet::{self, Hint, PLAY, STAKE, Terms, terms_hash, TRANSFER_META_LEN, WITHDRAW};
use aztec::{
    authwit::auth::compute_inner_authwit_hash,
    hash::hash_args,
    protocol::{address::AztecAddress, traits::ToField},
    test::helpers::{
        authwit::add_private_authwit_from_call,
        test_environment::{CallPrivateOptions, DeployOptions, ExecuteUtilityOptions, TestEnvironment},
    },
};
use mock_oxide_token::MockOxideToken;
use oxide_token_contract::OxideToken;
use pot_doubler::{PotDoubler, test::vectors::{BEACONS, FIRST_ROUND}};

global SEED: u128 = 10;
global TREASURY: u128 = 1000;
global SETTLE_DELAY: u64 = 81;
global PERIOD: u64 = 3;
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

/// A PotDoubler game with a SEED pot, and a bet account on it for `owner` holding the pot. The relayer, which holds no
/// key of the owner's, sends every call.
unconstrained fn setup() -> Setup {
    let mut env = TestEnvironment::new();
    let admin = env.create_contract_account();
    let owner = env.create_contract_account();
    let relayer = env.create_light_account();

    let token = env.deploy("@mock_oxide_token/MockOxideToken").without_initializer();
    let game = env.deploy_opts(DeployOptions::new().with_secret(0xd0b1e5), "@pot_doubler/PotDoubler").without_initializer();
    env.call_private(admin, MockOxideToken::at(token).mint(admin, TREASURY));

    let bet_time = env.last_block_timestamp() + 1000;
    let genesis = bet_time + SETTLE_DELAY - (FIRST_ROUND - 1) * PERIOD;
    let fund = OxideToken::at(token).transfer(admin, game, TREASURY, META, 1);
    add_private_authwit_from_call(env, admin, game, fund);
    env.call_private_opts(
        admin,
        CallPrivateOptions::new().with_additional_scopes([game]),
        PotDoubler::at(game).open(token, admin, SEED, genesis, SETTLE_DELAY, admin, TREASURY, 1),
    );

    let terms = Terms { owner, game, token, pot: SEED, heads: HEADS, blinding: 0xb11d };
    let bet = env
        .deploy_opts(
            DeployOptions::new().with_secret(0xbe7).with_immutables_hash(terms_hash(terms)),
            "DoublerBet",
        )
        .without_initializer();
    env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(bet), DoublerBet::at(bet).store_terms(terms));
    env.call_private(admin, MockOxideToken::at(token).mint(bet, SEED));
    Setup { env, game, token, owner, relayer, bet, terms, bet_time }
}

unconstrained fn hint(s: Setup, inner_hash: Field, kind: u8, caller: AztecAddress, amount: u128, nonce: Field, transfer_nonce: Field) {
    let h = Hint { kind, caller, amount, meta: META, nonce, transfer_nonce };
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.bet), DoublerBet::at(s.bet).store_hint(inner_hash, h));
}

/// The relayer bets the bet account's pot on heads and settles it with BEACONS[0], which lands heads: the bet account
/// then holds the doubled pot.
unconstrained fn play_and_win(s: Setup) {
    let call = PotDoubler::at(s.game).play(s.bet, s.terms.pot, HEADS, 2, 1);
    hint(s, compute_inner_authwit_hash([s.relayer.to_field(), call.selector.to_field(), hash_args(call.args)]), PLAY, s.relayer, 0, 1, 2);
    let stake = OxideToken::at(s.token).transfer(s.bet, s.game, s.terms.pot, META, 2);
    hint(s, compute_inner_authwit_hash([s.game.to_field(), stake.selector.to_field(), hash_args(stake.args)]), STAKE, s.game, s.terms.pot, 2, 0);
    s.env.set_next_block_timestamp(s.bet_time);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.game, s.bet]), call);
    let bet_block = s.env.last_block_number();
    let b = BEACONS[0];
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        PotDoubler::at(s.game).settle(bet_block, b.round, b.sig_x, b.sig_y, b.c, b.c_inv, b.s_idx),
    );
}

/// The relayer withdraws the pot the bet account holds to `to`, with the hint the wallet would store.
unconstrained fn withdraw(s: Setup, to: AztecAddress) {
    let call = PotDoubler::at(s.game).withdraw_pot(s.bet, to, 7);
    hint(s, compute_inner_authwit_hash([s.relayer.to_field(), call.selector.to_field(), hash_args(call.args)]), WITHDRAW, s.relayer, 0, 7, 0);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.game, s.bet]), call);
}

unconstrained fn balance(s: Setup, owner: AztecAddress) -> u128 {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(owner), MockOxideToken::at(s.token).balance_of(owner))
}

#[test]
unconstrained fn a_bet_wins_a_pot_and_withdraws_it_to_its_owner() {
    let s = setup();
    play_and_win(s);
    let g = s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.game), PotDoubler::at(s.game).get_game());
    assert_eq(g.holder, s.bet);
    assert_eq(g.pot, 2 * SEED);
    withdraw(s, s.owner);
    assert_eq(balance(s, s.owner), 2 * SEED);
}

#[test(should_fail_with = "not this bet's call")]
unconstrained fn a_won_pot_withdraws_to_nobody_but_the_owner() {
    let s = setup();
    play_and_win(s);
    withdraw(s, s.relayer);
}
