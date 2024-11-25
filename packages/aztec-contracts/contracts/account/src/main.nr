use dep::aztec::macros::aztec;
mod authenticator_note;

// VERSION=0.62.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.62.0 aztec codegen ./ -o ../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global INIT_SECRET_SLOT: Field = 0x696E6974; // hex of "init" in UTF-8/ASCII
global INIT_SECRET_LENGTH: u32 = 3; // secret_hash == H(secret_key + chain_id + version)
global INIT_SUCCESS_VALUE: Field = 1;

#[aztec]
contract KernelAccount {
    use dep::aztec::{
        prelude::{AztecAddress, Map, PrivateContext, PrivateMutable},
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        keys::getters::get_public_keys,
        macros::{storage::storage, functions::{private, initializer, internal, view, noinitcheck}},
        oracle::debug_log::{debug_log, debug_log_format},
    };

    use dep::authwit::{
        entrypoint::{app::AppPayload, fee::FeePayload}, account::AccountActions,
        auth_witness::get_auth_witness,
    }; 

    use dep::value_note::value_note::ValueNote;
    
    use crate::authenticator_note::{AuthenticatorNote, INSTALL_KEYS_LEN};
    use crate::{MAX_WITNESS_LEN, INIT_SECRET_SLOT, INIT_SECRET_LENGTH, INIT_SUCCESS_VALUE};
    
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
        let ovpk_m = get_public_keys(this).ovpk_m;

        let mut init_secret_hash_note = ValueNote::new(init_secret_hash, this);
        storage.nonces.at(INIT_SECRET_SLOT).initialize(&mut init_secret_hash_note).emit(encode_and_encrypt_note(&mut context, ovpk_m, this, this));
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
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
         dep::aztec::oracle::debug_log::debug_log("is_valid_impl...");
        // Load public key from storage
        let storage = Storage::init(context);

        let mut verification = false;

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let this = context.this_address();
        let ovpk_m = get_public_keys(this).ovpk_m;

        let init_secret_hash_note_emission = storage.nonces.at(INIT_SECRET_SLOT).get_note();
        init_secret_hash_note_emission.emit(encode_and_encrypt_note(context, ovpk_m, this, this));
        let mut init_secret_hash = init_secret_hash_note_emission.note;

        debug_log_format("init_secret_hash.value: {}", [init_secret_hash.value]);

        // internally call into other functions. otherwise, it fails due to note-counting issue.
        // e.g. "Note hash counters must be strictly increasing. Current counter: 4. Previous counter: 12."
        // This is expensive, esp for `_validate_with_authenticator` as it's called for every transaction after init.
        if (init_secret_hash.value == INIT_SUCCESS_VALUE) {
           KernelAccount::at(this)._validate_with_authenticator(outer_hash).call(context);
           verification = true;
        } else {
           KernelAccount::at(this)._validate_init_secret(outer_hash).call(context);
           verification = true;
        }

        debug_log_format("verification: {}", [verification as Field]);

        verification
    }

    #[private]
    #[internal]
    fn _validate_with_authenticator(outer_hash:Field) {
        debug_log("validate_init_secret...");
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let this = context.this_address();
        let ovpk_m = get_public_keys(this).ovpk_m;

        debug_log_format("witness[0]: {}", [witness[0]]);
        let authenticator_address = AztecAddress::from_field(witness[0]);
        // Get authenticator note

        let authenticator_note_emisssion = storage.authenticators.at(authenticator_address).get_note();
        authenticator_note_emisssion.emit(encode_and_encrypt_note(&mut context, ovpk_m, this, this));
        let mut authenticator = authenticator_note_emisssion.note;

        debug_log_format("authenticator.address: {}", [authenticator.address.to_field()]);
        debug_log_format("authenticator.enabled: {}", [authenticator.enabled.to_field()]);
        assert(authenticator.enabled, "authenticator not installed");

        // verification = authenticator.validate(context, outer_hash);
        let ret = authenticator.validate(&mut context, outer_hash);
        assert(ret, "validation failed");
    }

    #[private]
    #[internal]
    fn _validate_init_secret(outer_hash: Field) {
        debug_log("validate_init_secret...");
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let this = context.this_address();
        let ovpk_m = get_public_keys(this).ovpk_m;

        let mut init_secret: [Field; INIT_SECRET_LENGTH] = [0; INIT_SECRET_LENGTH];

        for i in 0..INIT_SECRET_LENGTH {
            debug_log_format("witness: {}", [i as Field, witness[i]]);
            init_secret[i] = witness[i];
        }

        let computed_init_secret_hash = dep::std::hash::pedersen_hash(init_secret);
        debug_log_format("computed_init_secret_hash: {}", [computed_init_secret_hash]);

        let init_secret_hash_note_emission = storage.nonces.at(INIT_SECRET_SLOT).get_note();
        init_secret_hash_note_emission.emit(encode_and_encrypt_note(&mut context, ovpk_m, this, this));
        let mut init_secret_hash = init_secret_hash_note_emission.note;

        assert(init_secret_hash.value == computed_init_secret_hash, "invalid secret");

        init_secret_hash.value = INIT_SUCCESS_VALUE;
        storage.nonces.at(INIT_SECRET_SLOT).replace(&mut init_secret_hash).emit(encode_and_encrypt_note(&mut context, ovpk_m, this, this));
    }

    #[private]
    fn install_authenticator(authenticator_address: AztecAddress, signing_pubkeys:[Field; INSTALL_KEYS_LEN]) {
        let this = context.this_address();
        assert(context.msg_sender() == this, "only the owner can install authenticators");

        let ovpk_m = get_public_keys(this).ovpk_m;

        let mut authenticator = AuthenticatorNote::new(authenticator_address, true, this);
        storage.authenticators.at(authenticator_address).initialize(&mut authenticator).emit(encode_and_encrypt_note(&mut context, ovpk_m, this, this));
        authenticator.install(&mut context, signing_pubkeys);
    }

    #[private]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {
        let this = context.this_address();
        assert(context.msg_sender() == this, "only the owner can uninstall authenticators");
       
        let ovpk_m = get_public_keys(this).ovpk_m;

        let mut authenticator_note = storage.authenticators.at(authenticator_address).get_note().note;
        
        let mut new_authenticator_note = AuthenticatorNote::empty();
        storage.authenticators.at(authenticator_address).replace(&mut new_authenticator_note).emit(encode_and_encrypt_note(&mut context, ovpk_m, this, this));
        authenticator_note.uninstall(&mut context);
    }

    // TODO: implement 2D nonce
    // TODO: maybe place this into entrypoint to reduce the number of kernel calls
    #[private]
    #[internal]
    fn _validate_and_update_nonce(nonce_key: Field, nonce_value: Field) {
        dep::aztec::oracle::debug_log::debug_log("validate_and_update_nonce...");
        let this = context.this_address();
        let ovpk_m = get_public_keys(this).ovpk_m;

        assert(nonce_key != INIT_SECRET_SLOT, "invalid nonce");

        debug_log_format("nonce_key: {}", [nonce_key]);
        debug_log_format("nonce_value: {}", [nonce_value]);

        // TODO: check if nonce is already used by getting nonce note and checking if it's used
        // TODO: how to get note which is potentially not existent when `get_note()` always throws for non-existent notes...
        // TODO: better error handling: it fails if the same nonce is passed and an error message should be shown instead of `self.is_some()` error

        let mut value = ValueNote::new(nonce_value, this);
        storage.nonces.at(nonce_key).initialize_or_replace(&mut value).emit(encode_and_encrypt_note(&mut context, ovpk_m, this, this));
        debug_log("nonce validation done");
    }

    unconstrained fn get_nonce(nonce_key: Field) -> pub Field {
        storage.nonces.at(nonce_key).view_note().value 
    }

    unconstrained fn is_authenticator_installed(authenticator: AztecAddress) -> pub bool {
        storage.authenticators.at(authenticator).view_note().enabled
    }

    unconstrained fn is_initialized() -> pub bool {
        storage.nonces.at(INIT_SECRET_SLOT).view_note().value == INIT_SUCCESS_VALUE
    }

}

