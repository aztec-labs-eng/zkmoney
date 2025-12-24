use dep::aztec::macros::aztec;
mod account_actions;
mod app_payload;
mod bool_note;
mod recovery_payload;

pub global AUTHENTICATOR_ID_DOMAIN_SEPARATOR: Field = 0; // keccak256("obsidion_account");

#[aztec]
pub contract ObsidionAccount {
    use dep::aztec::{
        authwit::{auth::IS_VALID_SELECTOR},
        context::PrivateContext,
        macros::{functions::{external, view, only_self, nophasecheck}, storage::storage},
        messages::message_delivery::MessageDelivery,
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
        state_vars::{Map, PrivateImmutable, PublicMutable, Owned},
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
    
    use crate::bool_note::BoolNote;
    use crate::AUTHENTICATOR_ID_DOMAIN_SEPARATOR;
    use crate::app_payload::AppPayload;
    use crate::recovery_payload::RecoveryPayload;
 
    #[storage]
    struct Storage<Context> {
        enabled_authenticators: Map<Field, Owned<PrivateImmutable<BoolNote, Context>, Context>, Context>,
        disabled_authenticators: Map<Field, PublicMutable<bool, Context>, Context>,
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
        intents_hashes: Map<Field, Owned<PrivateImmutable<BoolNote, Context>, Context>, Context>,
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
        let (after_setup, witness) = actions._entrypoint(app_payload, fee_payment_method, cancellable);

        let hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN]; // empty intent hashes
        execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, false, false, witness, hashes);

        debug_log("entrypoint done!");
    }

    #[external("private")]
    #[nophasecheck]
    fn entrypoint_lazy(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint_lazy...");

        set_sender(self.address);

        let actions_lazy = AccountActionsLazy::init(self.context, app_payload.hash());
        let (after_setup, witness) = actions_lazy._entrypoint(app_payload, fee_payment_method, cancellable);

        let hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN]; // empty intent hashes
        execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, false, true, witness, hashes);
        // execute_calls(self, app_payload, cancellable, after_setup, false, true, witness, hashes);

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
        let (after_setup, witness) = actions._entrypoint(app_payload, fee_payment_method, cancellable);

        execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, true, false, witness, intent_hashes);
        // execute_calls(self, app_payload, cancellable, after_setup, true, false, witness, intent_hashes);

        debug_log("entrypoint_with_intent done !");
    }

    /// Lazy variant of entrypoint_with_intent.
    #[external("private")]
    #[nophasecheck]
    fn entrypoint_with_intent_lazy(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent_lazy...");

        set_sender(self.address);

        // 1. Compute outer_hash binding the payload and all intents together
        let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);

        let actions_lazy = AccountActionsLazy::init(self.context, outer_hash);
        let (after_setup, witness) = actions_lazy._entrypoint(app_payload, fee_payment_method, cancellable);

        execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, true, true, witness, intent_hashes);
        // execute_calls(self, app_payload, cancellable, after_setup, true, true, witness, intent_hashes);

        debug_log("entrypoint_with_intent_lazy done !");
    }


    ////////////////////////////////////////////////////////////////
    ///////////////// Entrypoint Helper methods ////////////////////
    ////////////////////////////////////////////////////////////////

    #[contract_library_method]
    fn execute_calls(
        // storage: Storage<&mut PrivateContext>,
        // context: &mut PrivateContext,
        storage: Storage<&mut PrivateContext>,
        context: &mut PrivateContext,
        app_payload: AppPayload,
        cancellable: bool,
        after_setup: bool,
        with_authwit: bool,
        is_lazy_validation: bool,
        witness: ObsidionAuthWitness,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
        // Execution model:
        // - If `after_setup` is true, the first call in `app_payload` is treated as a setup call
        //   that ends setup (e.g. FPC/FeeJuiceWithClaim). We run it first, then run `after_setup(...)`,
        //   then run the remaining calls in app phase.
        // - Otherwise, we run all calls and then run `after_setup(...)` afterwards.
        if after_setup {
            app_payload.execute_setup_call(context);
            execute_after_setup(storage, context, witness, is_lazy_validation, with_authwit, intent_hashes);
            app_payload.execute_calls_app_phase(context);
        } else {
            // Mostly FeeJuice case.
            app_payload.execute_calls(context);
            execute_after_setup(storage, context, witness, is_lazy_validation, with_authwit, intent_hashes);
        }

        if cancellable {
           let tx_nullifier = poseidon2_hash_with_separator([app_payload.tx_nonce], GENERATOR_INDEX__TX_NULLIFIER);
           context.push_nullifier(tx_nullifier);
        }
    }

    // Execute after_setup logic.
    // This is executed after the setup call and before the app phase calls.
    // It commits the intents_hash to storage so that verify_private_authwit can later validate that the intents were authorized.
    #[contract_library_method]
    fn execute_after_setup(
        storage: Storage<&mut PrivateContext>,
        context: &mut PrivateContext,
        witness: ObsidionAuthWitness, 
        is_lazy_validation: bool, 
        with_authwit: bool, 
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {

        let this_address = context.this_address();
        // you always have to check if lazy mode is currently disabled by calling authenticator.
        let signing_pubkey_id = witness.get_signing_pubkey_id(this_address);
        Authenticator::at(witness.authmod_address).assert_pubkey_not_nullified(signing_pubkey_id).enqueue_incognito(context);

        if !is_lazy_validation {

            // Once lazy-mode is enabled, whihc means a new authenticator is installed,
            // we need to assert that the authenticator is enabled.
            let authenticator_id = get_authenticator_id(this_address, witness.authmod_address);
            ObsidionAccount::at(this_address)._assert_authenticator_enabled(authenticator_id).enqueue(context);
        }

        // IMPORTANT: This runs after setup ends. Any writes done here are revertible if app logic reverts.
        if with_authwit {
            let intents_hash = compute_intents_hash(intent_hashes);
            debug_log_format("entrypoint_with_intent_lazy.intents_hash: {}", [intents_hash]);

            let bool_note = BoolNote { boolean: true };
            storage.intents_hashes.at(intents_hash).at(this_address).initialize(bool_note).deliver(
                MessageDelivery.UNCONSTRAINED_ONCHAIN,
            );
        }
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
        let is_enabled = storage.enabled_authenticators.at(id).at(this_address).get_note().boolean;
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
        // This will revert if the message_hash (dezrived from inner_hash + msg_sender)
        // is not found in the capsule, meaning the intent was never authorized.
        let intents_hash = compute_intents_hash_from_inner_hash(self.context, inner_hash);
        debug_log_format("verify_private_authwit.intents_hash: {}", [intents_hash]);

        // Verify the intents_hash was committed by `after_setup(...)`.
        // This read will fail if:
        // - The note doesn't exist (never committed), or
        // - The caller's PXE doesn't have access to the note (private state access)
        self.storage.intents_hashes.at(intents_hash).at(self.address).get_note();

        IS_VALID_SELECTOR
    }

    #[external("private")]
    fn enable_authenticator(authenticator: AztecAddress) {
        assert(
            self.msg_sender().unwrap() == self.address,
            "only obsidion account can enable authenticator",
        );

        // TODO: only allow trusted authenticators to be enabled. We may need an auth mod registry to exist.
        let bool_note = BoolNote {boolean: true};
        let id = get_authenticator_id(self.address, authenticator);
        self.storage.enabled_authenticators.at(id).at(self.address).initialize(bool_note).deliver(
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );
    }

    // with lazy validation, we can't block validation from going to authenticator w/ this disabled flag.
    // but its fine cuz whether or not lazy validation is disabled will be checked in auth mod side.
    // documentation should clearly states that user should call "uninstall(0)" to disable lazy validation.
    #[external("public")]
    fn disable_authenticator(authenticator: AztecAddress) {
        assert(
            self.msg_sender().unwrap() == self.address,
            "only obsidion account can disable authenticator",
        );
        let id = get_authenticator_id(self.address, authenticator);
        self.storage.disabled_authenticators.at(id).write(true);
    }

    #[external("public")]
    fn reenable_authenticator(authenticator_id: Field) {
       assert(
           self.msg_sender().unwrap() == self.address,
           "only obsidion account can reenable authenticator",
       );
       // Just flip the disabled flag back to false
       self.storage.disabled_authenticators.at(authenticator_id).write(false);
    }


    ////////////////////////////////////////////////////////////////
    /////////////////////// Internal methods ///////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("public")]
    #[only_self]
    fn _assert_authenticator_enabled(id: Field) {
        let is_disabled = self.storage.disabled_authenticators.at(id).read();
        assert(!is_disabled, "authenticator is disabled");
    }

    ////////////////////////////////////////////////////////////////
    ///////////////////////// View methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("public")]
    #[view]
    fn is_authenticator_disabled(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(self.address, authenticator);
        self.storage.disabled_authenticators.at(id).read()
    }

    #[external("utility")]
    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(self.address, authenticator);
        let mut is_enabled = false;
        if (self.storage.enabled_authenticators.at(id).at(self.address).is_initialized()) {
            is_enabled = self.storage.enabled_authenticators.at(id).at(self.address).view_note().boolean;
        }
        is_enabled
    }

    // TODO: return enum that tells if authenticator is enabled and not disabled, or enabled but disabled, 
    #[external("utility")]
    unconstrained fn is_authenticator_valid(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(self.address, authenticator);
        let mut is_enabled = false;
        if (self.storage.enabled_authenticators.at(id).at(self.address).is_initialized()) {
           is_enabled = self.storage.enabled_authenticators.at(id).at(self.address).view_note().boolean;
        }
        debug_log_format("is_authenticator_valid.is_enabled: {}", [is_enabled as Field]);
        let is_disabled = self.storage.disabled_authenticators.at(id).read();
        debug_log_format("is_authenticator_valid.is_disabled: {}", [is_disabled as Field]);
        is_enabled & !is_disabled
    }


    ////////////////////////////////////////////////////////////////
    /////////////////////// Helper methods /////////////////////////
    ////////////////////////////////////////////////////////////////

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


    ////////////////////////////////////////////////////////////////
    /////////////////////// Recovery methods ///////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[nophasecheck]
    fn entrypoint_propose_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
        let (recovery_module_address, is_first_call_setup) = lib_encrypoint_recovery(self.context, self.storage, recovery_payload, fee_payment_method, cancellable);
        recovery_payload.propose_recovery(self.context, recovery_module_address, is_first_call_setup);
    }

    #[external("private")]
    #[nophasecheck]
    fn entrypoint_execute_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
        let (recovery_module_address, is_first_call_setup) = lib_encrypoint_recovery(self.context, self.storage, recovery_payload, fee_payment_method, cancellable);
        recovery_payload.execute_recovery(self.context, recovery_module_address, is_first_call_setup, self.address);
    }

    #[contract_library_method]
    fn lib_encrypoint_recovery(context: &mut PrivateContext, storage: Storage<&mut PrivateContext>, recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) -> (AztecAddress, bool) {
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
        let id = get_authenticator_id(this_address, recovery_module_address);

        // 1. check if recovery module is installed
        let is_enabled = storage.enabled_authenticators.at(id).at(this_address).get_note().boolean;
        assert(is_enabled, "authenticator not enabled");

        (recovery_module_address, is_first_call_setup)
    }
}
