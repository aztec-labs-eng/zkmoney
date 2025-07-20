use dep::aztec::macros::aztec;
mod account_actions;
mod bool_note;

// TODO: use DelayedPrivateMutable instead of SharedMutable in the future. 

#[aztec]
contract ObsidionAccount3 {   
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
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    use crate::bool_note::BoolNote;
    use crate::account_actions::AccountActions;
    use dep::constants::{CHANGE_AUTHORIZED_DELAY_BLOCKS, INITIAL_DELAY_BLOCKS, MAX_WITNESS_LEN};
    use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};

    #[storage]
    struct Storage<Context> {
        authenticator_enabled: Map<AztecAddress, SharedMutable<bool, CHANGE_AUTHORIZED_DELAY_BLOCKS, Context>, Context>   
    }

    // Experimental: Passing constructor_hash to constructor binds it to this account address
    // so that constructor params, e.g. authmod address and signing pubkeys, are safely used in validate_with_initial_pubkeys().
    // we don't pass raw args here so that we can support any authmod that requires different types of pubkey args.
    #[private]
    #[initializer]
    fn constructor(init_args_hash: Field) {
        // Don't do anything here, and this method is not called actually
        // which is why we need #[noinitcheck] to all the other methods below.
    }

    /// Random thoughts:
    /// since tx and token authwits are batched, we can store it in entrypoint() and just check it in this method
    /// to avoid running signature verification two times in the same tx.
    /// q is if its secure to permanently set true for a combined payload hash. 
    #[private]
    #[noinitcheck]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        debug_log("verify_private_authwit()...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    #[private]
    #[noinitcheck]
    fn entrypoint(
        app_payload: AppPayload,
        fee_payload: FeePayload,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount3] entrypoint...");
        let actions = AccountActions::init(&mut context, is_valid_impl);

        actions.entrypoint(app_payload, fee_payload, intent_hashes, cancellable);
        debug_log("[ObsidionAccount3] actions entrypoint done");
                
        // TODO: save meta_hash in storage, private immutable.
        // ig its safe as its not replayable if txs been sent already. 
        // q: what if that one has already been cancelled? is it replayable?
        // if cancelled, nothing will be saved. 
        // attacker would need to run an entire tx instead of just consuming authwit ( they have to emit note first )

        // btw, current scheme isnt compatible with authwit flow where u give the private authwit to somebody else.
        // so how about making this optional? 
        // authwit_to_self => save in the state. 
        // authwit_to_others => dont save. run validation. 
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[ObsidionAccount3] is_valid_impl...");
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
            /// 1 -> validate()
            /// If not deployed but only intiialized, this will fail, meaning that acc has to be publicly deployed or 
            /// this check should be removed. To make this work w/o public deployment, we gotta use DelayedPrivateMutable instead of SharedMutable.
            let is_enabled = storage.authenticator_enabled.at(authenticator_address).get_current_value();
            assert(is_enabled, "authenticator not installed");

            verification = Authenticator::at(authenticator_address).validate(outer_hash).call(context);
        }

        verification
    }
    
    #[private]
    #[noinitcheck]
    fn rotate(
        authenticator_address: AztecAddress,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32]
    ) {
        debug_log("[ObsidionAccount3] install_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only obsidion account can install authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).rotate(pub_key_x, pub_key_y).call(&mut context);
        ObsidionAccount3::at(context.this_address())
            ._enable_authenticator(authenticator_address, false)
            .enqueue(&mut context);
    }


    /// As long as shared mutable is used and the acc is not publicly deployed, this will fail.
    #[private]
    #[noinitcheck]
    fn install_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[ObsidionAccount3] install_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only obsidion account can install authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        ObsidionAccount3::at(context.this_address())
            ._enable_authenticator(authenticator_address, false)
            .enqueue(&mut context);
    }


    // used when you want to reinstall an authenticator after uninstalling
    #[private]
    #[noinitcheck]
    fn reinstall_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[ObsidionAccount3] reinstall_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only obsidion account can reinstall authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).reinstall(signing_pubkeys).call(&mut context);
        ObsidionAccount3::at(context.this_address())
            ._enable_authenticator(authenticator_address, false)
            .enqueue(&mut context);
    }

    #[private]
    #[noinitcheck]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {
        debug_log("[ObsidionAccount3] uninstall_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only obsidion account can uninstall authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(is_enabled, "authenticator not installed");

        Authenticator::at(authenticator_address).uninstall().call(&mut context);
        ObsidionAccount3::at(context.this_address())
            ._disable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    /// ---- Internal functions ---- ///
    #[public]
    #[internal]
    #[noinitcheck]
    fn _enable_authenticator(authenticator: AztecAddress, deployment: bool) {
        debug_log("[ObsidionAccount3] _enable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(true);

        if (deployment) {
            storage.authenticator_enabled.at(authenticator).schedule_delay_change(CHANGE_AUTHORIZED_DELAY_BLOCKS);
        }
    }

    #[public]
    #[internal]
    #[noinitcheck]
    fn _disable_authenticator(authenticator: AztecAddress) {
        debug_log("[ObsidionAccount3] _disable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(false);
    }

    /// ---- View functions ---- ///
    #[public]
    #[view]
    #[noinitcheck]
    fn get_current_authenticator_enabled_delay(authenticator: AztecAddress) -> pub u32 {
        storage.authenticator_enabled.at(authenticator).get_current_delay()
    }

    /// ---- Utility functions ---- ///
    #[utility]
    #[noinitcheck]
    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        storage.authenticator_enabled.at(authenticator).get_current_value()
    }
}
