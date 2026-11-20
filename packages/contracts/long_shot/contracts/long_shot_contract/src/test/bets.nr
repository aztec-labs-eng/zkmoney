use crate::{config::Game, LongShot};
use super::vectors::{Beacon, BEACONS, FIRST_ROUND, ROUND_SPACING};
use aztec::{
    protocol::address::AztecAddress,
    test::helpers::{
        authwit::add_private_authwit_from_call,
        test_environment::{CallPrivateOptions, DeployOptions, ExecuteUtilityOptions, TestEnvironment},
    },
};
use mock_oxide_token::MockOxideToken;
use oxide_token_contract::OxideToken;

global SEED: u128 = 1000;
global MIN_STAKE: u128 = 1;
global FEE_BPS: u128 = 500;
global TREASURY: u128 = 100000;
global PLAYER_FUNDS: u128 = 100000;
global SETTLE_DELAY: u64 = 81;
global PERIOD: u64 = 3;
global POT_TTL: u64 = 172800;
global GAME_SECRET: Field = 0x1065407;
global META_LEN: u32 = OxideToken::TRANSFER_META_LEN;

/// The draw of each of BEACONS, as the SDK computes it (`drawFromSignature` in packages/sdk/src/services/longShot).
global DRAWS: [u128; 6] = [
    0xec2f66b19a220ae1386cae6f50ef8cd0, 0x2ba1a135e0bd67b06a9339b85abd033a, 0x3870bb14270928b6c9fdd9d78f57fcea,
    0x6678396a98e863f3e5e608ee7c812b8f, 0x1bf56912ac2da82fd9c13c304124fb77, 0x3169007ddbd6c41effc816e3626c77b5,
];
/// BEACONS[4]'s draw is a multiple of 5101, so a stake of 1 against a pot of 5100 wins its 5101x shot on it.
global LONG_SHOT_SEED: u128 = 5100;
/// Against the SEED pot, BEACONS[4] wins a stake of 17 (a 1017 / 17, about 59.8x, shot) and loses a stake of 16.
global WINNING_STAKE: u128 = 17;
global LOSING_STAKE: u128 = 16;

pub struct Setup {
    env: TestEnvironment,
    game: AztecAddress,
    token: AztecAddress,
    admin: AztecAddress,
    player: AztecAddress,
    relayer: AztecAddress,
    first_bet_time: u64,
}

unconstrained fn setup() -> Setup {
    setup_with(SEED, MIN_STAKE, TREASURY)
}

/// A token and a never-deployed game whose keys come from GAME_SECRET, opened with `treasury`. The drand clock is
/// shifted so a bet in a block stamped first_bet_time + i * ROUND_SPACING * PERIOD targets BEACONS[i].
unconstrained fn setup_with(seed: u128, min_stake: u128, treasury: u128) -> Setup {
    let mut env = TestEnvironment::new();
    let admin = env.create_contract_account();
    let player = env.create_contract_account();
    let relayer = env.create_light_account();

    let token = env.deploy("@mock_oxide_token/MockOxideToken").without_initializer();
    let game = env.deploy_opts(DeployOptions::new().with_secret(GAME_SECRET), "LongShot").without_initializer();
    env.call_private(admin, MockOxideToken::at(token).mint(admin, treasury));
    env.call_private(admin, MockOxideToken::at(token).mint(player, PLAYER_FUNDS));

    let first_bet_time = env.last_block_timestamp() + 1000;
    let genesis = first_bet_time + SETTLE_DELAY - (FIRST_ROUND - 1) * PERIOD;
    authorize_transfer(env, admin, game, token, treasury, 1);
    env.call_private_opts(
        admin,
        CallPrivateOptions::new().with_additional_scopes([game]),
        LongShot::at(game).open(token, admin, seed, FEE_BPS, min_stake, genesis, SETTLE_DELAY, admin, treasury, 1),
    );
    Setup { env, game, token, admin, player, relayer, first_bet_time }
}

