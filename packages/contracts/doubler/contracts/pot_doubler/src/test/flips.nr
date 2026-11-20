use crate::{config::Game, PotDoubler};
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

global SEED: u128 = 10;
global TREASURY: u128 = 1000;
global PLAYER_FUNDS: u128 = 100000;
global SETTLE_DELAY: u64 = 81;
global PERIOD: u64 = 3;
global POT_TTL: u64 = 172800;
global GAME_SECRET: Field = 0xd0b1e5;
global META_LEN: u32 = OxideToken::TRANSFER_META_LEN;

pub struct Setup {
    env: TestEnvironment,
    game: AztecAddress,
    token: AztecAddress,
    admin: AztecAddress,
    player: AztecAddress,
    relayer: AztecAddress,
    first_bet_time: u64,
}

/// A token and a never-deployed PotDoubler whose keys come from GAME_SECRET. The drand clock is shifted so a bet in a
/// block stamped first_bet_time + i * ROUND_SPACING * PERIOD targets BEACONS[i].
unconstrained fn setup() -> Setup {
    let mut env = TestEnvironment::new();
    let admin = env.create_contract_account();
    let player = env.create_contract_account();
    let relayer = env.create_light_account();

    let token = env.deploy("@mock_oxide_token/MockOxideToken").without_initializer();
    let game = env.deploy_opts(DeployOptions::new().with_secret(GAME_SECRET), "PotDoubler").without_initializer();
    env.call_private(admin, MockOxideToken::at(token).mint(admin, TREASURY));
    env.call_private(admin, MockOxideToken::at(token).mint(player, PLAYER_FUNDS));

    let first_bet_time = env.last_block_timestamp() + 1000;
    let genesis = first_bet_time + SETTLE_DELAY - (FIRST_ROUND - 1) * PERIOD;
    authorize_transfer(env, admin, game, token, TREASURY, 1);
    env.call_private_opts(
        admin,
        CallPrivateOptions::new().with_additional_scopes([game]),
        PotDoubler::at(game).open(token, admin, SEED, genesis, SETTLE_DELAY, admin, TREASURY, 1),
    );
    Setup { env, game, token, admin, player, relayer, first_bet_time }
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

unconstrained fn play(s: Setup, stake: u128, nonce: Field, at: u64) -> u32 {
    call(s, stake, true, nonce, at)
}

/// Bets in a block stamped `at` and returns that block's number.
unconstrained fn call(s: Setup, stake: u128, heads: bool, nonce: Field, at: u64) -> u32 {
    authorize_transfer(s.env, s.player, s.game, s.token, stake, nonce);
    s.env.set_next_block_timestamp(at);
    s.env.call_private_opts(s.player, CallPrivateOptions::new().with_additional_scopes([s.game]), PotDoubler::at(s.game).play(s.player, stake, heads, nonce, 0));
    s.env.last_block_number()
}

/// Calls expire in the block after one stamped `at`, so its anchor time is `at`.
unconstrained fn expire(s: Setup, at: u64) {
    s.env.mine_block_at(at);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.game]), PotDoubler::at(s.game).expire());
}

unconstrained fn settle(s: Setup, bet_block: u32, b: Beacon) {
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.game]), PotDoubler::at(s.game).settle(bet_block, b.round, b.sig_x, b.sig_y, b.c, b.c_inv, b.s_idx),
    );
}

/// `holder` takes the pot to itself.
unconstrained fn withdraw(s: Setup, holder: AztecAddress) {
    s.env.call_private_opts(holder, CallPrivateOptions::new().with_additional_scopes([s.game]), PotDoubler::at(s.game).withdraw_pot(holder, holder, 0));
}

unconstrained fn game(s: Setup) -> Game {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.game), PotDoubler::at(s.game).get_game())
}

unconstrained fn balance(s: Setup, owner: AztecAddress) -> u128 {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(owner), MockOxideToken::at(s.token).balance_of(owner))
}

/// Every token the game holds is the pot, the pending stake or the treasury.
unconstrained fn assert_books_balance(s: Setup) {
    let g = game(s);
    assert_eq(balance(s, s.game), g.pot + g.stake + g.treasury);
}

#[test]
unconstrained fn opening_seeds_the_first_pot() {
    let s = setup();
    let g = game(s);
    assert_eq(g.pot, SEED);
    assert_eq(g.stake, 0);
    assert_eq(g.treasury, TREASURY - SEED);
    assert_books_balance(s);
}

