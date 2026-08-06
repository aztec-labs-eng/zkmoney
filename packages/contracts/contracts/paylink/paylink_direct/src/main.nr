use aztec::macros::aztec;

#[aztec]
pub contract PaylinkDirect {
    use aztec::{
        macros::{functions::{authorize_once, external, initializer}, storage::storage},
        messages::delivery::MessageDelivery,
        oracle::capsules,
        protocol::{address::AztecAddress, traits::{FromField, ToField}},
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };

    use paylink_note::{
        execute_claim, execute_refund, get_note_and_unpack_data, pack_data, PaylinkNote, transfer,
    };
    use poseidon::poseidon2::Poseidon2;
    use aztec::public_checks::privately_check_timestamp;

    /// Fixed commitment hash -- anyone who holds the link can claim.
    global DIRECT_HASH: Field = 0;

    /// Wallet-provided deposit params: [amount, from_claimable, until_claimable, token, sender].
    global DEPOSIT_PARAMS_CAPSULE_SLOT: Field = 1;

    #[storage]
    struct Storage<Context> {
        paylink_direct_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    // =============================================
    // DEPOSIT
    // =============================================

    /// `sender` is the funding account; refund rights bind to it. Authorization is the token's
    /// standard gate on the pull below: a self-created link (account entrypoint, msg_sender ==
    /// sender) needs nothing; a sponsored creation (msg_sender is the FPC) consumes the sender's
    /// authwit.
    ///
    /// Deposit params ride in a capsule instead of initializer args, so `initHash` is one constant
    /// for every direct paylink and the escrow address is a pure function of the creator's key
    /// material — that is what lets a wiped wallet re-derive every escrow it created from the master
    /// secret alone. The params are committed by the note (and the funding pull's authwit binds
    /// amount/token/sender), not by the address.
    #[external("private")]
    #[initializer]
    fn deposit() {
        // Safety: wallet-supplied values. amount/token/sender are cross-checked by the funding
        // pull's authwit; the timestamps only shape the creator's own note. Scope ZERO matches the
        // TS `new Capsule(addr, slot, data)` default.
        let params: [Field; 5] = unsafe {
            capsules::load(self.address, DEPOSIT_PARAMS_CAPSULE_SLOT, AztecAddress::zero()).unwrap()
        };
        let amount = params[0] as u128;
        let from_claimable = params[1] as u64;
        let until_claimable = params[2] as u64;
        let token_address = AztecAddress::from_field(params[3]);
        let sender = AztecAddress::from_field(params[4]);

        assert(!sender.is_zero(), "sender required");
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_direct_note = PaylinkNote {
            hash: DIRECT_HASH,
            sender_hash,
            data,
            oidc_key_registry: AztecAddress::zero(),
            vkey_hash: 0,
            token_address,
        };

        // Constrained on-chain delivery tagged by the paylink contract itself, so anyone
        // holding the link can discover the note without registering the depositor as a sender.
        self.storage.paylink_direct_note.initialize(paylink_direct_note).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        transfer(sender, self.address, amount, token_address, self.context);
    }

    // =============================================
    // CLAIM
    // =============================================

    /// `recipient` is the payout target, and the claim is authorized BY the recipient via
    /// `#[authorize_once]`: a self-claim (account entrypoint, msg_sender == recipient) needs
    /// nothing; any other callstack (an FPC sponsoring the claim, a wrapper contract) consumes
    /// the recipient's authwit over this exact call. `authwit_nonce` makes each authorization
    /// single-use, so a claim authwit cannot be replayed for a later call on the same account.
    /// This is what lets a sponsored claim pay the claimant instead of msg_sender (the FPC)
    /// while a foreign callstack still cannot redirect the payout to an unconsenting address.
    #[authorize_once("recipient", "authwit_nonce")]
    #[external("private")]
    fn claim(recipient: AztecAddress, authwit_nonce: Field) {
        assert(!recipient.is_zero(), "recipient required");
        let (note, amount, from_claimable_val, until_claimable_val) = get_note_and_unpack_data(
            self.context,
            DIRECT_HASH,
            self.storage.paylink_direct_note.get_storage_slot(),
        );

        execute_claim(
            recipient,
            self.address,
            from_claimable_val,
            until_claimable_val,
            note.token_address,
            amount,
            self.context,
        );
    }

    // =============================================
    // REFUND
    // =============================================

    #[external("private")]
    fn refund_post_claim() {
        let storage_slot = self.storage.paylink_direct_note.get_storage_slot();
        let (_, until_claimable_val) =
            execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    #[external("private")]
    fn refund_pre_claim() {
        let storage_slot = self.storage.paylink_direct_note.get_storage_slot();
        let (from_claimable_val, _) =
            execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }

    // utility function to get the note
    #[external("utility")]
    unconstrained fn sync_note() -> pub PaylinkNote {
        let note = self.storage.paylink_direct_note.view_note();
        note
    }

}
