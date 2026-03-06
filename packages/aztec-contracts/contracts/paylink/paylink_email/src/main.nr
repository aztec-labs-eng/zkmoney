use aztec::macros::aztec;

#[aztec]
pub contract PaylinkEmail {
    use aztec::{
        macros::{
            functions::{external, initializer, view},
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        oracle::capsules,
        protocol::{
            address::{AztecAddress, EthAddress},
            traits::{ToField, FromField},
        },
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
        oracle::logging::{debug_log, debug_log_format},
    };

    // Only EMAIL_REGISTRY_ADDRESS is flavor-specific.
    // All other constants live in paylink_note lib.
    global EMAIL_REGISTRY_ADDRESS: AztecAddress = AztecAddress::from_field(0x28e80d74ae52f19dbdd65faad09c605d0e2be029bca50e57e637e6bedff6d9a0);

    // Capsule slot for L1 deposit params (derivation_index, message_leaf_index)
    global L1_DEPOSIT_CAPSULE_SLOT: Field = 0xd3b051a1;

    use token::Token;
    use paylink_note::{
        PaylinkNote, pack_data, unpack_data, _get_note,
        execute_claim_l2, execute_claim_l1,
        execute_refund_l2, execute_refund_l1,
        verify_burn_authwit,
        TOKEN_ADDRESS, TOKEN_BRIDGE_ADDRESS,
    };
    use token_bridge_interface::TokenBridge;
    use email_registry::EmailRegistry;
    use jwt::{
        verifyJwt::{JWTInput, verify_jwt},
    };

    use public_checks::utils::privately_check_timestamp;
    use poseidon::poseidon2::Poseidon2;

    #[storage]
    struct Storage<Context> {
        paylink_email_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    // =============================================
    // DEPOSIT (initializers)
    // =============================================

    #[external("private")]
    #[initializer]
    fn deposit_l2(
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

        Token::at(TOKEN_ADDRESS).transfer_private_to_private(sender, self.address, amount, 0).call(self.context);
    }

    /// L1 deposit: initializes note and claims tokens from bridge.
    /// derivation_index and message_leaf_index are passed via capsule
    /// (not constructor args) to avoid circular dependency with L1 message addressing.
    #[external("private")]
    #[initializer]
    fn deposit_l1(
        amount: u128,
        emailhash: Field,
        from_claimable: u64,
        until_claimable: u64,
        sender_hash: Field,
    ) {
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
        };

        self.storage.paylink_email_note.initialize(paylink_email_note).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );

        // Read L1 claim params from capsule (unconstrained but validated by bridge's L1 message consumption)
        let claim_params: [Field; 2] = unsafe {
            let opt: Option<[Field; 2]> = capsules::load(self.address, L1_DEPOSIT_CAPSULE_SLOT);
            assert(opt.is_some(), "missing L1 deposit capsule");
            opt.unwrap()
        };
        let derivation_index = claim_params[0] as u64;
        let message_leaf_index = claim_params[1];

        debug_log("[PAYLINK_EMAIL] deposit_l1 capsule loaded");
        debug_log_format("[PAYLINK_EMAIL] capsule[0] (derivation_index raw): {}", [claim_params[0]]);
        debug_log_format("[PAYLINK_EMAIL] capsule[1] (message_leaf_index): {}", [claim_params[1]]);
        debug_log_format("[PAYLINK_EMAIL] derivation_index as u64: {}", [derivation_index as Field]);
        debug_log_format("[PAYLINK_EMAIL] self.address: {}", [self.address.to_field()]);
        debug_log_format("[PAYLINK_EMAIL] amount: {}", [amount as Field]);
        debug_log_format("[PAYLINK_EMAIL] TOKEN_BRIDGE_ADDRESS: {}", [TOKEN_BRIDGE_ADDRESS.to_field()]);

        TokenBridge::at(TOKEN_BRIDGE_ADDRESS).claim_private(
            self.address,
            amount,
            derivation_index,
            message_leaf_index,
        ).call(self.context);
    }

    // =============================================
    // CLAIM
    // =============================================

    #[external("private")]
    fn claim_l2(jwt: JWTInput) {
        let sender = self.msg_sender();
        let claims = verify_jwt(jwt, sender);

        execute_claim_l2(
            sender,
            self.address,
            self.storage.paylink_email_note.get_storage_slot(),
            claims.pre_email_hash,
            self.context,
        );

        EmailRegistry::at(EMAIL_REGISTRY_ADDRESS)
        .assert_aud_and_jwk_id(claims.aud_hash, claims.jwk_id)
        .enqueue_view_incognito(self.context);
    }

    #[external("private")]
    fn claim_l1(jwt: JWTInput, l1_recipient: EthAddress) {
        let sender = self.msg_sender();
        let claims = verify_jwt(jwt, sender);

        execute_claim_l1(
            self.address,
            self.storage.paylink_email_note.get_storage_slot(),
            claims.pre_email_hash,
            l1_recipient,
            self.context,
        );

        EmailRegistry::at(EMAIL_REGISTRY_ADDRESS)
        .assert_aud_and_jwk_id(claims.aud_hash, claims.jwk_id)
        .enqueue_view_incognito(self.context);
    }

    // =============================================
    // REFUND
    // =============================================

    #[external("private")]
    fn refund_post_claim_l2() {
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
        let (_, until_claimable_val) = execute_refund_l2(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    #[external("private")]
    fn refund_pre_claim_l2() {
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
        let (from_claimable_val, _) = execute_refund_l2(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }

    #[external("private")]
    fn refund_post_claim_l1(l1_recipient: EthAddress) {
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
        let (_, until_claimable_val) = execute_refund_l1(storage_slot, l1_recipient, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    #[external("private")]
    fn refund_pre_claim_l1(l1_recipient: EthAddress) {
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
        let (from_claimable_val, _) = execute_refund_l1(storage_slot, l1_recipient, self.context);

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }

    // =============================================
    // AUTHWIT ( used for l2 bridge to burn_private from paylink in refund flow)
    // =============================================

    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> pub Field {
        let note = self.storage.paylink_email_note.get_note();
        verify_burn_authwit(inner_hash, self.address, note)
    }
}
