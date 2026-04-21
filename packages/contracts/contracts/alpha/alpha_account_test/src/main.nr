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
        messages::message_delivery::MessageDelivery,
        oracle::logging::{debug_log, debug_log_format},
        protocol::{
            address::AztecAddress,
            hash::poseidon2_hash_with_separator,
            traits::{Hash, ToField},
        },
        state_vars::{Map, SinglePrivateImmutable},
    };

    use aztec::macros::functions::initialization_utils::{
        mark_as_initialized_from_private_initializer,
        assert_is_initialized_private,
    };


    use sha256::sha256_var;

    use alpha_lib::utils::{
        compute_intents_hash,
        compute_intents_hash_from_inner_hash,
        compute_combined_payloads_and_intents_hash,
        set_as_fee_payer,
        set_sender,
        push_tx_nullifier_if_cancellable,
        handle_recovery_fee,
        verify_master_key_ownership,
        INTENT_HASHES_LEN,
    };

    use alpha_lib::notes::BoolNote;
    use alpha_lib::payloads::AppPayload;
    use alpha_lib::keys::compute_key_id;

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
        debug_log_format("[ALPHA_ENTRY_WITH_INTENT] fee_method={0}", [fee_method as Field]);
        debug_log_format("[ALPHA_ENTRY_WITH_INTENT] intent_hashes[0]={0}", [intent_hashes[0]]);
        debug_log_format("[ALPHA_ENTRY_WITH_INTENT] intent_hashes[1]={0}", [intent_hashes[1]]);
        debug_log_format("[ALPHA_ENTRY_WITH_INTENT] intent_hashes[2]={0}", [intent_hashes[2]]);
        debug_log_format("[ALPHA_ENTRY_WITH_INTENT] intent_hashes[3]={0}", [intent_hashes[3]]);
        assert_is_initialized_private(self.context);
        set_sender(self.address);
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);
        debug_log_format("[ALPHA_ENTRY_WITH_INTENT] outer_hash={0}", [outer_hash]);
        assert(validate_normal(self.storage, outer_hash), "entrypoint_with_intent validation failed");
        debug_log_format("[ALPHA_ENTRY_WITH_INTENT] validation passed, calling execute_calls", []);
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
        mark_as_initialized_from_private_initializer(self.context, false);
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
        mark_as_initialized_from_private_initializer(self.context, false);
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
        debug_log_format("[ALPHA_EXEC_CALLS] after_setup={0} with_authwit={1}", [after_setup as Field, with_authwit as Field]);

        if after_setup {

            execute_after_setup(storage, with_authwit, intent_hashes);

            debug_log_format("[ALPHA_EXEC_CALLS] path: after_setup=true -> setup_call, then after_setup, then app_phase", []);
            app_payload.execute_setup_call(context);
            debug_log_format("[ALPHA_EXEC_CALLS] setup_call done, now execute_after_setup", []);
        
            debug_log_format("[ALPHA_EXEC_CALLS] after_setup done, now execute_calls_app_phase", []);
            app_payload.execute_calls_app_phase(context);
            debug_log_format("[ALPHA_EXEC_CALLS] app_phase done", []);
        } else {
            debug_log_format("[ALPHA_EXEC_CALLS] path: after_setup=false -> store note first, then execute_calls", []);
            // Store intent hash note BEFORE execute_calls so that verify_private_authwit
            // can find it during nested calls (e.g. PaylinkEmail.deposit -> Token.transfer -> authwit check)
            execute_after_setup(storage, with_authwit, intent_hashes);
            debug_log_format("[ALPHA_EXEC_CALLS] after_setup done, now execute_calls", []);
            app_payload.execute_calls(context);
            debug_log_format("[ALPHA_EXEC_CALLS] execute_calls done", []);
        }
    }

    #[contract_library_method]
    fn execute_after_setup(
        storage: Storage<&mut PrivateContext>,
        with_authwit: bool,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
        debug_log_format("[ALPHA_AFTER_SETUP] with_authwit={0}", [with_authwit as Field]);
        if with_authwit {
            let intents_hash = compute_intents_hash(intent_hashes);
            debug_log_format("[ALPHA_AFTER_SETUP] storing intents_hash={0}", [intents_hash]);
            let bool_note = BoolNote { boolean: true };
            storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
                MessageDelivery.ONCHAIN_UNCONSTRAINED,
            );
            debug_log_format("[ALPHA_AFTER_SETUP] note stored successfully", []);
        }
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// Validation methods //////////////////////
    ////////////////////////////////////////////////////////////////

    #[contract_library_method]
    fn validate_normal(storage: Storage<&mut PrivateContext>, outer_hash: Field) -> bool {
        let witness = unsafe { load_alpha_ecdsa_witness(outer_hash) };

        let key_id = compute_key_id(witness.pub_key_x, witness.pub_key_y);
        assert(storage.enabled_keys.at(key_id).get_note().boolean, "key not enabled");

        verify_ecdsa_k256(witness.pub_key_x, witness.pub_key_y, outer_hash, witness.signature)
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
        debug_log_format("[ALPHA_VERIFY_AUTHWIT] inner_hash={0}", [inner_hash]);
        debug_log_format("[ALPHA_VERIFY_AUTHWIT] msg_sender={0}", [self.context.maybe_msg_sender().unwrap().to_field()]);
        assert_is_initialized_private(self.context);
        let intents_hash = compute_intents_hash_from_inner_hash(self.context, inner_hash);
        debug_log_format("[ALPHA_VERIFY_AUTHWIT] computed intents_hash={0}", [intents_hash]);
        debug_log_format("[ALPHA_VERIFY_AUTHWIT] about to get_note at intents_hash slot", []);
        self.storage.intents_hashes.at(intents_hash).get_note();
        debug_log_format("[ALPHA_VERIFY_AUTHWIT] note found, returning IS_VALID", []);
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

    ////////////////////////////////////////////////////////////////
    ///////////////////////// View methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("utility")]
    unconstrained fn get_key_status(key_id: Field) -> pub bool {
        self.storage.enabled_keys.at(key_id).is_initialized()
    }
}
