use dep::aztec::macros::aztec;
mod account_actions;
mod bool_note;

// TODO: use DelayedPrivateMutable instead of SharedMutable in the future. 

#[aztec]
contract ObsidionAccount4 {   
    use dep::aztec::{
        macros::{
            functions::{initializer, internal, noinitcheck, private, public, utility, view},
            storage::storage,
        },
        messages::logs::note::encode_and_encrypt_note_unconstrained,
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PrivateContext, SharedMutable, PrivateImmutable},
        protocol_types::traits::{ToField, FromField},
    };

    use dep::authwit::{
        auth::IS_VALID_SELECTOR,
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    use crate::bool_note::BoolNote;
    use crate::account_actions::AccountActions;
    use dep::constants::{CHANGE_AUTHORIZED_DELAY_BLOCKS, INITIAL_DELAY_BLOCKS, MAX_WITNESS_LEN};
    use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};

    #[storage]
    struct Storage<Context> {
        authenticator_enabled: Map<AztecAddress, SharedMutable<bool, CHANGE_AUTHORIZED_DELAY_BLOCKS, Context>, Context>,
        authwits: Map<Field, PrivateImmutable<BoolNote, Context>, Context>
    }

    /// Random thoughts:
    /// since tx and token authwits are batched, we can store it in entrypoint() and just check it in this method
    /// to avoid running signature verification two times in the same tx.
    /// q is if its secure to permanently set true for a combined payload hash. 

    #[private]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        debug_log("verify_private_authwit()...");
        let actions = AccountActions::init(&mut context, is_valid_impl);

        let meta_payloads_hash = actions.compute_payload_hash_for_authwit(inner_hash);

        let authwit_exists = storage.authwits.at(meta_payloads_hash).get_note();
        assert(authwit_exists.boolean, "Authwit not found");

        IS_VALID_SELECTOR
    }

    #[private]
    fn entrypoint(
        app_payload: AppPayload,
        fee_payload: FeePayload,
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount4] entrypoint...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions._entrypoint(app_payload, fee_payload, cancellable);
        debug_log("[ObsidionAccount4] actions entrypoint done");       
    }

    // TODO: support "authwit to others"
    #[private]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_payload: FeePayload,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount4] entrypoint_with_intent...");
        let actions = AccountActions::init(&mut context, is_valid_impl);

        let meta_payloads_hash = actions.compute_meta_payloads_hash(app_payload, fee_payload, intent_hashes);
        debug_log_format("meta_payloads_hash {}", [meta_payloads_hash]);
        // save meta_payloads_hash in storage
        // so that verify_private_authwit() can check if the authwit is valid in _entrypoint_with_intent().
        let note = BoolNote::new(true, context.this_address());
        storage.authwits.at(meta_payloads_hash).initialize(note).emit(
            encode_and_encrypt_note_unconstrained(&mut context, context.this_address(), context.this_address()),
        );

        actions._entrypoint_with_intent(app_payload, fee_payload, meta_payloads_hash, cancellable);

        // consideration: here should i push meta_payloads_hash as nullifier?
        // otherwise, this authwit will be replayable.
        context.push_nullifier(meta_payloads_hash);
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[ObsidionAccount4] is_valid_impl...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let storage = Storage::init(context);

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let authenticator_address = AztecAddress::from_field(witness[1]);

        let mut verification = false;
        if (witness[0] == 0) {
            // 0 -> validate_with_initial_pubkeys()
            verification = Authenticator::at(authenticator_address).validate_with_initial_pubkeys(outer_hash).call(context);
        } else {
            // 1 -> validate()
            // If not deployed but only intiialized, this will fail, meaning that acc has to be publicly deployed or 
            // this check should be removed. To make this work w/o public deployment, we gotta use DelayedPrivateMutable instead of SharedMutable.
            let is_enabled = storage.authenticator_enabled.at(authenticator_address).get_current_value();
            assert(is_enabled, "authenticator not installed");

            verification = Authenticator::at(authenticator_address).validate(outer_hash).call(context);
        }

        verification
    }
    
    #[private]
    fn rotate(
        authenticator_address: AztecAddress,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32]
    ) {
        debug_log("[ObsidionAccount4] install_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only obsidion account can install authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).rotate(pub_key_x, pub_key_y).call(&mut context);
        ObsidionAccount4::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }


    /// As long as shared mutable is used and the acc is not publicly deployed, this will fail.
    #[private]
    fn install_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[ObsidionAccount4] install_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only obsidion account can install authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        ObsidionAccount4::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }


    // used when you want to reinstall an authenticator after uninstalling
    #[private]
    fn reinstall_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[ObsidionAccount4] reinstall_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only obsidion account can reinstall authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).reinstall(signing_pubkeys).call(&mut context);
        ObsidionAccount4::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    #[private]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {
        debug_log("[ObsidionAccount4] uninstall_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only obsidion account can uninstall authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(is_enabled, "authenticator not installed");

        Authenticator::at(authenticator_address).uninstall().call(&mut context);
        ObsidionAccount4::at(context.this_address())
            ._disable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    /// ---- Internal functions ---- ///
    #[public]
    #[internal]
    fn _enable_authenticator(authenticator: AztecAddress) {
        debug_log("[ObsidionAccount4] _enable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(true);
    }

    #[public]
    #[internal]
    fn _disable_authenticator(authenticator: AztecAddress) {
        debug_log("[ObsidionAccount4] _disable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(false);
    }

    /// ---- View functions ---- ///
    #[public]
    #[view]
    fn get_current_authenticator_enabled_delay(authenticator: AztecAddress) -> pub u32 {
        storage.authenticator_enabled.at(authenticator).get_current_delay()
    }

    /// ---- Utility functions ---- ///
    #[utility]
    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        storage.authenticator_enabled.at(authenticator).get_current_value()
    }
}
