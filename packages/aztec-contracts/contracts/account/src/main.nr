use dep::aztec::macros::aztec;
mod authenticator_note;

// VERSION=0.70.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.70.0 aztec codegen ./ -o ../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global INIT_SLOT: Field = 0x696E6974; // hex of "init" in UTF-8/ASCII
global INIT_SUCCESS_VALUE: Field = 1;
global AUTH_TYPE_NULL: Field = 0;
global AUTH_TYPE_INIT: Field = 1;
global AUTH_TYPE_ROTATE: Field = 2;
global AUTH_TYPE_UNINSTALL: Field = 3;

// witness format:
// witness[0] = auth_type
// witness[1] = authenticator_address
// witness[2..] = authenticator_signature

#[aztec]
contract KernelAccount {
    use dep::aztec::{
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        macros::{functions::{initializer, noinitcheck, private, view}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PrivateContext, PrivateMutable},
        state_vars::storage::Storage::get_storage_slot,
    };

    use dep::authwit::{
        account::AccountActions,
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    use dep::value_note::value_note::ValueNote;

    use crate::authenticator_note::{AuthenticatorNote, INSTALL_KEYS_LEN};
    use crate::{INIT_SLOT, INIT_SUCCESS_VALUE, MAX_WITNESS_LEN, AUTH_TYPE_NULL, AUTH_TYPE_INIT, AUTH_TYPE_ROTATE, AUTH_TYPE_UNINSTALL};

    #[storage]
    struct Storage<Context> {
        authenticators: Map<AztecAddress, PrivateMutable<AuthenticatorNote, Context>, Context>,
        nonces: Map<Field, PrivateMutable<ValueNote, Context>, Context>,
    }

    #[private]
    #[noinitcheck]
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
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("is_valid_impl...");
        // Load public key from storage
        let storage = Storage::init(context);

        let mut verification = true;

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let auth_type = witness[0]; // 0 = null, 1 = init, 2 = rotate
        debug_log_format("auth_type: {}", [auth_type]);

        let this = context.this_address();

        // gate count: 76250
        if ((auth_type == AUTH_TYPE_NULL) | (auth_type == AUTH_TYPE_ROTATE)) {
            let storage_slot = storage.authenticators.at(AztecAddress::from_field(witness[1])).get_storage_slot();
            let mut (authenticator, note_hash_for_read_request): (AuthenticatorNote, Field) = get_note(context, storage_slot);
            
            destroy_note_unsafe(context, authenticator, note_hash_for_read_request);
            create_note(context, storage_slot, &mut authenticator).emit(
                encode_and_encrypt_note(context, this, this),
            );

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
            
        } else if (auth_type == AUTH_TYPE_INIT) {
            // NOTE: This init flow can only be done once. If it's done again, it will fail at initialize()
            // TODO: validate method sig is install_authenticator() and target is this.
            // To prevent owner from doing unrelated calls without initializing authenticator.
            let mut init_note = ValueNote::new(INIT_SUCCESS_VALUE, this);
            storage.nonces.at(INIT_SLOT).initialize(&mut init_note).emit(
                encode_and_encrypt_note(context, this, this),
            );
        } else {
            debug_log_format("auth_type is not valid: {}", [auth_type]);
            verification = false;
        }

        debug_log_format("verification: {}", [verification as Field]);
        verification
    }

    #[private]
    fn install_authenticator(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        let this = context.this_address();
        assert(context.msg_sender() == this, "only the owner can install authenticators");

        let mut authenticator = AuthenticatorNote::new(authenticator_address, true, this);
        storage.authenticators.at(authenticator_address).initialize(&mut authenticator).emit(
            encode_and_encrypt_note(&mut context, this, this),
        );
        authenticator.install(&mut context, signing_pubkeys);
    }

    unconstrained fn get_nonce(nonce_key: Field) -> pub Field {
        storage.nonces.at(nonce_key).view_note().value
    }

    unconstrained fn is_authenticator_installed(authenticator: AztecAddress) -> pub bool {
        storage.authenticators.at(authenticator).view_note().enabled
    }

    unconstrained fn is_initialized() -> pub bool {
        storage.nonces.at(INIT_SLOT).view_note().value == INIT_SUCCESS_VALUE
    }   
}

