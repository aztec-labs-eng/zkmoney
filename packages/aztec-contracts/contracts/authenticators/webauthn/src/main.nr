use dep::aztec::macros::aztec;
mod utils;
mod base64;

// rm codegenCache.json && VERSION=0.59.0 aztec codegen ./ -o ../../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global SIGNATURE_LEN:u32 = 64;
global AUTHENTICATOR_DATA_LEN:u32 = 37;
global MAX_CLIENT_DATA_JSON_LEN:u32 = 256;
global CHALLENGE_LEN:u32 = 43;

#[aztec]
contract WebauthnModule {
    use dep::aztec::{
        prelude::{AztecAddress, FunctionSelector, NoteHeader, NoteGetterOptions, Map, PrivateContext, PrivateMutable},
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        keys::getters::get_public_keys,
        oracle::debug_log::{debug_log, debug_log_format},
        macros::{storage::storage, functions::{private, initializer, view, noinitcheck}},
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::std;

    use dep::parser::{extract_pubkeys_32, concat_u8_32, u8_32_to_field_array, u8_64_to_field_array, u8_134_to_field_array, u8_243_to_field_array, u8_43_to_field_array};
    use crate::{MAX_WITNESS_LEN, SIGNATURE_LEN, AUTHENTICATOR_DATA_LEN, MAX_CLIENT_DATA_JSON_LEN, CHALLENGE_LEN};
    use crate::utils::{concat};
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
            encode_and_encrypt_note(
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
            encode_and_encrypt_note(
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
            encode_and_encrypt_note(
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

        // Load public key from storage
        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        let public_key_note_emission = storage.public_keys.at(sender).get_note();
        public_key_note_emission.emit(encode_and_encrypt_note(&mut context, this_keys.ovpk_m, this_keys.ivpk_m, sender));
        let mut public_key: EcdsaPublicKeyNote = public_key_note_emission.note;

        debug_log_format("public_key.x  {}", u8_32_to_field_array(public_key.x));
        debug_log_format("public_key.y {}", u8_32_to_field_array(public_key.y));
        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        debug_log_format("outer_hash_bytes {}", u8_32_to_field_array(outer_hash_bytes));

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(outer_hash);
        // debug_log_format("witness {}", witness);
        debug_log_format("module address {}", [witness[0]]);

        let mut signature: [u8; SIGNATURE_LEN] = [0; SIGNATURE_LEN];
        let mut authenticator_data: [u8; AUTHENTICATOR_DATA_LEN] = [0; AUTHENTICATOR_DATA_LEN];
        let mut client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN] = [0; MAX_CLIENT_DATA_JSON_LEN];
        let BASE_INDEX:u32 = 1;

        for i in 0..SIGNATURE_LEN {
            signature[i] = witness[i + BASE_INDEX] as u8;
        }
        debug_log_format("signature {}", u8_64_to_field_array(signature));

        for i in 0..AUTHENTICATOR_DATA_LEN {
            authenticator_data[i] = witness[i + SIGNATURE_LEN + BASE_INDEX] as u8;
        }
        // debug_log_format("authenticator_data {}", authenticator_data);

        let mut client_data_json_len = 0;
        let mut ended = false;
        for i in 0..MAX_CLIENT_DATA_JSON_LEN {
            let index = i + (SIGNATURE_LEN + AUTHENTICATOR_DATA_LEN + BASE_INDEX);
            let value = witness[index];

            if !ended {
                if value != 0 {
                   client_data_json[i] = value as u8;
                } else {
                   client_data_json_len = i;
                   ended = true;
            }
    }
        }
        debug_log_format("client_data_json_len {}", [client_data_json_len as Field]);

        if (client_data_json_len == 0x86) { // 134
            debug_log_format("client_data_json 134 {}", u8_134_to_field_array(client_data_json));
        } else if (client_data_json_len == 0xf3) { // 243
            debug_log_format("client_data_json 243 {}", u8_243_to_field_array(client_data_json));
        }
        
        // verify challenge (outer hash) matches the one in the client_data_json
        let challenge_base64: [u8; CHALLENGE_LEN] = base64_encode_url_safe_no_pad(outer_hash_bytes, [0; CHALLENGE_LEN]);
        debug_log_format("challenge_base64 {}", u8_43_to_field_array(challenge_base64));
        for i in 0..43 {
            assert(challenge_base64[i] == client_data_json[36 + i]);
        }

        let authenticator_data_vec = BoundedVec {
            storage: authenticator_data,
            len: 37
        };

        let client_data_json_vec = BoundedVec {
            storage: client_data_json,
            len: client_data_json_len
        };

        let client_data_json_hash: [u8; 32] = std::hash::sha256_var(client_data_json_vec.storage(), client_data_json_vec.len() as u64);
        let concatenated: BoundedVec<u8, 37 + 32> = concat(authenticator_data_vec, client_data_json_hash);
        let hashed_data = std::hash::sha256_var(concatenated.storage(), concatenated.len() as u64);

        // let hashed_data = std::hash::sha256(concat);
        debug_log_format("hashed_data {}", u8_32_to_field_array(hashed_data));

        let ret = std::ecdsa_secp256r1::verify_signature(public_key.x, public_key.y, signature, hashed_data);
        debug_log_format("ret {}", [ret as Field]);
        ret

    }

    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        storage.public_keys.at(account).is_initialized()
    }

    unconstrained fn view_public_keys(account: AztecAddress) -> pub [u8;64] {
        let note = storage.public_keys.at(account).view_note();
        concat_u8_32(note.x, note.y)
    }

}
