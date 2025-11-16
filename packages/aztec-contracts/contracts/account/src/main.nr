use dep::aztec::macros::aztec;
mod account_actions;
mod bool_note;

// TODO: use DelayedPrivateMutable instead of DelayedPublicMutable in the future.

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

    use crate::account_actions::AccountActions;
    use crate::bool_note::BoolNote;

    #[storage]
    struct Storage<Context> {
        authenticator_enabled: Map<AztecAddress, DelayedPublicMutable<bool, SHARED_MUTABLE_DELAY, Context>, Context>,
        used_meta_payloads_hashes: Map<Field, PrivateImmutable<BoolNote, Context>, Context>,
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

    #[external("private")]
    fn entrypoint(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint...");

        unsafe { set_sender_for_tags(context.this_address()) };

        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions._entrypoint(app_payload, fee_payment_method, cancellable);
        debug_log("[ObsidionAccount] actions entrypoint done");
    }

    // TODO: support "authwit to others"
    #[external("private")]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent...");

        unsafe { set_sender_for_tags(context.this_address()) };

        let actions = AccountActions::init(&mut context, is_valid_impl);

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

        debug_log("[ObsidionAccount] entrypoint_with_intent done");
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[ObsidionAccount] is_valid_impl...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let storage = Storage::init(context);

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let authenticator_address = AztecAddress::from_field(witness[1]);

        let mut verification = false;
        if (witness[0] == 0) {
            // 0 -> validate_stateless()
            verification = Authenticator::at(authenticator_address)
                .validate_stateless(outer_hash)
                .call(context);
        } else {
            // 1 -> validate()
            // If this account is not publicly deployed, this will fail.
            let is_enabled =
                storage.authenticator_enabled.at(authenticator_address).get_current_value();
            assert(is_enabled, "authenticator not installed");

            verification =
                Authenticator::at(authenticator_address).validate(outer_hash).call(context);
        }

        verification
    }

    #[external("private")]
    fn rotate(authenticator_address: AztecAddress, pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        debug_log("[ObsidionAccount] install_authenticator...");
        assert(
            context.msg_sender().unwrap() == context.this_address(),
            "only obsidion account can install authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).rotate(pub_key_x, pub_key_y).call(&mut context);
        ObsidionAccount::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    /// As long as shared mutable is used and the acc is not publicly deployed, this will fail.
    #[external("private")]
    fn install_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[ObsidionAccount] install_authenticator...");
        assert(
            context.msg_sender().unwrap() == context.this_address(),
            "only obsidion account can install authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        ObsidionAccount::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    // used when you want to reinstall an authenticator after uninstalling
    #[external("private")]
    fn reinstall_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[ObsidionAccount] reinstall_authenticator...");
        assert(
            context.msg_sender().unwrap() == context.this_address(),
            "only obsidion account can reinstall authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).reinstall(signing_pubkeys).call(&mut context);
        ObsidionAccount::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    #[external("private")]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {
        debug_log("[ObsidionAccount] uninstall_authenticator...");
        assert(
            context.msg_sender().unwrap() == context.this_address(),
            "only obsidion account can uninstall authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(is_enabled, "authenticator not installed");

        Authenticator::at(authenticator_address).uninstall().call(&mut context);
        ObsidionAccount::at(context.this_address())
            ._disable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    /// ---- Internal functions ---- ///
    #[external("public")]
    #[internal]
    fn _enable_authenticator(authenticator: AztecAddress) {
        // debug_log("[ObsidionAccount] _enable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(true);
    }

    #[external("public")]
    #[internal]
    fn _disable_authenticator(authenticator: AztecAddress) {
        // debug_log("[ObsidionAccount] _disable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(false);
    }

    /// ---- Utility functions ---- ///
    #[external("utility")]
    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        storage.authenticator_enabled.at(authenticator).get_current_value()
    }
}
