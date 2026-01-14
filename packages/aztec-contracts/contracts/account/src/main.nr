use dep::aztec::macros::aztec;
mod utils;
mod payloads;
mod notes;

#[aztec]
pub contract ObsidionAccount {
    use dep::aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::function_call::FunctionCall},
        context::{PrivateContext, note_hash_read::NoteHashRead},
        macros::{functions::{external, view, nophasecheck}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::{
            debug_log::{debug_log, debug_log_format},
        },
        protocol_types::{address::AztecAddress, traits::Hash},
        state_vars::{Map, SinglePrivateImmutable},
    };

    use dep::obsidion_authwit::{ObsidionAuthWitness, get_obsidion_auth_witness};
    use dep::module_interface::Module;
    use dep::constants::MODULE_ID;
    use contract_instance_registry::ContractInstanceRegistry;

    use crate::utils::{
        compute_intents_hash,
        compute_intents_hash_from_inner_hash,
        compute_combined_payloads_and_intents_hash,
        set_as_fee_payer,
        get_witness,
        set_sender,
        push_tx_nullifier_if_cancellable,
        INTENT_HASHES_LEN
    };

    use crate::notes::{BoolNote, ModuleNote};
    use crate::payloads::{Payload, AppPayload, RecoveryPayload, DelegatePayload};

    global empty_hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN];

    #[storage]
    struct Storage<Context> {
        /// Tracks which modules are enabled for this account.
        /// Key: module address (as Field). Value: ModuleNote with module_id=module_id if enabled.
        ///
        /// Note: Disabling modules is NOT supported due to fundamental limitations
        /// in private state verification. See private-state-security-analysis.md.
        /// If a module is compromised, users must migrate to a new account.
        enabled_modules: Map<AztecAddress, SinglePrivateImmutable<ModuleNote, Context>, Context>,
        /// Tracks if account has been initialized via setup entrypoint.
        /// Once initialized, setup entrypoints cannot be called again.
        /// Normal entrypoints require this to be initialized.
        is_initialized: SinglePrivateImmutable<BoolNote, Context>,
        /// Stores committed `intents_hash` values for verify_private_authwit validation.
        ///
        /// ## Purpose
        ///
        /// When `entrypoint_with_intent{,_setup}` runs, the user signs a *single* `outer_hash`
        /// (covers app calls + intents). During execution we then commit a `intents_hash`
        /// (hash of the authorized intent hashes) so `verify_private_authwit` can later check
        /// that the caller's `inner_hash` was included in the authorized intents for this tx.
        ///
        /// ## Why commit in app phase (revertible)
        ///
        /// We commit `intents_hash` *after* setup ends (inside `after_setup(...)`), so if
        /// the tx reverts during app logic, this commitment is also reverted. This avoids
        /// leaving behind a "dangling authorization" that could be reused in a later tx.
        ///
        /// Note: One-shot consumption is ultimately enforced by the consuming contract (e.g. token)
        /// emitting an authwit nullifier after a successful static-call check.
        intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
    }

    ////////////////////////////////////////////////////////////////
    ///////////////////////    Upgradeable     /////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    fn upgrade_contract(new_contract_class_id: Field) {

        assert(self.context.msg_sender().unwrap() == self.address, "only self can upgrade contract");

        self.enqueue(ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS).update(
            ContractClassId::from_field(new_contract_class_id),
        ));
    }

    ////////////////////////////////////////////////////////////////
    /////////////////////// Entrypoint methods /////////////////////
    ////////////////////////////////////////////////////////////////

    /// Standard entrypoint for initialized accounts.
    /// Requires the account to be initialized via entrypoint_setup first.
    #[external("private")]
    #[nophasecheck]
    fn entrypoint(app_payload: AppPayload, fee_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint...");

        set_sender(self.address);

        // 1. validate the outer_hash
        assert(validate(self.storage, self.context, app_payload.hash()), "entrypoint validation failed");

        // 2. execute the calls
        execute_calls(self.storage, self.context, app_payload, cancellable, fee_method, false, empty_hashes);

        debug_log("entrypoint done!");
    }

    /// Account entrypoint with authwit (authorization witness) support.
    /// Requires the account to be initialized via entrypoint_setup first.
    ///
    /// Use this entrypoint when executing transactions that include calls to contracts
    /// requiring authorization (e.g., token transfers where the token contract calls
    /// verify_private_authwit to verify the account approved the transfer).
    ///
    /// ## Flow
    ///
    /// 1. Compute `outer_hash = H(app_payload.hash(), intent_hashes...)`
    /// 2. Verify user's signature on outer_hash (single-signature UX)
    /// 3. Execute calls. If the tx contains authwits, we commit `intents_hash` in app phase
    ///    (inside `after_setup(...)`) before any app-phase call that might invoke verify_private_authwit.
    /// 4. External contracts can static-call `verify_private_authwit(inner_hash)` during execution.
    ///
    /// ## Parameters
    ///
    /// - `intent_hashes`: Up to 4 authwit message hashes that this tx authorizes.
    ///   Each is a hash of (consumer, chain_id, version, inner_hash).
    ///   Unused slots should be 0.
    #[external("private")]
    #[nophasecheck]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent...");

        set_sender(self.address);

        // 1. Compute outer_hash binding the payload and all intents together
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);

        // 2. validate the outer_hash
        assert(validate(self.storage, self.context, outer_hash), "entrypoint_with_intent validation failed");

        // 3. execute the calls
        execute_calls(self.storage, self.context, app_payload, cancellable, fee_method, true, intent_hashes);

        debug_log("entrypoint_with_intent done !");
    }

    /// Setup entrypoint - first transaction for new accounts.
    ///
    /// Enables the authenticator and installs the initial pubkey BEFORE validation,
    /// then runs normal validation which succeeds because the notes now exist.
    /// Can only be called once - subsequent calls will fail.
    ///
    /// ## Parameters
    /// - `authenticator_address`: The authenticator module to enable
    /// - `pub_key_x`, `pub_key_y`: The initial public key to install (32 bytes each)
    #[external("private")]
    #[nophasecheck]
    fn entrypoint_setup(
        app_payload: AppPayload,
        fee_method: u8,
        cancellable: bool,
        auth_module_address: AztecAddress,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        debug_log("[ObsidionAccount] entrypoint_setup...");
        set_sender(self.address);

        // 1. Mark as initialized (creates the note)
        // Note: initialize() fails if already initialized (nullifier already exists)
        initialize_account(self.storage);

        // 2. Enable authenticator (creates enabled note)
        _enable_module(self.storage, auth_module_address, MODULE_ID.AUTH);

        // 3. Install + validate in one call (saves ~107k gates vs separate install + validate)
        let is_valid = Module::at(auth_module_address)
            .install_and_validate(pub_key_x, pub_key_y, app_payload.hash())
            .call(self.context);
        assert(is_valid, "entrypoint_setup validation failed");

        // 4. execute the calls
        execute_calls(self.storage, self.context, app_payload, cancellable, fee_method, false, empty_hashes);

        debug_log("entrypoint_setup done!");
    }

    /// Setup entrypoint with authwit support.
    ///
    /// Same as entrypoint_setup but includes intent hash authorization.
    /// Can only be called once - subsequent calls will fail.
    #[external("private")]
    #[nophasecheck]
    fn entrypoint_setup_with_intent(
        app_payload: AppPayload,
        fee_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
        auth_module_address: AztecAddress,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        debug_log("[ObsidionAccount] entrypoint_setup_with_intent...");
        set_sender(self.address);

        // 1. Mark as initialized
        // Note: initialize() fails if already initialized (nullifier already exists)
        initialize_account(self.storage);

        // 2. Enable module (creates enabled note)
        _enable_module(self.storage, auth_module_address, MODULE_ID.AUTH);

        // 3. Compute outer_hash with intents (same as entrypoint_with_intent)
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);

        // 4. Install + validate in one call (saves ~107k gates vs separate install + validate)
        let is_valid = Module::at(auth_module_address)
            .install_and_validate(pub_key_x, pub_key_y, outer_hash)
            .call(self.context);
        assert(is_valid, "entrypoint_setup_with_intent validation failed");

        // 5. execute the calls
        execute_calls(self.storage, self.context, app_payload, cancellable, fee_method, true, intent_hashes);

        debug_log("entrypoint_setup_with_intent done!");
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
        // 1. push tx nullifier if cancellable.
        push_tx_nullifier_if_cancellable(context, cancellable, app_payload.tx_nonce);

        // 2. set as fee payer
        let after_setup = set_as_fee_payer(context, fee_method);

        // 3. execute the calls
        // Execution model:
        // - If `after_setup` is true, the first call in `app_payload` is treated as a setup call
        //   that ends setup (e.g. FPC/FeeJuiceWithClaim). We run it first, then run `after_setup(...)`,
        //   then run the remaining calls in app phase.
        // - Otherwise, we run all calls and then run `after_setup(...)` afterwards.
        if after_setup {
            app_payload.execute_setup_call(context);
            execute_after_setup(storage, with_authwit, intent_hashes);
            app_payload.execute_calls_app_phase(context);
        } else {
            // Mostly FeeJuice case.
            app_payload.execute_calls(context);
            execute_after_setup(storage, with_authwit, intent_hashes);
        }
    }

    /// Execute after_setup logic.
    ///
    /// After the private control-plane refactor, this method ONLY commits `intents_hash`
    /// for authwit support. All control-plane checks (module enabled, pubkey not
    /// nullified) are now done in private during validation.
    #[contract_library_method]
    fn execute_after_setup(
        storage: Storage<&mut PrivateContext>,
        with_authwit: bool,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
        // IMPORTANT: This runs after setup ends. Any writes done here are revertible if app logic reverts.
        if with_authwit {
            let intents_hash = compute_intents_hash(intent_hashes);
            debug_log_format("execute_after_setup.intents_hash: {}", [intents_hash]);

            let bool_note = BoolNote { boolean: true };
            storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
                MessageDelivery.UNCONSTRAINED_ONCHAIN,
            );
        }
    }

    /// Initialize the account by creating the is_initialized note.
    /// Note: This will fail if already initialized because SinglePrivateImmutable
    /// emits a nullifier on initialization - calling twice would create a duplicate nullifier.
    #[contract_library_method]
    fn initialize_account(storage: Storage<&mut PrivateContext>) {
        let bool_note = BoolNote { boolean: true };
        storage.is_initialized.initialize(bool_note).deliver(
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );
    }

    /// Internal helper to enable a module
    #[contract_library_method]
    fn _enable_module(storage: Storage<&mut PrivateContext>, module_address: AztecAddress, module_id: u8) {
        let module_note = ModuleNote { module_id };
        storage.enabled_modules.at(module_address).initialize(module_note).deliver(
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );
    }

    #[contract_library_method]
    fn validate(storage: Storage<&mut PrivateContext>, context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[ObsidionAccount] validate...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let witness = get_witness(outer_hash);

        // Check if authenticator is enabled. Fails if note doesn't exist (not enabled).
        let module_note = storage.enabled_modules.at(witness.module_address).get_note();
        assert(module_note.module_id == MODULE_ID.AUTH, "module not enabled");

        Module::at(witness.module_address).validate(outer_hash).call(context)
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// External methods ////////////////////////
    ////////////////////////////////////////////////////////////////

    /// Verifies that the caller (msg_sender) is authorized to perform the action specified by `inner_hash`.
    ///
    /// ## How It Works
    ///
    /// This function acts as an approval checker for external contracts (similar to ERC20 approval).
    /// When a contract (e.g., Token) needs to verify authorization, it calls this function.
    ///
    /// 1. Computes `message_hash = H(msg_sender, chain_id, version, inner_hash)`
    /// 2. Loads capsule data and verifies `message_hash` exists (intent was authorized)
    /// 3. Computes `intents_hash` from the capsuled intent hashes
    /// 4. Verifies this `intents_hash` was committed in `after_setup(...)`
    ///
    /// ## Security: Partial Replay Resistance
    ///
    /// If a malicious upgraded contract tries to call this with old authorization:
    ///
    /// - `get_note()` reads from `intents_hashes` (private immutable note)
    /// - The note only exists if this tx's execution committed `intents_hash` in `after_setup(...)`
    /// - Re-use across successful txs is prevented by the consuming contract nullifier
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

        // Reconstruct intents_hash from the capsule and inner_hash.
        // This will revert if the message_hash (derived from inner_hash + msg_sender)
        // is not found in the capsule, meaning the intent was never authorized.
        let intents_hash = compute_intents_hash_from_inner_hash(self.context, inner_hash);
        debug_log_format("verify_private_authwit.intents_hash: {}", [intents_hash]);

        // Verify the intents_hash was committed by `after_setup(...)`.
        // This read will fail if:
        // - The note doesn't exist (never committed), or
        // - The caller's PXE doesn't have access to the note (private state access)
        self.storage.intents_hashes.at(intents_hash).get_note();

        // TODO: can push nullifier here, e.g. contedxt.push_nullifier(intents_hash) as defence-in-depth,
        // in case the calling contract doesn't properly push nullifier of inner_hash,
        // which keeps the authwit available for a future tx that user doesn't intend to approve.

        IS_VALID_SELECTOR
    }

    /// Enable a module for this account.
    /// Can only be called by the account itself.
    /// Use this to enable additional modules after initial setup.
    ///
    /// Note: Disabling modules is NOT supported. See private-state-security-analysis.md.
    #[external("private")]
    fn enable_module(module_address: AztecAddress, module_id: u8) {
        assert(self.context.msg_sender().unwrap() == self.address, "only self can enable module");

        // Ensure account is initialized
        self.storage.is_initialized.get_note();

        _enable_module(self.storage, module_address, module_id);
    }

    ////////////////////////////////////////////////////////////////
    ///////////////////////// View methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    /// Check if a module is enabled.
    /// Returns true if enabled, false if not enabled.
    #[external("utility")]
    unconstrained fn get_module_status(module_address: AztecAddress) -> pub bool {
        self.storage.enabled_modules.at(module_address).is_initialized()
    }

    /// Check if the account has been initialized.
    #[external("utility")]
    unconstrained fn get_is_account_initialized() -> pub bool {
        self.storage.is_initialized.is_initialized()
    }

    ////////////////////////////////////////////////////////////////
    ///////////////// Recovery entrypoint methods //////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[nophasecheck]
    fn entrypoint_propose_recovery(recovery_payload: RecoveryPayload, fee_method: u8, cancellable: bool) {
        let (recovery_module_address, is_first_call_setup) = lib_recovery_entrypoint(self.context, self.storage, recovery_payload, fee_method, cancellable);
        recovery_payload.propose_recovery(self.context, recovery_module_address, is_first_call_setup);
    }

    #[external("private")]
    #[nophasecheck]
    fn entrypoint_execute_recovery(recovery_payload: RecoveryPayload, fee_method: u8, cancellable: bool) {
        let (recovery_module_address, is_first_call_setup) = lib_recovery_entrypoint(self.context, self.storage, recovery_payload, fee_method, cancellable);
        let (enable_module, new_module_address) = recovery_payload.execute_recovery(self.context, recovery_module_address, is_first_call_setup, self.address);
        if enable_module {
            _enable_module(self.storage, new_module_address, MODULE_ID.AUTH);
        }
    }

    ////////////////////////////////////////////////////////////////
    //////////////////// Entrypoint helper methods ///////////////////
    ////////////////////////////////////////////////////////////////

    #[contract_library_method]
    fn lib_recovery_entrypoint(context: &mut PrivateContext, storage: Storage<&mut PrivateContext>, payload: Payload, fee_method: u8, cancellable: bool) -> (AztecAddress, bool) {
        set_sender(context.this_address());

        // 1. check if account is initialized
        storage.is_initialized.get_note();

        // 2. get witness
        let witness = get_witness(payload.hash());

        // 3. check if module is enabeld and id is correct
        let module_note = storage.enabled_modules.at(witness.module_address).get_note();
        assert(module_note.module_id == MODULE_ID.RECOVERY, "module id mismatch");

        // 4. push tx nullifier if cancellable
        push_tx_nullifier_if_cancellable(context, cancellable, payload.tx_nonce);

        // 5. set fee payer
        let is_first_call_setup = set_as_fee_payer(context, fee_method);

        (witness.module_address, is_first_call_setup)
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// Delegate methods ////////////////////////
    ////////////////////////////////////////////////////////////////

    // feels like this should have greater restrictions over who can execute
    // cuz unlike recovery mod, this allows for whatever execution
    // mb delegator should have entrypoint to execute the delegate call
    // admin -> delegator -> account?
    #[external("private")]
    fn execute_from_delegator(calls: [FunctionCall; 5]) {
        // 1. check if account is initialized
        self.storage.is_initialized.get_note();

        // 2. check if module is enabeld and id is correct
        let module_note = self.storage.enabled_modules.at(self.context.msg_sender().unwrap()).get_note();
        assert(module_note.module_id == MODULE_ID.DELEGATE, "module id mismatch");

        let delegate_payload = DelegatePayload {
            function_calls: calls,
            tx_nonce: 0,
        };

        delegate_payload.execute_calls(self.context);
    }

}
