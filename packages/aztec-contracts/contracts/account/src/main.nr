use dep::aztec::macros::aztec;
use dep::aztec::prelude::AztecAddress;
use dep::aztec::protocol_types::traits::{ToField, FromField};
mod account_actions;
mod bool_note;

// VERSION=0.87.8 aztec-nargo compile
// rm codegenCache.json && VERSION=0.87.8 aztec codegen ./ -o ../../src/artifacts

// witness format:
// witness[0] = authenticator_address
// witness[1..] = authenticator_signature

// the number of blocks required for the change to be reflected.
// given increasing the chance of leakage whether the authenticator is enabled or not is consiedered fine,
// we set this to 1 block, the minimum possible value.

global ACCOUNT_ROUTER_ADDRESS: AztecAddress = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000000000000000000000);

#[aztec]
contract ObsidionAccount {   
    use dep::aztec::{
        macros::{
            functions::{initializer, internal, noinitcheck, private, utility, view},
            storage::storage,
        },
        messages::logs::note::encode_and_encrypt_note_unconstrained,
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, PrivateContext, PrivateImmutable},
        protocol_types::traits::{ToField, FromField},
    };

    use dep::authwit::{
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    use crate::bool_note::BoolNote;
    use crate::account_actions::AccountActions;
    use crate::ACCOUNT_ROUTER_ADDRESS;
    
    use dep::constants::{CHANGE_AUTHORIZED_DELAY_BLOCKS, INITIAL_DELAY_BLOCKS, MAX_WITNESS_LEN};
    use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};
    use dep::email_registry::{EmailRegistry, jwt::verifyJwt::JWTInput};
    use dep::account_router::ObsidionAccountRouter;

    #[storage]
    struct Storage<Context> {
        initialized: PrivateImmutable<BoolNote, Context>,
    }

    #[private]
    #[noinitcheck]
    fn constructor_no_email(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[KernelAccount] constructor...");

        let this = context.this_address();
        initialize(&mut context, this);

        ObsidionAccountRouter::at(ACCOUNT_ROUTER_ADDRESS).initialize_account(authenticator_address, signing_pubkeys).call(&mut context);
    }

    #[private]
    #[noinitcheck]
    fn constructor_email(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
        emailRegistryAddress: AztecAddress,
        jwt: JWTInput,
    ) {
        debug_log("[KernelAccount] constructor...");

        let this = context.this_address();
        initialize(&mut context, this);

        ObsidionAccountRouter::at(ACCOUNT_ROUTER_ADDRESS).initialize_account(authenticator_address, signing_pubkeys).call(&mut context);
        EmailRegistry::at(emailRegistryAddress).add_email(jwt).call(&mut context);
        
        debug_log("[KernelAccount] enable authenticator done");
    }

    #[contract_library_method]
    fn initialize(context: &mut PrivateContext, this: AztecAddress) {
        debug_log("[KernelAccount] initialize...");
        // let initialized = unsafe { is_initialized() };
        // assert(initialized == false, "KernelAccount already initialized");

        let storage = Storage::init(context);

        let note = BoolNote::new(true, this);
        storage.initialized.initialize(note).emit(encode_and_encrypt_note_unconstrained(
            context,
            this,
            this,
        ));

        // TODO: remove this as it's maybe ok to not check
        // storage.initialize() would prolly fail anyway if anybody tries to call it again
        // UPDATE: commented out to save gates. 
        // let initialized_check = storage.initialized.get_note().boolean;
        // assert(initialized_check, "KernelAccount not initialized");
    }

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
        debug_log("[KernelAccount] entrypoint...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        debug_log("[KernelAccount] actions initialized");

        actions.entrypoint(app_payload, fee_payload, intent_hashes, cancellable);
        debug_log("[KernelAccount] actions entrypoint done");

        // TODO: add cancel/nonce logic
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[KernelAccount] is_valid_impl...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let storage = Storage::init(context);

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };

        let authenticator_address = AztecAddress::from_field(witness[0]);

        let verification = ObsidionAccountRouter::at(ACCOUNT_ROUTER_ADDRESS).validate_authenticator(authenticator_address, outer_hash).call(context);
        debug_log_format("verification: {}", [verification as Field]);

        verification
    }

    #[private]
    fn install_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[KernelAccount] install_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can install authenticator",
        );

        ObsidionAccountRouter::at(ACCOUNT_ROUTER_ADDRESS).install_authenticator(authenticator_address, signing_pubkeys).call(&mut context);
    }


    // used when you want to reinstall an authenticator after uninstalling
    #[private]
    fn reinstall_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[KernelAccount] reinstall_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can reinstall authenticator",
        );

        ObsidionAccountRouter::at(ACCOUNT_ROUTER_ADDRESS).reinstall_authenticator(authenticator_address, signing_pubkeys).call(&mut context);
    }

    #[private]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {
        debug_log("[KernelAccount] uninstall_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can uninstall authenticator",
        );

        ObsidionAccountRouter::at(ACCOUNT_ROUTER_ADDRESS).uninstall_authenticator(authenticator_address).call(&mut context);
    }


    /// ---- View functions ---- ///
    #[utility]
    unconstrained fn is_initialized() -> pub bool {
        storage.initialized.is_initialized()
    }

}
