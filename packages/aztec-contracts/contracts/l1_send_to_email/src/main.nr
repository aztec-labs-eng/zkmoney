use aztec::macros::aztec;

#[aztec]
pub contract L1SendToEmail {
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

    use public_checks::utils::privately_check_timestamp; // used in claim
    use poseidon::poseidon2::Poseidon2; // used in constructor



    // TODO: hardcode the email_registry_address

    /// This is the time in seconds the user has to wait before they can refund their payment.
    /// This is arbitrary for now
    global ALLOWED_TIME: u64 = 100000000; // TODO: should we set the user set this in the constructor?
    global BURN_SELECTOR: FunctionSelector = comptime { FunctionSelector::from_field(0xc282ed79) };
    global TOKEN_BRIDGE_ADDRESS: AztecAddress = AztecAddress::from_field(0x2b457ca61370272564e5c7a0dcd4a097d236e23c53718071dc7f7a7507489d94);

    #[storage]
    struct Storage<Context> {
        /// Single private immutable note that stores the email hash, amount, token, sender, registry address, and owner.
        send_to_email_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    /// Constructor for the SendToEmail contract
    ///
    /// @param amount - The amount of the deposit
    /// @param emailhash - The email hash of the email being committed to
    /// @param token - The token address being used for the deposit
    /// @param email_registry_address - The address of the email registry, this is used to verify the email in the JWT
    ///
    #[external("private")]
    #[initializer]
    fn constructor(
        amount: u128,
        emailhash: Field,
        token: AztecAddress, // TODO: These two will be hardcoded in the future
        email_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
        sender_hash: Field,
    ) {
        // assert(from_claimable < until_claimable, "invalid claim window ordering");
        // let difference = until_claimable - from_claimable;
        // assert(difference <= ALLOWED_TIME, "claim window too long"); // TODO: ignore this for testing

        // TODO: ignore this for testing
        // privately_check_timestamp(
        //     Comparator.LTE,
        //     from_claimable,
        //     self.context,
        // );
        // privately_check_timestamp(
        //     Comparator.GTE,
        //     until_claimable,
        //     self.context,
        // );

        let data = pack_data(amount, from_claimable, until_claimable);

        // Create the note with the emailhash and the amount that the user will deposit.
        let send_to_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
        };

        // Emit the note
        self.storage.send_to_email_note.initialize(send_to_email_note).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );

        //5. transfer the tokens to the account escrow
        // Token::at(token).transfer_private_to_private(sender, self.address, amount, 0).call(self.context);
        // This is done by the bridge
    }

    /// Claim the deposit
    ///
    /// @param jwt - The JWT input containing the email hash, email, and JWT ID
    ///
    /// Once the user has clicked on the paylink, they will have access to this contract, once they can verify they are the
    /// owner of the email that has been committed to, they can claim the deposit.


    // TESTING, including the token and email_registry_Address, this is to test the reduction in the size of the ciphertext
    #[external("private")]
    fn claim(jwt: JWTInput, token: AztecAddress, email_registry_address: AztecAddress, token_bridge_address: AztecAddress, l1_chain_id: Field, l1_recipient: EthAddress, portal: EthAddress) {
        let sender = self.msg_sender();

        // 2. Verify the JWT
        let claims = verify_jwt(jwt, sender);

        // This acts as the note getter, not using the lib function so we can destory the note later.
        let note = _get_note(self.context, self.storage.send_to_email_note.get_storage_slot());

        // let token = Token::at(note.token);
        let token_contract = Token::at(token);

        // Extract original values
        let (amount_val, from_claimable_val, _) = unpack_data(note.data);

        // Enforce claim window: now >= from_claimable
        privately_check_timestamp(Comparator.GTE, from_claimable_val, self.context);

        assert(note.hash == claims.pre_email_hash, "Incorrect Email to Claim Payment");

        //enqueue a public check on the aud and jwk_id
        let email_registry = EmailRegistry::at(email_registry_address);

        email_registry.assert_is_aud_and_jwk_id_allowed(claims.jwk_id, claims.aud_hash).enqueue_incognito(self.context);

        // call the bridge claim contract
        let token_bridge = TokenBridge::at(token_bridge_address);

        //exit to l1
        token_bridge.exit_to_l1_private(token, portal, l1_chain_id, l1_recipient, amount_val, 0).call(
            self.context,
        );
    }

    // This is gonna be a different beast to refund lol
    // Refund the deposit after the claim window has closed (now > until_claimable)
    #[external("private")]
    fn refund_deposit(token: AztecAddress, token_bridge_address: AztecAddress, l1_chain_id: Field, l1_recipient: EthAddress, portal: EthAddress) {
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

    // Refund the deposit during the grace period, before the claim window opens (now < from_claimable)
    #[external("private")]
    fn refund_grace_period(token: AztecAddress, token_bridge_address: AztecAddress, l1_chain_id: Field, l1_recipient: EthAddress, portal: EthAddress) {

        let note = _get_note(self.context, self.storage.send_to_email_note.get_storage_slot());

        let (amount_val, from_claimable_val, _) = unpack_data(note.data);

        let l1_recip_hash = Poseidon2::hash([l1_recipient.to_field()], 1);

        assert(l1_recip_hash == note.sender_hash, "not the correct l1 recipient");

        // Grace period: now < from_claimable
        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);

        let token_bridge = TokenBridge::at(token_bridge_address);

        token_bridge.exit_to_l1_private(token, portal, l1_chain_id, l1_recipient, amount_val, 0).call(
            self.context,
        );
    }

    #[external("private")]
    #[noinitcheck]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        debug_log_format("verify_private_authwit.inner_hash: {}", [inner_hash]);

        // Reconstruct the expected inner hash to ensure only burn_private
        // calls from the token bridge are authorized.
        // let data = self.storage.send_to_email_note.get_note().data;
        // let (amount, _, _) = unpack_data(data);

        // TODO: kill the note here
        // destroy the note


        // let args_hash = hash_args([self.address.to_field(), amount.to_field(), 0.to_field()]);

        // let expected = compute_inner_authwit_hash(
        //     [TOKEN_BRIDGE_ADDRESS.to_field(), BURN_SELECTOR.to_field(), args_hash],
        // );

        // assert(expected == inner_hash, "only burn_private from bridge allowed");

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