/// Opens another game on the same token with `seed` and `min_stake`.
unconstrained fn open_other(mut s: Setup, seed: u128, fee_bps: u128, min_stake: u128) {
    let other = s.env.deploy_opts(DeployOptions::new().with_secret(0x1065408), "LongShot").without_initializer();
    s.env.call_private(s.admin, MockOxideToken::at(s.token).mint(s.admin, seed));
    authorize_transfer(s.env, s.admin, other, s.token, seed, 9);
    s.env.call_private_opts(
        s.admin,
        CallPrivateOptions::new().with_additional_scopes([other]),
        LongShot::at(other).open(s.token, s.admin, seed, fee_bps, min_stake, 0, SETTLE_DELAY, s.admin, seed, 9),
    );
}

/// `from` lets the game move `amount` of its tokens to the game.
unconstrained fn authorize_transfer(
    env: TestEnvironment,
    from: AztecAddress,
    game: AztecAddress,
    token: AztecAddress,
    amount: u128,
    nonce: Field,
) {
    let transfer = OxideToken::at(token).transfer(from, game, amount, [0; META_LEN], nonce);
    add_private_authwit_from_call(env, from, game, transfer);
}

unconstrained fn bet_time(s: Setup, i: u32) -> u64 {
    s.first_bet_time + (i as u64) * ROUND_SPACING * PERIOD
}

/// Stakes `stake` to win `prize` against `expected_pot` in a block stamped `at`, and returns that block's number.
unconstrained fn play_for(
    s: Setup,
    expected_pot: u128,
    stake: u128,
    prize: u128,
    nonce: Field,
    at: u64,
) -> u32 {
    authorize_transfer(s.env, s.player, s.game, s.token, stake, nonce);
    s.env.set_next_block_timestamp(at);
    s.env.call_private_opts(
        s.player,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        LongShot::at(s.game).play(s.player, expected_pot, stake, prize, nonce, 0),
    );
    s.env.last_block_number()
}

/// Stakes `stake` for the full `expected_pot` in a block stamped `at`, and returns that block's number.
unconstrained fn play(s: Setup, expected_pot: u128, stake: u128, nonce: Field, at: u64) -> u32 {
    play_for(s, expected_pot, stake, expected_pot, nonce, at)
}

/// Calls expire in the block after one stamped `at`, so its anchor time is `at`.
unconstrained fn expire(s: Setup, at: u64) {
    s.env.mine_block_at(at);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.game]), LongShot::at(s.game).expire());
}

unconstrained fn settle(s: Setup, bet_block: u32, b: Beacon) {
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        LongShot::at(s.game).settle(bet_block, b.round, b.sig_x, b.sig_y, b.c, b.c_inv, b.s_idx, AztecAddress::zero(), 0),
    );
}

unconstrained fn fund(s: Setup, amount: u128) {
    s.env.call_private(s.admin, MockOxideToken::at(s.token).mint(s.admin, amount));
    authorize_transfer(s.env, s.admin, s.game, s.token, amount, 5);
    s.env.call_private_opts(
        s.admin,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        LongShot::at(s.game).fund(s.admin, amount, 5),
    );
}

unconstrained fn withdraw(s: Setup, from: AztecAddress, amount: u128) {
    s.env.call_private_opts(
        from,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        LongShot::at(s.game).withdraw_treasury(from, from, amount, 0),
    );
}

unconstrained fn game(s: Setup) -> Game {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.game), LongShot::at(s.game).get_game())
}

unconstrained fn balance(s: Setup, owner: AztecAddress) -> u128 {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(owner), MockOxideToken::at(s.token).balance_of(owner))
}

/// Every token the game holds is the pot, the pending stake or the treasury.
unconstrained fn assert_books_balance(s: Setup) {
    let g = game(s);
    assert_eq(balance(s, s.game), g.pot + g.stake + g.treasury);
}

/// What a winning stake against `pot` pays: the pot and the stake, less the cut of the pot.
fn payout(pot: u128, stake: u128) -> u128 {
    pot + stake - pot * FEE_BPS / 10000
}

#[test]
unconstrained fn draws_match_the_sdk() {
    for i in 0..BEACONS.len() {
        assert_eq(LongShot::draw_from_signature(BEACONS[i].sig_x, BEACONS[i].sig_y), DRAWS[i]);
    }
}

