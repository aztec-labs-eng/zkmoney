use aztec::macros::aztec;

#[aztec]
pub contract PaylinkEmail {
    use aztec::{
        authwit::{account::AccountActions,
            auth::compute_inner_authwit_hash,
        },
        hash::hash_args,
        context::PrivateContext,
        keys::getters::get_public_keys,
        macros::{
            functions::{external, initializer, noinitcheck, view},
            storage::storage,
        },
        oracle::{
            logging::{debug_log, debug_log_format},
        },
        messages::message_delivery::MessageDelivery,
        oracle::auth_witness::get_auth_witness,
        protocol::{
            address::{AztecAddress, EthAddress},
            traits::{ToField, FromField},
            abis::function_selector::FunctionSelector,
        },
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };
    use token::Token;
    use paylink_note::{
        PaylinkNote, pack_data, unpack_data, _get_note, execute_refund_deposit, execute_refund_grace_period,
    };
    use email_registry::EmailRegistry;
    use jwt::{
        verifyJwt::{JWTInput, verify_jwt},
    };

    use token_bridge_interface::TokenBridge;

    use public_checks::utils::privately_check_timestamp;
    use poseidon::poseidon2::Poseidon2;

    #[storage]
    struct Storage<Context> {
        send_to_email_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    // =============================================
    // DEPOSIT (initializers)
    // =============================================

    /// Deposit tokens from L2 into this paylink escrow.
    /// Called by the sender directly on L2.
    #[external("private")]
    #[initializer]
    fn deposit_l2(
        amount: u128,
        emailhash: Field,
        token: AztecAddress,
        email_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
    ) {
        let sender = self.msg_sender();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);

        let data = pack_data(amount, from_claimable, until_claimable);

        let send_to_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
        };

        self.storage.send_to_email_note.initialize(send_to_email_note).deliver(
            MessageDelivery.OFFCHAIN,
        );

        // Transfer tokens into escrow
        Token::at(token).transfer_private_to_private(sender, self.address, amount, 0).call(self.context);
    }

    /// Deposit tokens via L1 bridge into this paylink escrow.
    /// Called by the token bridge contract after minting tokens to this address.
    #[external("private")]
    #[initializer]
    fn deposit_l1(
        amount: u128,
        emailhash: Field,
        token: AztecAddress,
        email_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
        sender_hash: Field,
    ) {
        let data = pack_data(amount, from_claimable, until_claimable);

        let send_to_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
        };

        // L1 bridge uses ONCHAIN_CONSTRAINED delivery
        self.storage.send_to_email_note.initialize(send_to_email_note).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );

        // No token transfer needed - bridge already minted tokens to this address
    }

    // =============================================
    // CLAIM
    // =============================================

    /// Claim the escrowed tokens to an L2 private balance.
    /// Works regardless of whether deposit was via deposit_l1 or deposit_l2.
    #[external("private")]
    fn claim_l2(jwt: JWTInput, token: AztecAddress, email_registry_address: AztecAddress) {
        let sender = self.msg_sender();

        // Verify the JWT
        let claims = verify_jwt(jwt, sender);

        // Get the note
        let note = _get_note(self.context, self.storage.send_to_email_note.get_storage_slot());

        let token = Token::at(token);

        // Extract original values
        let (amount_val, from_claimable_val, _) = unpack_data(note.data);

        // Enforce claim window: now >= from_claimable
        privately_check_timestamp(Comparator.GTE, from_claimable_val, self.context);

        assert(note.hash == claims.pre_email_hash, "Incorrect Email to Claim Payment");

        // Transfer tokens to the claimer
        token.transfer_private_to_private(self.address, sender, amount_val, 0).call(
            self.context,
        );

        // Enqueue a public check on the aud and jwk_id
        let email_registry = EmailRegistry::at(email_registry_address);

        email_registry.assert_is_aud_and_jwk_id_allowed(claims.jwk_id, claims.aud_hash).enqueue_incognito(self.context);
    }

    /// Claim the escrowed tokens and exit to L1 via bridge.
    /// Works regardless of whether deposit was via deposit_l1 or deposit_l2.
    #[external("private")]
    fn claim_l1(
        jwt: JWTInput,
        token: AztecAddress,
        email_registry_address: AztecAddress,
        token_bridge_address: AztecAddress,
        l1_chain_id: Field,
        l1_recipient: EthAddress,
        portal: EthAddress,
    ) {
        let sender = self.msg_sender();

        // Verify the JWT
        let claims = verify_jwt(jwt, sender);

        // Get the note
        let note = _get_note(self.context, self.storage.send_to_email_note.get_storage_slot());

        // Extract original values
        let (amount_val, from_claimable_val, _) = unpack_data(note.data);

        // Enforce claim window: now >= from_claimable
        privately_check_timestamp(Comparator.GTE, from_claimable_val, self.context);

        assert(note.hash == claims.pre_email_hash, "Incorrect Email to Claim Payment");

        // Enqueue a public check on the aud and jwk_id
        let email_registry = EmailRegistry::at(email_registry_address);

        email_registry.assert_is_aud_and_jwk_id_allowed(claims.jwk_id, claims.aud_hash).enqueue_incognito(self.context);

        // Exit to L1 via bridge
        let token_bridge = TokenBridge::at(token_bridge_address);

        token_bridge.exit_to_l1_private(token, portal, l1_chain_id, l1_recipient, amount_val, 0).call(
            self.context,
        );
    }

    // =============================================
    // REFUND
    // =============================================

    /// Refund after the claim window has closed (now > until_claimable).
    /// Transfers tokens back to the sender on L2.
    #[external("private")]
    fn refund_post_claim(token: AztecAddress) {
        let sender = self.msg_sender();
        let storage_slot = self.storage.send_to_email_note.get_storage_slot();
        execute_refund_deposit(sender, self.address, storage_slot, token, self.context);
    }

    /// Refund during the grace period, before the claim window opens (now < from_claimable).
    /// Transfers tokens back to the sender on L2.
    #[external("private")]
    fn refund_grace_period(token: AztecAddress) {
        let sender = self.msg_sender();
        let storage_slot = self.storage.send_to_email_note.get_storage_slot();
        execute_refund_grace_period(sender, self.address, storage_slot, token, self.context);
    }

    /// Refund after the claim window has closed (now > until_claimable).
    /// Exits tokens to L1 via bridge.
    #[external("private")]
    fn refund_l1(
        token: AztecAddress,
        token_bridge_address: AztecAddress,
        l1_chain_id: Field,
        l1_recipient: EthAddress,
        portal: EthAddress,
    ) {
        let note = _get_note(self.context, self.storage.send_to_email_note.get_storage_slot());

        let (amount_val, _, until_claimable_val) = unpack_data(note.data);

        let l1_recip_hash = Poseidon2::hash([l1_recipient.to_field()], 1);

        assert(l1_recip_hash == note.sender_hash, "not the correct l1 recipient");

        // Post-claim period: now > until_claimable
        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);

        let token_bridge = TokenBridge::at(token_bridge_address);

        token_bridge.exit_to_l1_private(token, portal, l1_chain_id, l1_recipient, amount_val, 0).call(
            self.context,
        );
    }

    // =============================================
    // AUTHWIT (for L1 bridge burn authorization)
    // =============================================

    #[external("private")]
    #[noinitcheck]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        let actions = AccountActions::init(self.context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        let pub_keys = get_public_keys(context.this_address());
        let pub_key = std::embedded_curve_ops::EmbeddedCurvePoint {
            x: pub_keys.ivpk_m.inner.x,
            y: pub_keys.ivpk_m.inner.y,
            is_infinite: false,
        };
        // Safety: The witness is only used as a "magical value" that makes the signature verification below pass.
        // Hence it's safe.
        let witness: [Field; 64] = unsafe { get_auth_witness(outer_hash) };
        let mut signature: [u8; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[i] as u8;
        }
        schnorr::verify_signature(pub_key, signature, outer_hash.to_be_bytes::<32>())
    }
}
