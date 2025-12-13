use dep::aztec::macros::aztec;
use dep::sha256;
mod utils;
mod base64;
mod webauthn_authwit;

// VERSION=2.0.3 aztec-nargo compile
// rm codegenCache.json && VERSION=2.0.3 aztec codegen ./ -o ../../../src/artifacts

global SIGNATURE_LEN: u32 = 64;
global AUTHENTICATOR_DATA_LEN: u32 = 37;
global MAX_CLIENT_DATA_JSON_LEN: u32 = 256;
global CHALLENGE_LEN: u32 = 43;


// TODO: not sure if this makes sense but
// admin should be able to change the global shared mutable delay value?

#[aztec]
contract WebauthnModule {
    use dep::aztec::{
        context::PrivateContext,
        macros::{functions::{external, view, internal}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{address::AztecAddress, traits::{ToField, FromField}},
        state_vars::{Map, PrivateMutable, DelayedPublicMutable, PrivateImmutable},
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::sha256::sha256_var;
    use dep::parser::{
        concat_u8_32, extract_pubkeys_32, parse_witness_to_key_webauthn, u8_32_to_field_array, u8_43_to_field_array,
         verify_computed_address_from_witness, compute_ecdsa_salt, parse_field_64_pubkey_to_u8_32
    };
    use dep::constants::{SHARED_MUTABLE_DELAY, MAX_WITNESS_LEN, INSTALL_KEYS_LEN, PUBKEY_MAX_INDEX};

    use crate::webauthn_authwit::{WebauthnAuthWitness, get_webauthn_auth_witness, AUTHENTICATOR_DATA_LEN, CHALLENGE_LEN, MAX_CLIENT_DATA_JSON_LEN, SIGNATURE_LEN};
    use crate::base64::base64_encode_url_safe_no_pad;
    use crate::utils::concat;

    #[storage]
    struct Storage<Context> {
        public_keys: Map<AztecAddress, Map<Field, PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>,
        pubkey_index: Map<AztecAddress, DelayedPublicMutable<Field, SHARED_MUTABLE_DELAY, Context>, Context>,
    }

    #[external("private")]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[WebAuthnModule] install...");
        let sender = context.msg_sender().unwrap();
        debug_log_format("keys {}", keys);

        let pubkey_index = 1;

        // extract the public key from the witness and construct the note
        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);

        let pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        // initialize the public key in the storage
        storage.public_keys.at(sender).at(pubkey_index).initialize(pubkey_note).emit(
            sender,
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        // update the pubkey_index in the storage
        WebauthnModule::at(context.this_address())._update_pubkey_index(sender, pubkey_index).enqueue(&mut context);

        debug_log("[WebAuthnModule] install done");
    }

    #[external("private")]
    fn reinstall(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[WebAuthnModule] reinstall...");
        let sender = context.msg_sender().unwrap();
        debug_log_format("keys {}", keys);

        let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        assert(pubkey_index as u32 > PUBKEY_MAX_INDEX as u32, "invalid pubkey_index reinstall");

        // if this module is uninstalled already, the index was set to 1000 + the last pubkey index,
        // so, we need to find the previous index first by doing PUBKEY_MAX_INDEX - pubkey_index
        let prev_index = pubkey_index - PUBKEY_MAX_INDEX;
        pubkey_index = prev_index + 1;

        debug_log_format("pubkey_index after: {}", [pubkey_index as Field]);

        // extract the public key from the witness and construct the note
        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);

        let mut pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        // initialize the public key in the storage
        storage.public_keys.at(sender).at(pubkey_index).initialize(pubkey_note).emit(
            sender,
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        // update the pubkey_index in the storage
        WebauthnModule::at(context.this_address())._update_pubkey_index(sender, pubkey_index).enqueue(&mut context);

        debug_log("[WebAuthnModule] reinstall done");
    }

    #[external("private")]
    fn uninstall() {
        debug_log("[WebAuthnModule] uninstall...");
        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");
        pubkey_index = pubkey_index + PUBKEY_MAX_INDEX;

        WebauthnModule::at(context.this_address())._update_pubkey_index(sender, pubkey_index).enqueue(&mut context);

        debug_log("[WebAuthnModule] uninstall done");
    }

    #[external("private")]
    fn rotate(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        debug_log("[WebAuthnModule] rotate...");
        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");
        pubkey_index = pubkey_index + 1;

        // extract the public key from the witness and construct the note
        let mut pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        // initialize the public key in the storage
        storage.public_keys.at(sender).at(pubkey_index).initialize(pubkey_note).emit(
            sender,
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        // update the pubkey_index in the storage
        WebauthnModule::at(context.this_address())._update_pubkey_index(sender, pubkey_index).enqueue(&mut context);

        debug_log("[WebAuthnModule] rotate done");
    }

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[WebAuthnModule] validate...");

        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        let witness: WebauthnAuthWitness = unsafe { get_webauthn_auth_witness(outer_hash) };
        assert(!witness.is_stateless, "invalid flag");
        assert(witness.authmod_address.eq(context.this_address()), "invalid module address");

        let pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        assert(pubkey_index as u32 > 0, "module is not installed");
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");

        let public_key = storage.public_keys.at(sender).at(pubkey_index).get_note();
        debug_log_format("public_key x: {}", u8_32_to_field_array(public_key.x));
        debug_log_format("public_key y: {}", u8_32_to_field_array(public_key.y));

        validate_signature(
            public_key, 
            outer_hash, 
            witness.authenticator_data, 
            witness.client_data_json, 
            witness.client_data_json_len, 
            witness.signature
        )
    }

    #[external("private")]
    fn validate_stateless(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate_stateless...");
        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        let witness: WebauthnAuthWitness = unsafe { get_webauthn_auth_witness(outer_hash) };
        // assert(witness.is_stateless, "invalid flag");
        assert(witness.authmod_address.eq(context.this_address()), "invalid module address");

        // Validation fails if a new pubkey has been installed already.
        let pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index == 0, "pubkey index has to be 0");

        let salt = compute_ecdsa_salt(witness.authmod_address, witness.pubkeys);

        let is_valid = verify_computed_address_from_witness(sender, salt, witness.class_id);
        debug_log_format("is_valid: {}", [is_valid as Field]);
        assert(is_valid, "invalid sender address");

        let (pub_key_x, pub_key_y) = parse_field_64_pubkey_to_u8_32(witness.pubkeys);
        let pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        validate_signature(
            pubkey_note, 
            outer_hash, 
            witness.authenticator_data, 
            witness.client_data_json, 
            witness.client_data_json_len, 
            witness.signature
        )
    }

    #[external("private")]
    fn validate_stateless_test(sender: AztecAddress, outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate_stateless...");
        // Load public key from storage
        // let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        let witness: WebauthnAuthWitness = unsafe { get_webauthn_auth_witness(outer_hash) };
        assert(witness.is_stateless, "invalid flag");
        // assert(witness.authmod_address.eq(context.this_address()), "invalid module address");

        // Validation fails if a new pubkey has been installed already.
        // let pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        // debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        // assert(pubkey_index == 0, "pubkey index has to be 0");
        debug_log_format("(witness.authmod_address: {}", [witness.authmod_address.to_field()]);

        let salt = compute_ecdsa_salt(witness.authmod_address, witness.pubkeys);
        debug_log_format("computed salt: {}", [salt.to_field()]);
        debug_log_format("witness.class_id: {}", [witness.class_id.to_field()]);

        let is_valid = verify_computed_address_from_witness(sender, salt, witness.class_id);
        debug_log_format("is_valid: {}", [is_valid as Field]);
        assert(is_valid, "invalid sender address");

        let (pub_key_x, pub_key_y) = parse_field_64_pubkey_to_u8_32(witness.pubkeys);
        let pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        debug_log_format("outer_hash_bytes {}", u8_32_to_field_array(outer_hash_bytes));

        // verify challenge (outer hash) matches the one in the client_data_json
        let challenge_base64: [u8; CHALLENGE_LEN] = base64_encode_url_safe_no_pad(outer_hash_bytes, [0; CHALLENGE_LEN]);
        debug_log_format("challenge_base64 {}", u8_43_to_field_array(challenge_base64));

        for i in 0..43 {
            assert(challenge_base64[i] == witness.client_data_json[36 + i]);
        }

        // Turn into bounded vec
        let authenticator_data_vec = BoundedVec::from_parts(witness.authenticator_data, AUTHENTICATOR_DATA_LEN);
        let client_data_json_vec = BoundedVec::from_parts(witness.client_data_json, witness.client_data_json_len);

        // Compute client_data_json_hash
        let client_data_json_hash: [u8; 32] = sha256_var(
            client_data_json_vec.storage(),
            client_data_json_vec.len() as u64,
        );

        // Concatenate authenticator_data and client_data_json_hash
        let concatenated: BoundedVec<u8, AUTHENTICATOR_DATA_LEN + 32> = concat(authenticator_data_vec, client_data_json_hash);

        // Hash the concatenated data
        let hashed_data = sha256_var(concatenated.storage(), concatenated.len() as u64);

        debug_log_format("hashed_data {}", u8_32_to_field_array(hashed_data));

        // Verify the signature
        let ret = std::ecdsa_secp256r1::verify_signature(
            pubkey_note.x,
            pubkey_note.y,
            witness.signature,
            hashed_data,
        );
        debug_log_format("ret {}", [ret as Field]);
        
        ret 
    }

    #[contract_library_method] 
    fn validate_signature(
        public_key: EcdsaPublicKeyNote, 
        outer_hash: Field,
        authenticator_data: [u8; AUTHENTICATOR_DATA_LEN],
        client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN],
        client_data_json_len: u32,
        signature: [u8; SIGNATURE_LEN],
    ) -> bool {
        debug_log("[WebAuthnModule] validate_signature...");

        // TODO 1
        // // Verify "webauthn.get" at expected position
        // // {"type":"webauthn.get" = bytes [0..22]
        // let expected_prefix: [u8; 22] = [123, 34, 116, 121, 112, 101, 34, 58, 34, 119, 101, 98, 97, 117, 116, 104, 110, 46, 103, 101, 116, 34];
        
        // for i in 0..22 {
        //     assert(client_data_json[i] == expected_prefix[i]);
        // }

        // TODO 2: rp id verification...?

        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        debug_log_format("outer_hash_bytes {}", u8_32_to_field_array(outer_hash_bytes));

        // verify challenge (outer hash) matches the one in the client_data_json
        let challenge_base64: [u8; CHALLENGE_LEN] = base64_encode_url_safe_no_pad(outer_hash_bytes, [0; CHALLENGE_LEN]);
        debug_log_format("challenge_base64 {}", u8_43_to_field_array(challenge_base64));

        for i in 0..43 {
            assert(challenge_base64[i] == client_data_json[36 + i]);
        }

        // Turn into bounded vec
        let authenticator_data_vec = BoundedVec::from_parts(authenticator_data, AUTHENTICATOR_DATA_LEN);
        let client_data_json_vec = BoundedVec::from_parts(client_data_json, client_data_json_len);

        // Compute client_data_json_hash
        let client_data_json_hash: [u8; 32] = sha256_var(
            client_data_json_vec.storage(),
            client_data_json_vec.len() as u64,
        );

        // Concatenate authenticator_data and client_data_json_hash
        let concatenated: BoundedVec<u8, AUTHENTICATOR_DATA_LEN + 32> = concat(authenticator_data_vec, client_data_json_hash);

        // Hash the concatenated data
        let hashed_data = sha256_var(concatenated.storage(), concatenated.len() as u64);

        debug_log_format("hashed_data {}", u8_32_to_field_array(hashed_data));

        // Verify the signature
        let ret = std::ecdsa_secp256r1::verify_signature(
            public_key.x,
            public_key.y,
            signature,
            hashed_data,
        );
        debug_log_format("ret {}", [ret as Field]);
        
        ret 
    }

    #[external("public")]
    #[internal]
    fn _update_pubkey_index(account: AztecAddress, pubkey_index: Field) {
        // debug_log("[WebAuthnModule] _update_pubkey_index...");
        // debug_log_format("pubkey_index: {0}", [pubkey_index.to_field()]);
        storage.pubkey_index.at(account).schedule_value_change(pubkey_index);
    }

    #[external("public")]
    #[view]
    fn get_current_pubkey_index(account: AztecAddress) -> pub Field {
        storage.pubkey_index.at(account).get_current_value()
    }

    #[external("utility")]
    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        let index = storage.pubkey_index.at(account).get_current_value();
        (index as u32 > 0) & (index as u32 < PUBKEY_MAX_INDEX as u32)
    }

    #[external("utility")]
    unconstrained fn view_public_keys(account: AztecAddress) -> pub EcdsaPublicKeyNote {
        debug_log("[WebAuthnModule] view_public_keys...");
        let pubkey_index = storage.pubkey_index.at(account).get_current_value();
        if ((pubkey_index as u32 > 0) & (pubkey_index as u32 < PUBKEY_MAX_INDEX as u32)) {
            let index = storage.pubkey_index.at(account).get_current_value();
            storage.public_keys.at(account).at(index).view_note()
        } else {
            EcdsaPublicKeyNote::new([0; 32], [0; 32], account)
        }
    }
}
