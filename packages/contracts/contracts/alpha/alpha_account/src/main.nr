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
        messages::delivery::MessageDelivery,
        oracle::logging::{debug_log, debug_log_format},
        protocol::{address::AztecAddress, hash::poseidon2_hash_with_separator, traits::Hash},
        state_vars::{Map, SinglePrivateImmutable},
    };

    use aztec::macros::functions::initialization_utils::{
        assert_is_initialized_private, mark_as_initialized_from_private_initializer,
    };

    use alpha_lib::utils::{
        compute_combined_payloads_and_intents_hash, compute_intents_hash,
        compute_intents_hash_from_inner_hash, compute_intents_only_signature_hash,
        handle_recovery_fee, INTENT_HASHES_LEN, push_tx_nullifier_if_cancellable, set_as_fee_payer,
        verify_master_key_ownership,
    };

    use alpha_lib::keys::compute_key_id;
    use alpha_lib::notes::BoolNote;
    use alpha_lib::payloads::AppPayload;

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
        // Owner binding is emergent, not explicit here. _enable_key initializes a
        // SinglePrivateImmutable whose init nullifier is keyed on request_nhk_app of
        // THIS account's npk_m (get_public_keys is constrained to the address). The
        // private kernel refuses to emit a tx while that key-validation request is
        // unvalidated, and validating it requires the account's master nullifier
        // SECRET -- so only the true owner can complete setup, and a caller who only
        // knows the (public) address cannot seize a counterfactual account. See the
        // owner-binding regression test in packages/sdk/test/alpha_account. If a future
        // aztec-nr change alters SinglePrivateImmutable's nullifier derivation, that
        // test is what catches the silent regression.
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

    /// Intent authorization is by membership in `storage.intents_hashes` only.
    ///
    /// The note at `intents_hash(inner_hash)` is populated by
    /// `entrypoint_with_intent.execute_calls` from the `intent_hashes` argument,
    /// which is itself bound by the user's combined-payload signature verified in
    /// `validate_normal`. Per-intent witness bytes are NOT read on this path --
    /// the SDK-side `ObsidionAccount.createAuthWit`
    /// (`packages/sdk/src/obsidion/alpha/account/ObsidionAccount.ts`) deliberately
    /// returns a witness-less `AuthWitness` for intent shapes; no signing call
    /// happens for per-call authwits.
    ///
    /// INVARIANT for future Noir contributors: any callee that consumes the
    /// alpha account's intent authorization MUST go through
    /// `assert_inner_hash_valid_authwit` (in aztec-nr) so the protocol's
    /// replay-protection nullifier (`poseidon2(account_address, inner_hash)`)
    /// is emitted on the consumer side. Skipping that path would make
    /// `storage.intents_hashes` reusable across transactions and is a
    /// behavior-breaking change vs. this SDK's witness-less authwit design.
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
    /// from the user's WebAuthn signature over the intent hashes alone.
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

    ////////////////////////////////////////////////////////////////
    /////////////////////// Cancel methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    /// Cancel an in-flight cancellable tx by burning its `tx_nonce`.
    ///
    /// Authenticated by master-key knowledge (same canonical check as recovery)
    /// rather than WebAuthn -- lets a user cancel from any client that holds
    /// the master secret keys without requiring the original passkey.
    ///
    /// Emits the SAME nullifier as a regular `entrypoint{,_with_intent}` call
    /// with `cancellable=true`: `poseidon2_hash_with_separator([tx_nonce],
    /// DOM_SEP__TX_NULLIFIER)`. This collision is load-bearing -- if the
    /// original tx mines first, this cancel reverts; if this cancel mines
    /// first, the original can never mine.
    ///
    /// No app payload, no Schnorr verification, no `execute_calls` beyond
    /// the FPC fee call -- strictly cheaper than reusing `entrypoint`.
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
