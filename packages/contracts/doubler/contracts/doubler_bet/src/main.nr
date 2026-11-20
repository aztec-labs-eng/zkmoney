use aztec::{macros::{aztec, AztecConfig}, messages::discovery::do_sync_state_no_op};

mod test;

/// A one-time account that places one doubler bet for a main account. It is never deployed and holds no signing key.
/// Its address commits to the bet's terms through the instance's immutables hash, and it approves only:
/// - the game's `play` for its own pot and call,
/// - a transfer of exactly the pot to the game, made by the game,
/// - a transfer of any amount to the main account, by anyone,
/// - the game paying a win straight to the main account,
/// - a pot game's withdrawal of a pot it won, to the main account.
///
/// Spending its notes still needs its keys, which only the main account's wallet derives. Link holders see this
/// address and never the main account, which only appears inside the immutables hash and as a private input.
#[aztec(AztecConfig::new().custom_sync_state(do_sync_state_no_op))]
pub contract DoublerBet {
    use aztec::{
        authwit::auth::{compute_inner_authwit_hash, IS_VALID_SELECTOR},
        hash::hash_args,
        macros::functions::{external, view},
        oracle::{capsules::{load, store}, get_contract_instance::get_contract_instance},
        protocol::{
            address::AztecAddress,
            hash::{poseidon2_hash, poseidon2_hash_bytes},
            traits::{Deserialize, Packable, Serialize, ToField},
        },
    };
    use doubler_contract::Doubler;
    use pot_doubler::PotDoubler;
    use oxide_token_contract::OxideToken;
    use std::meta::derive;

    pub global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;
    global TERMS_SLOT: Field = comptime { poseidon2_hash_bytes("DOUBLER_BET_TERMS".as_bytes()) };
    global HINT_SLOT: Field = comptime { poseidon2_hash_bytes("DOUBLER_BET_HINT".as_bytes()) };

    pub global PLAY: u8 = 1;
    pub global STAKE: u8 = 2;
    pub global SWEEP: u8 = 3;
    pub global PAYOUT: u8 = 4;
    pub global WITHDRAW: u8 = 5;

    /// What the address commits to. `blinding` keeps a link holder from finding `owner` by hashing candidates.
    #[derive(Deserialize, Eq, Packable, Serialize)]
    pub struct Terms {
        pub owner: AztecAddress,
        pub game: AztecAddress,
        pub token: AztecAddress,
        pub pot: u128,
        pub heads: bool,
        pub blinding: Field,
    }

    /// The parts of an authorized call that the terms leave free, keyed by the call's inner hash. Every field is
    /// checked by recomputing that hash.
    #[derive(Deserialize, Eq, Packable, Serialize)]
    pub struct Hint {
        pub kind: u8,
        pub caller: AztecAddress,
        pub amount: u128,
        pub meta: [Field; TRANSFER_META_LEN],
        pub nonce: Field,
        pub transfer_nonce: Field,
    }

    #[contract_library_method]
    pub fn terms_hash(terms: Terms) -> Field {
        poseidon2_hash(terms.pack())
    }

    /// Stores the terms in this PXE, refusing terms the address does not commit to.
    #[external("utility")]
    unconstrained fn store_terms(terms: Terms) {
        assert_eq(terms_hash(terms), get_contract_instance(self.address).immutables_hash, "terms do not match");
        store(self.address, TERMS_SLOT, terms, self.address);
    }

    /// Stores what a call this account is about to authorize leaves free.
    #[external("utility")]
    unconstrained fn store_hint(inner_hash: Field, hint: Hint) {
        store(self.address, poseidon2_hash([HINT_SLOT, inner_hash]), hint, self.address);
    }

    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        let me = self.address;
        // Safety: the terms are checked against the instance's immutables hash, which the address commits to.
        let terms: Terms = unsafe { load(me, TERMS_SLOT, me) }.expect(f"terms not stored");
        assert_eq(terms_hash(terms), get_contract_instance(me).immutables_hash, "terms do not match");
        // Safety: every field of the hint is bound by recomputing inner_hash below.
        let hint: Hint = unsafe { load(me, poseidon2_hash([HINT_SLOT, inner_hash]), me) }.expect(f"no hint");
        let consumer = self.msg_sender();

        let expected = if hint.kind == PAYOUT {
            assert(consumer == terms.game, "only the game pays out");
            Doubler::payout_inner_hash(terms.owner, hint.nonce)
        } else {
            let (target, selector, args_hash) = if hint.kind == PLAY {
                let call = Doubler::at(terms.game).play(me, terms.pot, terms.heads, hint.transfer_nonce, hint.nonce);
                (call.target_contract, call.selector, hash_args(call.args))
            } else if hint.kind == WITHDRAW {
                let call = PotDoubler::at(terms.game).withdraw_pot(me, terms.owner, hint.nonce);
                (call.target_contract, call.selector, hash_args(call.args))
            } else {
                let to = if hint.kind == STAKE {
                    assert(hint.caller == terms.game, "only the game takes the stake");
                    assert(hint.amount == terms.pot, "the stake is the pot");
                    terms.game
                } else {
                    assert(hint.kind == SWEEP, "unknown action");
                    terms.owner
                };
                let call = OxideToken::at(terms.token).transfer(me, to, hint.amount, hint.meta, hint.nonce);
                (call.target_contract, call.selector, hash_args(call.args))
            };
            assert(consumer == target, "not this bet's call");
            compute_inner_authwit_hash([hint.caller.to_field(), selector.to_field(), args_hash])
        };
        assert_eq(expected, inner_hash, "not this bet's call");
        IS_VALID_SELECTOR
    }
}
