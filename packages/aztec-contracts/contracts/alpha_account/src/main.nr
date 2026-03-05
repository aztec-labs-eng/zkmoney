use aztec::macros::aztec;
mod utils;
mod payloads;
mod notes;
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

    use crate::utils::{
        compute_intents_hash,
        compute_intents_hash_from_inner_hash,
        compute_combined_payloads_and_intents_hash,
        set_as_fee_payer,
        set_sender,
        push_tx_nullifier_if_cancellable,
        INTENT_HASHES_LEN,
    };

    use crate::notes::BoolNote;
    use crate::payloads::AppPayload;
    use crate::authwit::load_alpha_webauthn_witness;
    use crate::webauthn::verify_webauthn_p256;

    global empty_hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN];

    global DOM_SEP__ALPHA_KEY_ID: Field = 0x414c5048415f4b4559; // "ALPHA_KEY" in hex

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

    #[contract_library_method]
    fn pack_bytes_to_field(bytes: [u8; 32], offset: u32) -> Field {
        let mut acc: Field = 0;
        for i in 0..16 {
            acc = acc * 256 + bytes[offset + i] as Field;
        }
        acc
    }

    #[contract_library_method]
    fn compute_key_id(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) -> Field {
        poseidon2_hash_with_separator(
            [
                pack_bytes_to_field(pub_key_x, 0),
                pack_bytes_to_field(pub_key_x, 16),
                pack_bytes_to_field(pub_key_y, 0),
                pack_bytes_to_field(pub_key_y, 16),
            ],
            DOM_SEP__ALPHA_KEY_ID,
        )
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
    //////////////////////// Recovery method ////////////////////////
    ////////////////////////////////////////////////////////////////

    /// Recover account access by proving knowledge of the master secret key.
    ///
    /// We ask for the outgoing viewing and tagging SECRET keys (less sensitive),
    /// derive their public keys in-circuit, and accept nullifier + incoming
    /// viewing PUBLIC keys as hints. All four public keys are then verified
    /// against self.address via AztecAddress::compute.
    ///
    /// This proves master-secret-key knowledge (ovsk/tsk are derived from it
    /// via SHA-512) without ever exposing nsk_m or ivsk_m to the circuit.
    #[external("private")]
    fn recover_account(
        // Secret keys (less sensitive - outgoing viewing & tagging)
        ovsk_m_hi: Field,
        ovsk_m_lo: Field,
        tsk_m_hi: Field,
        tsk_m_lo: Field,
        // Public keys (sensitive - nullifier & incoming viewing, hint only)
        npk_m_x: Field,
        npk_m_y: Field,
        ivpk_m_x: Field,
        ivpk_m_y: Field,
        // Deployment parameter
        partial_address: Field,
        // New passkey to enable
        new_pub_key_x: [u8; 32],
        new_pub_key_y: [u8; 32],
    ) {
        // Account must already be initialized
        assert_is_initialized_private(self.context);

        // Derive ovpk_m and tpk_m from their secret keys
        let ovsk_m = EmbeddedCurveScalar { hi: ovsk_m_hi, lo: ovsk_m_lo };
        let tsk_m = EmbeddedCurveScalar { hi: tsk_m_hi, lo: tsk_m_lo };
        let ovpk_m_point = fixed_base_scalar_mul(ovsk_m);
        let tpk_m_point = fixed_base_scalar_mul(tsk_m);

        // Reconstruct full PublicKeys (npk_m and ivpk_m from hints, ovpk_m and tpk_m derived)
        let public_keys = PublicKeys {
            npk_m: NpkM { inner: EmbeddedCurvePoint { x: npk_m_x, y: npk_m_y, is_infinite: false } },
            ivpk_m: IvpkM { inner: EmbeddedCurvePoint { x: ivpk_m_x, y: ivpk_m_y, is_infinite: false } },
            ovpk_m: OvpkM { inner: ovpk_m_point },
            tpk_m: TpkM { inner: tpk_m_point },
        };

        // Verify that these keys derive this account's address
        let computed_address = AztecAddress::compute(public_keys, PartialAddress::from_field(partial_address));
        assert(computed_address == self.address, "recovery: address mismatch");

        // Enable the new passkey
        _enable_key(self.storage, new_pub_key_x, new_pub_key_y);
    }

    ////////////////////////////////////////////////////////////////
    ///////////////////////// View methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("utility")]
    unconstrained fn get_key_status(key_id: Field) -> pub bool {
        self.storage.enabled_keys.at(key_id).is_initialized()
    }
}