/// Of every pot + stake consecutive draws, exactly stake win.
#[test]
unconstrained fn the_odds_are_exactly_the_stake_over_the_pot_plus_the_stake() {
    let (pot, stake) = (999, 1);
    assert(LongShot::wins(0, pot, stake));
    assert(!LongShot::wins(1, pot, stake));
    assert(!LongShot::wins(999, pot, stake));
    assert(LongShot::wins(1000, pot, stake));
    let (pot, stake) = (1000, 17);
    let mut won = 0;
    for draw in 0..1017 {
        if LongShot::wins(5 * 1017 + draw, pot, stake) {
            won += 1;
        }
    }
    assert_eq(won, 17);
    assert(LongShot::wins(16, pot, stake));
    assert(!LongShot::wins(17, pot, stake));
    assert(LongShot::wins(DRAWS[4], pot, WINNING_STAKE));
    assert(!LongShot::wins(DRAWS[4], pot, LOSING_STAKE));
}

#[test]
unconstrained fn opening_seeds_the_first_pot() {
    let s = setup();
    let g = game(s);
    assert_eq(g.pot, SEED);
    assert_eq(g.stake, 0);
    assert_eq(g.bets, 0);
    assert_eq(g.treasury, TREASURY - SEED);
    assert_books_balance(s);
}

#[test(should_fail)]
unconstrained fn a_game_opens_once() {
    let s = setup();
    s.env.call_private(s.admin, MockOxideToken::at(s.token).mint(s.admin, 1));
    authorize_transfer(s.env, s.admin, s.game, s.token, 1, 2);
    s.env.call_private_opts(
        s.admin,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        LongShot::at(s.game).open(s.token, s.admin, SEED, FEE_BPS, MIN_STAKE, 0, SETTLE_DELAY, s.admin, 1, 2),
    );
}

#[test(should_fail_with = "fee too high")]
unconstrained fn a_fee_above_the_whole_pot_is_refused() {
    open_other(setup(), SEED, 10001, MIN_STAKE);
}

#[test(should_fail_with = "minimum stake must be positive")]
unconstrained fn a_minimum_stake_of_nothing_is_refused() {
    open_other(setup(), SEED, FEE_BPS, 0);
}

/// A seed below the minimum stake could never be bet on: no stake would be both above the minimum and below the pot.
#[test(should_fail_with = "seed below the minimum stake")]
unconstrained fn a_seed_below_the_minimum_stake_is_refused() {
    open_other(setup(), 9, FEE_BPS, 10);
}

/// A stake of 1 against a pot of 5100 is a 5101x shot. BEACONS[4] lands it: the player gets the pot and the stake
/// less the cut, and the treasury seeds a new pot.
#[test]
unconstrained fn a_long_shot_wins_the_pot() {
    let s = setup_with(LONG_SHOT_SEED, MIN_STAKE, TREASURY);
    let bet_block = play(s, LONG_SHOT_SEED, 1, 1, bet_time(s, 4));
    let pending = game(s);
    assert_eq(pending.stake, 1);
    assert_eq(pending.pot, LONG_SHOT_SEED);
    assert_eq(pending.player, s.player);
    assert_eq(balance(s, s.player), PLAYER_FUNDS - 1);
    assert_books_balance(s);

    settle(s, bet_block, BEACONS[4]);
    let after = game(s);
    let fee = LONG_SHOT_SEED * FEE_BPS / 10000;
    assert_eq(balance(s, s.player), PLAYER_FUNDS - 1 + payout(LONG_SHOT_SEED, 1));
    assert_eq(after.stake, 0);
    assert_eq(after.player, AztecAddress::zero());
    assert_eq(after.bets, 1);
    assert_eq(after.pot, LONG_SHOT_SEED);
    assert_eq(after.treasury, TREASURY - 2 * LONG_SHOT_SEED + fee);
    assert_books_balance(s);
}