#[test(should_fail)]
unconstrained fn a_game_opens_once() {
    let s = setup();
    authorize_transfer(s.env, s.admin, s.game, s.token, SEED, 2);
    s.env.call_private_opts(s.admin, CallPrivateOptions::new().with_additional_scopes([s.game]), PotDoubler::at(s.game).open(s.token, s.admin, SEED, 0, SETTLE_DELAY, s.admin, SEED, 2),
    );
}

/// Plays every beacon in order with the same call and checks each settle. Returns (wins, losses).
unconstrained fn play_all(heads: bool) -> (u32, u32) {
    let s = setup();
    let mut wins = 0;
    let mut losses = 0;
    for i in 0..BEACONS.len() {
        let before = game(s);
        let pot = before.pot;
        let funds = balance(s, s.player);

        let bet_block = call(s, pot, heads, (i + 1) as Field, bet_time(s, i));
        let pending = game(s);
        assert_eq(pending.stake, pot);
        assert_eq(pending.heads, heads);
        assert_eq(pending.player, s.player);
        assert_eq(balance(s, s.player), funds - pot);
        assert_books_balance(s);

        settle(s, bet_block, BEACONS[i]);
        let after = game(s);
        assert_eq(after.stake, 0);
        assert_eq(after.flips, i as u64 + 1);
        // Win or lose, the stake joins the pot and nothing is paid out: only the holder changes.
        assert_eq(after.pot, 2 * pot);
        assert_eq(after.treasury, before.treasury);
        assert_eq(balance(s, s.player), funds - pot);
        let b = BEACONS[i];
        if PotDoubler::heads_from_signature(b.sig_x, b.sig_y) == heads {
            wins += 1;
            assert_eq(after.holder, s.player);
        } else {
            losses += 1;
            assert_eq(after.holder, before.holder);
        }
        assert_books_balance(s);
    }
    (wins, losses)
}

#[test]
unconstrained fn flips_double_the_pot_and_hand_it_to_winners() {
    let (wins, losses) = play_all(true);
    std::println(f"heads: wins {wins}, losses {losses}");
    assert(wins > 0);
    assert(losses > 0);
}

/// The same beacons with the opposite call: every heads win is a tails loss. The heads run wins 2 of the 6.
#[test]
unconstrained fn calling_tails_flips_the_outcome() {
    let (wins, losses) = play_all(false);
    std::println(f"tails: wins {wins}, losses {losses}");
    assert_eq(wins, 4);
    assert_eq(losses, 2);
}

#[test(should_fail_with = "wrong drand round")]
unconstrained fn settle_rejects_another_round() {
    let s = setup();
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    settle(s, bet_block, BEACONS[1]);
}

#[test(should_fail)]
unconstrained fn settle_rejects_a_forged_signature() {
    let s = setup();
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    let mut forged = BEACONS[1];
    forged.round = BEACONS[0].round;
    settle(s, bet_block, forged);
}

/// A later block also holds the bet's nullifier in its tree, but did not insert it. Claiming it would let the settler
/// pick a later round.
#[test(should_fail_with = "bet landed before that block")]
unconstrained fn settle_rejects_a_later_bet_block() {
    let s = setup();
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    s.env.mine_block();
    settle(s, bet_block + 1, BEACONS[0]);
}

/// An earlier block does not hold the bet at all.
#[test(should_fail_with = "bet landed after that block")]
unconstrained fn settle_rejects_an_earlier_bet_block() {
    let s = setup();
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    settle(s, bet_block - 1, BEACONS[0]);
}

/// A flip settles the same way long after the bet, with the proof against a much later anchor.
#[test]
unconstrained fn a_late_settle_pays_the_same() {
    let s = setup();
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    for _ in 0..20 {
        s.env.mine_block();
    }
    settle(s, bet_block, BEACONS[0]);
    assert_eq(game(s).flips, 1);
    assert_books_balance(s);
}

#[test(should_fail_with = "no flip pending")]
unconstrained fn settle_needs_a_pending_flip() {
    let s = setup();
    settle(s, s.env.last_block_number(), BEACONS[0]);
}

#[test(should_fail_with = "stake must match the pot")]
unconstrained fn play_must_match_the_pot() {
    let s = setup();
    let _ = play(s, SEED * 2, 1, bet_time(s, 0));
}

#[test(should_fail_with = "flip already pending")]
unconstrained fn one_flip_at_a_time() {
    let s = setup();
    let _ = play(s, SEED, 1, bet_time(s, 0));
    let _ = play(s, SEED, 2, bet_time(s, 0) + 10);
}

