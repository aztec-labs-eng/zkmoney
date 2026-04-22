use aztec::macros::aztec;

#[aztec]
pub contract PaylinkEmail {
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
            traits::{ToField, FromField},
        },
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };

    global EMAIL_REGISTRY_ADDRESS: AztecAddress = AztecAddress::from_field(0x2d8acd74e666a8599fdd24d49a642bf03cac140310aeb33b6e264e8d5c8939cf);
    global VKEY_HASH: Field = 0x2812bd735948537ad215f1d3e49d3774064a44441e7773d72f21bb476f09de19;

    // Recursive proof constants (matching obsidion_fpc / paylink_zkp_name)
    global VKEY_SIZE: u32 = 115;
    global PROOF_SIZE: u32 = 500;
    global HONK_IDENTIFIER: u32 = 6;
    global VKEY_HASH_SEP: u32 = 115;

    use std::verify_proof_with_type;

    use paylink_note::{
        PaylinkNote, pack_data,
        execute_claim, execute_refund, transfer,
    };
    use email_registry::EmailRegistry;
    use public_checks::utils::privately_check_timestamp;
    use poseidon::poseidon2::Poseidon2;

    #[storage]
    struct Storage<Context> {
        paylink_email_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    // =============================================
    // DEPOSIT (identical to paylink_email)
    // =============================================

    #[external("private")]
    #[initializer]
    fn deposit(
        amount: u128,
        emailhash: Field,
        from_claimable: u64,
        until_claimable: u64,
    ) {
        let sender = self.msg_sender();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
        };

        self.storage.paylink_email_note.initialize(paylink_email_note).deliver(
            MessageDelivery.OFFCHAIN,
        );

        transfer(sender, self.address, amount, self.context);
    }

    // =============================================
    // CLAIM (zkJWT proof verification)
    // =============================================

    /// Claim using a pre-generated UltraHonk proof of the zkJWT circuit.
    ///
    /// The proof was generated off-device (or on mobile via bb-rn.js) from the
    /// standalone zkJWT bin circuit. Public outputs from the proof:
    ///   [caller, email_hash, pre_email_hash, aud_hash, iat_as_field, jwk_id]
    ///
    /// This avoids running the expensive JWT verification (RSA + SHA256 + JSON
    /// parsing + base64 decode) inside the contract, and allows proof caching.
    #[external("private")]
    fn claim(
        zkjwt_vkey: [Field; VKEY_SIZE],
        zkjwt_proof: [Field; PROOF_SIZE],
        caller: Field,
        email_hash: Field,
        pre_email_hash: Field,
        aud_hash: Field,
        iat: Field,
        jwk_id: Field,
    ) {
        let sender = self.msg_sender();

        // Bind proof to caller - prevent proof transfer between addresses
        assert(caller == sender.to_field(), "caller mismatch: proof bound to different address");

        // Compute vkey hash (Poseidon2 with separator = field count, matching obsidion_fpc)
        // TODO: for production, store expected vkey hash in PublicImmutable and assert match
        let vkey_hash = Poseidon2::hash(zkjwt_vkey, VKEY_HASH_SEP);

        // Recursively verify the zkJWT proof
        verify_proof_with_type(
            zkjwt_vkey,
            zkjwt_proof,
            [caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id],
            VKEY_HASH,
            HONK_IDENTIFIER,
        );
        // TODO: Check the iat is inside the allowed period.
        // We could allow this for paylinks under a certain amount.
        // Decide on what this period should be

        // Reuse paylink claim logic (matches pre_email_hash against note)
        execute_claim(
            sender,
            self.address,
            self.storage.paylink_email_note.get_storage_slot(),
            pre_email_hash,
            self.context,
        );

        // Verify aud + jwk_id against on-chain registry
        EmailRegistry::at(EMAIL_REGISTRY_ADDRESS)
            .assert_aud_and_jwk_id(aud_hash, jwk_id)
            .enqueue_view_incognito(self.context);
    }

    // =============================================
    // REFUND (identical to paylink_email)
    // =============================================

    #[external("private")]
    fn refund_post_claim() {
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
        let (_, until_claimable_val) = execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    #[external("private")]
    fn refund_pre_claim() {
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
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
