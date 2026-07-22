use aztec::macros::aztec;
mod authwit;

#[aztec]
pub contract ObsidionAccountAlphaTest {
    use aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::FunctionCall},
        context::PrivateContext,
        macros::{
            functions::{allow_phase_change, external, view},
            storage::storage,
        },
        messages::delivery::MessageDelivery,
        oracle::logging::{debug_log, debug_log_format},
        protocol::{
            address::AztecAddress,
            hash::poseidon2_hash_with_separator,
            traits::{Hash, ToField},
        },
        state_vars::{Map, SinglePrivateImmutable},
    };

    use aztec::macros::functions::initialization_utils::{
        assert_is_initialized_private, mark_as_initialized_from_private_initializer,
    };

    use sha256::sha256_var;

    use alpha_lib::utils::{
        compute_combined_payloads_and_intents_hash, compute_intents_hash,
        compute_intents_hash_from_inner_hash, compute_intents_only_signature_hash,
        handle_recovery_fee, INTENT_HASHES_LEN, push_tx_nullifier_if_cancellable, set_as_fee_payer,
        verify_master_key_ownership,
    };

    use alpha_lib::keys::compute_key_id;
    use alpha_lib::notes::BoolNote;
    use alpha_lib::payloads::AppPayload;

    use crate::authwit::load_alpha_ecdsa_witness;

    global empty_hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN];

    #[storage]
    struct Storage<Context> {
        enabled_keys: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
        intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
    }

    ////////////////////////////////////////////////////////////////
    /////////////////////// Entrypoint methods /////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint(app_payload: AppPayload, fee_method: u8, cancellable: bool) {
        assert_is_initialized_private(self.context);
        assert(validate_normal(self.storage, app_payload.hash()), "entrypoint validation failed");
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            cancellable,
            fee_method,
            false,
            empty_hashes,
        );
    }

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
    ) {
        assert_is_initialized_private(self.context);
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);
        assert(
            validate_normal(self.storage, outer_hash),
            "entrypoint_with_intent validation failed",
        );
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            cancellable,
            fee_method,
            true,
            intent_hashes,
        );
    }

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_setup(
        app_payload: AppPayload,
        fee_method: u8,
        cancellable: bool,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        mark_as_initialized_from_private_initializer(self.context, false);
        assert(
            validate_setup(self.storage, app_payload.hash(), pub_key_x, pub_key_y),
            "entrypoint_setup validation failed",
        );
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            cancellable,
            fee_method,
            false,
            empty_hashes,
        );
    }

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_setup_with_intent(
        app_payload: AppPayload,
        fee_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        mark_as_initialized_from_private_initializer(self.context, false);
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);
        assert(
            validate_setup(self.storage, outer_hash, pub_key_x, pub_key_y),
            "entrypoint_setup_with_intent validation failed",
        );
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            cancellable,
            fee_method,
            true,
            intent_hashes,
        );
    }


    /// Sponsored-onboarding constructor: initializes the account, enables the key, and authorizes
    /// an intent batch -- and executes NOTHING. Dispatched by a sponsoring FPC as a whitelisted
    /// call; the no-payload shape is what makes it whitelistable (a sponsor cannot be made to pay
    /// for caller-chosen calls through it). Signature: the intents-only hash, as in
    /// `authorize_intents`.
    #[external("private")]
    fn entrypoint_setup_intents_only(
        intent_hashes: [Field; INTENT_HASHES_LEN],
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        mark_as_initialized_from_private_initializer(self.context, false);
        let outer_hash = compute_intents_only_signature_hash(intent_hashes);
        assert(
            validate_setup(self.storage, outer_hash, pub_key_x, pub_key_y),
            "entrypoint_setup_intents_only validation failed",
        );

        let intents_hash = compute_intents_hash(intent_hashes);
        let bool_note = BoolNote { boolean: true };
        self.storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
            MessageDelivery::onchain_unconstrained(),
        );
    }

    ////////////////////////////////////////////////////////////////
    ///////////////// Entrypoint Helper methods ////////////////////
    ////////////////////////////////////////////////////////////////

    #[contract_library_method]
    fn execute_calls(
        storage: Storage<&mut PrivateContext>,
        context: &mut PrivateContext,
        app_payload: AppPayload,
        cancellable: bool,
        fee_method: u8,
        with_authwit: bool,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
        push_tx_nullifier_if_cancellable(context, cancellable, app_payload.tx_nonce);
        set_as_fee_payer(context, fee_method);

        if with_authwit {
            let intents_hash = compute_intents_hash(intent_hashes);
            let bool_note = BoolNote { boolean: true };
            storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
                MessageDelivery::onchain_unconstrained(),
            );
        }

        app_payload.execute_calls(context);
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// Validation methods //////////////////////
    ////////////////////////////////////////////////////////////////

    #[contract_library_method]
    fn validate_normal(storage: Storage<&mut PrivateContext>, outer_hash: Field) -> bool {
        let witness = unsafe { load_alpha_ecdsa_witness(outer_hash) };

        let key_id = compute_key_id(witness.pub_key_x, witness.pub_key_y);
        assert(storage.enabled_keys.at(key_id).get_note().boolean, "key not enabled");

        verify_ecdsa_k256(
            witness.pub_key_x,
            witness.pub_key_y,
            outer_hash,
            witness.signature,
        )
    }

    #[contract_library_method]
    fn validate_setup(
        storage: Storage<&mut PrivateContext>,
        outer_hash: Field,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) -> bool {
        _enable_key(storage, pub_key_x, pub_key_y);

        let witness = unsafe { load_alpha_ecdsa_witness(outer_hash) };

        verify_ecdsa_k256(pub_key_x, pub_key_y, outer_hash, witness.signature)
    }

    #[contract_library_method]
    fn verify_ecdsa_k256(
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
        outer_hash: Field,
        signature: [u8; 64],
    ) -> bool {
        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        let hashed_message: [u8; 32] = sha256_var(outer_hash_bytes, outer_hash_bytes.len() as u64);
        std::ecdsa_secp256k1::verify_signature(pub_key_x, pub_key_y, signature, hashed_message)
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// Key management //////////////////////////
    ////////////////////////////////////////////////////////////////

    #[contract_library_method]
    fn _enable_key(
        storage: Storage<&mut PrivateContext>,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        let key_id = compute_key_id(pub_key_x, pub_key_y);
        let bool_note = BoolNote { boolean: true };
        storage.enabled_keys.at(key_id).initialize(bool_note).deliver(
            MessageDelivery::onchain_unconstrained(),
        );
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// External methods ////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        assert_is_initialized_private(self.context);
        let intents_hash = compute_intents_hash_from_inner_hash(self.context, inner_hash);
        self.storage.intents_hashes.at(intents_hash).get_note();
        IS_VALID_SELECTOR
    }

    /// Authorizes an intent batch without executing any calls, writing the same
    /// `intents_hashes` note as `entrypoint_with_intent`. Deliberately NOT gated on
    /// msg_sender: the expected caller is a sponsoring FPC, and authorization comes
    /// from the user's ECDSA signature over the intent hashes alone.
    #[external("private")]
    fn authorize_intents(intent_hashes: [Field; INTENT_HASHES_LEN]) {
        let outer_hash = compute_intents_only_signature_hash(intent_hashes);
        assert(validate_normal(self.storage, outer_hash), "authorize_intents validation failed");

        let intents_hash = compute_intents_hash(intent_hashes);
        let bool_note = BoolNote { boolean: true };
        self.storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
            MessageDelivery::onchain_unconstrained(),
        );
    }

    #[external("private")]
    fn enable_key(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        assert_is_initialized_private(self.context);
        assert(
            self.context.maybe_msg_sender().unwrap() == self.address,
            "only self can enable key",
        );
        _enable_key(self.storage, pub_key_x, pub_key_y);
    }

    ////////////////////////////////////////////////////////////////
    //////////////////////// Recovery methods ///////////////////////
    ////////////////////////////////////////////////////////////////

    /// Recover account access (account must already be initialized).
    #[external("private")]
    #[allow_phase_change]
    fn recover_account(
        fee_method: u8,
        fee_call: FunctionCall,
        ovsk_m_hi: Field,
        ovsk_m_lo: Field,
        tsk_m_hi: Field,
        tsk_m_lo: Field,
        new_pub_key_x: [u8; 32],
        new_pub_key_y: [u8; 32],
    ) {
        assert_is_initialized_private(self.context);
        handle_recovery_fee(self.context, self.address, fee_method, fee_call);
        verify_master_key_ownership(self.address, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo);
        _enable_key(self.storage, new_pub_key_x, new_pub_key_y);
    }

    /// Recover account access + initialize (for accounts that were never initialized).
    #[external("private")]
    #[allow_phase_change]
    fn recover_account_setup(
        fee_method: u8,
        fee_call: FunctionCall,
        ovsk_m_hi: Field,
        ovsk_m_lo: Field,
        tsk_m_hi: Field,
        tsk_m_lo: Field,
        new_pub_key_x: [u8; 32],
        new_pub_key_y: [u8; 32],
    ) {
        mark_as_initialized_from_private_initializer(self.context, false);
        handle_recovery_fee(self.context, self.address, fee_method, fee_call);
        verify_master_key_ownership(self.address, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo);
        _enable_key(self.storage, new_pub_key_x, new_pub_key_y);
    }

    /// Cancel an in-flight cancellable tx by burning its `tx_nonce`.
    ///
    /// Mirrors `entrypoint_cancel` in the production `alpha_account` variant
    /// (U5b) so the K256 test variant covers the same cancel flow as the
    /// WebAuthn production variant. Authenticated by master-key knowledge
    /// (same canonical check as recovery) -- lets a user cancel from any
    /// client that holds the master secret keys without requiring the
    /// original passkey.
    ///
    /// Emits the SAME nullifier as a regular `entrypoint{,_with_intent}` call
    /// with `cancellable=true`: `poseidon2_hash_with_separator([tx_nonce],
    /// DOM_SEP__TX_NULLIFIER)`. This collision is load-bearing -- if the
    /// original tx mines first, this cancel reverts; if this cancel mines
    /// first, the original can never mine.
    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_cancel(
        fee_method: u8,
        fee_call: FunctionCall,
        tx_nonce: Field,
        ovsk_m_hi: Field,
        ovsk_m_lo: Field,
        tsk_m_hi: Field,
        tsk_m_lo: Field,
    ) {
        assert_is_initialized_private(self.context);
        handle_recovery_fee(self.context, self.address, fee_method, fee_call);
        verify_master_key_ownership(self.address, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo);
        push_tx_nullifier_if_cancellable(self.context, true, tx_nonce);
    }

    ////////////////////////////////////////////////////////////////
    ///////////////////////// View methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("utility")]
    unconstrained fn get_key_status(key_id: Field) -> pub bool {
        self.storage.enabled_keys.at(key_id).is_initialized()
    }
}
