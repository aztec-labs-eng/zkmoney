mod config;
pub mod test;

use aztec::macros::aztec;

/// A double-or-nothing pot that is never deployed. Its address comes from its class and keys derived from the
/// link's secret, and its whole state is a private note that anyone holding the link can read. Funds are OxideToken
/// notes owned by the game, and only this contract's code at that address can move them.
///
/// A player matches the pot and calls heads or tails. The drand evmnet round published settle_delay after the block
/// that holds the bet decides the flip. A win pays the pot plus the stake, minus the protocol's cut of the winnings,
/// and the treasury seeds a new pot. A loss adds the stake to the pot, so the pot doubles. A pot nobody bets on for
/// POT_TTL counts as a loss to the treasury, which then seeds a new pot.
///
/// Anyone holding the link can settle a pending flip by proving the target round's BLS signature. There is no refund
/// path and the target round never changes, so nobody gets a second draw.
#[aztec]
pub contract Doubler {
    use crate::config::{Config, Game};
    use aztec::{
        macros::{
            functions::{
                authorize_once, external,
                internal,
                initialization_utils::{
                    assert_is_initialized_private, assert_is_initialized_utility,
                    mark_as_initialized_from_private_initializer,
                },
            },
            storage::storage,
        },
        messages::delivery::MessageDelivery,
        oracle::get_nullifier_membership_witness::get_nullifier_membership_witness,
        protocol::{
            address::AztecAddress,
            hash::{compute_siloed_nullifier, poseidon2_hash, poseidon2_hash_with_separator},
            merkle_tree::{membership::check_membership_with_hasher, nullifier_merkle_hash},
            traits::Hash,
        },
        state_vars::{SinglePrivateImmutable, SinglePrivateMutable},
    };
    use bignum::BigNum;
    use drand_bn254::{fp12_from_limbs, Fq, verify_beacon};
    use oxide_token_contract::OxideToken;

    pub global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;
    /// drand evmnet's genesis time and its seconds per round.
    pub global EVMNET_GENESIS: u64 = 1727521075;
    pub global DRAND_PERIOD: u64 = 3;
    /// A pot nobody bets on for 48 hours goes to the treasury.
    pub global POT_TTL: u64 = 172800;
    /// Every timestamp this contract stores comes from an anchor at most this old.
    pub global MAX_ANCHOR_AGE: u64 = 3600;
    /// Separator of the nullifier that marks the block holding a bet.
    global BET_SEPARATOR: u32 = 0x44424554;

    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<Config, Context>,
        game: SinglePrivateMutable<Game, Context>,
    }

    /// Opens the game with `amount` of treasury from `funder` and seeds the first pot. Runs once: the config's
    /// initialization nullifier refuses a second call.
    #[external("private")]
    fn open(
        token: AztecAddress,
        admin: AztecAddress,
        seed: u128,
        fee_bps: u128,
        drand_genesis: u64,
        settle_delay: u64,
        funder: AztecAddress,
        amount: u128,
        authwit_nonce: Field,
    ) {
        assert(fee_bps <= 10000, "fee too high");
        assert(seed > 0, "seed must be positive");
        let config = Config { token, admin, seed, fee_bps, drand_genesis, settle_delay };
        self.storage.config.initialize(config).deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        pay_in(self.context, token, funder, self.address, amount, authwit_nonce);
        let now = bounded_anchor_timestamp(self.context);
        let game = Game {
            pot: 0,
            treasury: amount,
            opened_at: now,
            stake: 0,
            heads: false,
            player: AztecAddress::zero(),
            flips: 0,
        };
        self.storage.game.initialize(seed_pot(config, game, now), self.address).deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        mark_as_initialized_from_private_initializer(self.context, false);
    }

    /// Adds treasury funds from `funder` and seeds a pot if none is open.
    #[external("private")]
    fn fund(funder: AztecAddress, amount: u128, authwit_nonce: Field) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        pay_in(self.context, config.token, funder, self.address, amount, authwit_nonce);
        let now = bounded_anchor_timestamp(self.context);
        let game = self.storage.game.get_note().get_new_note().note;
        let mut next = game;
        next.treasury += amount;
        if (next.pot == 0) & (next.stake == 0) {
            next = seed_pot(config, next, now);
        }
        self.internal.write_game(game, next);
    }

    /// Ends a pot nobody has bet on for POT_TTL: the pot counts as a loss to the treasury and a new pot is seeded.
    #[external("private")]
    fn expire() {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let now = bounded_anchor_timestamp(self.context);
        let game = self.storage.game.get_note().get_new_note().note;
        assert(game.stake == 0, "flip already pending");
        assert(game.pot > 0, "no pot open");
        assert(now >= game.opened_at + POT_TTL, "pot still live");
        let mut next = game;
        next.treasury += game.pot;
        next.pot = 0;
        self.internal.write_game(game, seed_pot(config, next, now));
    }

    /// `player` matches the pot from their own balance and calls heads (true) or tails. expected_pot guards against
    /// the pot moving under the bet. The player authorizes the whole call, so a sponsor such as ClaimFPC can submit it,
    /// and separately lets the game pull the stake with `transfer_nonce`.
    #[authorize_once("player", "authwit_nonce")]
    #[external("private")]
    fn play(player: AztecAddress, expected_pot: u128, heads: bool, transfer_nonce: Field, authwit_nonce: Field) {
        assert_is_initialized_private(self.context);
        assert(!player.is_zero(), "player required");
        let config = self.storage.config.get_note();
        let now = self.context.get_anchor_block_header().timestamp();
        let game = self.storage.game.get_note().get_new_note().note;
        assert(game.stake == 0, "flip already pending");
        assert((game.pot > 0) & (game.pot == expected_pot), "stake must match the pot");
        assert(now < game.opened_at + POT_TTL, "pot expired");
        self.context.set_expiration_timestamp(game.opened_at + POT_TTL - 1);

        pay_in(self.context, config.token, player, self.address, expected_pot, transfer_nonce);
        let mut next = game;
        next.stake = expected_pot;
        next.heads = heads;
        next.player = player;
        self.internal.write_game(game, next);
        self.context.push_nullifier_unsafe(bet_nullifier(game.flips));
    }

    /// Settles the pending flip with drand's signature for its target round: the first round at least
    /// settle_delay after the timestamp of `bet_block`, the block holding the bet. (c, c_inv, s_idx) is the pairing
    /// residue witness that the settler computes off-chain.
    #[external("private")]
    fn settle(
        bet_block: u32,
        round: u64,
        sig_x: [u128; 3],
        sig_y: [u128; 3],
        c: [[[u128; 3]; 2]; 6],
        c_inv: [[[u128; 3]; 2]; 6],
        s_idx: u8,
    ) {
        assert_is_initialized_private(self.context);
        verify_beacon(
            round,
            Fq::from_limbs(sig_x),
            Fq::from_limbs(sig_y),
            fp12_from_limbs(c),
            fp12_from_limbs(c_inv),
            s_idx,
        );
        let config = self.storage.config.get_note();
        let now = bounded_anchor_timestamp(self.context);
        let game = self.storage.game.get_note().get_new_note().note;
        assert(game.stake > 0, "no flip pending");

        let bet = compute_siloed_nullifier(self.address, bet_nullifier(game.flips));
        let placed_at = self.internal.block_timestamp_of(bet_block, bet);
        assert(round == round_at_or_after(config.drand_genesis, placed_at + config.settle_delay), "wrong drand round");

        let mut next = game;
        next.stake = 0;
        next.player = AztecAddress::zero();
        next.flips += 1;
        if heads_from_signature(sig_x, sig_y) == game.heads {
            let fee = game.pot * config.fee_bps / 10000;
            pay_out(self.context, config.token, self.address, game.player, game.pot + game.stake - fee);
            next.treasury += fee;
            next.pot = 0;
            next = seed_pot(config, next, now);
        } else {
            next.pot += game.stake;
            next.opened_at = now;
        }
        self.internal.write_game(game, next);
    }

    /// Lets the admin take treasury funds that no open pot needs.
    #[authorize_once("admin", "authwit_nonce")]
    #[external("private")]
    fn withdraw_treasury(admin: AztecAddress, to: AztecAddress, amount: u128, authwit_nonce: Field) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        assert(admin == config.admin, "only admin");
        let game = self.storage.game.get_note().get_new_note().note;
        assert(amount <= game.treasury, "more than the treasury");
        let mut next = game;
        next.treasury -= amount;
        pay_out(self.context, config.token, self.address, to, amount);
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

    /// The timestamp of block `number`, after proving that `siloed_nullifier` was inserted in that block: its index in
    /// the nullifier tree lies between where the previous block's tree ended and where this block's tree ended. The
    /// membership proof is against this transaction's anchor, and leaf indices never move, so a flip settles the same
    /// way however long after the bet, and no node has to keep old tree state.
    #[internal("private")]
    fn block_timestamp_of(number: u32, siloed_nullifier: Field) -> u64 {
        assert(number > 0, "bet block required");
        let anchor = self.context.get_anchor_block_header();
        let block = self.context.get_block_header_at(number);
        let before = self.context.get_block_header_at(number - 1);
        // Safety: the witness only has to make the membership proof below pass.
        let (leaf, witness) = unsafe { get_nullifier_membership_witness(anchor, siloed_nullifier) };
        assert(
            check_membership_with_hasher(
                leaf.hash(),
                witness,
                anchor.state.partial.nullifier_tree.root,
                nullifier_merkle_hash,
            ),
            "bet not found",
        );
        assert_eq(leaf.nullifier, siloed_nullifier, "bet not found");
        let index = witness.leaf_index as u64;
        assert(
            index >= before.state.partial.nullifier_tree.next_available_leaf_index as u64,
            "bet landed before that block",
        );
        assert(
            index < block.state.partial.nullifier_tree.next_available_leaf_index as u64,
            "bet landed after that block",
        );
        block.timestamp()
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

    /// The anchor's timestamp, with the transaction's deadline pulled in to MAX_ANCHOR_AGE past it, so a stored time
    /// trails inclusion by at most that much.
    #[contract_library_method]
    fn bounded_anchor_timestamp(context: &mut aztec::context::PrivateContext) -> u64 {
        let now = context.get_anchor_block_header().timestamp();
        context.set_expiration_timestamp(now + MAX_ANCHOR_AGE);
        now
    }

    #[contract_library_method]
    fn seed_pot(config: Config, game: Game, now: u64) -> Game {
        let mut game = game;
        if game.treasury >= config.seed {
            game.treasury -= config.seed;
            game.pot = config.seed;
            game.opened_at = now;
        }
        game
    }

    /// Marks the block holding flip `flips`. Siloed with the game's address, so each game has its own.
    #[contract_library_method]
    fn bet_nullifier(flips: u64) -> Field {
        poseidon2_hash_with_separator([flips as Field], BET_SEPARATOR)
    }

    /// The first drand evmnet round published at or after time t. Round r is published at genesis + (r - 1) period.
    #[contract_library_method]
    fn round_at_or_after(genesis: u64, t: u64) -> u64 {
        let elapsed = t - genesis;
        (elapsed + DRAND_PERIOD - 1) / DRAND_PERIOD + 1
    }

    /// The coin lands heads when the low bit of a Poseidon2 hash of the signature's limbs is 1.
    #[contract_library_method]
    fn heads_from_signature(sig_x: [u128; 3], sig_y: [u128; 3]) -> bool {
        let mut inputs = [0; 6];
        for i in 0..3 {
            inputs[i] = sig_x[i] as Field;
            inputs[3 + i] = sig_y[i] as Field;
        }
        let bytes: [u8; 32] = poseidon2_hash(inputs).to_le_bytes();
        (bytes[0] & 1) == 1
    }
}
