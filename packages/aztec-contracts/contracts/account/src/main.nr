use dep::aztec::macros::aztec;
mod account_actions;
mod bool_note;
mod stateless_witness;

// TODO: use DelayedPrivateMutable instead of DelayedPublicMutable in the future.
// TODO: rename stateless to lazy.

#[aztec]
pub contract ObsidionAccount {
    use dep::aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::app::AppPayload},
        context::PrivateContext,
        macros::{functions::{external, internal, view, noinitcheck}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::{
            auth_witness::get_auth_witness,
            debug_log::{debug_log, debug_log_format},
            notes::set_sender_for_tags,
        },
        protocol_types::{address::AztecAddress, traits::FromField},
        state_vars::{DelayedPublicMutable, Map, PrivateImmutable},
    };

    use dep::authenticator_interface::Authenticator;
    use dep::constants::{INSTALL_KEYS_LEN, MAX_WITNESS_LEN, SHARED_MUTABLE_DELAY};
    use dep::parser::{verify_computed_address_from_witness, compute_ecdsa_salt};

    use crate::account_actions::AccountActions;
    use crate::bool_note::BoolNote;
    use crate::stateless_witness::{StatelesshWitness};

    #[storage]
    struct Storage<Context> {
        enabled_authenticators: Map<AztecAddress, DelayedPublicMutable<bool, SHARED_MUTABLE_DELAY, Context>, Context>,
        stateless_disabled: DelayedPublicMutable<BoolNote, SHARED_MUTABLE_DELAY, Context>,
        used_meta_payloads_hashes: Map<Field, PrivateImmutable<BoolNote, Context>, Context>,
    }

    #[external("private")]
    fn entrypoint(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint...");
        lib_entrypoint(app_payload, fee_payment_method, cancellable, is_valid_impl); // is_valid_impl
    }

    #[external("private")]
    fn entrypoint_stateless(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint_stateless...");
        lib_entrypoint(app_payload, fee_payment_method, cancellable, is_valid_impl_stateless); // is_valid_impl_stateless
    }

    #[external("private")]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent...");
        lib_entrypoint_with_intent(app_payload, fee_payment_method, intent_hashes, cancellable, is_valid_impl); // is_valid_impl
    }

    #[external("private")]
    fn entrypoint_with_intent_stateless(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent_stateless...");
        lib_entrypoint_with_intent(app_payload, fee_payment_method, intent_hashes, cancellable, is_valid_impl_stateless); // is_valid_impl_stateless
    }

    #[contract_library_method]
    fn lib_entrypoint(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool, validate: fn(&mut PrivateContext, Field) -> bool) {
        unsafe { set_sender_for_tags(context.this_address()) };
        let actions = AccountActions::init(&mut context, validate);
        actions._entrypoint(app_payload, fee_payment_method, cancellable);
    }

    #[contract_library_method]
    fn lib_entrypoint_with_intent(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
        validate: fn(&mut PrivateContext, Field) -> bool
    ) {
        let actions = AccountActions::init(&mut context, validate);

        unsafe { set_sender_for_tags(context.this_address()) };

        // 1. compute meta_payloads_hash
        let meta_payloads_hash = actions.compute_meta_payloads_hash(app_payload, intent_hashes);
        debug_log_format("meta_payloads_hash {}", [meta_payloads_hash]);

        // 2. save meta_payloads_hash in storage
        // so that verify_private_authwit() can check if the authwit is valid in _entrypoint_with_intent().
        let note = BoolNote::new(true, context.this_address());
        storage.used_meta_payloads_hashes.at(meta_payloads_hash).initialize(note).emit(
            context.this_address(),
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        // 3. verify authwit and execute payloads()
        actions._entrypoint_with_intent(
            app_payload,
            fee_payment_method,
            meta_payloads_hash,
            cancellable,
        );

        // 4. push meta_payloads_hash as nullifier. otherwise, this authwit will be replayable.
        context.push_nullifier(meta_payloads_hash);
    }

    #[external("private")]
    fn entrypoint_propose_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
        let recovery_module_address = lib_encrypoint_recovery(recovery_payload, fee_payment_method, cancellable);
        recovery_payload.propose_recovery(context, recovery_module_address);
    }

    #[external("private")]
    fn entrypoint_execute_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
        let recovery_module_address = lib_encrypoint_recovery(recovery_payload, fee_payment_method, cancellable);
        recovery_payload.execute_recovery(context, context.this_address(), recovery_module_address);
    }

    #[contract_library_method]
    fn lib_encrypoint_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) -> AztecAddress {
        unsafe { set_sender_for_tags(context.this_address()) };

        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions.set_as_fee_payer(fee_payment_method);

        if cancellable {
            let tx_nullifier = poseidon2_hash_with_separator(
                [recovery_payload.tx_nonce],
                GENERATOR_INDEX__TX_NULLIFIER,
            );
            context.push_nullifier(tx_nullifier);
        }

        // validation goes here
        let outer_hash = poseidon2_hash_with_separator([recovery_payload.hash()], GENERATOR_INDEX__COMBINED_PAYLOAD);
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let recovery_module_address = AztecAddress::from_field(witness[0]);

        // 1. check if recovery module is installed
        let is_enabled = storage.enabled_authenticators.at(recovery_module_address).get_current_value();
        assert(is_enabled, "authenticator not enabled");

        recovery_module_address
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[ObsidionAccount] is_valid_impl...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let storage = Storage::init(context);

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let authenticator_address = AztecAddress::from_field(witness[0]);
        
        // if not enabled, fails
        let is_enabled = storage.enabled_authenticators.at(authenticator_address).get_current_value();
        assert(is_enabled, "authenticator not enabled");

        Authenticator::at(authenticator_address).validate(outer_hash).call(context);
    }

    #[contract_library_method]
    fn is_valid_impl_stateless(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[ObsidionAccount] is_valid_impl_stateless...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let storage = Storage::init(context);

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let authenticator_address = AztecAddress::from_field(witness[0]);
        let this_address = context.this_address();

        // make sure correct authmod is called for this address.
        let stateless_witness: StatelesshWitness = StatelesshWitness::deserialize(witness);
        let salt = compute_ecdsa_salt(authenticator_address, stateless_witness.signing_pubkeys);
        let is_valid = verify_computed_address_from_witness(this_address, salt, stateless_witness.class_id);
        assert(is_valid, "invalid call");

        // NOTE: this check is necessary to prevent stateless from being called if it is disabled.
        let is_disabled = storage.stateless_disabled.get_current_value();
        assert(!is_disabled, "stateless disabled");

        Authenticator::at(authenticator_address).validate_stateless(outer_hash).call(context);
    }

    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        debug_log("verify_private_authwit()...");
        let actions = AccountActions::init(&mut context, is_valid_impl);

        let meta_payloads_hash = actions.compute_payload_hash_for_authwit(inner_hash);

        let authwit_exists = storage.used_meta_payloads_hashes.at(meta_payloads_hash).get_note();
        assert(authwit_exists.boolean, "Meta payloads hash not found");

        IS_VALID_SELECTOR
    }

    #[external("public")]
    fn enable_authenticator(authenticator: AztecAddress) {
        assert(context.msg_sender().unwrap() == context.this_address(), "only obsidion account can enable authenticator");

        // TODO: only allow trusted authenticators to be enabled.
        // We need an auth mod registry to exist. 

        storage.enabled_authenticators.at(authenticator).schedule_value_change(true);
    }

    #[external("public")]
    fn disable_authenticator(authenticator: AztecAddress) {
        assert(context.msg_sender().unwrap() == context.this_address(), "only obsidion account can disable authenticator");
        storage.enabled_authenticators.at(authenticator).schedule_value_change(false);
    }

    // Like enable_authenticator, you should publicly-deploy this account contract to disable stateless.
    #[external("public")]
    fn disable_stateless() {
        assert(context.msg_sender().unwrap() == context.this_address(), "only obsidion account can disable stateless");
        storage.stateless_disabled.schedule_value_change(true);
    }

    /// ---- Utility functions ---- ///
    #[external("utility")]
    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        storage.enabled_authenticators.at(authenticator).get_current_value()
    }
}
