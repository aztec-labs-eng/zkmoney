use aztec::macros::aztec;
mod authwit;
mod webauthn;

/// `ObsidionAccountAlpha` plus revocable secret-code credentials.
///
/// The passkey surface (`entrypoint`, `entrypoint_with_intent`, `authorize_intents`,
/// `verify_private_authwit`) is the alpha account's, verbatim: the passkey set stays committed
/// into the address through `immutables_hash`, so passkey proving cost and the SDK wire format
/// are unchanged. Each passkey function has a `_secret_code` counterpart whose validation is a
/// zero-knowledge proof of knowledge of an enrolled secret (`alpha_lib::secret_codes`) instead
/// of a WebAuthn signature — the schemes live in separate entrypoints so neither pays the
/// other's circuit.
#[aztec]
pub contract ObsidionAccountSecretCode {
    use aztec::{
        authwit::auth::IS_VALID_SELECTOR,
        context::PrivateContext,
        macros::{functions::{allow_phase_change, external, view}, storage::storage},
        messages::delivery::MessageDelivery,
        oracle::get_contract_instance::get_contract_instance,
        protocol::traits::Hash,
        state_vars::{Map, SinglePrivateImmutable, SinglePrivateMutable},
    };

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

    use crate::authwit::load_alpha_webauthn_witness;
    use crate::webauthn::verify_webauthn_p256;

    global empty_hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN];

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

    /// Passkey AND secret code over the same payload: the passkey witness is looked up by the
    /// outer hash and the secret-code witness by its domain-separated second-factor hash, so one
    /// user action produces two independent credentials checks. The wallet can route actions it
    /// deems high-value through this entrypoint.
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

    /// The passkey set is committed into the address: the instance's `immutables_hash` is the
    /// hash of the set, so the witness carries the set and its key must be a member before the
    /// signature is verified. The challenge is the authwit outer hash: `inner_hash` bound to
    /// this account, chain id and rollup version.
    #[contract_library_method]
    fn validate(context: &mut PrivateContext, inner_hash: Field) -> bool {
        let outer_hash = compute_signed_message_hash(context, inner_hash);
        validate_passkey_at(context, outer_hash)
    }

    #[contract_library_method]
    fn validate_passkey_at(context: &mut PrivateContext, outer_hash: Field) -> bool {
        let witness = unsafe { load_alpha_webauthn_witness(outer_hash) };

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

    /// Intent authorization is by membership in `storage.intents_hashes` only.
    ///
    /// The note at `intents_hash(inner_hash)` is populated by the with-intent entrypoints'
    /// `execute_calls` from the `intent_hashes` argument, which is itself bound by the user's
    /// combined-payload credential verified in `validate` / `validate_secret`. Per-intent witness
    /// bytes are NOT read on this path — the SDK-side `ObsidionAccount.createAuthWit`
    /// (`packages/sdk/src/obsidion/alpha/account/ObsidionAccount.ts`) deliberately returns a
    /// witness-less `AuthWitness` for intent shapes; no signing call happens for per-call
    /// authwits.
    ///
    /// INVARIANT for future Noir contributors: any callee that consumes this account's intent
    /// authorization MUST go through `assert_inner_hash_valid_authwit` (in aztec-nr) so the
    /// protocol's replay-protection nullifier (`poseidon2(account_address, inner_hash)`) is
    /// emitted on the consumer side. Skipping that path would make `storage.intents_hashes`
    /// reusable across transactions and is a behavior-breaking change vs. this SDK's
    /// witness-less authwit design.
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
    /// from the user's WebAuthn signature over the intents-only hash, bound to this
    /// account, chain id and version like every other signature the account checks.
    #[external("private")]
    fn authorize_intents(intent_hashes: [Field; INTENT_HASHES_LEN]) {
        let inner_hash = compute_intents_only_signature_hash(intent_hashes);
        assert(validate(self.context, inner_hash), "authorize_intents validation failed");

        write_intents_note(self.storage, intent_hashes);
    }

    /// `authorize_intents`, authorized by an enrolled secret code instead of a passkey. The
    /// secret's one-time use nullifier covers the intents-only message, so the same batch cannot
    /// be re-authorized with the same proof; the note initialization backstops it.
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
