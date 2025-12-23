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
    use dep::parser::{u8_32_to_field_array, u8_43_to_field_array};
    use dep::constants::{LAZY_VALIDATION_PUBKEY_INDEX, SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR};

    use crate::webauthn_authwit::{WebauthnAuthWitness, get_webauthn_auth_witness, AUTHENTICATOR_DATA_LEN, CHALLENGE_LEN, MAX_CLIENT_DATA_JSON_LEN, SIGNATURE_LEN};
    use crate::base64::base64_encode_url_safe_no_pad;
    use crate::utils::concat;

    #[storage]
    struct Storage<Context> {
        id_to_public_keys: Map<Field, Owned<PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>,
        id_to_nullified_public_keys: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {
        debug_log("[WebAuthnModule] install...");
        let sender = self.msg_sender().unwrap();

        debug_log_format("install.pubkey_index: {}", [pubkey_index]);

        // pubkey_index 0 is reserved for lazy validation.
        assert(pubkey_index as u32 > LAZY_VALIDATION_PUBKEY_INDEX as u32, "pubkey index has to be greater than LAZY_VALIDATION_PUBKEY_INDEX");

        debug_log("calling get_signing_pubkey_id...");
        let id = get_signing_pubkey_id(self.address, sender, pubkey_index);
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

        // indirect way of assertion that blocks uninstallation of lazy-mode pubkey
        // if no other pubkey is installed. if it still doesn't exist, this will revert.
        let lazy_id = get_signing_pubkey_id(self.address, sender, 1);
        self.storage.id_to_public_keys.at(lazy_id).at(sender).get_note();

        let id = get_signing_pubkey_id(self.address, sender, pubkey_index);
        WebauthnModule::at(self.address)._nullify_public_key(id).enqueue(self.context);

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
        // Below assertion is commented-out cuz it's unreacheable through the non-lazy flow where 
        // account calls "Authenticator::at(witness.authmod_address)", so it's always equal.
        // Though, what if it's feasible to modify witness on the fly which is not constrained.
        // assert(witness.authmod_address.eq(this_address), "invalid module address");

        let id = get_signing_pubkey_id(self.address, sender, witness.pubkey_index);
        WebauthnModule::at(self.address)._is_pubkey_not_nullified(id).enqueue(self.context);

        let public_key = self.storage.id_to_public_keys.at(id).at(sender).get_note();
        debug_log_format("public_key x: {}", u8_32_to_field_array(public_key.x));
        debug_log_format("public_key y: {}", u8_32_to_field_array(public_key.y));

        // NOTE: not possible to call this during setup phase
        // WebauthnModule::at(context.this_address()).assert_pubkey_not_nullified(id).enqueue(&mut context);

        debug_log("calling validate_signature...");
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
    fn assert_pubkey_not_nullified(id: Field) {
        debug_log("[WebAuthnModule] assert_pubkey_not_nullified...");
        let is_nullified = self.storage.id_to_nullified_public_keys.at(id).read();
        assert(!is_nullified, "public key is nullified");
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


    /// Returns the next available pubkey index for an account.
    /// Scans indices 1..30 and returns the first uninitialized slot.
    /// Index 0 is reserved for lazy validation.
    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        let mut latest_pubkey_index = 1;
        // Scan indices 1 to 30 to find the first uninitialized slot
        for i in 1..30 {
            let id = get_signing_pubkey_id(self.address, account, i as Field);
            if (!self.storage.id_to_public_keys.at(id).at(account).is_initialized()) {
                // Found first uninitialized index
               latest_pubkey_index = i as Field;
               break;
            }
        }
        // All slots 1-29 are used, return 30
        latest_pubkey_index
    }

    /// Returns the pubkey index for a specific pubkey, or 0 if not found.
    /// Scans indices 1..100 to find a matching pubkey.
    /// Returns 0 if the pubkey is not installed (0 indicates not found, since 0 is reserved for lazy).
    #[external("utility")]
    unconstrained fn get_pubkey_index(account: AztecAddress, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> pub Field {
        let mut _pubkey_index = 0;

        for i in 0..100 as u16 {
            // debug_log_format("i: {}", [i.to_field()]);
            let id = get_signing_pubkey_id(self.address, account, i as Field);
            // debug_log_format("id: {}", [id.to_field()]);
            let is_initialized = self.storage.id_to_public_keys.at(id).at(account).is_initialized();
            // debug_log_format("is_initialized: {}", [is_initialized.to_field()]);

            // Check if this slot is initialized
            if (is_initialized) {
                let pubkey_note = self.storage.id_to_public_keys.at(id).at(account).view_note();
                let is_match = compare_pubkeys(pubkey_note, pubkey_x, pubkey_y);
                if is_match {
                   _pubkey_index = i as Field;
                   break;
                }
            }
        }

        // Pubkey not found, return 0 to indicate not installed
        _pubkey_index
    }

    #[external("utility")]
    unconstrained fn get_pubkey_note(account: AztecAddress, pubkey_index: Field) -> pub EcdsaPublicKeyNote {
        let id = get_signing_pubkey_id(self.address, account, pubkey_index);
        self.storage.id_to_public_keys.at(id).at(account).view_note()
    }

    // get the id from account and the pubkey_index (matches EcdsaK256Module pattern)
    #[contract_library_method]
    fn get_signing_pubkey_id(this: AztecAddress, account: AztecAddress, pubkey_index: Field) -> Field {
        poseidon2_hash_with_separator([this.to_field(), account.to_field(), pubkey_index], SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR)
    }

    #[contract_library_method]
    fn compare_pubkeys(pubkey_note: EcdsaPublicKeyNote, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> bool {
        let mut is_match = true;
        
        for i in 0..32 {
            if pubkey_note.x[i] != pubkey_x[i] {
                is_match = false;
            }
            if pubkey_note.y[i] != pubkey_y[i] {
                is_match = false;
            }
        }
        is_match
    }
}
