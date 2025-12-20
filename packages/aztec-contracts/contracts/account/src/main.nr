use dep::aztec::macros::aztec;
mod account_actions;
mod app_payload;
mod bool_note;

pub global AUTHENTICATOR_ID_DOMAIN_SEPARATOR: Field = 0; // keccak256("obsidion_account");

#[aztec]
pub contract ObsidionAccount {
    use dep::aztec::{
        authwit::{auth::IS_VALID_SELECTOR},
        context::PrivateContext,
        macros::{functions::{external, internal, view}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::{
            debug_log::{debug_log, debug_log_format},
            notes::set_sender_for_tags,
        },
        protocol_types::{
            address::AztecAddress,
            constants::{GENERATOR_INDEX__COMBINED_PAYLOAD, GENERATOR_INDEX__TX_NULLIFIER},
            hash::poseidon2_hash_with_separator,
            traits::{Hash, ToField},
        },
        state_vars::{Map, PrivateImmutable, PublicMutable},
    };

    use dep::obsidion_authwit::{ObsidionAuthWitness};
    use dep::authenticator_interface::Authenticator;

    use crate::account_actions::{
        AccountActions,
        AccountActionsLazy,
        compute_meta_intents_hash,
        compute_meta_intents_hash_from_inner_hash,
        compute_meta_payloads_hash,
        computed_combined_payload_hash,
    };
    use crate::bool_note::BoolNote;
    use crate::AUTHENTICATOR_ID_DOMAIN_SEPARATOR;
    use crate::app_payload::AppPayload;
 
    #[storage]
    struct Storage<Context> {
        enabled_authenticators: Map<Field, PrivateImmutable<BoolNote, Context>, Context>,
        disabled_authenticators: Map<Field, PublicMutable<bool, Context>, Context>,
        /// Stores committed meta_payloads_hashes for verify_private_authwit validation.
        /// 
        /// ## Purpose
        /// 
        /// When entrypoint_with_intent commits a meta_payloads_hash here, verify_private_authwit
        /// can later check that the intent was authorized as part of this transaction.
        /// 
        /// ## Security: Partial Replay Resistance
        /// 
        /// If a malicious upgraded contract tries to call verify_private_authwit with an old
        /// authorization, the attack fails due to **private state isolation**:
        /// - These notes are encrypted with the owner's viewing key
        /// - An attacker's PXE cannot read them -> get_note() fails
        /// 
        /// Note: Full tx replay is not a concern (protocol tx_nonce + signing key required).
        meta_intents_hashes: Map<Field, PrivateImmutable<BoolNote, Context>, Context>,
    }

    #[contract_library_method]
    fn execute_calls(
        storage: Storage<&mut PrivateContext>,
        context: &mut PrivateContext, 
        app_payload: AppPayload, 
        cancellable: bool,
        is_first_call_setup: bool, 
        with_authwit: bool, 
        is_lazy_validation: bool,
        witness: ObsidionAuthWitness,
        intent_hashes: [Field; 4],
    ) {
        if is_first_call_setup {
            app_payload.execute_setup_call(context);
            after_setup(storage, context, witness, is_lazy_validation, with_authwit, intent_hashes);
            app_payload.execute_calls_app_phase(context);
        } else {
            app_payload.execute_calls(context);
            after_setup(storage, context, witness, is_lazy_validation, with_authwit, intent_hashes);
        }

        if cancellable {
           let tx_nullifier = poseidon2_hash_with_separator([app_payload.tx_nonce], GENERATOR_INDEX__TX_NULLIFIER);
           context.push_nullifier(tx_nullifier);
        }
    }

    #[contract_library_method]
    fn after_setup(
        storage: Storage<&mut PrivateContext>,
        context: &mut PrivateContext, 
        witness: ObsidionAuthWitness, 
        is_lazy_validation: bool, 
        with_authwit: bool, 
        intent_hashes: [Field; 4],
    ) {
        let this_address = context.this_address();
        let signing_pubkey_id = witness.get_signing_pubkey_id(this_address);
        Authenticator::at(witness.authmod_address).assert_pubkey_not_nullified(signing_pubkey_id).enqueue_incognito(context);

        if is_lazy_validation {
            let authenticator_id = get_authenticator_id(this_address, witness.authmod_address);
            ObsidionAccount::at(this_address)._assert_authenticator_enabled(authenticator_id).enqueue(context);
        }

        if with_authwit {
            let meta_intents_hash = compute_meta_intents_hash(intent_hashes);
            debug_log_format("entrypoint_with_intent_lazy.meta_intents_hash: {}", [meta_intents_hash]);

            let bool_note = BoolNote::new(true, this_address);
            storage.meta_intents_hashes.at(meta_intents_hash).initialize(bool_note).emit(
                this_address,
                MessageDelivery.UNCONSTRAINED_ONCHAIN,
            );
        }
    }

    #[external("private")]
    fn entrypoint(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint...");

        set_sender(context.this_address());

        let combined_payload_hash = computed_combined_payload_hash(app_payload);
        let actions = AccountActions::init(&mut context, combined_payload_hash, is_valid_impl);
        let (is_first_call_setup, witness) = actions._entrypoint(app_payload, fee_payment_method, cancellable);

        let empty_intent_hashes: [Field; 4] = [0; 4];
        execute_calls(
            storage,
            &mut context, 
            app_payload, 
            cancellable, 
            is_first_call_setup, 
            false, 
            false, 
            witness, 
            empty_intent_hashes
        );

        debug_log("entrypoint done!");
    }

    #[external("private")]
    fn entrypoint_lazy(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint_lazy...");

        set_sender(context.this_address());

        let combined_payload_hash = computed_combined_payload_hash(app_payload);
        let actions_lazy = AccountActionsLazy::init(&mut context, combined_payload_hash);
        let (is_first_call_setup, witness) = actions_lazy._entrypoint(app_payload, fee_payment_method, cancellable);

      let empty_intent_hashes: [Field; 4] = [0; 4];
        execute_calls(
            storage,
            &mut context, 
            app_payload, 
            cancellable, 
            is_first_call_setup, 
            false, 
            true, 
            witness, 
            empty_intent_hashes
        );

        debug_log("entrypoint_lazy done !");
    }

    /// Account entrypoint with authwit (authorization witness) support.
    /// 
    /// Use this entrypoint when executing transactions that include calls to contracts
    /// requiring authorization (e.g., token transfers where the token contract calls
    /// verify_private_authwit to verify the account approved the transfer).
    /// 
    /// ## Flow
    /// 
    /// 1. Compute meta_payloads_hash binding app_payload + all intent_hashes
    /// 2. Commit meta_payloads_hash to storage (for verify_private_authwit to check)
    /// 3. Verify user's signature on meta_payloads_hash
    /// 4. Execute app_payload calls (which may call verify_private_authwit)
    /// 
    /// ## Parameters
    /// 
    /// - `intent_hashes`: Up to 4 authwit message hashes that this tx authorizes.
    ///   Each is a hash of (consumer, chain_id, version, inner_hash).
    ///   Unused slots should be 0.
    #[external("private")]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent...");

        set_sender(context.this_address());

        // 1. Compute meta_payloads_hash binding the payload and all intents together
        let meta_payloads_hash = compute_meta_payloads_hash(app_payload, intent_hashes);

        // Non-lazy: verify signature BEFORE executing payload
        let actions = AccountActions::init(&mut context, meta_payloads_hash, is_valid_impl);
        let (is_first_call_setup, witness) = actions._entrypoint(app_payload, fee_payment_method, cancellable);

        execute_calls(
            storage,
            &mut context, 
            app_payload, 
            cancellable, 
            is_first_call_setup, 
            true, 
            false, 
            witness, 
            intent_hashes
        );

        debug_log("entrypoint_with_intent done !");
    }

    /// Lazy validation variant of entrypoint_with_intent.
    /// 
    /// Same as entrypoint_with_intent, but signature verification happens AFTER
    /// payload execution. This is useful for scenarios where the signing key
    /// needs to be derived from information only available during execution.
    #[external("private")]
    fn entrypoint_with_intent_lazy(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent_lazy...");

        set_sender(context.this_address());

        // 1. Compute meta_payloads_hash binding the payload and all intents together
        let meta_payloads_hash = compute_meta_payloads_hash(app_payload, intent_hashes);

        // Lazy: validate AFTER executing payload
        let actions_lazy = AccountActionsLazy::init(&mut context, meta_payloads_hash);
        let (is_first_call_setup, witness) = actions_lazy._entrypoint(app_payload, fee_payment_method, cancellable);

        execute_calls(
            storage,
            &mut context, 
            app_payload, 
            cancellable, 
            is_first_call_setup, 
            true, 
            true, 
            witness, 
            intent_hashes
        );

        debug_log("entrypoint_with_intent_lazy done !");
    }

    /// Internal helper for entrypoint_with_intent and entrypoint_with_intent_lazy.
    /// 
    /// ## Design Rationale: Single-Signature Authorization
    /// 
    /// The meta_payloads_hash combines app_payload and intent_hashes so users only need
    /// to sign ONCE instead of signing separately for the transaction and each authwit.
    /// 
    /// `meta_payloads_hash = H(is_lazy_flag, app_payload.hash(), intent_hashes[0..4])`
    /// 
    /// This function commits the hash to storage BEFORE payload execution, so
    /// verify_private_authwit can later validate that intents were authorized.
    /// 
    /// ## Security: Partial Replay Resistance
    /// 
    /// If a malicious upgraded contract calls verify_private_authwit with old authorization:
    /// - The storage check requires reading `meta_intents_hashes`
    /// - These notes are encrypted with the victim's viewing key (private state)
    /// - Attacker's PXE doesn't have victim's notes -> get_note() fails
    /// - Additional layer: spending assets requires victim's nullifier key
    /// 
    /// Note: Full tx replay is not a concern (protocol tx_nonce + signing key required).
    // #[contract_library_method]
    // fn _entrypoint_with_intent(context: &mut PrivateContext, storage: Storage<&mut PrivateContext>, app_payload: AppPayload, intent_hashes: [Field; 4], is_lazy: bool) -> Field {

    //     let this_address = context.this_address();
    //     set_sender(this_address);

    //     // 1. Compute meta_payloads_hash binding the payload and all intents together
    //     let meta_intents_hash = compute_meta_intents_hash(intent_hashes);
    //     debug_log_format("entrypoint_with_intent_lazy.meta_intents_hash: {}", [meta_intents_hash]);

    //     // 2. Pre-commit to storage for verify_private_authwit() to validate against.
    //     // This runs in the setup phase (non-revertible), ensuring the commitment exists
    //     // before any app-phase calls to verify_private_authwit occur.
    //     // 
    //     // PrivateImmutable provides replay protection: same meta_payloads_hash cannot be
    //     // re-initialized, so the same transaction cannot be replayed.
    //     let bool_note = BoolNote::new(true, this_address);
    //     storage.meta_intents_hashes.at(meta_intents_hash).initialize(bool_note).emit(
    //         this_address,
    //         MessageDelivery.UNCONSTRAINED_ONCHAIN,
    //     );

    //     meta_intents_hash
    // }

    /// Verifies that the caller (msg_sender) is authorized to perform the action specified by `inner_hash`.
    /// 
    /// ## How It Works
    /// 
    /// This function acts as an approval checker for external contracts (similar to ERC20 approval).
    /// When a contract (e.g., Token) needs to verify authorization, it calls this function.
    /// 
    /// 1. Computes `message_hash = H(msg_sender, chain_id, version, inner_hash)` 
    /// 2. Loads capsule data and verifies `message_hash` exists (intent was authorized)
    /// 3. Recomputes `meta_payloads_hash` from capsule data
    /// 4. Verifies this hash was committed to storage by _entrypoint_with_intent
    /// 
    /// ## Security: Partial Replay Resistance
    /// 
    /// If a malicious upgraded contract tries to call this with old authorization:
    /// 
    /// - `get_note()` reads from `meta_intents_hashes` (private state)
    /// - These notes are encrypted with the victim's viewing key
    /// - Attacker's PXE doesn't have victim's notes -> get_note() fails
    /// - Even if called during victim's tx, capsule is controlled by entrypoint
    ///   and won't contain old message_hash
    /// - Additional layer: spending assets requires victim's nullifier key
    /// 
    /// ## Why #[view]
    /// 
    /// Protocol spec requires this to be a view function (static call).
    /// Static calls cannot emit nullifiers, but private state isolation provides
    /// sufficient security.
    /// 
    /// @param inner_hash The hash representing the action being authorized
    /// @return IS_VALID_SELECTOR if authorized, reverts otherwise
    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        debug_log("[ObsidionAccount] verify_private_authwit()...");
        
        // Reconstruct meta_payloads_hash from the capsule and inner_hash.
        // This will revert if the message_hash (derived from inner_hash + msg_sender)
        // is not found in the capsule, meaning the intent was never authorized.
        let meta_intents_hash = compute_meta_intents_hash_from_inner_hash(&mut context, inner_hash);
        debug_log_format("verify_private_authwit.meta_intents_hash: {}", [meta_intents_hash]);

        // Verify the meta_payloads_hash was committed by _entrypoint_with_intent.
        // This read will fail if:
        // - The note doesn't exist (never committed), or
        // - The caller's PXE doesn't have access to the note (private state isolation)
        let authwit_exists = storage.meta_intents_hashes.at(meta_intents_hash).get_note();

        // NOTE: get_note() already reverts if note doesn't exist, making this check redundant.
        // Kept for explicit error messaging.
        assert(authwit_exists.boolean, "Meta intents hash not found");

        // Potential additional defense ideas:
        // 1: push_nullifier(meta_payloads_hash) here. ( if aztec team decides to remove view function restriction )
        // 2: read revoked_meta_payloads_hashes storage of DelayedPublicMutable.

        // in attack scenario
        // used meta hash is already here
        // then if note exists, fail
        // then ahh, if not it'll fail. 
        // but the drawback of using delayed pub mut is 1) need deployment and 2) has to deal with delay.

        // push_nullifier outside
        // => doesn't prevent anything in partial replay scneario.
        // non-state-write checks should happen in verify_private_authwit.


        IS_VALID_SELECTOR
    }

    #[external("private")]
    fn enable_authenticator(authenticator: AztecAddress) {
        let this_address = context.this_address();
        assert(
            context.msg_sender().unwrap() == this_address,
            "only obsidion account can enable authenticator",
        );
  
        // TODO: only allow trusted authenticators to be enabled. We may need an auth mod registry to exist.
        let bool_note = BoolNote::new(true, this_address);
        let id = get_authenticator_id(this_address, authenticator);
        storage.enabled_authenticators.at(id).initialize(bool_note).emit(
            this_address,
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );
    }

    // with lazy validation, we can't block validation from going to authenticator w/ this disabled flag.
    // but its fine cuz whether or not lazy validation is disabled will be checked in auth mod side.
    // documentation should clearly states that user should call "uninstall(0)" to disable lazy validation.
    #[external("public")]
    fn disable_authenticator(authenticator: AztecAddress) {
        assert(
            context.msg_sender().unwrap() == context.this_address(),
            "only obsidion account can disable authenticator",
        );
        let id = get_authenticator_id(context.this_address(), authenticator);
        storage.disabled_authenticators.at(id).write(true);
    }

    #[external("public")]
    fn reenable_authenticator(id: Field) {
       assert(
           context.msg_sender().unwrap() == context.this_address(),
           "only obsidion account can reenable authenticator",
       );
       // Just flip the disabled flag back to false
       storage.disabled_authenticators.at(id).write(false);
    }

    #[external("public")]
    #[internal]
    fn _assert_authenticator_enabled(id: Field) {
        let is_disabled = storage.disabled_authenticators.at(id).read();
        assert(!is_disabled, "authenticator is disabled");
    }

    #[external("public")]
    #[view]
    fn is_authenticator_disabled(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(context.this_address(), authenticator);
        storage.disabled_authenticators.at(id).read()
    }

    #[external("utility")]
    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(context.this_address(), authenticator);
        storage.enabled_authenticators.at(id).view_note().boolean
    }


    #[external("utility")]
    unconstrained fn is_authenticator_valid(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(context.this_address(), authenticator);
        let mut is_enabled = false;
        if (storage.enabled_authenticators.at(id).is_initialized()) {
           is_enabled = storage.enabled_authenticators.at(id).view_note().boolean;
        }
        debug_log_format("is_authenticator_valid.is_enabled: {}", [is_enabled as Field]);
        let is_disabled = storage.disabled_authenticators.at(id).read();
        debug_log_format("is_authenticator_valid.is_disabled: {}", [is_disabled as Field]);
        is_enabled & !is_disabled
    }


    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field, witness: ObsidionAuthWitness) -> bool {
        debug_log("[ObsidionAccount] is_valid_impl...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let storage = Storage::init(context);

        let this_address = context.this_address();

        // Load auth witness
        // Safety: witness is validated below by checking authenticator enabled/disabled status and signature
        // let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        // let authmod_address = AztecAddress::from_field(witness[AUTHMOD_ADDRESS_INDEX]);
        // let id = get_authenticator_id(this_address, witness.authmod_address);
        let id = get_authenticator_id(this_address, witness.authmod_address);

        // check if authenticator is enabled. if not, fails
        let is_enabled = storage.enabled_authenticators.at(id).get_note().boolean;
        assert(is_enabled, "authenticator not enabled");

        Authenticator::at(witness.authmod_address).validate(outer_hash).call(context)
    }
    
    #[contract_library_method]
    fn get_authenticator_id(account: AztecAddress, authenticator: AztecAddress) -> Field {
        poseidon2_hash_with_separator(
            [account.to_field(), authenticator.to_field()],
            AUTHENTICATOR_ID_DOMAIN_SEPARATOR,
        )
    }

    // NOTE: this must be at the beggining of entrypoint methods, otherwise it fails with an error below
    // "Assertion failed: Sender for tags is not set when emitting a private log. Set it by calling `set_sender_for_tags(...)"
    #[contract_library_method]
    fn set_sender(account: AztecAddress) {
        // Safety: set_sender_for_tags is used to set the sender for note tagging
        unsafe { set_sender_for_tags(account) };
    }

    // #[external("private")]
    // fn entrypoint_propose_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
    //     let recovery_module_address = lib_encrypoint_recovery(recovery_payload, fee_payment_method, cancellable);
    //     recovery_payload.propose_recovery(context, recovery_module_address);
    // }

    // #[external("private")]
    // fn entrypoint_execute_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
    //     let recovery_module_address = lib_encrypoint_recovery(recovery_payload, fee_payment_method, cancellable);
    //     recovery_payload.execute_recovery(context, context.this_address(), recovery_module_address);
    // }

    // #[contract_library_method]
    // fn lib_encrypoint_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) -> AztecAddress {
    //     unsafe { set_sender_for_tags(context.this_address()) };

    //     let actions = AccountActions::init(&mut context, is_valid_impl);
    //     actions.set_as_fee_payer(fee_payment_method);

    //     if cancellable {
    //         let tx_nullifier = poseidon2_hash_with_separator(
    //             [recovery_payload.tx_nonce],
    //             GENERATOR_INDEX__TX_NULLIFIER,
    //         );
    //         context.push_nullifier(tx_nullifier);
    //     }

    //     // validation goes here
    //     let outer_hash = poseidon2_hash_with_separator([recovery_payload.hash()], GENERATOR_INDEX__COMBINED_PAYLOAD);
    //     let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
    //     let recovery_module_address = AztecAddress::from_field(witness[0]);

    //     // 1. check if recovery module is installed
    //     let is_enabled = storage.enabled_authenticators.at(recovery_module_address).get_note();
    //     assert(is_enabled, "authenticator not enabled");

    //     recovery_module_address
    // }
}
