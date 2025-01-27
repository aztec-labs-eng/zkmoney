use dep::aztec::macros::aztec;
mod authenticator_note;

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

#[aztec]
contract KernelAccount {
    use dep::aztec::{
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        macros::{functions::{initializer, noinitcheck, private, public, view}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PrivateContext, PrivateMutable, PublicMutable},
        state_vars::storage::Storage::get_storage_slot,
    };

    use dep::authwit::{
        account::AccountActions,
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    use crate::authenticator_note::{AuthenticatorNote, INSTALL_KEYS_LEN};
    use crate::{MAX_WITNESS_LEN, AUTH_TYPE_NULL, AUTH_TYPE_ROTATE, AUTH_TYPE_UNINSTALL};

    #[storage]
    struct Storage<Context> {
        authenticators: Map<AztecAddress, PrivateMutable<AuthenticatorNote, Context>, Context>,
        test: PublicMutable<Field, Context>,
    }

    // 80017
    #[private]
    #[initializer]
    fn constructor(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN]
    ) {
        debug_log("constructor...");
        let this = context.this_address();
        // assert(context.msg_sender() == this, "only the owner can install authenticators");

        _install_authenticator(&mut context, this, authenticator_address, signing_pubkeys);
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

    #[private]
    #[noinitcheck]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    #[private]
    #[view]
    fn test_get_note() -> pub Field {
        // let mut note = storage.authenticators.at(AztecAddress::zero()).get_note().note;
         let this = context.this_address();

        let authenticator_address = AztecAddress::zero();
        let mut authenticator = storage.authenticators.at(authenticator_address).get_note().note;

        storage.authenticators.at(authenticator_address).replace(&mut authenticator).emit(
            encode_and_encrypt_note(&mut context, this, this),
        );

        authenticator.enabled as Field
    }

    #[public]
    #[view]
    fn test_get_note_public() -> pub Field {
        // let mut note = storage.authenticators.at(AztecAddress::zero()).get_note().note;
        storage.test.write(1);
        storage.test.read()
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

        // gate count: 76250
        if ((auth_type == AUTH_TYPE_NULL) | (auth_type == AUTH_TYPE_ROTATE)) {
            let authenticator_note_emission = storage.authenticators.at(AztecAddress::from_field(witness[1])).get_note();
            authenticator_note_emission.emit(
                encode_and_encrypt_note(context, this, this),
            );
            let mut authenticator = authenticator_note_emission.note;

            assert(authenticator.enabled, "authenticator not installed");
            if (auth_type == AUTH_TYPE_NULL) {
                verification = authenticator.validate(context, outer_hash);
            } else {
                authenticator.rotate(context, outer_hash);
            } 

        } else if (auth_type == AUTH_TYPE_UNINSTALL) {
            let authenticator_address = AztecAddress::from_field(witness[1]);
            let mut authenticator = storage.authenticators.at(authenticator_address).get_note().note;
            assert(authenticator.enabled, "authenticator not installed");
            authenticator.enabled = false;

            authenticator.uninstall(context, outer_hash);

            storage.authenticators.at(authenticator_address).replace(&mut authenticator).emit(
                encode_and_encrypt_note(context, this, this),
            );
        } else {
            debug_log_format("auth_type is not valid: {}", [auth_type]);
            verification = false;
        }

        debug_log_format("verification: {}", [verification as Field]);
        verification
    }

    // 78413
    #[private]
    fn install_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN]
    ) {
        debug_log("install_authenticator...");

        let this = context.this_address();
        assert(context.msg_sender() == this, "only the owner can install authenticators");

        _install_authenticator(&mut context, this, authenticator_address, signing_pubkeys);
    }

    #[contract_library_method]
    fn _install_authenticator(
        context: &mut PrivateContext,
        this_address: AztecAddress,
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN]
    ) {
        let storage = Storage::init(context);

        let mut authenticator = AuthenticatorNote::new(authenticator_address, true, this_address);
        storage.authenticators.at(authenticator_address).initialize(&mut authenticator).emit(
            encode_and_encrypt_note(context, this_address, this_address),
        );

        authenticator.install(context, signing_pubkeys);
    }

    unconstrained fn is_authenticator_installed(authenticator: AztecAddress) -> pub bool {
        storage.authenticators.at(authenticator).view_note().enabled
    }
}

