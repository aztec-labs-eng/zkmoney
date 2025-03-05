use dep::aztec::macros::aztec;
mod capsule;

// VERSION=0.75.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.75.0 aztec codegen ./ -o ../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;

// witness format:
// witness[0] = authenticator_address
// witness[1..] = authenticator_signature

// the number of blocks required for the change to be reflected.
// given increasing the chance of leakage whether the authenticator is enabled or not is consiedered fine,
// we set this to 1 block, the minimum possible value.
global CHANGE_AUTHORIZED_DELAY_BLOCKS: u32 = 3;

#[aztec]
contract KernelAccountWithEmailCapsule {
    use dep::aztec::{
        macros::{
            functions::{initializer, internal, noinitcheck, private, public, view},
            storage::storage,
        },
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PrivateContext, SharedMutable},
    };

    use dep::authwit::{
        account::AccountActions,
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    use crate::capsule::pop_capsule;
    use crate::{CHANGE_AUTHORIZED_DELAY_BLOCKS, MAX_WITNESS_LEN};
    use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};
    use dep::email_registry::{EmailRegistry, jwt::verifyJwt::JWTInput};

    global JWT_HEADER_MAX_LEN: u32 = 256;
    comptime global JWT_PAYLOAD_JSON_MAX_LEN: u32 = 768;
    global JWT_PAYLOAD_MAX_LEN: u32 =
        comptime { nodash::div_ceil(JWT_PAYLOAD_JSON_MAX_LEN, 3) * 4 };
    global JWT_NONCE_LEN: u32 = 64;
    global EMAIL_LEN: u32 = 64;
    global JWT_AUD_MAX_LEN: u32 = 128;

    // Calculate the size needed for the JWT serialization
    global JWT_SERIALIZED_LEN: u32 = 2235;

    #[storage]
    struct Storage<Context> {
        authenticator_enabled: Map<AztecAddress, SharedMutable<bool, CHANGE_AUTHORIZED_DELAY_BLOCKS, Context>, Context>,
    }

    #[private]
    #[initializer]
    fn constructor(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
        adding_email: bool,
    ) {
        debug_log("[KernelAccount] constructor...");
        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        KernelAccountWithEmailCapsule::at(context.this_address())
            ._enable_authenticator(authenticator_address)
            .enqueue(&mut context);
        debug_log("[KernelAccount] enable authenticator done");

        if adding_email {
            // Pop the capsule with the email registry address
            let address_capsule: [Field; 1] = unsafe { pop_capsule() };
            let emailRegistryAddress = AztecAddress::from_field(address_capsule[0]);

            // Pop the capsule with the JWT data - adding 1 to match the expected size
            let jwt_capsule: [Field; JWT_SERIALIZED_LEN] = unsafe { pop_capsule() };

            // Deserialize the JWT data
            let jwt = JWTInput::deserialize(jwt_capsule);

            // Call the email registry contract
            EmailRegistry::at(emailRegistryAddress).add_email(jwt).call(&mut context);
        }
    }

    #[private]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    #[private]
    fn entrypoint(app_payload: AppPayload, fee_payload: FeePayload, cancellable: bool) {
        debug_log("[KernelAccount] entrypoint...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        debug_log("[KernelAccount] actions initialized");

        actions.entrypoint(app_payload, fee_payload, cancellable);
        debug_log("[KernelAccount] actions entrypoint done");

        // TODO: add cancel/nonce logic
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[KernelAccount] is_valid_impl...");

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
        debug_log("[KernelAccount] install_authenticator...");
        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can install authenticator",
        );

        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_current_value();
        assert(!is_enabled, "authenticator already installed");

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
        KernelAccountWithEmailCapsule::at(context.this_address())
            ._enable_authenticator(authenticator_address)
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
        KernelAccountWithEmailCapsule::at(context.this_address())
            ._disable_authenticator(authenticator_address)
            .enqueue(&mut context);
    }

    #[public]
    #[internal]
    fn _enable_authenticator(authenticator: AztecAddress) {
        debug_log("[KernelAccount] _enable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(true);
    }

    #[public]
    #[internal]
    fn _disable_authenticator(authenticator: AztecAddress) {
        debug_log("[KernelAccount] _disable_authenticator...");
        storage.authenticator_enabled.at(authenticator).schedule_value_change(false);
    }

    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        storage.authenticator_enabled.at(authenticator).get_current_value()
    }
}
