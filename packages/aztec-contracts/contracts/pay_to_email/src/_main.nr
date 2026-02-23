use dep::aztec::macros::aztec;

#[aztec]
contract PayToEmail {
    use dep::aztec::{
        context::note_hash_read::NoteHashRead,
        macros::{
            functions::{external, initializer, internal},
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        note::{
            lifecycle::destroy_note_unsafe,
            note_getter::get_note,
            retrieved_note::RetrievedNote,
        },
        protocol_types::{
            address::AztecAddress,
            hash::poseidon2_hash_with_separator,
            traits::ToField,
        },
        state_vars::{DelayedPublicMutable, Map, SinglePrivateImmutable, state_variable::StateVariable},
        utils::comparison::Comparator,
    };

    use router::utils::privately_check_timestamp;
    use token::Token;

    use crate::notes::PayToEmailEscrowNote::PayToEmailEscrowNote;
    use email_registry::jwt::{
        helpers::{emailHashFromBytes, verify_public_key},
        lib::compute_aud_hash,
        verifyJwt::{JWTInput, verify_jwt},
    };

    global CONFIG_DELAY: u64 = 0;
    global PAY_TO_EMAIL_ID_DOMAIN_SEPARATOR: u32 = 0x54524550; // "PRET" - arbitrary domain separator

    #[derive(Eq, Packable)]
    struct Config {
        admin: AztecAddress,
        email_registry_address: AztecAddress,

        // Depositor-configurable timing bounds (set by admin at deployment).
        min_claim_delay: u64,
        max_claim_delay: u64,
        min_claim_window: u64,
        max_claim_window: u64,
    }

    #[storage]
    struct Storage<Context> {
        /// Public config readable in private with delay protection.
        config: DelayedPublicMutable<Config, CONFIG_DELAY, Context>,
        /// Mapping from escrow id -> escrow note.
        escrows: Map<Field, SinglePrivateImmutable<PayToEmailEscrowNote, Context>, Context>,
    }

    /// Initialize config (admin = msg_sender()).
    #[external("public")]
    #[initializer]
    fn constructor(
        email_registry_address: AztecAddress,
        min_claim_delay: u64,
        max_claim_delay: u64,
        min_claim_window: u64,
        max_claim_window: u64,
    ) {
        let admin = self.msg_sender().unwrap();

        // Basic sanity checks (bounds should be sensible).
        assert(min_claim_delay <= max_claim_delay, "invalid claim_delay bounds");
        assert(min_claim_window <= max_claim_window, "invalid claim_window bounds");

        self.storage.config.schedule_value_change(Config {
            admin,
            email_registry_address,
            min_claim_delay,
            max_claim_delay,
            min_claim_window,
            max_claim_window,
        });
    }

    /// Deposit tokens into escrow for a given email hash.
    ///
    /// Depositor chooses timing parameters, bounded by admin config.
    /// Phases:
    /// - now < from_claimable: cancelable only
    /// - from_claimable <= now <= until_claimable: claimable only
    /// - now > until_claimable: refundable only
    #[external("private")]
    fn deposit(
        token: AztecAddress,
        amount: u128,
        emailhash: Field,
        claim_delay: u64,
        claim_window: u64,
    ) -> Field {
        let sender = self.msg_sender().unwrap();
        let config = self.storage.config.get_current_value();

        // Enforce depositor timing bounds.
        assert(config.min_claim_delay <= claim_delay & claim_delay <= config.max_claim_delay, "invalid claim_delay");
        assert(
            config.min_claim_window <= claim_window & claim_window <= config.max_claim_window,
            "invalid claim_window",
        );

        let deposit_ts = self.context.timestamp();
        let from_claimable = deposit_ts + claim_delay;
        let until_claimable = from_claimable + claim_window;

        // id is hash of metadata
        let id = poseidon2_hash_with_separator(
            [
                emailhash,
                amount.to_field(),
                token.to_field(),
                sender.to_field(),
                from_claimable as Field,
                until_claimable as Field,
            ],
            PAY_TO_EMAIL_ID_DOMAIN_SEPARATOR,
        );

        let note = PayToEmailEscrowNote {
            emailhash,
            amount,
            token,
            sender,
            registry_address: config.email_registry_address,
            owner: self.address,
            from_claimable,
            until_claimable,
        };

        self.storage.escrows.at(id).initialize(note).deliver(MessageDelivery.CONSTRAINED_ONCHAIN);

        // Transfer the tokens to the escrow contract.
        Token::at(token)
            .transfer_private_to_private(sender, self.address, amount, 0)
            .call(self.context);

        id
    }

    /// Cancel a deposit (only before it becomes claimable).
    #[external("private")]
    fn cancel(id: Field) {
        let sender = self.msg_sender().unwrap();
        let note = self.internal._consume_escrow(id);

        assert(sender == note.sender, "not the sender of the note");

        // Cancelable phase: now < from_claimable
        privately_check_timestamp(Comparator.LT, note.from_claimable, self.context);

        Token::at(note.token)
            .transfer_private_to_private(self.address, sender, note.amount, 0)
            .call(self.context);
    }

    /// Claim a deposit by proving email ownership via JWT.
    #[external("private")]
    fn claim(id: Field, jwt: JWTInput) {
        // Verify the public keys
        verify_public_key(
            jwt.jwk_id,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.public_key_e,
        );

        // Extract the aud hash from the jwt
        let aud_hash = compute_aud_hash(jwt.payload_json);

        verify_jwt(jwt);

        let emailhash = emailHashFromBytes(jwt.email_bytes);
        let recipient = self.msg_sender().unwrap();

        let note = self.internal._consume_escrow(id);
        assert(note.emailhash == emailhash, "Incorrect Email to Claim Payment");

        // Claimable phase: from_claimable <= now <= until_claimable
        privately_check_timestamp(Comparator.GTE, note.from_claimable, self.context);
        privately_check_timestamp(Comparator.LTE, note.until_claimable, self.context);

        Token::at(note.token)
            .transfer_private_to_private(self.address, recipient, note.amount, 0)
            .call(self.context);

        // self.enqueue_self._check_aud_jwk_id(jwt.jwk_id, aud_hash, note.registry_address);
        let _unused = aud_hash;
    }

    /// Refund a deposit back to the sender (only after expiry).
    #[external("private")]
    fn refund_deposit(id: Field) {
        let sender = self.msg_sender().unwrap();
        let note = self.internal._consume_escrow(id);

        assert(sender == note.sender, "not the sender of the note");

        // Refundable phase: now > until_claimable
        privately_check_timestamp(Comparator.GT, note.until_claimable, self.context);

        Token::at(note.token)
            .transfer_private_to_private(self.address, sender, note.amount, 0)
            .call(self.context);

        // self.enqueue_self.check_timestamp();
    }

    #[internal("private")]
    fn _consume_escrow(id: Field) -> PayToEmailEscrowNote {
        let storage_slot = self.storage.escrows.at(id).get_storage_slot();

        let (retrieved_note, note_hash_for_read_request): (RetrievedNote<PayToEmailEscrowNote>, NoteHashRead) =
            get_note(self.context, Option::none(), storage_slot);

        let note = retrieved_note.note;
        destroy_note_unsafe(self.context, retrieved_note, note_hash_for_read_request);
        note
    }
}

