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
        oracle::get_contract_instance::get_contract_instance,
        protocol::traits::Hash,
        state_vars::{Map, SinglePrivateImmutable},
    };

    use sha256::sha256_var;

    use alpha_lib::utils::{
        compute_combined_payloads_and_intents_hash, compute_intents_hash,
        compute_intents_hash_from_inner_hash, compute_intents_only_signature_hash,
        compute_signed_message_hash, handle_cancel_fee, INTENT_HASHES_LEN,
        push_tx_nullifier_if_cancellable, set_as_fee_payer, verify_master_key_ownership,
    };

    use alpha_lib::keys::compute_key_commitment;
    use alpha_lib::notes::BoolNote;
    use alpha_lib::payloads::AppPayload;

    use crate::authwit::load_alpha_ecdsa_witness;

    global empty_hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN];

    #[storage]
    struct Storage<Context> {
        intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
    }

    ////////////////////////////////////////////////////////////////
    /////////////////////// Entrypoint methods /////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint(app_payload: AppPayload, fee_method: u8, cancellable: bool) {
        assert(validate(self.context, app_payload.hash()), "entrypoint validation failed");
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
        let inner_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);
        assert(validate(self.context, inner_hash), "entrypoint_with_intent validation failed");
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

    /// The K256 key is committed into the address exactly as the production class commits its
    /// passkey: the witness key must hash to the instance's `immutables_hash`. The signed message
    /// is the same authwit outer hash the production class verifies.
    #[contract_library_method]
    fn validate(context: &mut PrivateContext, inner_hash: Field) -> bool {
        let outer_hash = compute_signed_message_hash(context, inner_hash);
        let witness = unsafe { load_alpha_ecdsa_witness(outer_hash) };

        let instance = get_contract_instance(context.this_address());
        assert(
            compute_key_commitment(witness.pub_key_x, witness.pub_key_y) == instance.immutables_hash,
            "key does not match the account's committed key",
        );

        verify_ecdsa_k256(witness.pub_key_x, witness.pub_key_y, outer_hash, witness.signature)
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

        let intents_hash = compute_intents_hash(intent_hashes);
        let bool_note = BoolNote { boolean: true };
        self.storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
            MessageDelivery::onchain_unconstrained(),
        );
    }

    /// Cancel an in-flight cancellable tx by burning its `tx_nonce`.
    ///
    /// Mirrors `entrypoint_cancel` in the production `alpha_account` variant
    /// so the K256 test variant covers the same cancel flow as the WebAuthn
    /// production variant. Authenticated by master-key knowledge -- lets a
    /// user cancel from any client that holds the master secret keys without
    /// requiring the original passkey.
    ///
    /// Emits the SAME nullifier as a regular `entrypoint{,_with_intent}` call
    /// with `cancellable=true`: `poseidon2_hash_with_separator([tx_nonce],
    /// DOM_SEP__TX_NULLIFIER)`. This collision is load-bearing -- if the
    /// original tx mines first, this cancel reverts; if this cancel mines
    /// first, the original can never mine.
    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_cancel(
        fee_call: FunctionCall,
        tx_nonce: Field,
        ovsk_m_hi: Field,
        ovsk_m_lo: Field,
        tsk_m_hi: Field,
        tsk_m_lo: Field,
    ) {
        handle_cancel_fee(self.context, self.address, fee_call);
        verify_master_key_ownership(self.address, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo);
        push_tx_nullifier_if_cancellable(self.context, true, tx_nonce);
    }
}