#[test]
unconstrained fn a_win_pays_the_pot_and_the_stake_less_the_cut() {
    let s = setup();
    let bet_block = play(s, SEED, WINNING_STAKE, 1, bet_time(s, 4));
    settle(s, bet_block, BEACONS[4]);
    let after = game(s);
    assert_eq(balance(s, s.player), PLAYER_FUNDS - WINNING_STAKE + payout(SEED, WINNING_STAKE));
    assert_eq(after.pot, SEED);
    assert_eq(after.treasury, TREASURY - 2 * SEED + SEED * FEE_BPS / 10000);
    assert_books_balance(s);
}

/// The same draw that wins a stake of 17 loses a stake of 16: the stake joins the pot, and the pot's clock restarts.
#[test]
unconstrained fn a_loss_adds_the_stake_to_the_pot() {
    let s = setup();
    let bet_block = play(s, SEED, LOSING_STAKE, 1, bet_time(s, 4));
    settle(s, bet_block, BEACONS[4]);
    let after = game(s);
    assert_eq(after.pot, SEED + LOSING_STAKE);
    assert_eq(after.treasury, TREASURY - SEED);
    assert_eq(after.bets, 1);
    assert_eq(after.stake, 0);
    assert(after.opened_at >= bet_time(s, 4));
    assert_eq(balance(s, s.player), PLAYER_FUNDS - LOSING_STAKE);
    assert_books_balance(s);
}

/// Bets a quarter of the pot (a 5x shot) on every beacon in turn and checks each settle against its draw and the books.
#[test]
unconstrained fn every_bet_settles_by_its_draw() {
    let s = setup();
    let mut wins = 0;
    for i in 0..BEACONS.len() {
        let before = game(s);
        let stake = before.pot / 4;
        let funds = balance(s, s.player);
        let bet_block = play(s, before.pot, stake, (i + 1) as Field, bet_time(s, i));
        settle(s, bet_block, BEACONS[i]);
        let after = game(s);
        assert_eq(after.bets, i as u64 + 1);
        if LongShot::wins(DRAWS[i], before.pot, stake) {
            wins += 1;
            assert_eq(balance(s, s.player), funds - stake + payout(before.pot, stake));
            assert_eq(after.pot, SEED);
        } else {
            assert_eq(balance(s, s.player), funds - stake);
            assert_eq(after.pot, before.pot + stake);
        }
        assert_books_balance(s);
    }
    assert_eq(wins, 2);
}

/// With a minimum stake of 10, a pot of 1000 offers shots up to 1000 / 10 + 1 = 101x.
#[test]
unconstrained fn the_longest_shot_is_the_pot_over_the_minimum_stake_plus_one() {
    let s = setup_with(SEED, 10, TREASURY);
    let _ = play(s, SEED, 10, 1, bet_time(s, 0));
    assert_eq(game(s).stake, 10);
}

#[test(should_fail_with = "stake below the minimum")]
unconstrained fn a_stake_below_the_minimum_is_refused() {
    let s = setup_with(SEED, 10, TREASURY);
    let _ = play(s, SEED, 9, 1, bet_time(s, 0));
}

/// A stake of the whole pot is the shortest shot, an even 2x.
#[test]
unconstrained fn a_stake_of_the_pot_plays() {
    let s = setup();
    let _ = play(s, SEED, SEED, 1, bet_time(s, 0));
    assert_eq(game(s).stake, SEED);
}

#[test(should_fail_with = "stake above the pot")]
unconstrained fn a_stake_above_the_pot_is_refused() {
    let s = setup();
    let _ = play(s, SEED, SEED + 1, 1, bet_time(s, 0));
}

#[test(should_fail_with = "pot moved")]
unconstrained fn play_must_name_the_pot() {
    let s = setup();
    let _ = play(s, SEED + 1, 1, 1, bet_time(s, 0));
}

/// Someone played first: their loss grew the pot, so a bet priced against the old pot is refused rather than played
/// at odds its player never saw.
#[test(should_fail_with = "pot moved")]
unconstrained fn a_bet_on_a_pot_someone_grew_is_refused() {
    let s = setup();
    let bet_block = play(s, SEED, LOSING_STAKE, 1, bet_time(s, 4));
    settle(s, bet_block, BEACONS[4]);
    let _ = play(s, SEED, 1, 2, bet_time(s, 5));
}

