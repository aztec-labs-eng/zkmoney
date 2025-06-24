use dep::aztec::macros::aztec;

// VERSION=0.87.8 aztec-nargo compile

#[aztec]
contract ObsidionAccountRouter {   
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

    use dep::constants::{CHANGE_AUTHORIZED_DELAY_BLOCKS, INITIAL_DELAY_BLOCKS, MAX_WITNESS_LEN};
    use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};
    use std::hash::poseidon2;

    #[storage]
    struct Storage<Context> {
        authenticator_enabled: Map<Field, SharedMutable<bool, INITIAL_DELAY_BLOCKS, Context>, Context>
    }

    #[private]
    fn initialize_account(authenticator: AztecAddress, keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[ObsidionAccountRouter] initialize_account...");
        let account = context.msg_sender();
        let acc_autho_mod_id = get_acc_autho_mod_id(account, authenticator);
        ObsidionAccountRouter::at(context.this_address())._enable_authenticator(acc_autho_mod_id, true).enqueue(&mut context);

        Authenticator::at(authenticator).install(account, keys).call(&mut context);
    }

    #[private]
    fn install_authenticator(authenticator: AztecAddress, keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[ObsidionAccountRouter] install_authenticator...");

        let account = context.msg_sender();
        let acc_autho_mod_id = get_acc_autho_mod_id(account, authenticator);

        let is_enabled =
            storage.authenticator_enabled.at(acc_autho_mod_id).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        ObsidionAccountRouter::at(context.this_address())._enable_authenticator(acc_autho_mod_id, false).enqueue(&mut context);

        Authenticator::at(authenticator).install(account, keys).call(&mut context);
    }

    #[private]
    fn reinstall_authenticator(authenticator: AztecAddress, keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[ObsidionAccountRouter] reinstall_authenticator...");
        let account = context.msg_sender();
        let acc_autho_mod_id = get_acc_autho_mod_id(account, authenticator);

        let is_enabled =
            storage.authenticator_enabled.at(acc_autho_mod_id).get_current_value();
        assert(is_enabled, "authenticator not installed");

        Authenticator::at(authenticator).reinstall(account, keys).call(&mut context);
    }

    #[private]
    fn uninstall_authenticator(authenticator: AztecAddress) {
        debug_log("[ObsidionAccountRouter] uninstall_authenticator...");
        let account = context.msg_sender();
        let acc_autho_mod_id = get_acc_autho_mod_id(account, authenticator);

        let is_enabled =
            storage.authenticator_enabled.at(acc_autho_mod_id).get_current_value();
        assert(is_enabled, "authenticator not installed");

        Authenticator::at(authenticator).uninstall(account).call(&mut context);
    }

    #[private]
    fn validate_authenticator(authenticator: AztecAddress, outer_hash: Field) -> bool {
        debug_log("[ObsidionAccountRouter] validate_authenticator...");
        let account = context.msg_sender();

        let acc_autho_mod_id = get_acc_autho_mod_id(account, authenticator);

        let is_enabled =
            storage.authenticator_enabled.at(acc_autho_mod_id).get_current_value();
        assert(is_enabled, "authenticator not installed");

        Authenticator::at(authenticator).validate(account, outer_hash).call(&mut context)
    }

    #[public]
    #[internal]
    fn _enable_authenticator(acc_autho_mod_id: Field, deployment: bool) {
        debug_log("[ObsidionAccountRouter] _enable_authenticator...");
        storage.authenticator_enabled.at(acc_autho_mod_id).schedule_value_change(true);

        if (deployment) {
            storage.authenticator_enabled.at(acc_autho_mod_id).schedule_delay_change(CHANGE_AUTHORIZED_DELAY_BLOCKS);
        }
    }

    #[public]
    #[internal]
    fn _disable_authenticator(acc_autho_mod_id: Field) {
        debug_log("[KernelAccount] _disable_authenticator...");
        storage.authenticator_enabled.at(acc_autho_mod_id).schedule_value_change(false);
    }

    #[contract_library_method]
    fn get_acc_autho_mod_id(sender: AztecAddress, authenticator: AztecAddress) -> Field {
        poseidon2::Poseidon2::hash([sender.to_field(), authenticator.to_field()], 2)
    }

    /// ---- View functions ---- ///

    #[public]
    #[view]
    fn get_current_authenticator_enabled_delay(acc_autho_mod_id: Field) -> pub u32 {
        storage.authenticator_enabled.at(acc_autho_mod_id).get_current_delay()
    }

    #[utility]
    unconstrained fn is_authenticator_enabled(acc_autho_mod_id: Field) -> pub bool {
        storage.authenticator_enabled.at(acc_autho_mod_id).get_current_value()
    }

}
