use crate::{config::{Config, Game}, HotPotato};
use aztec::{
    protocol::address::AztecAddress,
    test::helpers::{
        authwit::add_private_authwit_from_call,
        test_environment::{CallPrivateOptions, DeployOptions, ExecuteUtilityOptions, TestEnvironment},
    },
};
use mock_oxide_token::MockOxideToken;
use oxide_token_contract::OxideToken;

pub global SEED: u128 = 500;
pub global PRICE: u128 = 1000;
pub global STEP_BPS: u128 = 1000;
pub global FEE_BPS: u128 = 500;
pub global TIMER: u64 = 600;
global FUNDS: u128 = 100000;
global GAME_SECRET: Field = 0x907a70;
global META_LEN: u32 = OxideToken::TRANSFER_META_LEN;

pub struct Setup {
    pub env: TestEnvironment,
    pub game: AztecAddress,
    pub token: AztecAddress,
    pub admin: AztecAddress,
    pub alice: AztecAddress,
    pub bob: AztecAddress,
    pub relayer: AztecAddress,
    /// A time well after setup: the first grab lands in a block stamped here.
    pub start: u64,
}

/// A token, funded players and a never-deployed HotPotato opened with these terms. The relayer, which holds nobody's
/// keys, stands in for the fee sponsor that sends every settle.
pub unconstrained fn open_with(seed: u128, price: u128, step_bps: u128, fee_bps: u128, timer: u64) -> Setup {
    let mut env = TestEnvironment::new();
    let admin = env.create_contract_account();
    let alice = env.create_contract_account();
    let bob = env.create_contract_account();
    let relayer = env.create_light_account();

    let token = env.deploy("@mock_oxide_token/MockOxideToken").without_initializer();
    let game = env.deploy_opts(DeployOptions::new().with_secret(GAME_SECRET), "HotPotato").without_initializer();
    env.call_private(admin, MockOxideToken::at(token).mint(admin, FUNDS));
    env.call_private(admin, MockOxideToken::at(token).mint(alice, FUNDS));
    env.call_private(admin, MockOxideToken::at(token).mint(bob, FUNDS));

    authorize_transfer(env, admin, game, token, seed, 1);
    env.call_private_opts(
        admin,
        CallPrivateOptions::new().with_additional_scopes([game]),
        HotPotato::at(game).open(token, admin, seed, price, step_bps, fee_bps, timer, admin, 1),
    );
    let start = env.last_block_timestamp() + 1000;
    Setup { env, game, token, admin, alice, bob, relayer, start }
}

pub unconstrained fn setup() -> Setup {
    open_with(SEED, PRICE, STEP_BPS, FEE_BPS, TIMER)
}

/// `from` lets the game move `amount` of its tokens to the game.
pub unconstrained fn authorize_transfer(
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

/// `player` grabs at `price` in a block stamped `at`, naming `last_block` as the previous grab's. Returns the block
/// holding this grab.
pub unconstrained fn grab(s: Setup, player: AztecAddress, price: u128, last_block: u32, at: u64) -> u32 {
    let nonce = (s.env.last_block_number() as Field) * 1000 + 7;
    authorize_transfer(s.env, player, s.game, s.token, price, nonce);
    s.env.set_next_block_timestamp(at);
    s.env.call_private_opts(
        player,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        HotPotato::at(s.game).grab(player, price, last_block, nonce),
    );
    s.env.last_block_number()
}

/// Mines an empty block stamped `at`, so the next call's anchor time is `at`.
pub unconstrained fn wait_until(s: Setup, at: u64) {
    s.env.mine_block_at(at);
}

/// The relayer settles with an anchor stamped `at`.
pub unconstrained fn settle(s: Setup, last_block: u32, at: u64) {
    wait_until(s, at);
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        HotPotato::at(s.game).settle(last_block),
    );
}

pub unconstrained fn game(s: Setup) -> Game {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.game), HotPotato::at(s.game).get_game())
}

unconstrained fn config(s: Setup) -> Config {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.game), HotPotato::at(s.game).get_config())
}

pub unconstrained fn balance(s: Setup, owner: AztecAddress) -> u128 {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(owner), MockOxideToken::at(s.token).balance_of(owner))
}

/// Every token the game holds is the pot, until the game is over and holds nothing.
pub unconstrained fn assert_books_balance(s: Setup) {
    let g = game(s);
    assert_eq(balance(s, s.game), if g.over { 0 } else { g.pot });
}

