use aztec::macros::aztec;
mod authwit;
mod webauthn;

#[aztec]
pub contract ObsidionAccountAlpha {
    use aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::FunctionCall},
        context::PrivateContext,
        macros::{
            functions::{allow_phase_change, external, view},
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        oracle::logging::{debug_log, debug_log_format},
        protocol::{
            address::{AztecAddress, partial_address::PartialAddress},
            hash::poseidon2_hash_with_separator,
            public_keys::{IvpkM, NpkM, OvpkM, PublicKeys, TpkM},
            traits::Hash,
        },
        state_vars::{Map, SinglePrivateImmutable},
    };

    use aztec::macros::functions::initialization_utils::{
        mark_as_initialized_private,
        assert_is_initialized_private,
    };

    use std::embedded_curve_ops::{
        EmbeddedCurvePoint, EmbeddedCurveScalar, fixed_base_scalar_mul,
    };

    use aztec::oracle::keys::get_public_keys_and_partial_address;

    use alpha_lib::utils::{
        compute_intents_hash,
        compute_intents_hash_from_inner_hash,
        compute_combined_payloads_and_intents_hash,
        set_as_fee_payer,
        set_sender,
        push_tx_nullifier_if_cancellable,
        INTENT_HASHES_LEN,
    };

    use alpha_lib::notes::BoolNote;
    use alpha_lib::payloads::AppPayload;
    use alpha_lib::keys::compute_key_id;

    use crate::authwit::load_alpha_webauthn_witness;
    use crate::webauthn::verify_webauthn_p256;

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
        set_sender(self.address);
        assert(validate_normal(self.storage, app_payload.hash()), "entrypoint validation failed");
        execute_calls(self.storage, self.context, app_payload, cancellable, fee_method, false, empty_hashes);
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
        set_sender(self.address);
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);
        assert(validate_normal(self.storage, outer_hash), "entrypoint_with_intent validation failed");
        execute_calls(self.storage, self.context, app_payload, cancellable, fee_method, true, intent_hashes);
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
        set_sender(self.address);
        mark_as_initialized_private(self.context);
        assert(
            validate_setup(self.storage, app_payload.hash(), pub_key_x, pub_key_y),
            "entrypoint_setup validation failed",
        );
        execute_calls(self.storage, self.context, app_payload, cancellable, fee_method, false, empty_hashes);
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
        set_sender(self.address);
        mark_as_initialized_private(self.context);
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);
        assert(
            validate_setup(self.storage, outer_hash, pub_key_x, pub_key_y),
            "entrypoint_setup_with_intent validation failed",
        );
        execute_calls(self.storage, self.context, app_payload, cancellable, fee_method, true, intent_hashes);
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
        let after_setup = set_as_fee_payer(context, fee_method);

        if after_setup {
            app_payload.execute_setup_call(context);
            execute_after_setup(storage, with_authwit, intent_hashes);
            app_payload.execute_calls_app_phase(context);
        } else {
            app_payload.execute_calls(context);
            execute_after_setup(storage, with_authwit, intent_hashes);
        }
    }

    #[contract_library_method]
    fn execute_after_setup(
        storage: Storage<&mut PrivateContext>,
        with_authwit: bool,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
        if with_authwit {
            let intents_hash = compute_intents_hash(intent_hashes);
            let bool_note = BoolNote { boolean: true };
            storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
                MessageDelivery.ONCHAIN_UNCONSTRAINED,
            );
        }
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// Validation methods //////////////////////
    ////////////////////////////////////////////////////////////////

    /// Validate for normal (non-setup) entrypoints.
    /// Reads pubkey from witness, checks key is enabled, verifies signature.
    #[contract_library_method]
    fn validate_normal(storage: Storage<&mut PrivateContext>, outer_hash: Field) -> bool {
        let witness = unsafe { load_alpha_webauthn_witness(outer_hash) };

        let key_id = compute_key_id(witness.pub_key_x, witness.pub_key_y);
        assert(storage.enabled_keys.at(key_id).get_note().boolean, "key not enabled");

        verify_webauthn_p256(
            witness.pub_key_x,
            witness.pub_key_y,
            outer_hash,
            witness.authenticator_data,
            witness.client_data_json,
            witness.client_data_json_len,
            witness.signature,
        )
    }

    /// Validate for setup entrypoints.
    /// Enables the key from entrypoint params, then verifies signature using those params.
    #[contract_library_method]
    fn validate_setup(
        storage: Storage<&mut PrivateContext>,
        outer_hash: Field,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) -> bool {
        _enable_key(storage, pub_key_x, pub_key_y);

        let witness = unsafe { load_alpha_webauthn_witness(outer_hash) };

        verify_webauthn_p256(
            pub_key_x,
            pub_key_y,
            outer_hash,
            witness.authenticator_data,
            witness.client_data_json,
            witness.client_data_json_len,
            witness.signature,
        )
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// Key management //////////////////////////
    ////////////////////////////////////////////////////////////////

    #[contract_library_method]
    fn _enable_key(storage: Storage<&mut PrivateContext>, pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        let key_id = compute_key_id(pub_key_x, pub_key_y);
        let bool_note = BoolNote { boolean: true };
        storage.enabled_keys.at(key_id).initialize(bool_note).deliver(
            MessageDelivery.ONCHAIN_UNCONSTRAINED,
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

    /// Shared recovery logic: prove master secret key knowledge and enable a new key.
    ///
    /// Fetches npk_m, ivpk_m, and partial_address from the PXE oracle, then
    /// derives ovpk_m and tpk_m in-circuit from the provided secret scalars.
    /// All four public keys are verified against self.address via AztecAddress::compute.
    #[contract_library_method]
    fn _recover(
        storage: Storage<&mut PrivateContext>,
        address: AztecAddress,
        ovsk_m_hi: Field,
        ovsk_m_lo: Field,
        tsk_m_hi: Field,
        tsk_m_lo: Field,
        new_pub_key_x: [u8; 32],
        new_pub_key_y: [u8; 32],
    ) {
        // Fetch npk_m, ivpk_m, ovpk_m, tpk_m, and partial_address from oracle
        let (oracle_keys, partial_address) = unsafe {
            get_public_keys_and_partial_address(address)
        };

        // Derive ovpk_m and tpk_m from their secret keys (in-circuit proof)
        let ovsk_m = EmbeddedCurveScalar { hi: ovsk_m_hi, lo: ovsk_m_lo };
        let tsk_m = EmbeddedCurveScalar { hi: tsk_m_hi, lo: tsk_m_lo };
        let ovpk_m_point = fixed_base_scalar_mul(ovsk_m);
        let tpk_m_point = fixed_base_scalar_mul(tsk_m);

        // Use npk_m + ivpk_m from oracle, replace ovpk_m + tpk_m with derived values
        let public_keys = PublicKeys {
            npk_m: oracle_keys.npk_m,
            ivpk_m: oracle_keys.ivpk_m,
            ovpk_m: OvpkM { inner: ovpk_m_point },
            tpk_m: TpkM { inner: tpk_m_point },
        };

        // Verify that these keys derive this account's address
        let computed_address = AztecAddress::compute(public_keys, partial_address);
        assert(computed_address == address, "recovery: address mismatch");

        // Enable the new passkey
        _enable_key(storage, new_pub_key_x, new_pub_key_y);
    }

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
        set_sender(self.address);
        let after_setup = set_as_fee_payer(self.context, fee_method);
        if after_setup {
            AppPayload::execute_call(self.context, fee_call);
        }
        _recover(self.storage, self.address, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo, new_pub_key_x, new_pub_key_y);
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
        mark_as_initialized_private(self.context);
        set_sender(self.address);
        let after_setup = set_as_fee_payer(self.context, fee_method);
        if after_setup {
            AppPayload::execute_call(self.context, fee_call);
        }
        _recover(self.storage, self.address, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo, new_pub_key_x, new_pub_key_y);
    }

    ////////////////////////////////////////////////////////////////
    ///////////////////////// View methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("utility")]
    unconstrained fn get_key_status(key_id: Field) -> pub bool {
        self.storage.enabled_keys.at(key_id).is_initialized()
    }
}
