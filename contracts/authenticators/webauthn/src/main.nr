use dep::aztec::macros::aztec;
// mod webauthn;
mod utils;
mod base64;

// aztec codegen ./ -o ../../../front/src/sdk/artifacts

global MAX_WITNESS_LEN: u32 = 500;
 global CHALLENGE_LEN = 43;

#[aztec]
contract WebauthnModule {
    use dep::aztec::{
        prelude::{AztecAddress, FunctionSelector, NoteHeader, NoteGetterOptions, Map, PrivateContext, PrivateMutable},
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note_with_keys,
        keys::getters::get_public_keys,
        oracle::debug_log::{debug_log, debug_log_format},
        macros::{storage::storage, functions::{private, initializer, view, noinitcheck}},
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::std;

    use dep::parser::{extract_pubkeys_32, concat_u8_32, u8_32_to_field_array, u8_64_to_field_array, u8_134_to_field_array, u8_43_to_field_array};
    use crate::{MAX_WITNESS_LEN, CHALLENGE_LEN};
    use crate::utils::{convert_field_to_array, concatenate_arrays}; // prefix_sha256_hash
    use crate::base64::{base64_encode_url_safe_no_pad};

    // TODO: add map ( address => credential id )
    // to get 
    #[storage]
    struct Storage<Context> {
        public_keys: Map<AztecAddress, PrivateMutable<EcdsaPublicKeyNote, Context>, Context>,
    }

    #[private]
    fn install(keys: [Field; MAX_WITNESS_LEN]) {        
        debug_log("webauthn module install...");

        debug_log_format("keys {}", keys);
        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);
        debug_log_format("pub_key_x[0] {0}", [pub_key_x[0] as Field]);
        debug_log_format("pub_key_y[0] {0}", [pub_key_y[0] as Field]);

        // TODO: assert if already initialized
        let mut pub_key_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, this_keys.npk_m.hash());
        storage.public_keys.at(sender).initialize(&mut pub_key_note).emit(
            encode_and_encrypt_note_with_keys(
                &mut context, 
                this_keys.ovpk_m, 
                this_keys.ivpk_m, 
                sender
            )
        );
    }

    #[private]
    fn uninstall() {
        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        // make sure this reverts when not initialized
        let public_key: EcdsaPublicKeyNote = storage.public_keys.at(sender).get_note().note;

        let mut empty_publickey_note = EcdsaPublicKeyNote::new([0; 32], [0; 32], 0);
        storage.public_keys.at(sender).replace(&mut empty_publickey_note).emit(
            encode_and_encrypt_note_with_keys(
                &mut context, 
                this_keys.ovpk_m, 
                this_keys.ivpk_m, 
                sender
            )
        );
    }

    #[private]
    fn set_new_public_key(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        let mut pub_key_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y,  this_keys.npk_m.hash());
        // TODO: check if storage.public_keys.at(sender) already initialized
        storage.public_keys.at(sender).replace(&mut pub_key_note).emit(
            encode_and_encrypt_note_with_keys(
                &mut context, 
                this_keys.ovpk_m, 
                this_keys.ivpk_m, 
                sender
            )
        );  
    }

    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[WebAuthnModule] validate...");

        let SIGNATURE_LEN:u32 = 64;
        let AUTHENTICATOR_DATA_LEN:u32 = 37;
        let CLIENT_DATA_JSON_LEN:u32 = 134;
        // let CLIENT_DATA_JSON_MAX_LEN:u32 = 255;
        let CHALLENGE_LEN:u32 = 43;

        // Load public key from storage
        let sender = context.msg_sender();
        // debug_log_format("sender: {}", [sender.to_field()]);

        let public_key: EcdsaPublicKeyNote = storage.public_keys.at(sender).get_note().note;
        debug_log_format("public_key.x  {}", u8_32_to_field_array(public_key.x));
        debug_log_format("public_key.y {}", u8_32_to_field_array(public_key.y));
        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        debug_log_format("outer_hash_bytes {}", u8_32_to_field_array(outer_hash_bytes));

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(outer_hash);
        // debug_log_format("witness {}", witness);

        let mut signature: [u8; 64] = [0; 64];
        let mut authenticator_data: [u8; 37] = [0; 37];
        let mut client_data_json: [u8; 134] = [0; 134];


        // let challenge_array: [u8; 32] = convert_field_to_array(challenge_field);
        // debug_log_format("challenge_array {}", u8_32_to_field_array(challenge_array));
        let challenge_base64: [u8; CHALLENGE_LEN] = base64_encode_url_safe_no_pad(outer_hash_bytes, [0; CHALLENGE_LEN]);
        debug_log_format("challenge_base64 {}", u8_43_to_field_array(challenge_base64));


        for i in 0..SIGNATURE_LEN {
            signature[i] = witness[i + 1] as u8;
        }
        debug_log_format("signature {}", u8_64_to_field_array(signature));

        for i in 0..AUTHENTICATOR_DATA_LEN {
            authenticator_data[i] = witness[i + SIGNATURE_LEN + 1] as u8;
        }
        // debug_log_format("authenticator_data {}", authenticator_data);

        for i in 0..CLIENT_DATA_JSON_LEN {
            let index = i + (SIGNATURE_LEN + AUTHENTICATOR_DATA_LEN + 1);
            client_data_json[i] = witness[index] as u8;
            
        }
        
        debug_log_format("client_data_json {}", u8_134_to_field_array(client_data_json));

        // let mut client_data_json_field: [Field; 134] = [0; 134];
        // for i in 0..134 {
        //     client_data_json_field[i] = client_data_json[i] as Field;
        // }
       
         // debug_log_format("client_data_json {}", client_data_json);
        
        for i in 0..43 {
            assert(challenge_base64[i] == client_data_json[36 + i]);
        }

        let client_data_json_hash = std::hash::sha256(client_data_json);
        debug_log_format("client_data_json_hash {}", u8_32_to_field_array(client_data_json_hash));

        let concat = concatenate_arrays(authenticator_data, client_data_json_hash);
        // debug_log_format("concat {}", concat);

        let hashed_data = std::hash::sha256(concat);
        debug_log_format("hashed_data {}", u8_32_to_field_array(hashed_data));

        std::ecdsa_secp256r1::verify_signature(public_key.x, public_key.y, signature, hashed_data)
    }

    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        storage.public_keys.at(account).is_initialized()
    }

    unconstrained fn view_public_keys(account: AztecAddress) -> pub [u8;64] {
        let note = storage.public_keys.at(account).view_note();
        concat_u8_32(note.x, note.y)
    }

}
