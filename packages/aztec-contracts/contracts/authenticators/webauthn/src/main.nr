use dep::aztec::macros::aztec;
use dep::sha256;
mod utils;
mod base64;

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../../src/artifacts

global SIGNATURE_LEN: u32 = 64;
global AUTHENTICATOR_DATA_LEN: u32 = 37;
global MAX_CLIENT_DATA_JSON_LEN: u32 = 256;
global CHALLENGE_LEN: u32 = 43;


// TODO: not sure if this makes sense but
// admin should be able to change the global shared mutable delay value?

#[aztec]
contract WebauthnModule {
    use dep::aztec::{
        messages::logs::note::encode_and_encrypt_note_unconstrained,
        keys::getters::get_public_keys,
        macros::{functions::{initializer, noinitcheck, private, public, view, internal, utility}, storage::storage},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{
            AztecAddress, FunctionSelector, Map, NoteGetterOptions, PrivateContext,
            PrivateMutable, SharedMutable, PrivateImmutable,
        },
        state_vars::storage::Storage::get_storage_slot,
        protocol_types::traits::{ToField, FromField},
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::sha256::{sha256, sha256_var};

    use crate::{AUTHENTICATOR_DATA_LEN, CHALLENGE_LEN, MAX_CLIENT_DATA_JSON_LEN, SIGNATURE_LEN};
    use crate::base64::base64_encode_url_safe_no_pad;
    use crate::utils::concat;
    use dep::parser::{
        concat_u8_32, extract_pubkeys_32, parse_witness_to_key_webauthn, u8_134_to_field_array,
        u8_243_to_field_array, u8_32_to_field_array, u8_43_to_field_array, u8_64_to_field_array,
    };
    use dep::constants::{CHANGE_AUTHORIZED_DELAY_BLOCKS, INITIAL_DELAY_BLOCKS, MAX_WITNESS_LEN, PUBKEY_MAX_INDEX};
    use dep::authenticator_interface::INSTALL_KEYS_LEN;

    #[storage]
    struct Storage<Context> {
        public_keys: Map<AztecAddress, Map<Field, PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>,
        pubkey_index: Map<AztecAddress, SharedMutable<Field, INITIAL_DELAY_BLOCKS, Context>, Context>,
    }

    #[private]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[WebAuthnModule] install...");
        let sender = context.msg_sender();
        debug_log_format("keys {}", keys);

        let pubkey_index = 1;

        // extract the public key from the witness and construct the note
        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);

        let pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        // initialize the public key in the storage
        storage.public_keys.at(sender).at(pubkey_index).initialize(pubkey_note).emit(
            encode_and_encrypt_note_unconstrained(&mut context, sender, sender),
        );

        // update the pubkey_index in the storage
        WebauthnModule::at(context.this_address())._update_pubkey_index(sender, pubkey_index, true).enqueue(&mut context);

        debug_log("[WebAuthnModule] install done");
    }

    #[private]
    fn reinstall(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[WebAuthnModule] reinstall...");
        let sender = context.msg_sender();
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
            encode_and_encrypt_note_unconstrained(&mut context, sender, sender),
        );

        // update the pubkey_index in the storage
        WebauthnModule::at(context.this_address())._update_pubkey_index(sender, pubkey_index, false).enqueue(&mut context);

        debug_log("[WebAuthnModule] reinstall done");
    }

    #[private]
    fn uninstall() {
        debug_log("[WebAuthnModule] uninstall...");
        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index as u32 > 0, "module is not installed");
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");
        pubkey_index = pubkey_index + PUBKEY_MAX_INDEX;

        WebauthnModule::at(context.this_address())._update_pubkey_index(sender, pubkey_index, false).enqueue(&mut context);

        debug_log("[WebAuthnModule] uninstall done");
    }

    #[private]
    fn rotate(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        debug_log("[WebAuthnModule] rotate...");
        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        assert(pubkey_index as u32 > 0, "module is not installed");
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");
        pubkey_index = pubkey_index + 1;

        // extract the public key from the witness and construct the note
        let mut pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        // initialize the public key in the storage
        storage.public_keys.at(sender).at(pubkey_index).initialize(pubkey_note).emit(
            encode_and_encrypt_note_unconstrained(&mut context, sender, sender),
        );

        // update the pubkey_index in the storage
        WebauthnModule::at(context.this_address())._update_pubkey_index(sender, pubkey_index, false).enqueue(&mut context);

        debug_log("[WebAuthnModule] rotate done");
    }

    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[WebAuthnModule] validate...");

        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();

        assert(pubkey_index as u32 > 0, "module is not installed");
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        assert(witness[0] == context.this_address().to_field(), "invalid module address");

        let public_key = storage.public_keys.at(sender).at(pubkey_index).get_note();

        validate_signature(public_key, outer_hash, witness)
    }

    #[contract_library_method] 
    fn validate_signature(public_key: EcdsaPublicKeyNote, outer_hash: Field, witness: [Field; MAX_WITNESS_LEN]) -> bool {
        debug_log("[WebAuthnModule] validate_signature...");

        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        debug_log_format("outer_hash_bytes {}", u8_32_to_field_array(outer_hash_bytes));

        let mut signature: [u8; SIGNATURE_LEN] = [0; SIGNATURE_LEN];
        let mut authenticator_data: [u8; AUTHENTICATOR_DATA_LEN] = [0; AUTHENTICATOR_DATA_LEN];
        let mut client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN] = [0; MAX_CLIENT_DATA_JSON_LEN];
        let base_index: u32 = 1;

        for i in 0..SIGNATURE_LEN {
            signature[i] = witness[i + base_index] as u8;
        }
        debug_log_format("signature {}", u8_64_to_field_array(signature));

        for i in 0..AUTHENTICATOR_DATA_LEN {
            authenticator_data[i] = witness[i + SIGNATURE_LEN + base_index] as u8;
        }
        // debug_log_format("authenticator_data {}", authenticator_data);

        let CLIENT_DATA_JSON_BASE_INDEX: u32 = base_index + SIGNATURE_LEN + AUTHENTICATOR_DATA_LEN + 1;
        let client_data_json_len: u32 = witness[CLIENT_DATA_JSON_BASE_INDEX - 1] as u32;

        for i in 0..MAX_CLIENT_DATA_JSON_LEN {
            let value = witness[i + CLIENT_DATA_JSON_BASE_INDEX] as u8;

            if (i < client_data_json_len) {
                client_data_json[i] = value;
            }
        }

        debug_log_format("client_data_json_len {}", [client_data_json_len as Field]);

        // verify challenge (outer hash) matches the one in the client_data_json
        let challenge_base64: [u8; CHALLENGE_LEN] = base64_encode_url_safe_no_pad(outer_hash_bytes, [0; CHALLENGE_LEN]);
        debug_log_format("challenge_base64 {}", u8_43_to_field_array(challenge_base64));

        for i in 0..43 {
            assert(challenge_base64[i] == client_data_json[36 + i]);
        }

        let authenticator_data_vec = BoundedVec { storage: authenticator_data, len: 37 };

        let client_data_json_vec =
            BoundedVec { storage: client_data_json, len: client_data_json_len };

        let client_data_json_hash: [u8; 32] = sha256_var(
            client_data_json_vec.storage(),
            client_data_json_vec.len() as u64,
        );

        let concatenated: BoundedVec<u8, 37 + 32> = concat(authenticator_data_vec, client_data_json_hash);

        let hashed_data = sha256_var(concatenated.storage(), concatenated.len() as u64);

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

    #[public]
    #[internal]
    fn _update_pubkey_index(account: AztecAddress, pubkey_index: Field, deployment: bool) {
        debug_log("[WebAuthnModule] _update_pubkey_index...");
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        storage.pubkey_index.at(account).schedule_value_change(pubkey_index);

        let current_delay = storage.pubkey_index.at(account).get_current_delay();
        if ((deployment) & (current_delay == INITIAL_DELAY_BLOCKS)) {
            storage.pubkey_index.at(account).schedule_delay_change(CHANGE_AUTHORIZED_DELAY_BLOCKS);
        }
    }


    #[public]
    #[view]
    fn get_current_pubkey_index_delay(account: AztecAddress) -> pub u32 {
        storage.pubkey_index.at(account).get_current_delay()
    }

    #[utility]
    unconstrained fn get_current_pubkey_index(account: AztecAddress) -> pub Field {
        storage.pubkey_index.at(account).get_current_value()
    }

    #[utility]
    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        let index = storage.pubkey_index.at(account).get_current_value();
        (index as u32 > 0) & (index as u32 < PUBKEY_MAX_INDEX as u32)
    }

    #[utility]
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
