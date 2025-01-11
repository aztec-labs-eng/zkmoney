use dep::aztec::macros::aztec;
mod authenticator_note;
mod account_actions;
use dep::authenticators_interface;

// VERSION=0.67.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.67.0 aztec codegen ./ -o ../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global INIT_SECRET_SLOT: Field = 0x696E6974; // hex of "init" in UTF-8/ASCII
global INIT_SECRET_LENGTH: u32 = 3; // secret_hash == H(secret_key + chain_id + version)
global INIT_SUCCESS_VALUE: Field = 1;

// witness format:
// witness[0] = is_init
// witness[1] = authenticator_address
// witness[2..] = authenticator_signature

#[aztec]
contract KernelAccount {
    use dep::aztec::{
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        keys::getters::get_public_keys,
        macros::{functions::{initializer, internal, noinitcheck, private, view}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PrivateContext, PrivateMutable},
        state_vars::storage::Storage::get_storage_slot,
    };

    // account::AccountActions,
    use dep::authwit::{
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    use dep::value_note::value_note::ValueNote;

    use crate::account_actions::AccountActions;
    use crate::authenticator_note::{AuthenticatorNote, INSTALL_KEYS_LEN};
    use crate::{INIT_SECRET_LENGTH, INIT_SECRET_SLOT, INIT_SUCCESS_VALUE, MAX_WITNESS_LEN};

    #[storage]
    struct Storage<Context> {
        authenticators: Map<AztecAddress, PrivateMutable<AuthenticatorNote, Context>, Context>,
        nonces: Map<Field, PrivateMutable<ValueNote, Context>, Context>,
    }

    #[private]
    #[initializer]
    fn constructor(init_secret_hash: Field) {
        debug_log_format("init_secret_hash: {}", [init_secret_hash]);
        let this = context.this_address();

        let mut init_secret_hash_note = ValueNote::new(init_secret_hash, this);
        storage.nonces.at(INIT_SECRET_SLOT).initialize(&mut init_secret_hash_note).emit(
            encode_and_encrypt_note(&mut context, this, this),
        );
    }

    // Note: If you globally change the entrypoint signature don't forget to update default_entrypoint.ts
    #[private]
    #[noinitcheck]
    fn entrypoint(app_payload: AppPayload, fee_payload: FeePayload, cancellable: bool) {
        // debug_log("entrypoint...");
        dep::aztec::oracle::debug_log::debug_log("entrypoint...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        debug_log("actions initialized");
        actions.entrypoint(app_payload, fee_payload, cancellable);
        debug_log("actions entrypoint done");

        // validate nonce
        // TODO: nonce_key should be provided somehow, e.g. in the app_payload to enable 2D nonce
        // KernelAccount::at(context.this_address())._validate_and_update_nonce(0, app_payload.nonce);
    }

    #[private]
    #[noinitcheck]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field, app_payload: AppPayload) -> bool {
        dep::aztec::oracle::debug_log::debug_log("is_valid_impl...");
        // Load public key from storage
        let storage = Storage::init(context);

        let mut verification = true;

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let is_init = witness[0]; // 0 = non_init, 1 = init

        let this = context.this_address();

        // if init is true, validate init secret and setup authenticator
        // if init is false, validate with authenticator. normal validation flow.
        // attacker can't snipe init as he doesn't know the secret.
        // attacker can't do non_init flow too as no authenticator is initialized
        // - authenticator.enabled is false. even throws an error before even trying to read uninitialized authenticator note.
        if (is_init == 0) {
            KernelAccount::at(this)._validate_with_authenticator(outer_hash, app_payload).call(context);
        } else if (is_init == 1) {
            KernelAccount::at(this)._validate_init_secret(outer_hash).call(context);
            // TODO: validate method sig is install_authenticator() and target is this.
            // To prevent owner from doing unrelated calls without initializing authenticator.
        } else {
            verification = false;
        }

        debug_log_format("verification: {}", [verification as Field]);
        verification
    }

    #[private]
    #[internal]
    fn _validate_with_authenticator(outer_hash: Field, app_payload: AppPayload) {
        debug_log("_validate_with_authenticator...");
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let this = context.this_address();

        debug_log_format("witness[1]: {}", [witness[1]]);
        let authenticator_address = AztecAddress::from_field(witness[1]);
        // Get authenticator note

        let authenticator_note_emisssion =
            storage.authenticators.at(authenticator_address).get_note();
        authenticator_note_emisssion.emit(encode_and_encrypt_note(&mut context, this, this));
        let mut authenticator = authenticator_note_emisssion.note;

        debug_log_format(
            "authenticator.address: {}",
            [authenticator.address.to_field()],
        );
        debug_log_format(
            "authenticator.enabled: {}",
            [authenticator.enabled.to_field()],
        );
        assert(authenticator.enabled, "authenticator not installed");

        // verification = authenticator.validate(context, outer_hash);
        let ret = authenticator.validate(&mut context, outer_hash, app_payload);
        debug_log_format("ret: {}", [ret as Field]);
        assert(ret, "validation failed");
    }

    #[private]
    #[internal]
    fn _validate_init_secret(outer_hash: Field) {
        debug_log("validate_init_secret...");
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let this = context.this_address();

        let init_secret_hash_note_emission = storage.nonces.at(INIT_SECRET_SLOT).get_note();
        init_secret_hash_note_emission.emit(encode_and_encrypt_note(&mut context, this, this));
        let mut init_secret_hash = init_secret_hash_note_emission.note;

        debug_log_format("init_secret_hash.value: {}", [init_secret_hash.value]);
        // prevent re-initialization
        assert(init_secret_hash.value != INIT_SUCCESS_VALUE, "account is already initialized");

        let mut init_secret: [Field; INIT_SECRET_LENGTH] = [0; INIT_SECRET_LENGTH];

        for i in 0..INIT_SECRET_LENGTH {
            debug_log_format("witness: {}", [i as Field, witness[i]]);
            init_secret[i] = witness[i + 1];
        }

        let computed_init_secret_hash =
            dep::std::hash::poseidon2::Poseidon2::hash(init_secret, INIT_SECRET_LENGTH);
        debug_log_format("computed_init_secret_hash: {}", [computed_init_secret_hash]);

        assert(init_secret_hash.value == computed_init_secret_hash, "invalid secret");

        init_secret_hash.value = INIT_SUCCESS_VALUE;
        storage.nonces.at(INIT_SECRET_SLOT).replace(&mut init_secret_hash).emit(
            encode_and_encrypt_note(&mut context, this, this),
        );
    }

    #[private]
    fn install_authenticator(
        authenticator_address: AztecAddress,
        keys: [Field; INSTALL_KEYS_LEN],
        is_with_app_payload: bool,
    ) {
        let this = context.this_address();
        assert(context.msg_sender() == this, "only the owner can install authenticators");

        let mut authenticator = AuthenticatorNote::new(authenticator_address, is_with_app_payload, true, this);
        // TODO: should properly assert (authenticator.enabled == false) ?
        // otherwise, error message is vague i.e. is_some() == null.
        storage.authenticators.at(authenticator_address).initialize(&mut authenticator).emit(
            encode_and_encrypt_note(&mut context, this, this),
        );
        authenticator.install(&mut context, keys);
    }

    #[private]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {
        let this = context.this_address();
        assert(context.msg_sender() == this, "only the owner can uninstall authenticators");

        // instead of view and replace, do it all in one go
        let storage_slot = storage.authenticators.at(authenticator_address).get_storage_slot();
        let mut (authenticator_note, note_hash_for_read_request): (AuthenticatorNote, Field) =
            get_note(&mut context, storage_slot);

        destroy_note_unsafe(&mut context, authenticator_note, note_hash_for_read_request);
        let mut new_authenticator_note = AuthenticatorNote::empty();
        create_note(&mut context, storage_slot, &mut authenticator_note).emit(
            encode_and_encrypt_note(&mut context, this, this),
        );

        // legacy way also fails.
        // let mut authenticator_note = storage.authenticators.at(authenticator_address).get_note().note;
        // let mut new_authenticator_note = AuthenticatorNote::empty();
        // storage.authenticators.at(authenticator_address).replace(&mut new_authenticator_note).emit(encode_and_encrypt_note(&mut context, ovpk_m, this, this));

        authenticator_note.uninstall(&mut context);
    }

    // TODO: implement 2D nonce
    // TODO: maybe place this into entrypoint to reduce the number of kernel calls
    #[private]
    #[internal]
    fn _validate_and_update_nonce(nonce_key: Field, nonce_value: Field) {
        dep::aztec::oracle::debug_log::debug_log("validate_and_update_nonce...");
        let this = context.this_address();

        assert(nonce_key != INIT_SECRET_SLOT, "invalid nonce");

        debug_log_format("nonce_key: {}", [nonce_key]);
        debug_log_format("nonce_value: {}", [nonce_value]);

        // TODO: check if nonce is already used by getting nonce note and checking if it's used
        // TODO: how to get note which is potentially not existent when `get_note()` always throws for non-existent notes...
        // TODO: better error handling: it fails if the same nonce is passed and an error message should be shown instead of `self.is_some()` error

        let mut value = ValueNote::new(nonce_value, this);
        storage.nonces.at(nonce_key).initialize_or_replace(&mut value).emit(encode_and_encrypt_note(
            &mut context,
            this,
            this,
        ));
        debug_log("nonce validation done");
    }

    unconstrained fn get_nonce(nonce_key: Field) -> pub Field {
        storage.nonces.at(nonce_key).view_note().value
    }

    // unconstrained fn is_authenticator_installed(authenticator: AztecAddress) -> pub bool {
    //     storage.authenticators.at(authenticator).view_note().enabled
    // }

    unconstrained fn is_authenticator_installed(authenticator: AztecAddress) -> pub bool {
        storage.authenticators.at(authenticator).is_initialized()
    }

    unconstrained fn is_initialized() -> pub bool {
        storage.nonces.at(INIT_SECRET_SLOT).view_note().value == INIT_SUCCESS_VALUE
    }
}

