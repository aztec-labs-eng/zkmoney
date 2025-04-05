use dep::aztec::macros::aztec;
mod account_actions;
mod test;

// VERSION=0.82.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.82.0 aztec codegen ./ -o ../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;

// witness format:
// witness[0] = authenticator_address
// witness[1..] = authenticator_signature

// the number of blocks required for the change to be reflected.
// given increasing the chance of leakage whether the authenticator is enabled or not is consiedered fine,
// we set this to 1 block, the minimum possible value.
global CHANGE_AUTHORIZED_DELAY_BLOCKS: u32 = 3;

#[aztec]
contract KernelAccountWithEmail {
    use dep::aztec::{
        macros::{
            functions::{initializer, internal, noinitcheck, private, public, view},
            storage::storage,
        },
        encrypted_logs::log_assembly_strategies::default_aes128::note::{encode_and_encrypt_note, encode_and_encrypt_note_unconstrained},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PrivateContext, SharedMutable, PrivateImmutable, PublicImmutable, PrivateMutable},
        protocol_types::traits::{ToField, FromField},
    };

    use dep::authwit::{
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    use dep::uint_note::uint_note::{PartialUintNote, UintNote};

    use crate::account_actions::AccountActions;
    use crate::{CHANGE_AUTHORIZED_DELAY_BLOCKS, MAX_WITNESS_LEN};
    use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};
    use dep::email_registry::{EmailRegistry, jwt::verifyJwt::JWTInput};

    #[storage]
    struct Storage<Context> {
        authenticator_enabled: Map<AztecAddress, SharedMutable<bool, CHANGE_AUTHORIZED_DELAY_BLOCKS, Context>, Context>,
        initialized: PrivateImmutable<UintNote, Context>,
    }

    #[private]
    #[initializer]
    fn constructor() {
        debug_log("[KernelAccount] constructor...");
    }

    //uncomment for the TXE tests
    //included this so i did not have to include mock signing keys for tests
    // #[private]
    // fn init_just_test() {
    //     let initialized = unsafe { is_initialized() };
    //     assert(!initialized, "KernelAccount already initialized");
    //     let user = context.msg_sender();

    //     let note = UintNote::new(1, user);
    //     storage.initialized.initialize(note).emit(encode_and_encrypt_note_unconstrained(
    //         &mut context,
    //         user,
    //         user,
    //     ));

    //      //read the note to make sure it was initialized
    //     let initialized = storage.initialized.get_note().value;
    //     assert(initialized == 1, "KernelAccount not initialized");
    // }

    

    #[private]
    fn constructor_no_email(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        let initialized = unsafe { is_initialized() };
        assert(!initialized, "KernelAccount already initialized");

        debug_log("[KernelAccount] constructor...");
        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        KernelAccountWithEmail::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
        debug_log("[KernelAccount] enable authenticator done");

        let note = UintNote::new(1, context.this_address());
        storage.initialized.initialize(note).emit(encode_and_encrypt_note_unconstrained(
            &mut context,
            context.this_address(),
            context.this_address(),
        ));

        //read the note to make sure it was initialized
        let initialized = storage.initialized.get_note().value;
        assert(initialized == 1, "KernelAccount not initialized");
    }

    #[private]
    fn constructor_email(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
        emailRegistryAddress: AztecAddress,
        jwt: JWTInput,
    ) {
        let initialized = unsafe { is_initialized() };
        assert(!initialized, "KernelAccount already initialized");

        debug_log("[KernelAccount] constructor...");
        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        KernelAccountWithEmail::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
        debug_log("[KernelAccount] enable authenticator done");

        EmailRegistry::at(emailRegistryAddress).add_email(jwt).call(&mut context);

        let note = UintNote::new(1, context.this_address());
        storage.initialized.initialize(note).emit(encode_and_encrypt_note_unconstrained(
            &mut context,
            context.this_address(),
            context.this_address(),
        ));

        //read the note to make sure it was initialized
        let initialized = storage.initialized.get_note().value;
        assert(initialized == 1, "KernelAccount not initialized");
    }

    #[private]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        debug_log("verify_private_authwit()...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    #[private]
    fn entrypoint(
        app_payload: AppPayload,
        fee_payload: FeePayload,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[KernelAccountWithEmail] entrypoint...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        debug_log("[KernelAccount] actions initialized");

        actions.entrypoint(app_payload, fee_payload, intent_hashes, cancellable);
        debug_log("[KernelAccountWithEmail] actions entrypoint done");

        // TODO: add cancel/nonce logic
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[KernelAccountWithEmail] is_valid_impl...");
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

    // used when
    // 1. install a different authenticator
    // 2. install the same authenticator after uninstalling
    //   only works if another authenticator is installed and
    //   authwit generation/validation has be performed with another authenticator
    #[private]
    fn install_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        debug_log("[KernelAccountWithEmail] install_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can install authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        KernelAccountWithEmail::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    #[private]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {
        debug_log("[KernelAccountWithEmail] uninstall_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can uninstall authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(is_enabled, "authenticator not installed");

        Authenticator::at(authenticator_address).uninstall().call(&mut context);
        KernelAccountWithEmail::at(context.this_address())
            ._disable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    #[public]
    #[internal]
    fn _enable_authenticator(authenticator: AztecAddress) {
        debug_log("[KernelAccountWithEmail] _enable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(true);
    }

    #[public]
    #[internal]
    fn _disable_authenticator(authenticator: AztecAddress) {
        debug_log("[KernelAccountWithEmail] _disable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(false);
    }

    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        storage.authenticator_enabled.at(authenticator).get_current_value()
    }

    #[internal]
    unconstrained fn is_initialized() -> bool {
        let initialized = storage.initialized.is_initialized();
        initialized
        //checked that even if this always returns false, you cannot initialize the account twice
    }
}