/// Nobody can bet a player's funds, or pick their call, without the player's authorization.
#[test(should_fail)]
unconstrained fn play_needs_the_players_authorization() {
    let s = setup();
    authorize_transfer(s.env, s.player, s.game, s.token, SEED, 1);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.game]), PotDoubler::at(s.game).play(s.player, SEED, true, 1, 0));
}

#[test]
unconstrained fn an_idle_pot_expires_to_the_treasury() {
    let s = setup();
    // BEACONS[0] lands heads, so a tails call loses and the treasury keeps the pot.
    let bet_block = call(s, SEED, false, 1, bet_time(s, 0));
    settle(s, bet_block, BEACONS[0]);
    let g = game(s);
    let at = g.opened_at + POT_TTL;
    expire(s, at);
    let after = game(s);
    assert_eq(after.pot, SEED);
    assert_eq(after.opened_at, at);
    assert_eq(after.flips, g.flips);
    assert_eq(after.treasury, g.treasury + g.pot - SEED);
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
    let _ = play(s, SEED, 1, at + 10);
}

#[test(should_fail_with = "flip already pending")]
unconstrained fn a_pending_flip_cannot_expire() {
    let s = setup();
    let _ = play(s, SEED, 1, bet_time(s, 0));
    expire(s, game(s).opened_at + POT_TTL);
}

#[test]
unconstrained fn the_admin_withdraws_spare_treasury() {
    let s = setup();
    s.env.call_private_opts(s.admin, CallPrivateOptions::new().with_additional_scopes([s.game]), PotDoubler::at(s.game).withdraw_treasury(s.admin, s.admin, 100, 0));
    assert_eq(game(s).treasury, TREASURY - SEED - 100);
    assert_eq(balance(s, s.admin), 100);
    assert_books_balance(s);
}

#[test(should_fail_with = "only admin")]
unconstrained fn only_the_admin_withdraws() {
    let s = setup();
    s.env.call_private_opts(s.player, CallPrivateOptions::new().with_additional_scopes([s.game]), PotDoubler::at(s.game).withdraw_treasury(s.player, s.player, 100, 0));
}

/// BEACONS[0] lands heads, so a heads call wins the pot: it stays in the game, held by the winner, until withdrawn.
#[test]
unconstrained fn a_winner_holds_the_pot_and_withdraws_it() {
    let s = setup();
    let funds = balance(s, s.player);
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    settle(s, bet_block, BEACONS[0]);
    let won = game(s);
    assert_eq(won.holder, s.player);
    assert_eq(won.pot, 2 * SEED);
    assert_eq(balance(s, s.player), funds - SEED);
    withdraw(s, s.player);
    let after = game(s);
    assert_eq(balance(s, s.player), funds + SEED);
    assert_eq(after.pot, SEED);
    assert(after.holder.is_zero());
    assert_eq(after.treasury, won.treasury - SEED);
    assert_books_balance(s);
}

#[test(should_fail_with = "only the pot's holder")]
unconstrained fn only_the_holder_withdraws() {
    let s = setup();
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    settle(s, bet_block, BEACONS[0]);
    withdraw(s, s.admin);
}

#[test(should_fail_with = "only the pot's holder")]
unconstrained fn a_player_cannot_take_the_treasurys_pot() {
    let s = setup();
    withdraw(s, s.player);
}

#[test]
unconstrained fn the_admin_withdraws_the_treasurys_pot() {
    let s = setup();
    withdraw(s, s.admin);
    let g = game(s);
    assert_eq(balance(s, s.admin), SEED);
    assert_eq(g.pot, SEED);
    assert_eq(g.treasury, TREASURY - 2 * SEED);
    assert_books_balance(s);
}

#[test(should_fail_with = "flip already pending")]
unconstrained fn a_challenged_pot_cannot_be_withdrawn() {
    let s = setup();
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    settle(s, bet_block, BEACONS[0]);
    let _ = play(s, 2 * SEED, 2, bet_time(s, 1));
    withdraw(s, s.player);
}

#[test(should_fail_with = "a player's pot never expires")]
unconstrained fn a_players_pot_never_expires() {
    let s = setup();
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    settle(s, bet_block, BEACONS[0]);
    expire(s, game(s).opened_at + POT_TTL);
}

#[test]
unconstrained fn a_players_pot_takes_bets_after_the_ttl() {
    let s = setup();
    let bet_block = play(s, SEED, 1, bet_time(s, 0));
    settle(s, bet_block, BEACONS[0]);
    let at = game(s).opened_at + POT_TTL;
    s.env.mine_block_at(at);
    let _ = play(s, 2 * SEED, 2, at + 10);
    assert_eq(game(s).stake, 2 * SEED);
}
