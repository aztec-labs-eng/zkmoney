use aztec::macros::aztec;

#[aztec]
pub contract PaylinkDirect {
    use aztec::{
        macros::{
            functions::{external, initializer},
            storage::storage,
        },
        messages::{
            message_delivery::MessageDelivery,
            discovery::{CustomMessageHandler, process_message::process_message_ciphertext},
            encoding::MESSAGE_CIPHERTEXT_LEN,
            processing::{MessageContext, validate_and_store_enqueued_notes_and_events},
        },
        protocol::{
            address::AztecAddress,
            traits::ToField,
        },
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };

    use paylink_note::{
        PaylinkNote, pack_data,
        execute_claim, execute_refund, transfer,
    };
    use public_checks::utils::privately_check_timestamp;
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

    #[external("private")]
    #[initializer]
    fn deposit(
        amount: u128,
        from_claimable: u64,
        until_claimable: u64,
    ) {
        let sender = self.msg_sender();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_direct_note = PaylinkNote {
            hash: DIRECT_HASH,
            sender_hash,
            data,
        };

        self.storage.paylink_direct_note.initialize(paylink_direct_note).deliver(
            MessageDelivery.OFFCHAIN,
        );

        transfer(sender, self.address, amount, self.context);
    }

    // =============================================
    // CLAIM
    // =============================================

    #[external("private")]
    fn claim() {
        execute_claim(
            self.msg_sender(),
            self.address,
            self.storage.paylink_direct_note.get_storage_slot(),
            DIRECT_HASH,
            self.context,
        );
    }

    // =============================================
    // REFUND
    // =============================================

    #[external("private")]
    fn refund_post_claim() {
        let storage_slot = self.storage.paylink_direct_note.get_storage_slot();
        let (_, until_claimable_val) = execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    #[external("private")]
    fn refund_pre_claim() {
        let storage_slot = self.storage.paylink_direct_note.get_storage_slot();
        let (from_claimable_val, _) = execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }

    // =============================================
    // OFFCHAIN MESSAGE PROCESSING
    // =============================================

    /// Manual port of the `process_message` utility that the `#[aztec]` macro
    /// auto-generated prior to v4.2.0. Used by PaylinkService.consumeNote to
    /// reconstruct a paylink note from an offchain ciphertext without going
    /// through the full `offchain_receive` + `sync_state` flow.
    ///
    /// The note is always delivered to the contract itself (the escrow), so
    /// `recipient = self.address`.
    #[external("utility")]
    unconstrained fn process_message(
        message_ciphertext: BoundedVec<Field, MESSAGE_CIPHERTEXT_LEN>,
        message_context: MessageContext,
    ) {
        let address = aztec::context::UtilityContext::new().this_address();
        process_message_ciphertext(
            address,
            _compute_note_hash,
            _compute_note_nullifier,
            Option::<CustomMessageHandler<()>>::none(),
            message_ciphertext,
            message_context,
            address,
        );
        validate_and_store_enqueued_notes_and_events(address);
    }
}
