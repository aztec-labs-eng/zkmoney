use dep::aztec::macros::aztec;
use dep::sha256;
mod ecdsa_public_key_note;


// VERSION=0.81.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.81.0 aztec codegen ./ -o ../../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global CHANGE_AUTHORIZED_DELAY_BLOCKS: u32 = 3;
global PUBKEY_MAX_INDEX: u128 = 1000;

#[aztec]
contract EcdsaK256Module {
    use dep::aztec::{
        encrypted_logs::log_assembly_strategies::default_aes128::note::{encode_and_encrypt_note, encode_and_encrypt_note_unconstrained},
        keys::getters::get_public_keys,
        macros::{functions::{initializer, noinitcheck, private, public, view, internal}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note, retrieved_note::RetrievedNote},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{
            AztecAddress, FunctionSelector, Map, NoteGetterOptions, PublicContext, PrivateContext,
            PrivateMutable, SharedMutable, PrivateImmutable,
        },
        protocol_types::{traits::{ToField, FromField}, storage::map::derive_storage_slot_in_map},

    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::uint_note::uint_note::{PartialUintNote, UintNote};
    // use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use crate::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::std;
    use dep::sha256::sha256_var;

    use crate::{MAX_WITNESS_LEN, CHANGE_AUTHORIZED_DELAY_BLOCKS, PUBKEY_MAX_INDEX};
    use dep::parser::{field_32_to_u8_32, concat_u8_32, extract_pubkeys_32, u8_32_to_field_array, u8_64_to_field_array, parse_witness_to_key};

    #[storage]
    struct Storage<Context> {
        public_keys: Map<AztecAddress, PrivateMutable<EcdsaPublicKeyNote, Context>, Context>,
        // pubkey_index: Map<AztecAddress, PrivateMutable<UintNote, Context>, Context>,
    }

    // use cases
    // 1. install for the first time
    // 2. install after uninstall (will have to fix this to make this work)
    #[private]
    fn install(keys: [Field; MAX_WITNESS_LEN]) {
        debug_log("[EcdsaK256Module] install...");
        let sender = context.msg_sender();

        //check not initialized
        let initialized = unsafe { is_installed_value(sender) };
        assert(!initialized, "module is already installed");

        // let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        // first call the unconstrained function
        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);
        let mut pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        let pubkey_index = storage.public_keys.at(sender)
            .initialize(pubkey_note)
            .emit(encode_and_encrypt_note_unconstrained(
                &mut context,
                sender, 
                sender
            ));

        //constrain the note
        let storage_slot = derive_storage_slot_in_map(EcdsaK256Module::storage_layout().public_keys.slot, sender);
        let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<EcdsaPublicKeyNote>, Field) =
            get_note(&mut context, storage_slot);

        assert(retrieved_note.note.x == pub_key_x, "invalid pubkey_x");
        assert(retrieved_note.note.y == pub_key_y, "invalid pubkey_y");

        debug_log("[EcdsaK256Module] install done");
    }

    #[private]
    fn uninstall() {
        let sender = context.msg_sender();

        //make sure the module is installed
        let initialized = unsafe { is_installed_value(sender) };
        assert(initialized, "module is not installed");

        //get the value, then make sure it is not an empty note

        let pubkey_note_storage_slot = derive_storage_slot_in_map(EcdsaK256Module::storage_layout().public_keys.slot, sender);
        let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<EcdsaPublicKeyNote>, Field) =
            get_note(&mut context, pubkey_note_storage_slot);
        assert(retrieved_note.note.x != [0; 32], "invalid pubkey_x");
        assert(retrieved_note.note.y != [0; 32], "invalid pubkey_y");

        //destroy the note
        destroy_note_unsafe(
            &mut context,
            retrieved_note,
            note_hash_for_read_request,
        );

        //create the note with the new index
        let note = EcdsaPublicKeyNote::new([0; 32], [0; 32], sender);
        create_note(
            &mut context,
            pubkey_note_storage_slot,
            note,
        ).emit(encode_and_encrypt_note_unconstrained(&mut context, sender, sender));

        //constrain the note
        let (retrieved_note2, note_hash_for_read_request2) : (RetrievedNote<EcdsaPublicKeyNote>, Field) =
            get_note(&mut context, pubkey_note_storage_slot);
        assert(retrieved_note2.note.x == [0; 32], "invalid pubkey_x");
        assert(retrieved_note2.note.y == [0; 32], "invalid pubkey_y");

        debug_log("[EcdsaK256Module] uninstall done");
    }

    #[private]
    fn rotate(keys: [Field; MAX_WITNESS_LEN]) {
        debug_log("[EcdsaK256Module] rotate...");
        // Load public key from storage
        let sender = context.msg_sender();

        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);

        // // let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        // let pubkey_note_storage_slot = derive_storage_slot_in_map(EcdsaK256Module::storage_layout().public_keys.slot, sender);
        // let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<EcdsaPublicKeyNote>, Field) =
        //     get_note(&mut context, pubkey_note_storage_slot);

        // destroy_note_unsafe(
        //     &mut context,
        //     retrieved_note,
        //     note_hash_for_read_request,
        // );

        // extract the public key from the witness and construct the note
        let mut pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        storage.public_keys.at(sender).replace(pubkey_note).emit(encode_and_encrypt_note_unconstrained(&mut context, sender, sender));

        //constrain the note
        let pubkey_note_storage_slot = derive_storage_slot_in_map(EcdsaK256Module::storage_layout().public_keys.slot, sender);
        let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<EcdsaPublicKeyNote>, Field) =
            get_note(&mut context, pubkey_note_storage_slot);
        assert(retrieved_note.note.x == pub_key_x, "invalid pubkey_x");
        assert(retrieved_note.note.y == pub_key_y, "invalid pubkey_y");
        assert(retrieved_note.note.owner == sender, "invalid owner");

        // //create the note with the new index
        // create_note(
        //     &mut context,
        //     pubkey_note_storage_slot,
        //     pubkey_note,
        // ).emit(encode_and_encrypt_note_unconstrained(&mut context, sender, sender));

        // //constrain the note
        // let (retrieved_note2, note_hash_for_read_request2) : (RetrievedNote<EcdsaPublicKeyNote>, Field) =
        //     get_note(&mut context, pubkey_note_storage_slot);
        // assert(retrieved_note2.note.x == pub_key_x, "invalid pubkey_x");
        // assert(retrieved_note2.note.y == pub_key_y, "invalid pubkey_y");
        // assert(retrieved_note2.note.owner == sender, "invalid owner");
    }


    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate...");

        let sender = context.msg_sender();

        //make sure the module is installed
        let initialized = unsafe { is_installed_value(sender) };
        assert(initialized, "module is not installed");

        // Load public key from storage
        debug_log_format("sender: {}", [sender.to_field()]);

        let pubkey_note_storage_slot = derive_storage_slot_in_map(EcdsaK256Module::storage_layout().public_keys.slot, sender);
        let (retrieved_note, note_hash_for_read_request) : (RetrievedNote<EcdsaPublicKeyNote>, Field) =
            get_note(&mut context, pubkey_note_storage_slot);

        assert(retrieved_note.note.x != [0; 32], "invalid pubkey_x");
        assert(retrieved_note.note.y != [0; 32], "invalid pubkey_y");

        //destoy and emit the note unconstrained
        destroy_note_unsafe(
            &mut context,
            retrieved_note,
            note_hash_for_read_request,
        );
        create_note(
            &mut context,
            pubkey_note_storage_slot,
            retrieved_note.note,
        ).emit(encode_and_encrypt_note_unconstrained(&mut context, sender, sender));

        //constrain the note
        let (retrieved_note2, note_hash_for_read_request2) : (RetrievedNote<EcdsaPublicKeyNote>, Field) =
            get_note(&mut context, pubkey_note_storage_slot);
        assert(retrieved_note2.note.x == retrieved_note.note.x, "invalid pubkey_x");
        assert(retrieved_note2.note.y == retrieved_note.note.y, "invalid pubkey_y");
        assert(retrieved_note2.note.owner == sender, "invalid owner");

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        assert(witness[0] == context.this_address().to_field(), "invalid module address");

        validate_signature(retrieved_note2.note, outer_hash, witness)
    }

    #[contract_library_method] 
    fn validate_signature(public_key: EcdsaPublicKeyNote, outer_hash: Field, witness: [Field; MAX_WITNESS_LEN]) -> bool {
        debug_log("[EcdsaK256Module] validate_signature...");   
        let base_index = 1;
        let mut signature: [u8; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[base_index + i] as u8;
        }

        // Verify payload signature using Ethereum's signing scheme
        // Note that noir expects the hash of the message/challenge as input to the ECDSA verification.
        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        let hashed_message: [u8; 32] = sha256_var(outer_hash_bytes, outer_hash_bytes.len() as u64);

        std::ecdsa_secp256k1::verify_signature(
            public_key.x,
            public_key.y,
            signature,
            hashed_message,
        )
    }

    // // #[public]
    // // #[internal]
    // // fn _update_pubkey_index(account: AztecAddress, pubkey_index: Field) {
    // //     debug_log("[EcdsaK256Module] _update_pubkey_index...");
    // //     debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
    // //     storage.pubkey_index.at(account).schedule_value_change(pubkey_index);
    // // }

    // unconstrained fn get_current_pubkey_index(account: AztecAddress) -> pub u128 {
    //     //first check if the module is installed
    //     let index = storage.pubkey_index.at(account).is_initialized();
    //     if index {
    //         storage.pubkey_index.at(account).view_note().value
    //     } else {
    //         0
    //     }
    // }

    // #[view]
    // unconstrained fn is_installed(account: AztecAddress) -> pub bool {
    //     let index = storage.pubkey_index.at(account).view_note().value;
    //     (index as u128 > 0) & (index as u128 < PUBKEY_MAX_INDEX as u128)
    // }

    // unconstrained fn is_installed_value(account: AztecAddress) -> pub u128 {
    //     let index = storage.pubkey_index.at(account).view_note().value;
    //     index
    // }

    // unconstrained fn view_public_keys(account: AztecAddress) -> pub EcdsaPublicKeyNote {
    //     debug_log("[EcdsaK256Module] view_public_keys...");
    //     let pubkey_index = storage.pubkey_index.at(account).view_note().value;
    //     if ((pubkey_index as u128 > 0) & (pubkey_index as u128 < PUBKEY_MAX_INDEX as u128)) {
    //         storage.public_keys.at(account).at(pubkey_index).view_note()
    //     } else {
    //         EcdsaPublicKeyNote::new([0; 32], [0; 32], account)
    //     }
    // }

    // unconstrained fn keys_at_index(account: AztecAddress, index: u128) -> pub EcdsaPublicKeyNote {
    //     storage.public_keys.at(account).at(index).view_note()
    // }

    unconstrained fn is_installed_value(sender: AztecAddress) -> pub bool {
        let index = storage.public_keys.at(sender).is_initialized();
        index
    }

    unconstrained fn view_public_keys(sender: AztecAddress) -> pub EcdsaPublicKeyNote {
        storage.public_keys.at(sender).view_note()
    }

}