/// The SDK's grabMarkerNullifier hashes the same way: hotPotatoGame.test.ts holds the same vector.
#[test]
unconstrained fn grab_nullifier_vector() {
    assert_eq(HotPotato::grab_nullifier(3), 0x2a169fc9cee9cc21f0c9dc3de71139a25b56ab040fc383ed0fd9d2f344c1d5b4);
}

#[test]
unconstrained fn opening_puts_the_seed_in_the_pot() {
    let s = setup();
    let g = game(s);
    assert_eq(g.pot, SEED);
    assert_eq(g.price, PRICE);
    assert_eq(g.paid, 0);
    assert_eq(g.holder, AztecAddress::zero());
    assert_eq(g.grabs, 0);
    assert(!g.over);
    let c = config(s);
    assert_eq(c.admin, s.admin);
    assert_eq(c.timer, TIMER);
    assert_eq(balance(s, s.admin), 100000 - SEED);
    assert_books_balance(s);
}

#[test(should_fail)]
unconstrained fn a_game_opens_once() {
    let s = setup();
    authorize_transfer(s.env, s.admin, s.game, s.token, SEED, 2);
    s.env.call_private_opts(
        s.admin,
        CallPrivateOptions::new().with_additional_scopes([s.game]),
        HotPotato::at(s.game).open(s.token, s.admin, SEED, PRICE, STEP_BPS, FEE_BPS, TIMER, s.admin, 2),
    );
}

#[test(should_fail_with = "timer too short")]
unconstrained fn the_timer_has_a_floor() {
    let _ = open_with(SEED, PRICE, STEP_BPS, FEE_BPS, HotPotato::MIN_TIMER - 1);
}

#[test(should_fail_with = "timer too long")]
unconstrained fn the_timer_has_a_ceiling() {
    let _ = open_with(SEED, PRICE, STEP_BPS, FEE_BPS, HotPotato::MAX_TIMER + 1);
}

#[test(should_fail_with = "price must be positive")]
unconstrained fn the_price_is_positive() {
    let _ = open_with(SEED, 0, STEP_BPS, FEE_BPS, TIMER);
}

#[test(should_fail_with = "fee too high")]
unconstrained fn the_fee_is_capped() {
    let _ = open_with(SEED, PRICE, STEP_BPS, HotPotato::MAX_FEE_BPS + 1, TIMER);
}

#[test(should_fail_with = "step too high")]
unconstrained fn the_step_is_capped() {
    let _ = open_with(SEED, PRICE, HotPotato::MAX_STEP_BPS + 1, FEE_BPS, TIMER);
}

#[test]
unconstrained fn grabs_raise_the_price_and_grow_the_pot() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    let g = game(s);
    assert_eq(g.holder, s.alice);
    assert_eq(g.paid, PRICE);
    assert_eq(g.price, 1100);
    assert_eq(g.pot, SEED + PRICE);
    assert_eq(g.grabs, 1);
    assert_eq(balance(s, s.alice), 100000 - PRICE);
    assert_books_balance(s);

    let second = grab(s, s.bob, 1100, first, s.start + 100);
    let third = grab(s, s.alice, 1210, second, s.start + 200);
    let _ = third;
    let g = game(s);
    assert_eq(g.holder, s.alice);
    assert_eq(g.paid, 1210);
    assert_eq(g.price, 1331);
    assert_eq(g.pot, SEED + 1000 + 1100 + 1210);
    assert_eq(g.grabs, 3);
    assert_eq(balance(s, s.bob), 100000 - 1100);
    assert_books_balance(s);
}

#[test]
unconstrained fn the_last_holder_takes_the_pot_less_the_fee() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    let second = grab(s, s.bob, 1100, first, s.start + 100);
    let pot = SEED + 1000 + 1100;
    let fee = pot * FEE_BPS / 10000;
    settle(s, second, s.start + 100 + TIMER);
    let g = game(s);
    assert(g.over);
    assert_eq(g.pot, pot);
    assert_eq(balance(s, s.bob), 100000 - 1100 + pot - fee);
    assert_eq(balance(s, s.alice), 100000 - PRICE);
    assert_eq(balance(s, s.admin), 100000 - SEED + fee);
    assert_books_balance(s);
}

#[test(should_fail_with = "price moved")]
unconstrained fn a_grab_at_a_stale_price_is_refused() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    let _ = grab(s, s.bob, PRICE, first, s.start + 10);
}

#[test(should_fail_with = "timer ran out")]
unconstrained fn a_grab_after_the_timer_ran_out_is_refused() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    wait_until(s, s.start + TIMER);
    let _ = grab(s, s.bob, 1100, first, s.start + TIMER + 10);
}

