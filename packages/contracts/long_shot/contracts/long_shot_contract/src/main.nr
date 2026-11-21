mod config;
pub mod test;

use aztec::macros::aztec;

/// Long shot: a shared pot where each player picks their own odds, on a link that is never deployed. Like Doubler, the
/// game's address comes from its class and keys derived from the link's secret, its whole state is a private note that
/// anyone holding the link can read, and its funds are OxideToken notes owned by the game.
///
/// A player stakes S against the pot P and wins with probability exactly S / (P + S), so the multiple they play for is
/// (P + S) / S: a stake of the pot is an even 2x shot, a stake of a thousandth of it a 1001x one. The drand evmnet round
/// published settle_delay after the block that holds the bet draws a 128-bit number r, and the bet wins when
/// r mod (P + S) < S, in token base units. A win pays the pot plus the stake, minus the protocol's cut of the pot, and
/// the treasury seeds a new pot. A loss adds the stake to the pot. A pot nobody bets on for POT_TTL goes to the
/// treasury, which then seeds a new pot.
///
/// Every stake is at least the game's min_stake, so the longest shot on offer is P / min_stake + 1, and a bigger pot
/// unlocks longer ones. No stake is above the pot, so the shortest shot is 2x.
///
/// Anyone holding the link can settle a pending bet by proving the target round's BLS signature with the drand_bn254
/// verifier. There is no refund path and the target round never changes, so nobody gets a second draw.
#[aztec]
pub contract LongShot {
    use crate::config::{Config, Game};
    use aztec::{
        authwit::auth::{assert_inner_hash_valid_authwit, compute_inner_authwit_hash},
        macros::{
            functions::{
                authorize_once, external,
                internal, only_self,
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
            hash::{compute_siloed_nullifier, poseidon2_hash_with_separator},
            merkle_tree::{membership::check_membership_with_hasher, nullifier_merkle_hash},
            traits::{Hash, ToField},
        },
        state_vars::{SinglePrivateImmutable, SinglePrivateMutable},
    };
    use bignum::BigNum;
    use drand_bn254::{
        beacon_inputs, final_check, fp12_from_limbs, fp12_to_limbs, Fq, LOOP_STEPS, miller_steps,
    };
    use oxide_token_contract::OxideToken;

    pub global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;
    /// drand evmnet's seconds per round.
    pub global DRAND_PERIOD: u64 = 3;
    /// The Miller loop runs in four private calls of this many steps.
    global MILLER_CHUNK: u32 = LOOP_STEPS / 4;
    /// An Fp12 element as noir-bignum limbs: six Fp2 coefficients of two 3-limb Fq each.
    pub type Fp12Limbs = [[[u128; 3]; 2]; 6];
    /// Separates the player's approval to pay a win to another address from every call authorization (ASCII "PAYOUT").
    pub global PAYOUT_TAG: Field = 0x5041594f5554;
    /// A pot nobody bets on for 48 hours goes to the treasury.
    pub global POT_TTL: u64 = 172800;
    /// Every timestamp this contract stores comes from an anchor at most this old.
    pub global MAX_ANCHOR_AGE: u64 = 3600;
    /// Separator of the nullifier that marks the block holding a bet (ASCII "LBET").
    global BET_SEPARATOR: u32 = 0x4c424554;
    /// Separates the draw from every other hash of a drand signature (ASCII "LSHT").
    pub global DRAW_SEPARATOR: u32 = 0x4c534854;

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
        min_stake: u128,
        drand_genesis: u64,
        settle_delay: u64,
        funder: AztecAddress,
        amount: u128,
        authwit_nonce: Field,
    ) {
        assert(fee_bps <= 10000, "fee too high");
        assert(min_stake > 0, "minimum stake must be positive");
        assert(seed >= min_stake, "seed below the minimum stake");
        let config = Config { token, admin, seed, fee_bps, min_stake, drand_genesis, settle_delay };
        self.storage.config.initialize(config).deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        pay_in(self.context, token, funder, self.address, amount, authwit_nonce);
        let now = bounded_anchor_timestamp(self.context);
        let game = Game { pot: 0, treasury: amount, opened_at: now, stake: 0, prize: 0, player: AztecAddress::zero(), bets: 0 };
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

    /// Ends a pot nobody has bet on for POT_TTL: the pot goes to the treasury and a new pot is seeded.
    #[external("private")]
    fn expire() {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let now = bounded_anchor_timestamp(self.context);
        let game = self.storage.game.get_note().get_new_note().note;
        assert(game.stake == 0, "bet already pending");
        assert(game.pot > 0, "no pot open");
        assert(now >= game.opened_at + POT_TTL, "pot still live");
        let mut next = game;
        next.treasury += game.pot;
        next.pot = 0;
        self.internal.write_game(game, seed_pot(config, next, now));
    }

    /// `player` stakes `stake` from their own balance to win `prize` from the pot, for a (prize + stake) / stake shot.
    /// expected_pot guards against the pot moving under the bet. The player authorizes the whole call, so a sponsor
    /// such as ClaimFPC can submit it, and separately lets the game pull the stake with `transfer_nonce`.
    #[authorize_once("player", "authwit_nonce")]
    #[external("private")]
    fn play(
        player: AztecAddress,
        expected_pot: u128,
        stake: u128,
        prize: u128,
        transfer_nonce: Field,
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        assert(!player.is_zero(), "player required");
        let config = self.storage.config.get_note();
        let now = self.context.get_anchor_block_header().timestamp();
        let game = self.storage.game.get_note().get_new_note().note;
        assert(game.stake == 0, "bet already pending");
        assert(game.pot > 0, "no pot open");
        assert(game.pot == expected_pot, "pot moved");
        assert(stake >= config.min_stake, "stake below the minimum");
        assert(stake <= game.pot, "stake above the pot");
        assert(prize >= stake, "prize below the stake");
        assert(prize <= game.pot, "prize above the pot");
        assert(now < game.opened_at + POT_TTL, "pot expired");
        self.context.set_expiration_timestamp(game.opened_at + POT_TTL - 1);

        pay_in(self.context, config.token, player, self.address, stake, transfer_nonce);
        let mut next = game;
        next.stake = stake;
        next.prize = prize;
        next.player = player;
        self.internal.write_game(game, next);
        self.context.push_nullifier_unsafe(bet_nullifier(game.bets));
    }

    /// Settles the pending bet with drand's signature for its target round: the first round at least settle_delay after
    /// the timestamp of `bet_block`, the block holding the bet. (c, c_inv, s_idx) is the pairing residue witness that
    /// the settler computes off-chain.
    #[external("private")]
    fn settle(
        bet_block: u32,
        round: u64,
        sig_x: [u128; 3],
        sig_y: [u128; 3],
        c: Fp12Limbs,
        c_inv: Fp12Limbs,
        s_idx: u8,
        to: AztecAddress,
        payout_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        // The drand check runs as separate private calls so no one circuit holds all of it: a prover's peak memory
        // follows the largest piece, which keeps settle provable on a phone.
        let loop_in = self.call_self._beacon_inputs(round, sig_x, sig_y);
        let mut f = c_inv;
        f = self.call_self._miller_0(f, loop_in, c, c_inv);
        f = self.call_self._miller_1(f, loop_in, c, c_inv);
        f = self.call_self._miller_2(f, loop_in, c, c_inv);
        f = self.call_self._miller_3(f, loop_in, c, c_inv);
        self.call_self._final_check(f, c, c_inv, s_idx);
        let config = self.storage.config.get_note();
        let now = bounded_anchor_timestamp(self.context);
        let game = self.storage.game.get_note().get_new_note().note;
        assert(game.stake > 0, "no bet pending");

        let bet = compute_siloed_nullifier(self.address, bet_nullifier(game.bets));
        let placed_at = self.internal.block_timestamp_of(bet_block, bet);
        assert(round == round_at_or_after(config.drand_genesis, placed_at + config.settle_delay), "wrong drand round");

        let mut next = game;
        next.stake = 0;
        next.prize = 0;
        next.player = AztecAddress::zero();
        next.bets += 1;
        if wins(draw_from_signature(sig_x, sig_y), game.prize, game.stake) {
            let fee = game.prize * config.fee_bps / 10000;
            // A win pays the player, or wherever the player approved: a bet account sends its winnings straight home.
            let recipient = if to.is_zero() {
                game.player
            } else {
                assert_inner_hash_valid_authwit(self.context, game.player, payout_inner_hash(to, payout_nonce));
                to
            };
            pay_out(self.context, config.token, self.address, recipient, game.prize + game.stake - fee);
            next.treasury += fee;
            next.pot = game.pot - game.prize;
            if next.pot < config.min_stake {
                next.treasury += next.pot;
                next.pot = 0;
                next = seed_pot(config, next, now);
            } else {
                next.opened_at = now;
            }
        } else {
            next.pot += game.stake;
            next.opened_at = now;
        }
        self.internal.write_game(game, next);
    }

    /// The drand check's first piece: the signature is canonical and on the curve, and the round hashes to the point
    /// the Miller loop reads. Returns the loop's inputs as limbs.
    #[external("private")]
    #[only_self]
    fn _beacon_inputs(round: u64, sig_x: [u128; 3], sig_y: [u128; 3]) -> [[u128; 3]; 4] {
        beacon_inputs(round, Fq::from_limbs(sig_x), Fq::from_limbs(sig_y)).map(|x: Fq| x.get_limbs())
    }

    #[external("private")]
    #[only_self]
    fn _miller_0(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        miller::<0>(f, loop_in, c, c_inv)
    }

    #[external("private")]
    #[only_self]
    fn _miller_1(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        miller::<MILLER_CHUNK>(f, loop_in, c, c_inv)
    }

    #[external("private")]
    #[only_self]
    fn _miller_2(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        miller::<2 * MILLER_CHUNK>(f, loop_in, c, c_inv)
    }

    #[external("private")]
    #[only_self]
    fn _miller_3(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        miller::<3 * MILLER_CHUNK>(f, loop_in, c, c_inv)
    }

    /// The drand check's last piece: the residue check that closes the Miller loop.
    #[external("private")]
    #[only_self]
    fn _final_check(f: Fp12Limbs, c: Fp12Limbs, c_inv: Fp12Limbs, s_idx: u8) {
        final_check(fp12_from_limbs(f), fp12_from_limbs(c), fp12_from_limbs(c_inv), s_idx);
    }

    /// MILLER_CHUNK steps of the Miller loop from START.
    #[contract_library_method]
    fn miller<let START: u32>(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        fp12_to_limbs(miller_steps::<START, MILLER_CHUNK>(
            fp12_from_limbs(f),
            loop_in.map(|x| Fq::from_limbs(x)),
            fp12_from_limbs(c),
            fp12_from_limbs(c_inv),
        ))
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
    /// membership proof is against this transaction's anchor, and leaf indices never move, so a bet settles the same
    /// way however long after it, and no node has to keep old tree state.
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

    /// The inner hash a player approves to have settle pay its win to `to`.
    #[contract_library_method]
    pub fn payout_inner_hash(to: AztecAddress, nonce: Field) -> Field {
        compute_inner_authwit_hash([PAYOUT_TAG, to.to_field(), nonce])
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

    /// Marks the block holding bet `bets`. Siloed with the game's address, so each game has its own.
    #[contract_library_method]
    fn bet_nullifier(bets: u64) -> Field {
        poseidon2_hash_with_separator([bets as Field], BET_SEPARATOR)
    }

    /// The first drand evmnet round published at or after time t. Round r is published at genesis + (r - 1) period.
    #[contract_library_method]
    fn round_at_or_after(genesis: u64, t: u64) -> u64 {
        let elapsed = t - genesis;
        (elapsed + DRAND_PERIOD - 1) / DRAND_PERIOD + 1
    }

    /// The draw a signature makes: the low 128 bits of a Poseidon2 hash of its limbs. A field element is uniform to
    /// within 2^-126 in those bits, so reducing it modulo a pot plus stake below 2^90 favors no outcome by more than
    /// 2^-38.
    #[contract_library_method]
    pub fn draw_from_signature(sig_x: [u128; 3], sig_y: [u128; 3]) -> u128 {
        let mut inputs = [0; 6];
        for i in 0..3 {
            inputs[i] = sig_x[i] as Field;
            inputs[3 + i] = sig_y[i] as Field;
        }
        poseidon2_hash_with_separator(inputs, DRAW_SEPARATOR) as u128
    }

    /// A stake wins `prize` with probability stake / (prize + stake): when the draw, reduced modulo prize + stake,
    /// lands below it.
    #[contract_library_method]
    pub fn wins(draw: u128, prize: u128, stake: u128) -> bool {
        draw % (prize + stake) < stake
    }
}
