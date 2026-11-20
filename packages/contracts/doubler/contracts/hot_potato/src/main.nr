mod config;
pub mod test;

use aztec::macros::aztec;

/// Hot potato: the last one holding the potato when the timer runs out takes the pot. Like Doubler it is never
/// deployed: its address comes from its class and keys derived from the link's secret, and its whole state is a private
/// note that anyone holding the link can read. Funds are OxideToken notes owned by the game.
///
/// A grab pays the current price into the pot, makes the grabber the holder, raises the price by step_bps and restarts
/// the timer. The timer runs from the timestamp of the block holding the last grab, which a grab marks with a nullifier
/// and the next call proves from the nullifier tree. A grab carries an include-by timestamp one second before the
/// deadline, so no grab lands in a block stamped at or after it, and settle needs an anchor stamped at or after it, so
/// once a settle is possible no grab is. There is no randomness.
///
/// Once the timer runs out anyone holding the link can settle: the pot minus the fee goes to the holder and the fee to
/// the opener. The clock starts at the first grab; until then the opener can cancel and take the seed back.
#[aztec]
pub contract HotPotato {
    use crate::config::{Config, Game};
    use aztec::{
        macros::{
            functions::{
                authorize_once, external,
                initialization_utils::{
                    assert_is_initialized_private, assert_is_initialized_utility,
                    mark_as_initialized_from_private_initializer,
                },
                internal,
            },
            storage::storage,
        },
        messages::delivery::MessageDelivery,
        protocol::{address::AztecAddress, hash::{compute_siloed_nullifier, poseidon2_hash_with_separator}},
        state_vars::{SinglePrivateImmutable, SinglePrivateMutable},
    };
    use nullifier_block::block_timestamp_of;
    use oxide_token_contract::OxideToken;

    pub global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;
    /// The shortest timer: long enough for the next player to see a grab, prove theirs and land it. A block carries the
    /// start of its slot, so a grab's block can be stamped up to a slot before it is published, and its timer has
    /// already run that long when anyone sees it.
    pub global MIN_TIMER: u64 = 180;
    /// The longest timer. A grab's include-by is its deadline, and the protocol includes no tx more than 24 hours past
    /// its anchor.
    pub global MAX_TIMER: u64 = 86400;
    /// At most +100% a grab.
    pub global MAX_STEP_BPS: u128 = 10000;
    /// The opener takes at most half the pot.
    pub global MAX_FEE_BPS: u128 = 5000;
    /// Separator of the nullifier that marks the block holding a grab: "HPGR".
    global GRAB_SEPARATOR: u32 = 0x48504752;

    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<Config, Context>,
        game: SinglePrivateMutable<Game, Context>,
    }

    /// Opens the game with `seed` in the pot from `funder`. Runs once: the config's initialization nullifier refuses a
    /// second call.
    #[external("private")]
    fn open(
        token: AztecAddress,
        admin: AztecAddress,
        seed: u128,
        price: u128,
        step_bps: u128,
        fee_bps: u128,
        timer: u64,
        funder: AztecAddress,
        authwit_nonce: Field,
    ) {
        assert(price > 0, "price must be positive");
        assert(step_bps <= MAX_STEP_BPS, "step too high");
        assert(fee_bps <= MAX_FEE_BPS, "fee too high");
        assert(timer >= MIN_TIMER, "timer too short");
        assert(timer <= MAX_TIMER, "timer too long");
        let config = Config { token, admin, seed, price, step_bps, fee_bps, timer };
        self.storage.config.initialize(config).deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        if seed > 0 {
            pay_in(self.context, token, funder, self.address, seed, authwit_nonce);
        }
        let game = Game { pot: seed, price, paid: 0, holder: AztecAddress::zero(), grabs: 0, over: false };
        self.storage.game.initialize(game, self.address).deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        mark_as_initialized_from_private_initializer(self.context, false);
    }

    /// `player` pays the current price into the pot and takes the potato. `expected_price` refuses a grab that another
    /// grab beat. `last_block` is the block holding the previous grab, which sets the deadline this grab must beat; the
    /// first grab ignores it. The player lets the game pull the price with `transfer_nonce`.
    #[external("private")]
    fn grab(player: AztecAddress, expected_price: u128, last_block: u32, transfer_nonce: Field) {
        assert_is_initialized_private(self.context);
        assert(!player.is_zero(), "player required");
        let config = self.storage.config.get_note();
        let game = self.storage.game.get_note().get_new_note().note;
        assert(!game.over, "game over");
        assert(game.price == expected_price, "price moved");
        if game.grabs > 0 {
            let deadline = self.internal.deadline(config, game, last_block);
            assert(self.context.get_anchor_block_header().timestamp() < deadline, "timer ran out");
            // No block stamped at or after the deadline can include this grab.
            self.context.set_expiration_timestamp(deadline - 1);
        }
        pay_in(self.context, config.token, player, self.address, game.price, transfer_nonce);
        let next = Game {
            pot: game.pot + game.price,
            price: next_price(config, game.price),
            paid: game.price,
            holder: player,
            grabs: game.grabs + 1,
            over: false,
        };
        self.internal.write_game(game, next);
        self.context.push_nullifier_unsafe(grab_nullifier(game.grabs));
    }

    /// Pays the pot, less the fee, to the holder once the timer has run out, and the fee to the opener. Anyone holding
    /// the link can. `last_block` is the block holding the last grab.
    #[external("private")]
    fn settle(last_block: u32) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let game = self.storage.game.get_note().get_new_note().note;
        assert(!game.over, "game over");
        assert(game.grabs > 0, "nobody grabbed");
        let deadline = self.internal.deadline(config, game, last_block);
        assert(self.context.get_anchor_block_header().timestamp() >= deadline, "timer still running");
        let fee = game.pot * config.fee_bps / 10000;
        pay_out(self.context, config.token, self.address, game.holder, game.pot - fee);
        if fee > 0 {
            pay_out(self.context, config.token, self.address, config.admin, fee);
        }
        let mut next = game;
        next.over = true;
        self.internal.write_game(game, next);
    }

    /// Ends a game nobody grabbed and returns the seed to the opener.
    #[authorize_once("admin", "authwit_nonce")]
    #[external("private")]
    fn cancel(admin: AztecAddress, authwit_nonce: Field) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        assert(admin == config.admin, "only admin");
        let game = self.storage.game.get_note().get_new_note().note;
        assert(!game.over, "game over");
        assert(game.grabs == 0, "someone grabbed");
        if game.pot > 0 {
            pay_out(self.context, config.token, self.address, config.admin, game.pot);
        }
        let mut next = game;
        next.over = true;
        self.internal.write_game(game, next);
    }

    #[external("utility")]
    unconstrained fn get_game() -> Game {
        assert_is_initialized_utility(self.context);
        self.storage.game.view_note()
    }

    #[external("utility")]
    unconstrained fn get_config() -> Config {
        assert_is_initialized_utility(self.context);
        self.storage.config.view_note()
    }

    /// When the holder wins: the timestamp of the block holding the last grab, proven from the nullifier tree, plus
    /// the timer.
    #[internal("private")]
    fn deadline(config: Config, game: Game, last_block: u32) -> u64 {
        let marker = compute_siloed_nullifier(self.address, grab_nullifier(game.grabs - 1));
        block_timestamp_of(self.context, last_block, marker) + config.timer
    }

    /// Replaces the game note `game`, which this transaction read, with `next`. Game notes are owned by the game and
    /// tagged by it, so anyone holding the link finds them.
    #[internal("private")]
    fn write_game(game: Game, next: Game) {
        self
            .storage
            .game
            .replace(
                |current| {
                    assert(current == game, "game moved");
                    next
                },
                self.address,
            )
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
    }

    #[contract_library_method]
    fn pay_in(
        context: &mut aztec::context::PrivateContext,
        token: AztecAddress,
        from: AztecAddress,
        game: AztecAddress,
        amount: u128,
        authwit_nonce: Field,
    ) {
        OxideToken::at(token).transfer(from, game, amount, [0; TRANSFER_META_LEN], authwit_nonce).call(context);
    }

    #[contract_library_method]
    fn pay_out(
        context: &mut aztec::context::PrivateContext,
        token: AztecAddress,
        game: AztecAddress,
        to: AztecAddress,
        amount: u128,
    ) {
        OxideToken::at(token).transfer(game, to, amount, [0; TRANSFER_META_LEN], 0).call(context);
    }

    /// The price after a grab at `price`: up by step_bps of it.
    #[contract_library_method]
    pub fn next_price(config: Config, price: u128) -> u128 {
        price + price * config.step_bps / 10000
    }

    /// Marks the block holding grab `grabs`. Siloed with the game's address, so each game has its own.
    #[contract_library_method]
    pub fn grab_nullifier(grabs: u64) -> Field {
        poseidon2_hash_with_separator([grabs as Field], GRAB_SEPARATOR)
    }
}
