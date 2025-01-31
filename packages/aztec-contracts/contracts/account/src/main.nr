use dep::aztec::macros::aztec;
// mod authenticator_note;
// use dep::authenticator_interface::Authenticator;

// VERSION=0.72.1 aztec-nargo compile
// rm codegenCache.json && VERSION=0.72.1 aztec codegen ./ -o ../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global AUTH_TYPE_NULL: Field = 0;
global AUTH_TYPE_ROTATE: Field = 1;
global AUTH_TYPE_UNINSTALL: Field = 2;

// witness format:
// witness[0] = auth_type
// witness[1] = authenticator_address
// witness[2..] = authenticator_signature

global CHANGE_AUTHORIZED_DELAY_BLOCKS: u32 = 5;

#[aztec]
contract KernelAccount {
    use dep::aztec::{
        // encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        macros::{functions::{initializer, noinitcheck, private, public, view, internal}, storage::storage},
        // note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        // prelude::{AztecAddress, Map, PrivateContext, SharedMutable, PrivateImmutable},
         prelude::{AztecAddress, Map, PrivateContext, PrivateImmutable},
        // protocol_types::abis::function_selector::FunctionSelector,
    };

    use dep::authwit::{
        // auth::{compute_authwit_message_hash, IS_VALID_SELECTOR},
        account::AccountActions,
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    // use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};
    use crate::{CHANGE_AUTHORIZED_DELAY_BLOCKS, MAX_WITNESS_LEN, AUTH_TYPE_NULL, AUTH_TYPE_ROTATE, AUTH_TYPE_UNINSTALL};

    #[storage]
    struct Storage<Context> {
        // authenticator_enabled: Map<AztecAddress, SharedMutable<bool, CHANGE_AUTHORIZED_DELAY_BLOCKS, Context>, Context>,
    }

    #[private]
    #[initializer]
    fn constructor(
        authenticator_address: AztecAddress,
        // signing_pubkeys: [Field; INSTALL_KEYS_LEN]
        signing_pubkeys: [Field; 500]
    ) {
        debug_log("constructor...");
        // Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        debug_log("install done");
        // KernelAccount::at(context.this_address())._enable_authenticator(authenticator_address).enqueue(&mut context);
        KernelAccount::at(context.this_address())._enable_authenticator(AztecAddress::zero()).enqueue(&mut context);
        debug_log("enable authenticator done");
    }

    #[private]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    #[private]
    fn entrypoint(app_payload: AppPayload, fee_payload: FeePayload, cancellable: bool) {
        debug_log("entrypoint...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        debug_log("actions initialized");
       
        actions.entrypoint(app_payload, fee_payload, cancellable);
        debug_log("actions entrypoint done");

        // TODO: add cancel/nonce logic
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("is_valid_impl...");

        let storage = Storage::init(context);

        let mut verification = true;

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let auth_type = witness[0]; // 0 = null, 1 = rotate, 2 = uninstall
        debug_log_format("auth_type: {}", [auth_type]);

        let this = context.this_address();

        // if ((auth_type == AUTH_TYPE_NULL) | (auth_type == AUTH_TYPE_ROTATE) | (auth_type == AUTH_TYPE_UNINSTALL)) {
        //     let authenticator_address = AztecAddress::from_field(witness[1]);
        //     let is_enabled = storage.authenticator_enabled.at(authenticator_address).get_current_value();
        //     assert(is_enabled, "authenticator not installed");

        //     if (auth_type == AUTH_TYPE_NULL) {
        //         verification = Authenticator::at(authenticator_address).validate(outer_hash).call(context);
        //     } else if (auth_type == AUTH_TYPE_ROTATE) {
        //         Authenticator::at(authenticator_address).rotate(outer_hash).call(context);
        //     } else {
        //         Authenticator::at(authenticator_address).uninstall(outer_hash).call(context);
        //         KernelAccount::at(context.this_address())._disable_authenticator(authenticator_address).enqueue(context);
        //     }
        // } else {
        //     debug_log_format("auth_type is not valid: {}", [auth_type]);
        //     verification = false;
        // }

        debug_log_format("verification: {}", [verification as Field]);
        verification
    }

    #[public]
    #[internal]
    fn _enable_authenticator(authenticator: AztecAddress) {
        debug_log("[KernelAccount] _enable_authenticator...");
        // storage.authenticator_enabled.at(authenticator).schedule_value_change(true);
        debug_log("[KernelAccount] _enable_authenticator done");
    }

    // #[public]
    // #[internal]
    // fn _disable_authenticator(authenticator: AztecAddress) {
    //     debug_log("[KernelAccount] _disable_authenticator...");
    //     storage.authenticator_enabled.at(authenticator).schedule_value_change(false);
    // }

    // unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
    //     storage.authenticator_enabled.at(authenticator).get_current_value()
    // }
}

