use dep::aztec::macros::aztec;
mod utils;
mod base64;

// VERSION=0.70.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.70.0 aztec codegen ./ -o ../../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global SIGNATURE_LEN: u32 = 64;
global AUTHENTICATOR_DATA_LEN: u32 = 37;
global MAX_CLIENT_DATA_JSON_LEN: u32 = 256;
global CHALLENGE_LEN: u32 = 43;

#[aztec]
contract WebauthnModule {
    use dep::aztec::{
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        keys::getters::get_public_keys,
        macros::{functions::{initializer, noinitcheck, private, view}, storage::storage},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{
            AztecAddress, FunctionSelector, Map, NoteGetterOptions, NoteHeader, PrivateContext,
            PrivateMutable,
        },
        state_vars::storage::Storage::get_storage_slot,
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::std;

    use crate::{
        AUTHENTICATOR_DATA_LEN, CHALLENGE_LEN, MAX_CLIENT_DATA_JSON_LEN, MAX_WITNESS_LEN,
        SIGNATURE_LEN,
    };
    use crate::base64::base64_encode_url_safe_no_pad;
    use crate::utils::concat;
    use dep::parser::{
        concat_u8_32, extract_pubkeys_32, u8_134_to_field_array, u8_243_to_field_array,
        u8_32_to_field_array, u8_43_to_field_array, u8_64_to_field_array, parse_witness_to_key_webauthn,
    };

    #[storage]
    struct Storage<Context> {
        public_keys: Map<AztecAddress, PrivateMutable<EcdsaPublicKeyNote, Context>, Context>,
    }

    #[private]
    fn install(keys: [Field; MAX_WITNESS_LEN]) {
        debug_log("[WebAuthnModule] install...");

        debug_log_format("keys {}", keys);
        let sender = context.msg_sender();

        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);

        // TODO: assert if already initialized
        let mut pub_key_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);
        storage.public_keys.at(sender).initialize(&mut pub_key_note).emit(encode_and_encrypt_note(
            &mut context,
            sender,
            sender,
        ));
    }


    #[private]
    fn uninstall(outer_hash: Field) {
        debug_log("[WebAuthnModule] uninstall...");
        let sender = context.msg_sender();

        // make sure this reverts when not initialized
        let mut public_key: EcdsaPublicKeyNote = storage.public_keys.at(sender).get_note().note;
        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };

        let ret = validate_signature(public_key, outer_hash, witness);
        debug_log_format("ret: {}", [ret as Field]);

        assert(ret, "verification failed in uninstall");

        public_key.x = [0; 32];
        public_key.y = [0; 32];

        storage.public_keys.at(sender).replace(&mut public_key).emit(encode_and_encrypt_note(
            &mut context,
            sender,
            sender
        ));

        debug_log("[WebAuthnModule] uninstall done");
    }

    #[private]
    fn rotate(outer_hash: Field) {
        debug_log("[WebAuthnModule] rotate...");
        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut public_key: EcdsaPublicKeyNote = storage.public_keys.at(sender).get_note().note;

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };

        let ret = validate_signature(public_key, outer_hash, witness);
        debug_log_format("ret: {}", [ret as Field]);

        assert(ret, "verification failed in rotate");

        // rotation
        let (x, y) = parse_witness_to_key_webauthn(witness);
        public_key.x = x;
        public_key.y = y;

        storage.public_keys.at(sender).replace(&mut public_key).emit(encode_and_encrypt_note(
            &mut context,
            sender,
            sender
        ));

        debug_log("[WebAuthnModule] rotate done");
    }

    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[WebAuthnModule] validate...");

        // Load public key from storage
        let sender = context.msg_sender();

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };

        let public_key_note_emission = storage.public_keys.at(sender).get_note();
        public_key_note_emission.emit(encode_and_encrypt_note(&mut context, sender, sender));
        let mut public_key: EcdsaPublicKeyNote = public_key_note_emission.note;

        validate_signature(public_key, outer_hash, witness)
    }

    #[contract_library_method] 
    fn validate_signature(public_key: EcdsaPublicKeyNote, outer_hash: Field, witness: [Field; MAX_WITNESS_LEN]) -> bool {
        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        debug_log_format("outer_hash_bytes {}", u8_32_to_field_array(outer_hash_bytes));

        let mut signature: [u8; SIGNATURE_LEN] = [0; SIGNATURE_LEN];
        let mut authenticator_data: [u8; AUTHENTICATOR_DATA_LEN] = [0; AUTHENTICATOR_DATA_LEN];
        let mut client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN] = [0; MAX_CLIENT_DATA_JSON_LEN];
        let base_index: u32 = 2;

        for i in 0..SIGNATURE_LEN {
            signature[i] = witness[i + base_index] as u8;
        }
        debug_log_format("signature {}", u8_64_to_field_array(signature));

        for i in 0..AUTHENTICATOR_DATA_LEN {
            authenticator_data[i] = witness[i + SIGNATURE_LEN + base_index] as u8;
        }
        // debug_log_format("authenticator_data {}", authenticator_data);

        let mut client_data_json_len = 0;
        let mut ended = false;
        for i in 0..MAX_CLIENT_DATA_JSON_LEN {
            let index = i + (SIGNATURE_LEN + AUTHENTICATOR_DATA_LEN + base_index);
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

        if (client_data_json_len == 0x86) {
            // 134
            debug_log_format(
                "client_data_json 134 {}",
                u8_134_to_field_array(client_data_json),
            );
        } else if (client_data_json_len == 0xf3) {
            // 243
            debug_log_format(
                "client_data_json 243 {}",
                u8_243_to_field_array(client_data_json),
            );
        }

        // verify challenge (outer hash) matches the one in the client_data_json
        let challenge_base64: [u8; CHALLENGE_LEN] =
            base64_encode_url_safe_no_pad(outer_hash_bytes, [0; CHALLENGE_LEN]);
        debug_log_format(
            "challenge_base64 {}",
            u8_43_to_field_array(challenge_base64),
        );
        for i in 0..43 {
            assert(challenge_base64[i] == client_data_json[36 + i]);
        }

        let authenticator_data_vec = BoundedVec { storage: authenticator_data, len: 37 };

        let client_data_json_vec =
            BoundedVec { storage: client_data_json, len: client_data_json_len };

        let client_data_json_hash: [u8; 32] = std::hash::sha256_var(
            client_data_json_vec.storage(),
            client_data_json_vec.len() as u64,
        );
        let concatenated: BoundedVec<u8, 37 + 32> =
            concat(authenticator_data_vec, client_data_json_hash);
        let hashed_data = std::hash::sha256_var(concatenated.storage(), concatenated.len() as u64);

        // let hashed_data = std::hash::sha256(concat);
        debug_log_format("hashed_data {}", u8_32_to_field_array(hashed_data));

        let ret = std::ecdsa_secp256r1::verify_signature(
            public_key.x,
            public_key.y,
            signature,
            hashed_data,
        );
        debug_log_format("ret {}", [ret as Field]);
       ret 
    }

    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        storage.public_keys.at(account).is_initialized()
    }

    unconstrained fn view_public_keys(account: AztecAddress) -> pub [u8; 64] {
        let note = storage.public_keys.at(account).view_note();
        concat_u8_32(note.x, note.y)
    }

}
