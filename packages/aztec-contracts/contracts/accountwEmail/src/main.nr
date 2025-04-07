use dep::aztec::macros::aztec;
mod account_actions;
// mod test;
mod utils;
mod boolNote;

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
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note, retrieved_note::RetrievedNote},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PrivateContext, SharedMutable, PrivateImmutable, PublicImmutable, PrivateMutable},
        protocol_types::{traits::{ToField, FromField}, storage::map::derive_storage_slot_in_map},
    };

    use dep::authwit::{
        auth_witness::get_auth_witness,
        entrypoint::{app::AppPayload, fee::FeePayload},
    };

    // use dep::uint_note::uint_note::{PartialUintNote, UintNote};
    use crate::boolNote::BoolNote;

    use crate::account_actions::AccountActions;
    use crate::{CHANGE_AUTHORIZED_DELAY_BLOCKS, MAX_WITNESS_LEN};
    // use crate::utils::{_install_authenticator};
    use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};
    use dep::email_registry::{EmailRegistry, jwt::verifyJwt::JWTInput};

    #[storage]
    struct Storage<Context> {
        authenticator_enabled: Map<AztecAddress, PrivateMutable<BoolNote, Context>, Context>,
        initialized: PrivateImmutable<BoolNote, Context>,
    }

    #[private]
    #[initializer]
    fn constructor(authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],) {
        //we cannot call a function from here, but then we cannot get around the sharedmutable delay to batch.
        //as all other calls are going to go through the entrypoint, and the authenticator_enabled is going to be false.
        let initialized = unsafe { is_initialized() };
        assert(!initialized, "KernelAccount already initialized");

        let this = context.this_address();

        debug_log("[KernelAccount] constructor...");

        let note = BoolNote::new(true, authenticator_address);
        storage.authenticator_enabled.at(authenticator_address).initialize(note).emit(encode_and_encrypt_note_unconstrained(
            &mut context,
            this,
            this,
        ));

        //constrain the note
        let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, authenticator_address);
        let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<BoolNote>, Field) =
            get_note(&mut context, storage_slot);

        let value: bool = retrieved_note.note.boolean;
        
        assert(value == true, "authenticator not enabled");

        debug_log("[KernelAccount] enable authenticator done");

        let note = BoolNote::new(true, context.this_address());
        storage.initialized.initialize(note).emit(encode_and_encrypt_note_unconstrained(
            &mut context,
            this,
            this,
        ));

        //read the note to make sure it was initialized
        let initialized = storage.initialized.get_note().boolean;
        assert(initialized == true, "KernelAccount not initialized");

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);

    }

    //uncomment for the TXE tests
    //included this so i did not have to include mock signing keys for tests
    #[private]
    fn init_just_test() {
        let this = context.this_address();
        assert(
            context.msg_sender() == this,
            "only kernel account can install authenticator",
        );

        let initialized = unsafe { is_initialized() };
        assert(!initialized, "KernelAccount already initialized");

        let note = BoolNote::new(true, this);
        storage.initialized.initialize(note).emit(encode_and_encrypt_note(
            &mut context,
            this,
            this,
        ));

         //read the note to make sure it was initialized
        let initialized = storage.initialized.get_note().boolean;
        assert(initialized == true, "KernelAccount not initialized");
        //this is fine, this issue is the entrypoint that gets called
        //therefore the authenticator needs to be modified too
    }

    

    #[private]
    fn constructor_no_email(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
    ) {
        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can install authenticator",
        );

        let initialized = unsafe { is_initialized() };
        assert(!initialized, "KernelAccount already initialized");

        let this = context.this_address();

        debug_log("[KernelAccount] constructor...");

        let note = BoolNote::new(true, authenticator_address);
        storage.authenticator_enabled.at(authenticator_address).initialize(note).emit(encode_and_encrypt_note_unconstrained(
            &mut context,
            this,
            this,
        ));

        //constrain the note
        let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, authenticator_address);
        let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<BoolNote>, Field) =
            get_note(&mut context, storage_slot);

        let value: bool = retrieved_note.note.boolean;
        
        assert(value == true, "authenticator not enabled");

        debug_log("[KernelAccount] enable authenticator done");

        let note = BoolNote::new(true, context.this_address());
        storage.initialized.initialize(note).emit(encode_and_encrypt_note_unconstrained(
            &mut context,
            this,
            this,
        ));

        //read the note to make sure it was initialized
        let initialized = storage.initialized.get_note().boolean;
        assert(initialized == true, "KernelAccount not initialized");

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);

    }

    #[private]
    fn constructor_email(
        authenticator_address: AztecAddress,
        signing_pubkeys: [Field; INSTALL_KEYS_LEN],
        emailRegistryAddress: AztecAddress,
        jwt: JWTInput,
    ) {
        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can install authenticator",
        );

        let initialized = unsafe { is_initialized() };
        assert(!initialized, "KernelAccount already initialized");



        debug_log("[KernelAccount] constructor...");
        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);

        //install the authenticator
        let note = BoolNote::new(true, authenticator_address);
        let this = context.this_address();
        storage.authenticator_enabled.at(authenticator_address).initialize(note).emit(encode_and_encrypt_note_unconstrained(
            &mut context,
            this,
            this,
        ));
        //constrain the note
        let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, authenticator_address);
        let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<BoolNote>, Field) =
            get_note(&mut context, storage_slot);

        let value: bool = retrieved_note.note.boolean;
        
        assert(value == true, "authenticator not enabled");
        debug_log("[KernelAccount] enable authenticator done");

        EmailRegistry::at(emailRegistryAddress).add_email(jwt).call(&mut context);

        let note = BoolNote::new(true, context.this_address());
        storage.initialized.initialize(note).emit(encode_and_encrypt_note_unconstrained(
            &mut context,
            this,
            this,
        ));

        //read the note to make sure it was initialized
        let initialized = storage.initialized.get_note().boolean;
        assert(initialized == true, "KernelAccount not initialized");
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
        let this = context.this_address();
        let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, authenticator_address);
        let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<BoolNote>, Field) =
            get_note(context, storage_slot);
        let value: bool = retrieved_note.note.boolean;
        
        assert(value == true, "authenticator not enabled");

        //destroy the note
        destroy_note_unsafe(
            context,
            retrieved_note,
            note_hash_for_read_request,
        );

        //re-emit the note
        create_note(
            context,
            storage_slot,
            retrieved_note.note,
        ).emit(encode_and_encrypt_note_unconstrained(
            context,
            this,
            this,
        ));

        //re-constrain the note
        let (retrieved_note2, note_hash_for_read_request2) : (RetrievedNote<BoolNote>, Field) =
            get_note(context, storage_slot);
        let value: bool = retrieved_note2.note.boolean;
        
        assert(value == true, "authenticator not enabled");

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

        let this = context.this_address();
        let is_enabled =
            storage.authenticator_enabled.at(authenticator_address).get_note();
            //emit note unconstrained, then constrain
            is_enabled.emit(encode_and_encrypt_note_unconstrained(
                &mut context,
                this,
                this,
            ));
            //constrain the note
            let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, authenticator_address);
            let mut (retrieved_note, note_hash_for_read_request) : (RetrievedNote<BoolNote>, Field) =
                get_note(&mut context, storage_slot);
            let value: bool = retrieved_note.note.boolean;
            
        if is_enabled.note.boolean == true {
            assert(false, "authenticator already installed");
        }

        //install the authenticator
        let note = BoolNote::new(true, authenticator_address);
        storage.authenticator_enabled.at(authenticator_address).initialize(note).emit(encode_and_encrypt_note_unconstrained(
            &mut context,
            this,
            this,
        ));
        //constrain the note
        let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, authenticator_address);
        let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<BoolNote>, Field) =
            get_note(&mut context, storage_slot);

        let value: bool = retrieved_note.note.boolean;
        
        assert(value == true, "authenticator not enabled");

        Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut context);
    }

    #[private]
    fn uninstall_authenticator(authenticator_address: AztecAddress) {

        assert(
            context.msg_sender() == context.this_address(),
            "only kernel account can uninstall authenticator",
        );

    
        let is_enabled = storage.authenticator_enabled.at(authenticator_address).get_note();
        let this = context.this_address();

        //if the value from the note is 1, then the authenticator is installed
        if is_enabled.note.boolean == true {
            //emit the note again, authenticator_address);
            is_enabled.emit(encode_and_encrypt_note_unconstrained(
                &mut context,
                this,
                this,
            )); 

            //constrain the note
            let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, context.this_address());
            let mut (retrieved_note, note_hash_for_read_request) : (RetrievedNote<BoolNote>, Field) =
                get_note(&mut context, storage_slot);
            let value: bool = retrieved_note.note.boolean;
            
            assert(value == true, "authenticator not installed");

            Authenticator::at(authenticator_address).uninstall().call(&mut context);
        } else {
            //if the authenticator is not installed, emit the original note again
            is_enabled.emit(encode_and_encrypt_note_unconstrained(
                &mut context,
                this,
                this,
            ));
            //constrain the value of the note
            let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, context.this_address());
            let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<BoolNote>, Field) =
                get_note(&mut context, storage_slot);
            let value: bool = retrieved_note.note.boolean;
            //assert that the authenticator is not installed
            assert(value == false, "authenticator not installed");
            assert(false, "authenticator not installed");
        }
    }

    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool  {
        let note = storage.authenticator_enabled.at(authenticator).view_note().boolean;
        note
    }

    #[internal]
    unconstrained fn is_initialized() -> bool {
        let initialized = storage.initialized.is_initialized();
        debug_log_format("initialized: {}", [initialized as Field]);
        initialized
        //checked that even if this always returns false, you cannot initialize the account twice
    }
}