#[test(should_fail_with = "bet already pending")]
unconstrained fn one_bet_at_a_time() {
    let s = setup();
    let _ = play(s, SEED, 1, 1, bet_time(s, 0));
    let _ = play(s, SEED, 1, 2, bet_time(s, 0) + 10);
}

/// Nobody can stake a player's funds, or pick their odds, without the player's authorization.
#[test(should_fail)]
unconstrained fn play_needs_the_players_authorization() {
    let s = setup();
    authorize_transfer(s.env, s.player, s.game, s.token, 1, 1);
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        LongShot::at(s.game).play(s.player, SEED, 1, SEED, 1, 0),
    );
}

#[test(should_fail_with = "wrong drand round")]
unconstrained fn settle_rejects_another_round() {
    let s = setup();
    let bet_block = play(s, SEED, 1, 1, bet_time(s, 0));
    settle(s, bet_block, BEACONS[1]);
}

#[test(should_fail)]
unconstrained fn settle_rejects_a_forged_signature() {
    let s = setup();
    let bet_block = play(s, SEED, 1, 1, bet_time(s, 0));
    let mut forged = BEACONS[4];
    forged.round = BEACONS[0].round;
    settle(s, bet_block, forged);
}

#[test(should_fail_with = "bet landed before that block")]
unconstrained fn settle_rejects_a_later_bet_block() {
    let s = setup();
    let bet_block = play(s, SEED, 1, 1, bet_time(s, 0));
    s.env.mine_block();
    settle(s, bet_block + 1, BEACONS[0]);
}

#[test(should_fail_with = "bet landed after that block")]
unconstrained fn settle_rejects_an_earlier_bet_block() {
    let s = setup();
    let bet_block = play(s, SEED, 1, 1, bet_time(s, 0));
    settle(s, bet_block - 1, BEACONS[0]);
}

/// The round is fixed by the bet's block, so settling long after it draws the same.
#[test]
unconstrained fn a_late_settle_draws_the_same() {
    let s = setup();
    let bet_block = play(s, SEED, WINNING_STAKE, 1, bet_time(s, 4));
    s.env.mine_block_at(bet_time(s, 5));
    s.env.mine_block();
    settle(s, bet_block, BEACONS[4]);
    assert_eq(balance(s, s.player), PLAYER_FUNDS - WINNING_STAKE + payout(SEED, WINNING_STAKE));
}

#[test(should_fail_with = "no bet pending")]
unconstrained fn settle_needs_a_pending_bet() {
    let s = setup();
    settle(s, s.env.last_block_number(), BEACONS[0]);
}

/// A win goes elsewhere than the player only with the player's approval.
#[test(should_fail)]
unconstrained fn a_win_pays_elsewhere_only_with_the_players_approval() {
    let s = setup();
    let bet_block = play(s, SEED, WINNING_STAKE, 1, bet_time(s, 4));
    let b = BEACONS[4];
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        LongShot::at(s.game).settle(bet_block, b.round, b.sig_x, b.sig_y, b.c, b.c_inv, b.s_idx, s.relayer, 7),
    );
}

/// A win the treasury cannot reseed leaves no pot, which takes no bets until the treasury is funded.
#[test]
unconstrained fn funding_reseeds_an_empty_game() {
    let s = setup_with(SEED, MIN_STAKE, SEED);
    let bet_block = play(s, SEED, WINNING_STAKE, 1, bet_time(s, 4));
    settle(s, bet_block, BEACONS[4]);
    let fee = SEED * FEE_BPS / 10000;
    let empty = game(s);
    assert_eq(empty.pot, 0);
    assert_eq(empty.treasury, fee);
    assert_books_balance(s);

    fund(s, SEED - fee);
    let g = game(s);
    assert_eq(g.pot, SEED);
    assert_eq(g.treasury, 0);
    assert_books_balance(s);
}

#[test(should_fail_with = "no pot open")]
unconstrained fn no_bet_without_a_pot() {
    let s = setup_with(SEED, MIN_STAKE, SEED);
    let bet_block = play(s, SEED, WINNING_STAKE, 1, bet_time(s, 4));
    settle(s, bet_block, BEACONS[4]);
    let _ = play(s, 0, 1, 2, bet_time(s, 5));
}

