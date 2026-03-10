use aztec::macros::aztec;

#[aztec]
pub contract PaylinkEmail {
    use aztec::{
        macros::{
            functions::{external, initializer, view},
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        protocol::{
            address::AztecAddress,
            traits::{FromField, ToField},
        },
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };

    // Only EMAIL_REGISTRY_ADDRESS is flavor-specific.
    // All other constants live in paylink_note lib.
    global EMAIL_REGISTRY_ADDRESS: AztecAddress = AztecAddress::from_field(0x241dd20ec6b70126af19179400064373cf835808c175e7f2afd64aa8572a086c);

    use token::Token;
    use paylink_note::{
        PaylinkNote, pack_data, unpack_data, _get_note,
        execute_claim, execute_refund,
        TOKEN_ADDRESS,
    };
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
    // DEPOSIT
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

        Token::at(TOKEN_ADDRESS).transfer_private_to_private(sender, self.address, amount, 0).call(self.context);
    }

    // =============================================
    // CLAIM
    // =============================================

    #[external("private")]
    fn claim(jwt: JWTInput) {
        let sender = self.msg_sender();
        let claims = verify_jwt(jwt, sender);

        execute_claim(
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

    // =============================================
    // REFUND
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
}
