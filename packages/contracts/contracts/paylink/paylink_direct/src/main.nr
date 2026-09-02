use aztec::macros::aztec;

#[aztec]
pub contract PaylinkDirect {
    use aztec::{
        macros::{functions::{authorize_once, external}, storage::storage},
        messages::delivery::MessageDelivery,
        protocol::{address::{AztecAddress, EthAddress}, traits::ToField},
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };

    use aztec::macros::functions::initialization_utils::{
        assert_is_initialized_private, assert_is_initialized_utility,
        mark_as_initialized_from_private_initializer,
    };

    use aztec::public_checks::privately_check_timestamp;
    use paylink_note::{
        execute_claim, execute_claim_to_l1, execute_refund, get_note_and_unpack_data, pack_data,
        PaylinkNote, transfer, TRANSFER_META_LEN,
    };
    use poseidon::poseidon2::Poseidon2;

    /// Fixed commitment hash -- anyone who holds the link can claim.
    global DIRECT_HASH: Field = 0;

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
    #[external("private")]
    fn deposit(
        amount: u128,
        from_claimable: u64,
        until_claimable: u64,
        token_address: AztecAddress,
        sender: AztecAddress,
        meta: [Field; TRANSFER_META_LEN],
    ) {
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

        // The creator's memo and tag ride the escrow's `Transfer` event; a link holder reads them there.
        transfer(
            sender,
            self.address,
            amount,
            token_address,
            meta,
            self.context,
        );

        mark_as_initialized_from_private_initializer(self.context, false);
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
    fn claim(recipient: AztecAddress, authwit_nonce: Field, meta: [Field; TRANSFER_META_LEN]) {
        assert_is_initialized_private(self.context);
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
            meta,
            self.context,
        );
    }

    /// Bearer claim straight to an Ethereum address: the link is the credential and the payout
    /// target is not an L2 identity, so there is nothing to authorize. Consumes the same nullifier
    /// as `claim` and the refunds. Publishes the recipient and amount in the withdrawal log, so an
    /// L1 claim is visible to anyone holding the link.
    #[external("private")]
    fn claim_to_l1(l1_recipient: EthAddress, processor_tip: u128, prover_tip: u128) {
        assert_is_initialized_private(self.context);
        assert(!l1_recipient.is_zero(), "l1 recipient required");
        let (note, amount, from_claimable_val, until_claimable_val) = get_note_and_unpack_data(
            self.context,
            DIRECT_HASH,
            self.storage.paylink_direct_note.get_storage_slot(),
        );

        execute_claim_to_l1(
            l1_recipient,
            processor_tip,
            prover_tip,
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
    fn refund_post_claim(meta: [Field; TRANSFER_META_LEN]) {
        assert_is_initialized_private(self.context);
        let storage_slot = self.storage.paylink_direct_note.get_storage_slot();
        let (_, until_claimable_val) = execute_refund(
            self.msg_sender(),
            self.address,
            storage_slot,
            meta,
            self.context,
        );

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    #[external("private")]
    fn refund_pre_claim(meta: [Field; TRANSFER_META_LEN]) {
        assert_is_initialized_private(self.context);
        let storage_slot = self.storage.paylink_direct_note.get_storage_slot();
        let (from_claimable_val, _) = execute_refund(
            self.msg_sender(),
            self.address,
            storage_slot,
            meta,
            self.context,
        );

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }

    // utility function to get the note
    #[external("utility")]
    unconstrained fn sync_note() -> pub PaylinkNote {
        assert_is_initialized_utility(self.context);
        let note = self.storage.paylink_direct_note.view_note();
        note
    }

}
