use aztec::macros::aztec;
mod authwit;

/// `ObsidionAccountSecretCode` with the WebAuthn passkey verification swapped for ECDSA K256, so
/// Node.js tests can exercise every surface without an authenticator — the same substitution
/// `ObsidionAccountAlphaTest` makes for `ObsidionAccountAlpha`. The secret-code paths are
/// identical to production: they come from `alpha_lib::secret_codes` in both classes.
#[aztec]
pub contract ObsidionAccountSecretCodeTest {
    use aztec::{
        authwit::auth::IS_VALID_SELECTOR,
        context::PrivateContext,
        macros::{functions::{allow_phase_change, external, view}, storage::storage},
        messages::delivery::MessageDelivery,
        oracle::get_contract_instance::get_contract_instance,
        protocol::traits::Hash,
        state_vars::{Map, SinglePrivateImmutable, SinglePrivateMutable},
    };

    use sha256::sha256_var;

    use alpha_lib::utils::{
        compute_combined_payloads_and_intents_hash, compute_intents_hash,
        compute_intents_hash_from_inner_hash, compute_intents_only_signature_hash,
        compute_signed_message_hash, INTENT_HASHES_LEN, push_tx_nonce_nullifier, set_as_fee_payer,
    };

    use alpha_lib::keys::{
        compute_passkey_hash, compute_passkey_set_immutables_hash, passkey_set_contains,
    };
    use alpha_lib::notes::BoolNote;
    use alpha_lib::payloads::AppPayload;
    use alpha_lib::secret_codes::{
        compute_second_factor_message_hash, enroll_secret_code as lib_enroll_secret_code,
        remove_secret_code as lib_remove_secret_code, rotate_secret_code as lib_rotate_secret_code,
        SecretCodeNote, validate_secret_code,
    };

    use crate::authwit::load_alpha_ecdsa_witness;

    global empty_hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN];

    // Storage layout matches production `ObsidionAccountSecretCode` exactly so slot computation
    // agrees — slots are positional in struct order.
    #[storage]
    struct Storage<Context> {
        intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
        secret_codes: Map<Field, SinglePrivateMutable<SecretCodeNote, Context>, Context>,
    }

    ////////////////////////////////////////////////////////////////
    ///////////////// Entrypoint methods (passkey) /////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint(app_payload: AppPayload, fee_method: u8) {
        assert(validate(self.context, app_payload.hash()), "entrypoint validation failed");
        execute_calls(
            self.storage,
            self.context,
            app_payload,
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
    ) {
        let inner_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);
        assert(validate(self.context, inner_hash), "entrypoint_with_intent validation failed");
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            fee_method,
            true,
            intent_hashes,
        );
    }

    ////////////////////////////////////////////////////////////////
    /////////////// Entrypoint methods (secret code) ///////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_secret_code(app_payload: AppPayload, fee_method: u8) {
        assert(
            validate_secret(self.storage, self.context, app_payload.hash()),
            "entrypoint_secret_code validation failed",
        );
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            fee_method,
            false,
            empty_hashes,
        );
    }

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_with_intent_secret_code(
        app_payload: AppPayload,
        fee_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
        let inner_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);
        assert(
            validate_secret(self.storage, self.context, inner_hash),
            "entrypoint_with_intent_secret_code validation failed",
        );
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            fee_method,
            true,
            intent_hashes,
        );
    }

    /// Passkey AND secret code over the same payload; see the production class.
    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_two_factor(app_payload: AppPayload, fee_method: u8) {
        let outer_hash = compute_signed_message_hash(self.context, app_payload.hash());
        assert(
            validate_passkey_at(self.context, outer_hash),
            "entrypoint_two_factor passkey validation failed",
        );
        assert(
            validate_secret_code(
                self.context,
                self.storage.secret_codes,
                compute_second_factor_message_hash(outer_hash),
            ),
            "entrypoint_two_factor secret code validation failed",
        );
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            fee_method,
            false,
            empty_hashes,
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
        fee_method: u8,
        with_authwit: bool,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
        push_tx_nonce_nullifier(context, app_payload.tx_nonce);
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

    /// The K256 key set is committed into the address exactly as the production class commits its
    /// passkey set: the witness set must hash to the instance's `immutables_hash` and the witness
    /// key must be a member. The signed message is the same authwit outer hash the production
    /// class verifies.
    #[contract_library_method]
    fn validate(context: &mut PrivateContext, inner_hash: Field) -> bool {
        let outer_hash = compute_signed_message_hash(context, inner_hash);
        validate_passkey_at(context, outer_hash)
    }

    #[contract_library_method]
    fn validate_passkey_at(context: &mut PrivateContext, outer_hash: Field) -> bool {
        let witness = unsafe { load_alpha_ecdsa_witness(outer_hash) };

        let instance = get_contract_instance(context.this_address());
        assert(
            compute_passkey_set_immutables_hash(witness.passkey_set) == instance.immutables_hash,
            "passkey set does not match the account's committed set",
        );
        assert(
            passkey_set_contains(
                witness.passkey_set,
                compute_passkey_hash(witness.pub_key_x, witness.pub_key_y),
            ),
            "key is not in the account's passkey set",
        );

        verify_ecdsa_k256(
            witness.pub_key_x,
            witness.pub_key_y,
            outer_hash,
            witness.signature,
        )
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

    /// Proof of knowledge of an enrolled secret code over the same outer hash the passkey flow
    /// signs (see `alpha_lib::secret_codes::validate_secret_code`).
    #[contract_library_method]
    fn validate_secret(
        storage: Storage<&mut PrivateContext>,
        context: &mut PrivateContext,
        inner_hash: Field,
    ) -> bool {
        let outer_hash = compute_signed_message_hash(context, inner_hash);
        validate_secret_code(context, storage.secret_codes, outer_hash)
    }

    ////////////////////////////////////////////////////////////////
    //////////////// Secret code management ////////////////////////
    ////////////////////////////////////////////////////////////////

    // Self-calls only: routed through an entrypoint, so they are authorized by whichever
    // enrolled credential (passkey or secret code) validated that entrypoint.

    #[external("private")]
    fn enroll_secret_code(id: Field, commitment: Field, salt: Field) {
        lib_enroll_secret_code(
            self.context,
            self.storage.secret_codes,
            id,
            commitment,
            salt,
        );
    }

    #[external("private")]
    fn rotate_secret_code(id: Field, new_commitment: Field, new_salt: Field) {
        lib_rotate_secret_code(
            self.context,
            self.storage.secret_codes,
            id,
            new_commitment,
            new_salt,
        );
    }

    #[external("private")]
    fn remove_secret_code(id: Field) {
        lib_remove_secret_code(self.context, self.storage.secret_codes, id);
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// External methods ////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        let intents_hash = compute_intents_hash_from_inner_hash(self.context, inner_hash);
        self.storage.intents_hashes.at(intents_hash).get_note();
        IS_VALID_SELECTOR
    }

    /// Authorizes an intent batch without executing any calls, writing the same
    /// `intents_hashes` note as `entrypoint_with_intent`. Deliberately NOT gated on
    /// msg_sender: the expected caller is a sponsoring FPC, and authorization comes
    /// from the user's ECDSA signature over the intents-only hash, bound to this
    /// account, chain id and version like every other signature the account checks.
    #[external("private")]
    fn authorize_intents(intent_hashes: [Field; INTENT_HASHES_LEN]) {
        let inner_hash = compute_intents_only_signature_hash(intent_hashes);
        assert(validate(self.context, inner_hash), "authorize_intents validation failed");

        write_intents_note(self.storage, intent_hashes);
    }

    /// `authorize_intents`, authorized by an enrolled secret code instead of a passkey.
    #[external("private")]
    fn authorize_intents_secret_code(intent_hashes: [Field; INTENT_HASHES_LEN]) {
        let inner_hash = compute_intents_only_signature_hash(intent_hashes);
        assert(
            validate_secret(self.storage, self.context, inner_hash),
            "authorize_intents_secret_code validation failed",
        );

        write_intents_note(self.storage, intent_hashes);
    }

    #[contract_library_method]
    fn write_intents_note(
        storage: Storage<&mut PrivateContext>,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
        let intents_hash = compute_intents_hash(intent_hashes);
        let bool_note = BoolNote { boolean: true };
        storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
            MessageDelivery::onchain_unconstrained(),
        );
    }
}