#[test]
unconstrained fn an_idle_pot_expires_to_the_treasury() {
    let s = setup();
    let opened = game(s).opened_at;
    expire(s, opened + POT_TTL);
    let g = game(s);
    assert_eq(g.pot, SEED);
    assert_eq(g.treasury, TREASURY - SEED);
    assert_eq(g.opened_at, opened + POT_TTL);
    assert_books_balance(s);
}

#[test(should_fail_with = "pot still live")]
unconstrained fn a_live_pot_cannot_expire() {
    let s = setup();
    expire(s, game(s).opened_at + POT_TTL - 1);
}

#[test(should_fail_with = "pot expired")]
unconstrained fn an_expired_pot_takes_no_bets() {
    let s = setup();
    let at = game(s).opened_at + POT_TTL;
    s.env.mine_block_at(at);
    let _ = play(s, SEED, 1, 1, at + 10);
}

#[test(should_fail_with = "bet already pending")]
unconstrained fn a_pending_bet_cannot_expire() {
    let s = setup();
    let _ = play(s, SEED, 1, 1, bet_time(s, 0));
    expire(s, game(s).opened_at + POT_TTL);
}

#[test]
unconstrained fn the_admin_withdraws_spare_treasury() {
    let s = setup();
    withdraw(s, s.admin, 300);
    assert_eq(game(s).treasury, TREASURY - SEED - 300);
    assert_eq(balance(s, s.admin), 300);
    assert_books_balance(s);
}

#[test(should_fail_with = "only admin")]
unconstrained fn only_the_admin_withdraws() {
    let s = setup();
    withdraw(s, s.player, 1);
}

#[test(should_fail_with = "more than the treasury")]
unconstrained fn no_withdrawal_above_the_treasury() {
    let s = setup();
    withdraw(s, s.admin, TREASURY - SEED + 1);
}

/// A partial-pot shot (31 staked for a 279 prize out of a 1000 pot = exact 10x) pays 279 + 31 - fee and leaves
/// 721 in the pot without reseeding.
#[test]
unconstrained fn a_partial_pot_win_leaves_the_remaining_pot_open() {
    let s = setup();
    let bet_block = play_for(s, SEED, 31, 279, 1, bet_time(s, 4));
    let pending = game(s);
    assert_eq(pending.stake, 31);
    assert_eq(pending.prize, 279);
    settle(s, bet_block, BEACONS[4]);
    let after = game(s);
    let fee = 279 * FEE_BPS / 10000;
    assert_eq(balance(s, s.player), PLAYER_FUNDS - 31 + 279 + 31 - fee);
    assert_eq(after.pot, SEED - 279);
    assert_eq(after.prize, 0);
    assert_eq(after.treasury, TREASURY - SEED + fee);
    assert_books_balance(s);
}

/// A partial-pot win that leaves dust below min_stake folds the dust into treasury and reseeds a fresh pot.
#[test]
unconstrained fn a_partial_pot_win_leaving_dust_reseeds_from_treasury() {
    let s = setup_with(SEED, 10, TREASURY);
    let bet_block = play_for(s, SEED, 22, 995, 1, bet_time(s, 4));
    settle(s, bet_block, BEACONS[4]);
    let after = game(s);
    let fee = 995 * FEE_BPS / 10000;
    assert_eq(balance(s, s.player), PLAYER_FUNDS - 22 + 995 + 22 - fee);
    assert_eq(after.pot, SEED);
    assert_eq(after.treasury, TREASURY - 2 * SEED + fee + 5);
    assert_books_balance(s);
}

#[test(should_fail_with = "prize below the stake")]
unconstrained fn a_prize_below_the_stake_is_refused() {
    let s = setup();
    let _ = play_for(s, SEED, 50, 49, 1, bet_time(s, 0));
}

#[test(should_fail_with = "prize above the pot")]
unconstrained fn a_prize_above_the_pot_is_refused() {
    let s = setup();
    let _ = play_for(s, SEED, 10, SEED + 1, 1, bet_time(s, 0));
}
