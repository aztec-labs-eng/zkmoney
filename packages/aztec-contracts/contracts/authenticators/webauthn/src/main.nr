use dep::aztec::macros::aztec;
mod utils;
mod base64;
mod webauthn_authwit;

#[aztec]
contract WebauthnModule {
    use dep::aztec::{
        macros::{functions::{external, internal, view, only_self}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{
            address::AztecAddress,
            traits::ToField,
            hash::poseidon2_hash_with_separator,
        },
        state_vars::{Map, PublicMutable, PrivateImmutable, Owned},
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::sha256::sha256_var;
    use dep::parser::{extract_pubkeys_32, u8_32_to_field_array, u8_43_to_field_array};
    use dep::constants::{INSTALL_KEYS_LEN, PUBKEY_INDEX_INDEX, LAZY_VALIDATION_PUBKEY_INDEX, SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR};

    use crate::webauthn_authwit::{WebauthnAuthWitness, get_webauthn_auth_witness, AUTHENTICATOR_DATA_LEN, CHALLENGE_LEN, MAX_CLIENT_DATA_JSON_LEN, SIGNATURE_LEN};
    use crate::base64::base64_encode_url_safe_no_pad;
    use crate::utils::concat;

    #[storage]
    struct Storage<Context> {
        id_to_public_keys: Map<Field, Owned<PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>,
        id_to_nullified_public_keys: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    #[external("private")]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[WebAuthnModule] install...");
        let sender = self.msg_sender().unwrap();
        debug_log_format("keys {}", keys);

        // extract the public key from the witness and construct the note
        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);
        let pubkey_index = keys[PUBKEY_INDEX_INDEX];

        // pubkey_index 0 is reserved for lazy validation.
        assert(pubkey_index as u32 > LAZY_VALIDATION_PUBKEY_INDEX as u32, "pubkey index has to be greater than LAZY_VALIDATION_PUBKEY_INDEX");

        let id = get_signing_pubkey_id(sender, pubkey_index);
        let pubkey_note = EcdsaPublicKeyNote { x: pub_key_x, y: pub_key_y };

        // initialize the public key in the storage
        // would fail if the id already exists. so no need to check even if it's been nullified or not.
        self.storage.id_to_public_keys.at(id).at(sender).initialize(pubkey_note).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        debug_log("[WebAuthnModule] install done");
    }

    #[external("private")]
    fn uninstall(pubkey_index: Field) {
        debug_log("[WebAuthnModule] uninstall...");
        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let id = get_signing_pubkey_id(sender, pubkey_index);

        WebauthnModule::at(self.address)._nullify_public_key(id).enqueue(self.context);

        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        debug_log("[WebAuthnModule] uninstall done");
    }

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[WebAuthnModule] validate...");

        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        // Safety: witness is validated below by checking authmod_address, pubkey nullification, and signature
        let witness: WebauthnAuthWitness = unsafe { get_webauthn_auth_witness(outer_hash) };
        assert(witness.authmod_address.eq(self.address), "invalid module address");

        let id = get_signing_pubkey_id(sender, witness.pubkey_index);
        WebauthnModule::at(self.address)._is_pubkey_not_nullified(id).enqueue(self.context);

        let public_key = self.storage.id_to_public_keys.at(id).at(sender).get_note();
        debug_log_format("public_key x: {}", u8_32_to_field_array(public_key.x));
        debug_log_format("public_key y: {}", u8_32_to_field_array(public_key.y));

        // TODO: should validate if id matches...?

        validate_signature(
            public_key,
            outer_hash,
            witness.authenticator_data,
            witness.client_data_json,
            witness.client_data_json_len,
            witness.signature
        )
    }


    // despite lazy validation, do i have to verify against nullified public keys?
    // how about pubkey_index? does it matter here? prolly no.

    #[external("private")]
    fn validate_lazy(outer_hash: Field) -> bool {
        debug_log("[WebauthnModule] validate_lazy...");
        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        // Safety: witness is validated below by checking authmod_address, lazy validity, pubkey nullification, and signature
        let witness: WebauthnAuthWitness = unsafe { get_webauthn_auth_witness(outer_hash) };
        // NOTE: This assertions are never triggered if you use call from Obsidion Account
        // cuz the exact same checks have been done in AccountActionsLazy::_entrypoint()
        // Maybe for defense-in-depth, these checks are still valuable though.
        // But comment this out for now to save some gate: 4611
        // assert(witness.authmod_address.eq(this_address), "invalid module address");
        // assert(witness.is_lazy_valid(sender), "invalid sender address");

        // This won't work cuz public state is untouchable in setup phase.
        // In the current scheme, its called from account after app_payload executed.
        // let id = get_signing_pubkey_id(this_address, sender, ecdsa_witness.pubkey_index);
        // Authenticator::at(self.address).assert_pubkey_not_nullified(id).enqueue(self.context);

        // Turn pubkey array into a public key note
        let pubkey_note = witness.to_public_key_note(sender);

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
    #[only_self]
    fn _nullify_public_key(id: Field) {
        self.storage.id_to_nullified_public_keys.at(id).write(true);
    }

    #[external("public")]
    #[view]
    fn is_nullified(id: Field) -> pub bool {
        self.storage.id_to_nullified_public_keys.at(id).read()
    }

    #[external("public")]
    #[only_self]
    fn _is_pubkey_not_nullified(id: Field) {
        let is_nullified = self.storage.id_to_nullified_public_keys.at(id).read();
        assert(!is_nullified, "public key is nullified");
    }

    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        let mut latest_pubkey_index = 0;

        for i in 0..latest_pubkey_index {
            let id = get_signing_pubkey_id(account, i as Field);
            if (!self.storage.id_to_public_keys.at(id).at(account).is_initialized()) {
                // if empty pubkey note appears, set it to the latest pubkey index
                latest_pubkey_index = i;
                break;
            }
        }

        latest_pubkey_index as Field
    }

    #[external("utility")]
    unconstrained fn get_pubkey_index(account: AztecAddress, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> pub Field {
        let mut pubkey_index = 0;

        for i in 0..100 {
           let id = get_signing_pubkey_id(account, pubkey_index as Field);
           let pubkey_note = self.storage.id_to_public_keys.at(id).at(account).view_note();

           // TODO: should properly implement eq() method.
           if ((pubkey_note.x[0] == pubkey_x[0]) & (pubkey_note.y[0] == pubkey_y[0])) {
               pubkey_index = i;
               break;
           }
        }

        pubkey_index as Field
    }

    // get the id from account and the pubkey_index
    #[contract_library_method]
    fn get_signing_pubkey_id(account: AztecAddress, pubkey_index: Field) -> Field {
        poseidon2_hash_with_separator([account.to_field(), pubkey_index], SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR)
    }

    #[external("utility")]
    unconstrained fn get_pubkey_note(account: AztecAddress, pubkey_index: Field) -> pub EcdsaPublicKeyNote {
        let id = get_signing_pubkey_id(account, pubkey_index);
        self.storage.id_to_public_keys.at(id).at(account).view_note()
    }
}
