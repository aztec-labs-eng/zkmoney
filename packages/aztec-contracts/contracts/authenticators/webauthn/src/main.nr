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

/// ditch-index based scheme. 
/// still use public shared mutable but
/// nullified_pubkey => index => bool is the way to support multiple keys for the same account ig. 

// recovery module
// can work as another authenticator module?
// say mpk hash and email hash are auth 
// install 
// uninstall
// validate
// no validate_stateless!

// hmm, no cuz recovery module needs several steps
// setup
// propose ( validate )
// (wait)
// execute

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
    use dep::constants::{MAX_WITNESS_LEN, INSTALL_KEYS_LEN, SHARED_MUTABLE_DELAY};

    use crate::webauthn_authwit::{WebauthnAuthWitness, get_webauthn_auth_witness, AUTHENTICATOR_DATA_LEN, CHALLENGE_LEN, MAX_CLIENT_DATA_JSON_LEN, SIGNATURE_LEN};
    use crate::base64::base64_encode_url_safe_no_pad;
    use crate::utils::concat;

    #[storage]
    struct Storage<Context> {
        id_to_public_keys: Map<Field, PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>,
        id_to_nullified_public_keys: Map<Field, DelayedPublicMutable<BoolNote, SHARED_MUTABLE_DELAY, Context>, Context>,
    }

    #[external("private")]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[WebAuthnModule] install...");
        let sender = context.msg_sender().unwrap();
        debug_log_format("keys {}", keys);

        // extract the public key from the witness and construct the note
        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);
        let pubkey_index = keys[65];
        let domain_separator = 0; // keccak256("webauthn_authenticator");

        let id = poseidon2([domain_separator, sender.to_field(), pubkey_index]);
        let pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        // initialize the public key in the storage
        // would fail if the id already exists. so no need to check even if it's been nullified or not.
        storage.id_to_public_keys.at(id).initialize(pubkey_note).emit(
            sender,
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        debug_log("[WebAuthnModule] install done");
    }

    #[external("private")]
    fn uninstall(pubkey_index: Field) {
        debug_log("[WebAuthnModule] uninstall...");
        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let domain_separator = 0; // keccak256("webauthn_authenticator");
        let id = poseidon2([domain_separator, sender.to_field(), pubkey_index]);

        WebauthnModule::at(context.this_address())._nullify_public_key(id).enqueue(&mut context);

        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        debug_log("[WebAuthnModule] uninstall done");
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

        // uninitialized note -> fail
        // initialize and return true -> fail
        let is_nullified = storage.nullified_public_keys.at(sender).get_current_value();
        assert(!is_nullified, "invalid pubkeys");

        let public_key = storage.id_to_public_keys.at(id).get_note();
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
    

    // despite stateless, do i have to verify against nullified public keys?
    // how about pubkey_index? does it matter here? prolly no. 

    #[external("private")]
    fn validate_stateless(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate_stateless...");
        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        let witness: WebauthnAuthWitness = unsafe { get_webauthn_auth_witness(outer_hash) };
        assert(witness.is_stateless, "invalid flag");
        assert(witness.authmod_address.eq(context.this_address()), "invalid module address");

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
    fn _nullify_public_key(id: Field) {
        storage.id_to_nullified_public_keys.at(id).schedule_value_change(true);
    }

    #[external("public")]
    #[view]
    fn is_nullified(id: Field) -> pub bool {
        storage.id_to_nullified_public_keys.at(id).get_current_value()
    }

    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        let mut latest_pubkey_index = 0;
        let domain_separator = 0; // keccak256("webauthn_authenticator");

        for i in 0..latest_pubkey_index {
            let id = poseidon2([domain_separator, account.to_field(), i]);
            let pubkey_note = storage.id_to_public_keys.at(id).view_note();
            if (pubkey_note.x == [0; 32] && pubkey_note.y == [0; 32]) {
                // if empty pubkey note appears, set it to the latest pubkey index
                latest_pubkey_index = i;
                break;
            }
        }

        latest_pubkey_index
    }

    #[external("utility")]
    unconstrained fn get_pubkey_index(account: AztecAddress, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> pub Field {
        let mut pubkey_index = 0;
        let domain_separator = 0; // keccak256("webauthn_authenticator");
        let id = poseidon2([domain_separator, account.to_field(), pubkey_index]);
        let pubkey_note = storage.id_to_public_keys.at(id).view_note();
        if (pubkey_note.x == pubkey_x && pubkey_note.y == pubkey_y) {
            pubkey_index = i;
            break;
        }
        pubkey_index
    }

    // get the id from the pubkey_index
    unconstrained fn get_id(account: AztecAddress, pubkey_index: Field) -> pub Field {
        let domain_separator = 0; // keccak256("webauthn_authenticator");
        poseidon2([domain_separator, account.to_field(), pubkey_index])
    }

    unconstrained fn get_pubkey_note(account: AztecAddress, pubkey_index: Field) -> pub EcdsaPublicKeyNote {
        let id = poseidon2([domain_separator, account.to_field(), pubkey_index]);
        storage.id_to_public_keys.at(id).view_note()
    }
}