/// A grab a second before the deadline lands, and restarts the timer from its own block.
#[test]
unconstrained fn a_last_second_grab_restarts_the_timer() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    let last = grab(s, s.bob, 1100, first, s.start + TIMER - 1);
    settle(s, last, s.start + 2 * TIMER - 1);
    assert_eq(balance(s, s.bob), 100000 - 1100 + (SEED + 2100) - (SEED + 2100) * FEE_BPS / 10000);
}

#[test(should_fail_with = "timer still running")]
unconstrained fn a_last_second_grab_holds_off_the_settle() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    let last = grab(s, s.bob, 1100, first, s.start + TIMER - 1);
    settle(s, last, s.start + TIMER);
}

#[test(should_fail_with = "timer still running")]
unconstrained fn settle_waits_for_the_timer() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    settle(s, first, s.start + TIMER - 1);
}

/// Naming an earlier block for the last grab would start its timer sooner: the settle is refused.
#[test(should_fail_with = "marker landed after that block")]
unconstrained fn settle_cannot_backdate_the_last_grab() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    wait_until(s, s.start + 100);
    let second = grab(s, s.bob, 1100, first, s.start + 200);
    settle(s, second - 2, s.start + 100 + TIMER);
}

/// Naming an earlier block for the last grab would leave the next grabber less time: the grab is refused.
#[test(should_fail_with = "marker landed after that block")]
unconstrained fn a_grab_cannot_backdate_the_last_grab() {
    let s = setup();
    wait_until(s, s.start - 100);
    let early = s.env.last_block_number();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    let _ = first;
    let _ = grab(s, s.bob, 1100, early, s.start + 10);
}

#[test(should_fail_with = "marker landed before that block")]
unconstrained fn settle_cannot_postdate_the_last_grab() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    wait_until(s, s.start + 100);
    settle(s, first + 1, s.start + 100 + TIMER);
}

#[test(should_fail_with = "game over")]
unconstrained fn a_game_settles_once() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    settle(s, first, s.start + TIMER);
    settle(s, first, s.start + TIMER + 10);
}

#[test(should_fail_with = "game over")]
unconstrained fn a_settled_game_takes_no_grab() {
    let s = setup();
    let first = grab(s, s.alice, PRICE, 0, s.start);
    settle(s, first, s.start + TIMER);
    let _ = grab(s, s.bob, 1100, first, s.start + TIMER + 10);
}

#[test(should_fail_with = "nobody grabbed")]
unconstrained fn settle_needs_a_holder() {
    let s = setup();
    settle(s, 1, s.start);
}

#[test]
unconstrained fn a_game_with_no_seed_and_no_fee_pays_the_whole_pot() {
    let s = open_with(0, PRICE, 0, 0, HotPotato::MIN_TIMER);
    assert_eq(balance(s, s.admin), 100000);
    let first = grab(s, s.alice, PRICE, 0, s.start);
    let second = grab(s, s.bob, PRICE, first, s.start + 50);
    settle(s, second, s.start + 50 + HotPotato::MIN_TIMER);
    assert_eq(balance(s, s.bob), 100000 + PRICE);
    assert_eq(balance(s, s.alice), 100000 - PRICE);
    assert_eq(balance(s, s.admin), 100000);
    assert_books_balance(s);
}

unconstrained fn cancel(s: Setup, admin: AztecAddress) {
    s.env.call_private_opts(admin, CallPrivateOptions::new().with_additional_scopes([s.game]), HotPotato::at(s.game).cancel(admin, 0));
}

#[test]
unconstrained fn the_opener_cancels_a_game_nobody_grabbed() {
    let s = setup();
    cancel(s, s.admin);
    assert(game(s).over);
    assert_eq(balance(s, s.admin), 100000);
    assert_books_balance(s);
}

#[test(should_fail_with = "someone grabbed")]
unconstrained fn a_grabbed_game_cannot_be_cancelled() {
    let s = setup();
    let _ = grab(s, s.alice, PRICE, 0, s.start);
    cancel(s, s.admin);
}

#[test(should_fail_with = "only admin")]
unconstrained fn only_the_opener_cancels() {
    let s = setup();
    cancel(s, s.alice);
}

#[test(should_fail_with = "game over")]
unconstrained fn a_cancelled_game_takes_no_grab() {
    let s = setup();
    cancel(s, s.admin);
    let _ = grab(s, s.alice, PRICE, 0, s.start);
}
