mod notes;
pub mod test;

use aztec::macros::aztec;

/// Double or nothing on a payment request. The requester opts a request in by opening this contract, which is never
/// deployed: its address comes from its class, keys derived from the request's id, and the request's terms. A payer
/// can then, instead of paying the amount, escrow twice the amount here. The drand evmnet round published
/// settle_delay after the block that holds the escrow decides it: heads pays the requester the whole escrow, tails
/// refunds the payer. Either way the request is settled, and it flips once.
///
/// Opening needs the requester's authorization, so a request that did not opt in has no flip: a payer cannot invent
/// one. Anyone holding the request can read the flip and settle it once its round is out, by proving the round's BLS
/// signature. There is no other way out of a pending flip, so nobody gets a second draw.
///
/// `play`, and `settle`'s payout approval, keep Doubler's signatures, so a payer escrows from a DoublerBet one-time
/// account and link holders never see their main account.
#[aztec]
pub contract FlipRequest {
    use crate::notes::{Flip, Terms};
    use aztec::{
        authwit::auth::assert_inner_hash_valid_authwit,
        macros::{
            functions::{
                authorize_once, external,
                initialization_utils::{
                    assert_is_initialized_private, assert_is_initialized_utility,
                    mark_as_initialized_from_private_initializer,
                },
                internal, only_self,
            },
            storage::storage,
        },
        messages::delivery::MessageDelivery,
        oracle::get_contract_instance::get_contract_instance,
        protocol::{address::AztecAddress, hash::{compute_siloed_nullifier, poseidon2_hash}, traits::Packable},
        state_vars::{SinglePrivateImmutable, SinglePrivateMutable},
    };
    use doubler_contract::Doubler;
    use drand_settle::{
        beacon_input_limbs, bet_nullifier, block_timestamp_of, final_check_limbs, Fp12Limbs, heads_from_signature,
        MILLER_CHUNK, miller_chunk, round_at_or_after,
    };
    use oxide_token_contract::OxideToken;

    pub global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;
    /// No payer yet.
    pub global OPEN: u8 = 0;
    /// The payer escrowed; the round has not been settled.
    pub global PENDING: u8 = 1;
    /// Heads: the requester got the escrow.
    pub global HEADS: u8 = 2;
    /// Tails: the payer got the escrow back.
    pub global TAILS: u8 = 3;

    #[storage]
    struct Storage<Context> {
        terms: SinglePrivateImmutable<Terms, Context>,
        flip: SinglePrivateMutable<Flip, Context>,
    }

    /// The requester opts its request in. Only terms the address commits to open it, and only once.
    #[authorize_once("requester", "authwit_nonce")]
    #[external("private")]
    fn open(
        requester: AztecAddress,
        token: AztecAddress,
        amount: u128,
        drand_genesis: u64,
        settle_delay: u64,
        authwit_nonce: Field,
    ) {
        assert(!requester.is_zero(), "requester required");
        assert(amount > 0, "amount must be positive");
        let terms = Terms { requester, token, amount, drand_genesis, settle_delay };
        assert_eq(terms_hash(terms), get_contract_instance(self.address).immutables_hash, "terms do not match");
        self.storage.terms.initialize(terms).deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        let flip = Flip { stake: 0, payer: AztecAddress::zero(), outcome: OPEN };
        self.storage.flip.initialize(flip, self.address).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );
        mark_as_initialized_from_private_initializer(self.context, false);
    }

    /// `player` escrows twice the request from its own balance and takes tails. Doubler's `play` signature, so a
    /// DoublerBet account approves it as it approves a Doubler bet: `expected_pot` is the escrow and `heads` must be
    /// false. The player authorizes the whole call, so a sponsor such as ClaimFPC can submit it, and separately lets
    /// this contract pull the escrow with `transfer_nonce`.
    #[authorize_once("player", "authwit_nonce")]
    #[external("private")]
    fn play(player: AztecAddress, expected_pot: u128, heads: bool, transfer_nonce: Field, authwit_nonce: Field) {
        assert_is_initialized_private(self.context);
        assert(!player.is_zero(), "player required");
        assert(!heads, "the payer takes tails");
        let terms = self.storage.terms.get_note();
        let flip = self.storage.flip.get_note().get_new_note().note;
        assert(flip.outcome == OPEN, "already flipped");
        assert(expected_pot == 2 * terms.amount, "stake must be twice the request");
        OxideToken::at(terms.token).transfer(player, self.address, expected_pot, [0; TRANSFER_META_LEN], transfer_nonce).call(
            self.context,
        );
        self.internal.write_flip(flip, Flip { stake: expected_pot, payer: player, outcome: PENDING });
        self.context.push_nullifier_unsafe(bet_nullifier(0));
    }

    /// Settles the flip with drand's signature for its target round: the first round at least settle_delay after the
    /// timestamp of `bet_block`, the block holding the escrow. Heads pays the requester, tails refunds the payer, or
    /// wherever the payer approved with Doubler's payout approval: a bet account sends its refund straight home.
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
        // The BLS check runs as separate private calls so no one circuit holds all of it, which keeps settle
        // provable on a phone.
        let loop_in = self.call_self._beacon_inputs(round, sig_x, sig_y);
        let mut f = c_inv;
        f = self.call_self._miller_0(f, loop_in, c, c_inv);
        f = self.call_self._miller_1(f, loop_in, c, c_inv);
        f = self.call_self._miller_2(f, loop_in, c, c_inv);
        f = self.call_self._miller_3(f, loop_in, c, c_inv);
        self.call_self._final_check(f, c, c_inv, s_idx);
        let terms = self.storage.terms.get_note();
        let flip = self.storage.flip.get_note().get_new_note().note;
        assert(flip.outcome == PENDING, "no flip pending");

        let bet = compute_siloed_nullifier(self.address, bet_nullifier(0));
        let placed_at = block_timestamp_of(self.context, bet_block, bet);
        assert(round == round_at_or_after(terms.drand_genesis, placed_at + terms.settle_delay), "wrong drand round");

        let heads = heads_from_signature(sig_x, sig_y);
        let recipient = if heads {
            terms.requester
        } else if to.is_zero() {
            flip.payer
        } else {
            assert_inner_hash_valid_authwit(self.context, flip.payer, Doubler::payout_inner_hash(to, payout_nonce));
            to
        };
        OxideToken::at(terms.token).transfer(self.address, recipient, flip.stake, [0; TRANSFER_META_LEN], 0).call(
            self.context,
        );
        let outcome = if heads { HEADS } else { TAILS };
        self.internal.write_flip(flip, Flip { stake: flip.stake, payer: flip.payer, outcome });
    }

    #[external("private")]
    #[only_self]
    fn _beacon_inputs(round: u64, sig_x: [u128; 3], sig_y: [u128; 3]) -> [[u128; 3]; 4] {
        beacon_input_limbs(round, sig_x, sig_y)
    }

    #[external("private")]
    #[only_self]
    fn _miller_0(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        miller_chunk::<0>(f, loop_in, c, c_inv)
    }

    #[external("private")]
    #[only_self]
    fn _miller_1(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        miller_chunk::<MILLER_CHUNK>(f, loop_in, c, c_inv)
    }

    #[external("private")]
    #[only_self]
    fn _miller_2(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        miller_chunk::<2 * MILLER_CHUNK>(f, loop_in, c, c_inv)
    }

    #[external("private")]
    #[only_self]
    fn _miller_3(f: Fp12Limbs, loop_in: [[u128; 3]; 4], c: Fp12Limbs, c_inv: Fp12Limbs) -> Fp12Limbs {
        miller_chunk::<3 * MILLER_CHUNK>(f, loop_in, c, c_inv)
    }

    #[external("private")]
    #[only_self]
    fn _final_check(f: Fp12Limbs, c: Fp12Limbs, c_inv: Fp12Limbs, s_idx: u8) {
        final_check_limbs(f, c, c_inv, s_idx);
    }

    #[external("utility")]
    unconstrained fn get_terms() -> Terms {
        assert_is_initialized_utility(self.context);
        self.storage.terms.view_note()
    }

    #[external("utility")]
    unconstrained fn get_flip() -> Flip {
        assert_is_initialized_utility(self.context);
        self.storage.flip.view_note()
    }

    /// Replaces the flip note `flip`, which this transaction read, with `next`. Flip notes are owned by the flip and
    /// tagged by it, so anyone holding the request finds them.
    #[internal("private")]
    fn write_flip(flip: Flip, next: Flip) {
        self
            .storage
            .flip
            .replace(
                |current| {
                    assert(current == flip, "flip moved");
                    next
                },
                self.address,
            )
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
    }

    /// What the flip's address commits to: a Poseidon2 hash of `Terms.pack()`, its instance's immutables hash.
    #[contract_library_method]
    pub fn terms_hash(terms: Terms) -> Field {
        poseidon2_hash(terms.pack())
    }
}
