use dep::aztec::macros::aztec;
mod account_actions;
mod bool_note;

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../src/artifacts

// witness format:
// witness[0] = authenticator_address
// witness[1..] = authenticator_signature

// the number of blocks required for the change to be reflected.
// given increasing the chance of leakage whether the authenticator is enabled or not is consiedered fine,
// we set this to 1 block, the minimum possible value.

#[aztec]
contract KernelAccount {   
    use dep::aztec::{
        macros::{
            functions::{initializer, internal, noinitcheck, private, public, utility, view},
            storage::storage,
        },
        messages::logs::note::encode_and_encrypt_note_unconstrained,
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::{
            debug_log::{debug_log, debug_log_format},
            auth_witness::get_auth_witness,
        },
        state_vars::{Map, SharedMutable, PrivateImmutable},
        context::PrivateContext,
        protocol_types::{
            address::AztecAddress,
            traits::{ToField, FromField},
        },
        authwit::{
           entrypoint::{app::AppPayload, fee::FeePayload},
        },
    };

    use crate::bool_note::BoolNote;
    use crate::account_actions::AccountActions;
    use dep::constants::{CHANGE_AUTHORIZED_DELAY_BLOCKS, INITIAL_DELAY_BLOCKS, MAX_WITNESS_LEN};
    use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};
    // use dep::email_registry::{EmailRegistry, jwt::verifyJwt::JWTInput};

    #[storage]
    struct Storage<Context> {
        authenticator_enabled: Map<AztecAddress, SharedMutable<bool, INITIAL_DELAY_BLOCKS, Context>, Context>,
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

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        KernelAccount::at(this)._enable_authenticator(authenticator_address, true).enqueue(&mut context);
        debug_log("[KernelAccount] enable authenticator done");
    }

    // #[private]
    // #[noinitcheck]
    // fn constructor_email(
    //     authenticator_address: AztecAddress,
    //     signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    //     emailRegistryAddress: AztecAddress,
    //     jwt: JWTInput,
    // ) {
    //     debug_log("[KernelAccount] constructor...");

    //     let this = context.this_address();
    //     initialize(&mut context, this);

    //     Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
    //     KernelAccount::at(this)._enable_authenticator(authenticator_address, true).enqueue(&mut context);
    //     EmailRegistry::at(emailRegistryAddress).add_email(jwt).call(&mut context);
        
    //     debug_log("[KernelAccount] enable authenticator done");
    // }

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
        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(is_enabled, "authenticator not installed");

        let verification =
            Authenticator::at(authenticator_address).validate(outer_hash).call(context);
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

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        KernelAccount::at(context.this_address())
            ._enable_authenticator(authenticator_address, false)
            .enqueue(&mut context);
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

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).reinstall(signing_pubkeys).call(&mut context);
        KernelAccount::at(context.this_address())
            ._enable_authenticator(authenticator_address, false)
            .enqueue(&mut context);
    }

    #[private]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {
        debug_log("[KernelAccount] uninstall_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can uninstall authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(is_enabled, "authenticator not installed");

        Authenticator::at(authenticator_address).uninstall().call(&mut context);
        KernelAccount::at(context.this_address())
            ._disable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    #[public]
    #[internal]
    fn _enable_authenticator(authenticator: AztecAddress, deployment: bool) {
        debug_log("[KernelAccount] _enable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(true);

        if (deployment) {
            storage.authenticator_enabled.at(authenticator).schedule_delay_change(CHANGE_AUTHORIZED_DELAY_BLOCKS);
        }
    }

    #[public]
    #[internal]
    fn _disable_authenticator(authenticator: AztecAddress) {
        debug_log("[KernelAccount] _disable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(false);
    }

    /// ---- View functions ---- ///

    #[public]
    #[view]
    fn get_current_authenticator_enabled_delay(authenticator: AztecAddress) -> pub u64 {
        storage.authenticator_enabled.at(authenticator).get_current_delay()
    }

    #[utility]
    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        storage.authenticator_enabled.at(authenticator).get_current_value()
    }

    #[utility]
    unconstrained fn is_initialized() -> pub bool {
        storage.initialized.is_initialized()
    }

}
