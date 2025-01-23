use dep::aztec::macros::aztec;
mod authenticator_note;

// VERSION=0.70.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.70.0 aztec codegen ./ -o ../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global INIT_SLOT: Field = 0x696E6974; // hex of "init" in UTF-8/ASCII
global INIT_SECRET_LENGTH: u32 = 3; // secret_hash == H(secret_key + chain_id + version)
global INIT_SUCCESS_VALUE: Field = 1;

// witness format:
// witness[0] = is_init
// witness[1] = authenticator_address
// witness[2..] = authenticator_signature

#[aztec]
contract KernelAccountContract {
    use dep::aztec::{
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        keys::getters::get_public_keys,
        macros::{functions::{initializer, internal, noinitcheck, public, private, view}, storage::storage},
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

    use dep::value_note::value_note::ValueNote;

    use crate::authenticator_note::{AuthenticatorNote, INSTALL_KEYS_LEN};
    use crate::{INIT_SECRET_LENGTH, INIT_SLOT, INIT_SUCCESS_VALUE, MAX_WITNESS_LEN};

    #[storage]
    struct Storage<Context> {
        authenticators: Map<AztecAddress, PrivateMutable<AuthenticatorNote, Context>, Context>,
        nonces: Map<Field, PrivateMutable<ValueNote, Context>, Context>,
    }

    #[private]
    #[noinitcheck]
    fn entrypoint(app_payload: AppPayload, fee_payload: FeePayload, cancellable: bool) {
        dep::aztec::oracle::debug_log::debug_log("entrypoint...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        debug_log("actions initialized");
       
        actions.entrypoint(app_payload, fee_payload, cancellable);
        debug_log("actions entrypoint done");

        // TODO: add cancelable logic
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

        let mut verification = true;

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let is_init = witness[0]; // 0 = non_init, 1 = init
        dep::aztec::oracle::debug_log::debug_log_format("is_init: {}", [is_init]);

        let this = context.this_address();

        // gate count:
        // is_init == 0: 75104
        // is_init == 1: 68382
        if (is_init == 0) {
            
            let authenticator_address = AztecAddress::from_field(witness[1]);
            let authenticator_note_emisssion = storage.authenticators.at(authenticator_address).get_note();
            authenticator_note_emisssion.emit(encode_and_encrypt_note(context, this, this));
            let mut authenticator = authenticator_note_emisssion.note;

            assert(authenticator.enabled, "authenticator not installed");
            verification = authenticator.validate(context, outer_hash);
        } else if (is_init == 1) {
            // NOTE: This init flow can only be done once. If it's done again, it will fail at initialize()
            // TODO: validate method sig is install_authenticator() and target is this.
            // To prevent owner from doing unrelated calls without initializing authenticator.
            let mut init_note = ValueNote::new(INIT_SUCCESS_VALUE, this);
            storage.nonces.at(INIT_SLOT).initialize(&mut init_note).emit(
                encode_and_encrypt_note(context, this, this),
            );
        } else if (is_init == 2) {
            dep::aztec::oracle::debug_log::debug_log("is_init == 2");

            // note: only those who have secret key for the existing note can rotate
            let authenticator_address = AztecAddress::from_field(witness[1]);
            let authenticator_note_emisssion = storage.authenticators.at(authenticator_address).get_note();
            authenticator_note_emisssion.emit(encode_and_encrypt_note(context, this, this));
            let mut authenticator = authenticator_note_emisssion.note;
            dep::aztec::oracle::debug_log::debug_log("emitted authenticator_note_emisssion.emit");

            assert(authenticator.enabled, "authenticator not installed");
            dep::aztec::oracle::debug_log::debug_log("authenticator.enabled");
            authenticator.rotate(context, outer_hash);
            dep::aztec::oracle::debug_log::debug_log("authenticator.rotate done");
        } else {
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
        // TODO: should properly assert (authenticator.enabled == false) ?
        // otherwise, error message is vague i.e. is_some() == null.
        storage.authenticators.at(authenticator_address).initialize(&mut authenticator).emit(
            encode_and_encrypt_note(&mut context, this, this),
        );
        authenticator.install(&mut context, signing_pubkeys);
    }

    #[private]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {
        let this = context.this_address();
        assert(context.msg_sender() == this, "only the owner can uninstall authenticators");

        // instead of view and replace, do it all in one go
        // gate count: 56245
        let storage_slot = storage.authenticators.at(authenticator_address).get_storage_slot();
        let mut (authenticator_note, note_hash_for_read_request): (AuthenticatorNote, Field) =
            get_note(&mut context, storage_slot);

        destroy_note_unsafe(&mut context, authenticator_note, note_hash_for_read_request);
        // let mut new_authenticator_note = AuthenticatorNote::empty();
        let mut new_authenticator_note = AuthenticatorNote::new(AztecAddress::zero(), false, this);
        create_note(&mut context, storage_slot, &mut authenticator_note).emit(
            encode_and_encrypt_note(&mut context, this, this),
        );

        // legacy way also fails.
        // gate count: 59461
        // let mut authenticator_note = storage.authenticators.at(authenticator_address).get_note().note;
        // let mut new_authenticator_note = AuthenticatorNote::empty();
        // storage.authenticators.at(authenticator_address).replace(&mut new_authenticator_note).emit(encode_and_encrypt_note(&mut context, this, this));

        authenticator_note.uninstall(&mut context);
    }

    // TODO: maybe place this into entrypoint to reduce the number of kernel calls
    // #[private]
    // #[internal]
    // fn _validate_and_update_nonce(nonce_key: Field, nonce_value: Field) {
    //     dep::aztec::oracle::debug_log::debug_log("validate_and_update_nonce...");
    //     let this = context.this_address();

    //     assert(nonce_key != INIT_SLOT, "invalid nonce");

    //     debug_log_format("nonce_key: {}", [nonce_key]);
    //     debug_log_format("nonce_value: {}", [nonce_value]);

    //     // TODO: check if nonce is already used by getting nonce note and checking if it's used
    //     // TODO: how to get note which is potentially not existent when `get_note()` always throws for non-existent notes...
    //     // TODO: better error handling: it fails if the same nonce is passed and an error message should be shown instead of `self.is_some()` error

    //     let mut value = ValueNote::new(nonce_value, this);
    //     storage.nonces.at(nonce_key).initialize_or_replace(&mut value).emit(encode_and_encrypt_note(
    //         &mut context,
    //         this,
    //         this,
    //     ));
    //     debug_log("nonce validation done");
    // }

    #[private]
    fn empty_method() {}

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

