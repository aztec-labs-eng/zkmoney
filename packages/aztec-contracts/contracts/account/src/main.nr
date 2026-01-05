use dep::aztec::macros::aztec;
mod account_actions;
mod app_payload;
mod bool_note;
mod recovery_payload;

pub struct LazyModeStatus {
    UN_INITIALIZED: u8,
    INITIALIZED: u8,
    NULLIFIED: u8,
}

pub struct AuthenticatorStatus {
    DISABLED: u8,
    ENABLED: u8,
    NULLIFIED: u8,
}

pub global LAZY_MODE_STATUS: LazyModeStatus = LazyModeStatus {
    UN_INITIALIZED: 0,
    INITIALIZED: 1,
    NULLIFIED: 2,
};

pub global AUTHENTICATOR_STATUS: AuthenticatorStatus = AuthenticatorStatus {
    DISABLED: 0,
    ENABLED: 1,
    NULLIFIED: 2,
};

#[aztec]
pub contract ObsidionAccount {
    use dep::aztec::{
        authwit::{auth::IS_VALID_SELECTOR},
        context::{PrivateContext, note_hash_read::NoteHashRead},
        macros::{functions::{external, view, only_self, nophasecheck}, storage::storage},
        messages::message_delivery::MessageDelivery,
        note::{
            note_getter::get_note,
            lifecycle::destroy_note_unsafe,
            retrieved_note::RetrievedNote,
        },
        oracle::{
            debug_log::{debug_log, debug_log_format},
            notes::set_sender_for_tags, 
        },
        protocol_types::{
            address::AztecAddress,
            constants::{GENERATOR_INDEX__TX_NULLIFIER},
            hash::poseidon2_hash_with_separator,
            traits::{ToField},
            traits::Hash,
        },
        state_vars::{Map, SinglePrivateImmutable, state_variable::StateVariable},
    };

    use dep::obsidion_authwit::{ObsidionAuthWitness, get_obsidion_auth_witness};
    use dep::authenticator_interface::Authenticator;

    use crate::account_actions::{
        AccountActions,
        AccountActionsLazy,
        compute_intents_hash,
        compute_intents_hash_from_inner_hash,
        compute_combined_payloads_and_intents_hash,
        set_as_fee_payer,
        INTENT_HASHES_LEN
    };

    use crate::bool_note::{BoolNote, is_note_nullified};
    use crate::app_payload::AppPayload;
    use crate::recovery_payload::RecoveryPayload;
    use crate::{LAZY_MODE_STATUS, AUTHENTICATOR_STATUS};
 
    #[storage]
    struct Storage<Context> {
        /// Tracks which authenticators are enabled for this account.
        /// Key: authenticator address (as Field). Value: BoolNote with boolean=true if enabled.
        /// "Disable" = nullify the note (no separate disabled flag).
        enabled_authenticators: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
        /// Tracks whether lazy mode is active. Must be initialized on first lazy tx.
        /// "Disable lazy mode" = nullify this note.
        lazy_mode_enabled: SinglePrivateImmutable<BoolNote, Context>,
        /// Stores committed `intents_hash` values for verify_private_authwit validation.
        /// 
        /// ## Purpose
        /// 
        /// When `entrypoint_with_intent{,_lazy}` runs, the user signs a *single* `outer_hash`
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
    /////////////////////// Entrypoint methods /////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[nophasecheck]
    fn entrypoint(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint...");

        set_sender(self.address);

        let actions = AccountActions::init(self.context, app_payload.hash(), is_valid_impl);
        let (after_setup, _witness) = actions._entrypoint(app_payload, fee_payment_method, cancellable);

        let hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN]; // empty intent hashes
        execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, false, hashes);

        debug_log("entrypoint done!");
    }    

    /// Lazy validation entrypoint.
    /// 
    /// ## Parameters
    /// - `init_lazy`: If true, initializes `lazy_mode_enabled` (first lazy tx only).
    ///   Subsequent lazy txs must pass false (reads existing note).
    #[external("private")]
    #[nophasecheck]
    fn entrypoint_lazy(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool, init_lazy: bool) {
        debug_log("[ObsidionAccount] entrypoint_lazy...");

        set_sender(self.address);

        // Check/init lazy mode
        assert_lazy_mode_enabled(self.storage, init_lazy);

        let actions_lazy = AccountActionsLazy::init(self.context, app_payload.hash());
        let (after_setup, _witness) = actions_lazy._entrypoint(app_payload, fee_payment_method, cancellable);

        let hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN]; // empty intent hashes
        execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, false, hashes);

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
        fee_payment_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent...");

        set_sender(self.address);

        // 1. Compute outer_hash binding the payload and all intents together
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);

        // Non-lazy: verify signature BEFORE executing payload
        let actions = AccountActions::init(self.context, outer_hash, is_valid_impl);
        let (after_setup, _witness) = actions._entrypoint(app_payload, fee_payment_method, cancellable);

        execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, true, intent_hashes);

        debug_log("entrypoint_with_intent done !");
    }

    /// Lazy variant of entrypoint_with_intent.
    /// 
    /// ## Parameters
    /// - `init_lazy`: If true, initializes `lazy_mode_enabled` (first lazy tx only).
    #[external("private")]
    #[nophasecheck]
    fn entrypoint_with_intent_lazy(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
        init_lazy: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent_lazy...");

        set_sender(self.address);

        // Check/init lazy mode
        assert_lazy_mode_enabled(self.storage, init_lazy);

        // 1. Compute outer_hash binding the payload and all intents together
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);

        let actions_lazy = AccountActionsLazy::init(self.context, outer_hash);
        let (after_setup, _witness) = actions_lazy._entrypoint(app_payload, fee_payment_method, cancellable);

        execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, true, intent_hashes);

        debug_log("entrypoint_with_intent_lazy done !");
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
        after_setup: bool,
        with_authwit: bool,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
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

        if cancellable {
           let tx_nullifier = poseidon2_hash_with_separator([app_payload.tx_nonce], GENERATOR_INDEX__TX_NULLIFIER);
           context.push_nullifier(tx_nullifier);
        }
    }

    /// Execute after_setup logic.
    /// 
    /// After the private control-plane refactor, this method ONLY commits `intents_hash`
    /// for authwit support. All control-plane checks (authenticator enabled, pubkey not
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

    /// Checks/initializes lazy mode.
    /// 
    /// If `init_lazy` is true, initializes the `lazy_mode_enabled` note (first lazy tx).
    /// Otherwise, reads the note and asserts it exists and is true.
    /// We don't like this cuz circuit has to prove both branch regardless of the init_lazy value, costing abt 10k gate.
    #[contract_library_method]
    fn assert_lazy_mode_enabled(storage: Storage<&mut PrivateContext>, init_lazy: bool) {
        if init_lazy {
            // First lazy tx: initialize the note
            let bool_note = BoolNote { boolean: true };
            storage.lazy_mode_enabled.initialize(bool_note).deliver(
                MessageDelivery.UNCONSTRAINED_ONCHAIN,
            );
        } else {
            // Subsequent lazy txs: verify note exists
            // Fail if note has been either non-existent or nullified.
            storage.lazy_mode_enabled.get_note();
        }
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field, witness: ObsidionAuthWitness) -> bool {
        debug_log("[ObsidionAccount] is_valid_impl...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let storage = Storage::init(context);

        // Use authenticator address directly as key (no hashing needed for private state)
        let key = witness.authmod_address.to_field();

        // Check if authenticator is enabled. Fails if note doesn't exist (not enabled or disabled).
        let is_enabled = storage.enabled_authenticators.at(key).get_note().boolean;
        assert(is_enabled, "authenticator not enabled");

        Authenticator::at(witness.authmod_address).validate(outer_hash).call(context)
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

        IS_VALID_SELECTOR
    }

    /// Enable an authenticator for this account.
    /// Can only be called by the account itself.
    #[external("private")]
    fn enable_authenticator(authenticator: AztecAddress) {
        assert(self.context.msg_sender().unwrap() == self.address, "only self can enable authenticator");
        // Use authenticator address directly as key
        let key = authenticator.to_field();
        
        // TODO: only allow trusted authenticators to be enabled. We may need an auth mod registry to exist.
        let bool_note = BoolNote { boolean: true };
        self.storage.enabled_authenticators.at(key).initialize(bool_note).deliver(
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );
    }

    /// Disable an authenticator by nullifying its enabled note.
    /// Can only be called by the account itself.
    /// 
    /// Note: This is irreversible. Once disabled, the authenticator cannot be re-enabled
    /// at the same "slot". To use the authenticator again, you'd need a different mechanism
    /// (e.g., version/index in the key).
    #[external("private")]
    fn disable_authenticator(authenticator: AztecAddress) {
        assert(self.context.msg_sender().unwrap() == self.address, "only self can disable authenticator");

        let key = authenticator.to_field();
        let storage_slot = self.storage.enabled_authenticators.at(key).get_storage_slot();
        
        let (retrieved_note, note_hash_for_read_request): (RetrievedNote<BoolNote>, NoteHashRead)
            = get_note(self.context, Option::none(), storage_slot);
        
        // Nullify the note (emits a nullifier)
        destroy_note_unsafe(self.context, retrieved_note, note_hash_for_read_request);
    }

    /// Disable lazy mode by nullifying the `lazy_mode_enabled` note.
    /// Can only be called by the account itself.
    /// 
    /// After calling this, all lazy entrypoints will fail.
    /// Note: This is irreversible.
    #[external("private")]
    fn disable_lazy_mode() {
        assert(self.context.msg_sender().unwrap() == self.address, "only self can disable lazy mode");

        let storage_slot = self.storage.lazy_mode_enabled.get_storage_slot();
        
        let (retrieved_note, note_hash_for_read_request): (RetrievedNote<BoolNote>, NoteHashRead)
            = get_note(self.context, Option::none(), storage_slot);
        
        // Nullify the note (emits a nullifier)
        destroy_note_unsafe(self.context, retrieved_note, note_hash_for_read_request);
    }

    ////////////////////////////////////////////////////////////////
    ///////////////////////// View methods /////////////////////////
    ////////////////////////////////////////////////////////////////


    #[external("utility")]
    unconstrained fn get_authenticator_status(authenticator: AztecAddress) -> pub u8 {
        let key = authenticator.to_field();
        let mut authenticator_status = AUTHENTICATOR_STATUS.DISABLED;
        if (self.storage.enabled_authenticators.at(key).is_initialized()) {
            let storage_slot = self.storage.enabled_authenticators.at(key).get_storage_slot();
            let nullifier_exists = is_note_nullified(storage_slot, self.address);
            if (nullifier_exists) {
                authenticator_status = AUTHENTICATOR_STATUS.NULLIFIED;
            } else {
                authenticator_status = AUTHENTICATOR_STATUS.ENABLED;
            }
        }

        authenticator_status
    }


    #[external("utility")]
    unconstrained fn get_lazy_mode_status() -> pub u8 {
        let mut lazy_mode_status = LAZY_MODE_STATUS.UN_INITIALIZED;
        if (self.storage.lazy_mode_enabled.is_initialized()) {
            let storage_slot = self.storage.lazy_mode_enabled.get_storage_slot();
            let nullifier_exists = is_note_nullified(storage_slot, self.address);
            if (nullifier_exists) {
                lazy_mode_status = LAZY_MODE_STATUS.NULLIFIED;
            } else {
                lazy_mode_status = LAZY_MODE_STATUS.INITIALIZED;
            }
        }
        debug_log_format("get_lazy_mode_status.lazy_mode_status: {}", [lazy_mode_status as Field]);
        lazy_mode_status
    }


    ////////////////////////////////////////////////////////////////
    /////////////////////// Helper methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    // NOTE: this must be at the beginning of entrypoint methods, otherwise it fails with an error below
    // "Assertion failed: Sender for tags is not set when emitting a private log. Set it by calling `set_sender_for_tags(...)"
    #[contract_library_method]
    fn set_sender(account: AztecAddress) {
        // Safety: set_sender_for_tags is used to set the sender for note tagging
        unsafe { set_sender_for_tags(account) };
    }


    ////////////////////////////////////////////////////////////////
    /////////////////////// Recovery methods ///////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[nophasecheck]
    fn entrypoint_propose_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
        let (recovery_module_address, is_first_call_setup) = lib_entrypoint_recovery(self.context, self.storage, recovery_payload, fee_payment_method, cancellable);
        recovery_payload.propose_recovery(self.context, recovery_module_address, is_first_call_setup);
    }

    #[external("private")]
    #[nophasecheck]
    fn entrypoint_execute_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
        let (recovery_module_address, is_first_call_setup) = lib_entrypoint_recovery(self.context, self.storage, recovery_payload, fee_payment_method, cancellable);
        recovery_payload.execute_recovery(self.context, recovery_module_address, is_first_call_setup, self.address);
    }

    ////////////////////////////////////////////////////////////////
    //////////////////// Recovery helper methods ///////////////////
    ////////////////////////////////////////////////////////////////

    #[contract_library_method]
    fn lib_entrypoint_recovery(context: &mut PrivateContext, storage: Storage<&mut PrivateContext>, recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) -> (AztecAddress, bool) {
        let this_address = context.this_address();
        set_sender(this_address);

        let is_first_call_setup = set_as_fee_payer(context, fee_payment_method);

        if cancellable {
            let tx_nullifier = poseidon2_hash_with_separator(
                [recovery_payload.tx_nonce],
                GENERATOR_INDEX__TX_NULLIFIER,
            );
            context.push_nullifier(tx_nullifier);
        }

        // validation goes here
        let witness: ObsidionAuthWitness = unsafe { get_obsidion_auth_witness(recovery_payload.hash()) };
        let recovery_module_address = witness.authmod_address;
        let key = recovery_module_address.to_field();

        // 1. check if recovery module is installed
        let is_enabled = storage.enabled_authenticators.at(key).get_note().boolean;
        assert(is_enabled, "authenticator not enabled");

        (recovery_module_address, is_first_call_setup)
    }
}


