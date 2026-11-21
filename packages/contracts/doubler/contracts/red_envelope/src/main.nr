mod config;
pub mod test;

use aztec::macros::aztec;

/// A red envelope that is never deployed, shared as a link. Its address comes from its class and keys derived from the
/// link's secret, and its notes are readable by anyone holding the link. Funds are OxideToken notes owned by the
/// envelope, and only this contract's code at that address can move them.
///
/// The sender funds it once with a total split into a number of shares. Each account holding the link claims once: the
/// claim records a one-time claim address, never the account, and a nullifier only that account can make, so a second
/// claim fails and link holders cannot tell who claimed. Claims are separate notes, so a group can claim at the same
/// moment without racing each other.
///
/// A settle takes up to BATCH waiting claims in a fixed order and splits them with one drand evmnet round: the first
/// round at least settle_delay after the latest of their blocks, so nobody could know the round when they claimed. Each
/// share is random between one unit and twice the average left, WeChat style, and the last share takes the rest. A
/// claim after the last share settles to nothing. Anyone holding the link can settle; the settler's own share can go
/// straight to its account.
///
/// After the deadline and REFUND_GRACE, anyone can send what is left back to the sender.
#[aztec]
pub contract RedEnvelope {
    use crate::config::{Claim, Config, Greeting, Opened, State};
    use aztec::{
        authwit::auth::assert_inner_hash_valid_authwit,
        macros::{
            functions::{
                external, internal, only_self,
                initialization_utils::{
                    assert_is_initialized_private, assert_is_initialized_utility,
                    mark_as_initialized_from_private_initializer,
                },
            },
            storage::storage,
        },
        messages::delivery::MessageDelivery,
        note::{note_getter_options::NoteGetterOptions, note_interface::NoteProperties},
        oracle::get_nullifier_membership_witness::get_nullifier_membership_witness,
        protocol::{
            address::AztecAddress,
            hash::{compute_siloed_nullifier, poseidon2_hash, poseidon2_hash_with_separator},
            merkle_tree::{membership::check_membership_with_hasher, nullifier_merkle_hash},
            traits::{Hash, ToField},
        },
        state_vars::{Owned, PrivateSet, SinglePrivateImmutable, SinglePrivateMutable, SingleUseClaim},
        utils::comparison::Comparator,
    };
    use bignum::BigNum;
    use doubler_contract::Doubler;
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
    /// The most claims one settle takes.
    pub global BATCH: u32 = 4;
    /// After the deadline, claims that landed in time get this long to settle before the rest can go back.
    pub global REFUND_GRACE: u64 = 600;
    /// Every timestamp this contract compares against comes from an anchor at most this old.
    pub global MAX_ANCHOR_AGE: u64 = 3600;
    /// A claim built on an older block cannot land: its block decides its place in the settle order.
    pub global MAX_CLAIM_AGE: u64 = 600;
    pub global MESSAGE_FIELDS: u32 = 3;
    /// Separator of the nullifier that marks the block holding a claim.
    global CLAIM_SEPARATOR: u32 = 0x5245434c;

    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<Config, Context>,
        greeting: SinglePrivateImmutable<Greeting, Context>,
        state: SinglePrivateMutable<State, Context>,
        claims: Owned<PrivateSet<Claim, Context>, Context>,
        opened: Owned<PrivateSet<Opened, Context>, Context>,
        /// One claim per account, behind the account's app-siloed nullifier hiding key.
        claimed: Owned<SingleUseClaim<Context>, Context>,
    }

    /// Opens the envelope with `total` from `sender`, split into `shares`. Runs once: the config's initialization
    /// nullifier refuses a second call.
    #[external("private")]
    fn open(
        token: AztecAddress,
        sender: AztecAddress,
        total: u128,
        shares: u32,
        unit: u128,
        expires_at: u64,
        drand_genesis: u64,
        settle_delay: u64,
        message: [Field; MESSAGE_FIELDS],
        authwit_nonce: Field,
    ) {
        assert(shares > 0, "at least one share");
        assert(unit > 0, "unit must be positive");
        assert(total % unit == 0, "total must be whole units");
        assert(total >= unit * (shares as u128), "less than a unit a share");
        let now = bounded_anchor_timestamp(self.context);
        assert(expires_at > now, "deadline already passed");
        let config = Config { token, sender, total, shares, unit, expires_at, drand_genesis, settle_delay };
        self.storage.config.initialize(config).deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        self.storage.greeting.initialize(Greeting { text: message }).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );
        pay_in(self.context, token, sender, self.address, total, authwit_nonce);
        let state = State { remaining: total, shares_left: shares, settled: 0, best: 0, refunded: 0 };
        self.storage.state.initialize(state, self.address).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );
        mark_as_initialized_from_private_initializer(self.context, false);
    }

    /// `claimer` claims a share, to be paid to `recipient`, its one-time claim address. Only the PXE holding
    /// `claimer`'s keys can make the claim's nullifier, so nobody claims for another account, and nobody claims twice.
    /// The claim reads only the config, so claims never conflict with each other or with a settle.
    #[external("private")]
    fn claim(claimer: AztecAddress, recipient: AztecAddress) {
        assert_is_initialized_private(self.context);
        assert(!recipient.is_zero(), "recipient required");
        let config = self.storage.config.get_note();
        let anchor = self.context.get_anchor_block_header();
        assert(anchor.timestamp() < config.expires_at, "envelope expired");
        self.context.set_expiration_timestamp(config.expires_at - 1);
        self.context.set_expiration_timestamp(anchor.timestamp() + MAX_CLAIM_AGE);
        self.storage.claimed.at(claimer).claim();
        self.context.push_nullifier_unsafe(claim_marker(recipient));
        self.storage.claims.at(self.address).insert(Claim { recipient, anchor: anchor.block_number() }).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );
    }

    /// Settles the waiting claims of `recipients`, in order: by the block each was built on, then by claim address,
    /// zeros last. `blocks[i]` is the block holding claim i. `round` must be the first drand round at least settle_delay
    /// after the latest of those blocks, so every claim landed before its round was published. A claim whose share is
    /// not 0 is paid to its claim address, except `recipients[mine]`, which approved paying `to` instead.
    #[external("private")]
    fn settle(
        recipients: [AztecAddress; BATCH],
        blocks: [u32; BATCH],
        round: u64,
        sig_x: [u128; 3],
        sig_y: [u128; 3],
        c: Fp12Limbs,
        c_inv: Fp12Limbs,
        s_idx: u8,
        mine: u32,
        to: AztecAddress,
        payout_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        // The drand check runs in its own call, which splits it further, so this call keeps room for the payouts.
        self.call_self._check_round(round, sig_x, sig_y, c, c_inv, s_idx);
        let config = self.storage.config.get_note();
        let state = self.storage.state.get_note().get_new_note().note;
        assert(!recipients[0].is_zero(), "no claim to settle");

        let mut claims: [Claim; BATCH] = [Claim { recipient: AztecAddress::zero(), anchor: 0 }; BATCH];
        let mut latest: u64 = 0;
        for i in 0..BATCH {
            if recipients[i].is_zero() {
                if i + 1 < BATCH {
                    assert(recipients[i + 1].is_zero(), "claims out of order");
                }
            } else {
                let claim = self.internal.take_claim(recipients[i]);
                if i > 0 {
                    assert(comes_before(claims[i - 1], claim), "claims out of order");
                }
                claims[i] = claim;
                let marker = compute_siloed_nullifier(self.address, claim_marker(claim.recipient));
                let placed_at = self.internal.block_timestamp_of(blocks[i], marker);
                if placed_at > latest {
                    latest = placed_at;
                }
            }
        }
        assert(round == round_at_or_after(config.drand_genesis, latest + config.settle_delay), "wrong drand round");

        let mut next = state;
        for i in 0..BATCH {
            let recipient = recipients[i];
            if !recipient.is_zero() {
                let share = if next.shares_left == 0 {
                    0
                } else {
                    split(next.remaining, next.shares_left, config.unit, claim_random(sig_x, sig_y, recipient))
                };
                if share > 0 {
                    next.remaining -= share;
                    next.shares_left -= 1;
                    if share > next.best {
                        next.best = share;
                    }
                    // The settler's own share goes wherever its claim address approved: its account.
                    let payee = if i == mine {
                        assert_inner_hash_valid_authwit(
                            self.context,
                            recipient,
                            Doubler::payout_inner_hash(to, payout_nonce),
                        );
                        to
                    } else {
                        recipient
                    };
                    pay_out(self.context, config.token, self.address, payee, share);
                }
                self.storage.opened.at(self.address).insert(Opened { recipient, amount: share, seq: next.settled }).deliver(
                    MessageDelivery::onchain_constrained().with_sender(self.address),
                );
                next.settled += 1;
            }
        }
        self.internal.write_state(state, next);
    }

    /// Sends what is left back to the sender, once the deadline and REFUND_GRACE have passed. Anyone can.
    #[external("private")]
    fn refund() {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let now = bounded_anchor_timestamp(self.context);
        assert(now >= config.expires_at + REFUND_GRACE, "envelope still open");
        let state = self.storage.state.get_note().get_new_note().note;
        assert(state.remaining > 0, "nothing left");
        pay_out(self.context, config.token, self.address, config.sender, state.remaining);
        let mut next = state;
        next.refunded += state.remaining;
        next.remaining = 0;
        next.shares_left = 0;
        self.internal.write_state(state, next);
    }

    /// The drand check: the signature is canonical, on the curve and drand's for `round`. It runs as separate private
    /// calls so no one circuit holds all of it: a prover's peak memory follows the largest piece.
    #[external("private")]
    #[only_self]
    fn _check_round(round: u64, sig_x: [u128; 3], sig_y: [u128; 3], c: Fp12Limbs, c_inv: Fp12Limbs, s_idx: u8) {
        let loop_in = self.call_self._beacon_inputs(round, sig_x, sig_y);
        let mut f = c_inv;
        f = self.call_self._miller_0(f, loop_in, c, c_inv);
        f = self.call_self._miller_1(f, loop_in, c, c_inv);
        f = self.call_self._miller_2(f, loop_in, c, c_inv);
        f = self.call_self._miller_3(f, loop_in, c, c_inv);
        self.call_self._final_check(f, c, c_inv, s_idx);
    }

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

    #[external("private")]
    #[only_self]
    fn _final_check(f: Fp12Limbs, c: Fp12Limbs, c_inv: Fp12Limbs, s_idx: u8) {
        final_check(fp12_from_limbs(f), fp12_from_limbs(c), fp12_from_limbs(c_inv), s_idx);
    }

    #[contract_library_method]
    fn miller<let START: u32>(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        fp12_to_limbs(miller_steps::<START, MILLER_CHUNK>(
            fp12_from_limbs(f),
            loop_in.map(|x| Fq::from_limbs(x)),
            fp12_from_limbs(c),
            fp12_from_limbs(c_inv),
        ))
    }

    #[external("utility")]
    unconstrained fn get_config() -> Config {
        assert_is_initialized_utility(self.context);
        self.storage.config.view_note()
    }

    #[external("utility")]
    unconstrained fn get_greeting() -> Greeting {
        assert_is_initialized_utility(self.context);
        self.storage.greeting.view_note()
    }

    #[external("utility")]
    unconstrained fn get_state() -> State {
        assert_is_initialized_utility(self.context);
        self.storage.state.view_note()
    }

    /// Whether `claimer` claimed already. Only a PXE holding `claimer`'s keys can tell.
    #[external("utility")]
    unconstrained fn has_claimed(claimer: AztecAddress) -> bool {
        self.storage.claimed.at(claimer).has_claimed()
    }

    /// Takes the waiting claim of `recipient` out of the set.
    #[internal("private")]
    fn take_claim(recipient: AztecAddress) -> Claim {
        let options = NoteGetterOptions::new().select(Claim::properties().recipient, Comparator.EQ, recipient).set_limit(
            1,
        );
        let claims = self.storage.claims.at(self.address).pop_notes(options);
        assert(claims.len() == 1, "claim not found");
        claims.get(0)
    }

    /// Replaces the state note `state`, which this transaction read, with `next`. State notes are owned by the
    /// envelope and tagged by it, so anyone holding the link finds them.
    #[internal("private")]
    fn write_state(state: State, next: State) {
        self
            .storage
            .state
            .replace(
                |current| {
                    assert(current == state, "envelope moved");
                    next
                },
                self.address,
            )
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
    }

    /// The timestamp of block `number`, after proving that `siloed_nullifier` was inserted in that block: its index in
    /// the nullifier tree lies between where the previous block's tree ended and where this block's tree ended. The same
    /// proof as the doubler's settle makes for a bet.
    #[internal("private")]
    fn block_timestamp_of(number: u32, siloed_nullifier: Field) -> u64 {
        assert(number > 0, "claim block required");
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
            "claim not on chain",
        );
        assert_eq(leaf.nullifier, siloed_nullifier, "claim not on chain");
        let index = witness.leaf_index as u64;
        assert(
            index >= before.state.partial.nullifier_tree.next_available_leaf_index as u64,
            "claim landed before that block",
        );
        assert(
            index < block.state.partial.nullifier_tree.next_available_leaf_index as u64,
            "claim landed after that block",
        );
        block.timestamp()
    }

    #[contract_library_method]
    fn pay_in(
        context: &mut aztec::context::PrivateContext,
        token: AztecAddress,
        from: AztecAddress,
        envelope: AztecAddress,
        amount: u128,
        authwit_nonce: Field,
    ) {
        OxideToken::at(token).transfer(from, envelope, amount, [0; TRANSFER_META_LEN], authwit_nonce).call(context);
    }

    #[contract_library_method]
    fn pay_out(
        context: &mut aztec::context::PrivateContext,
        token: AztecAddress,
        envelope: AztecAddress,
        to: AztecAddress,
        amount: u128,
    ) {
        OxideToken::at(token).transfer(envelope, to, amount, [0; TRANSFER_META_LEN], 0).call(context);
    }

    /// The anchor's timestamp, with the transaction's deadline pulled in to MAX_ANCHOR_AGE past it.
    #[contract_library_method]
    fn bounded_anchor_timestamp(context: &mut aztec::context::PrivateContext) -> u64 {
        let now = context.get_anchor_block_header().timestamp();
        context.set_expiration_timestamp(now + MAX_ANCHOR_AGE);
        now
    }

    /// Marks the block holding the claim of `recipient`. Siloed with the envelope's address, so each envelope has its own.
    #[contract_library_method]
    pub fn claim_marker(recipient: AztecAddress) -> Field {
        poseidon2_hash_with_separator([recipient.to_field()], CLAIM_SEPARATOR)
    }

    /// Whether claim `a` settles before claim `b`: by the block each was built on, then by claim address.
    #[contract_library_method]
    fn comes_before(a: Claim, b: Claim) -> bool {
        (a.anchor < b.anchor) | ((a.anchor == b.anchor) & a.recipient.to_field().lt(b.recipient.to_field()))
    }

    /// The first drand evmnet round published at or after time t. Round r is published at genesis + (r - 1) period.
    #[contract_library_method]
    fn round_at_or_after(genesis: u64, t: u64) -> u64 {
        let elapsed = t - genesis;
        (elapsed + DRAND_PERIOD - 1) / DRAND_PERIOD + 1
    }

    /// A claim's draw: the low 128 bits of a Poseidon2 hash of the signature's limbs and its claim address.
    #[contract_library_method]
    pub fn claim_random(sig_x: [u128; 3], sig_y: [u128; 3], recipient: AztecAddress) -> u128 {
        let mut inputs = [0; 7];
        for i in 0..3 {
            inputs[i] = sig_x[i] as Field;
            inputs[3 + i] = sig_y[i] as Field;
        }
        inputs[6] = recipient.to_field();
        poseidon2_hash(inputs) as u128
    }

    /// One share, in multiples of `unit`. The last share takes what is left. Any other is random between one unit and
    /// twice the average left, and leaves a unit for each share after it. `remaining` holds at least a unit a share.
    #[contract_library_method]
    pub fn split(remaining: u128, shares_left: u32, unit: u128, random: u128) -> u128 {
        if shares_left == 1 {
            remaining
        } else {
            let units = remaining / unit;
            let left = shares_left as u128;
            let double_average = 2 * units / left;
            let room_after = units - (left - 1);
            let max = if double_average < room_after {
                double_average
            } else {
                room_after
            };
            (1 + random % max) * unit
        }
    }
}
