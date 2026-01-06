use dep::aztec::macros::aztec;
mod utils;
mod base64;
mod webauthn_authwit;

/// WebAuthn authenticator module.
/// 
/// After nuke-lazy refactor:
/// - validate_lazy removed (lazy mode eliminated)
/// - install_and_validate added for setup entrypoints
/// - Index 0 is now valid (no longer reserved for lazy)
/// 
/// After abandon-disable refactor:
/// - uninstall removed (keys cannot be revoked)
/// - Public nullification methods removed
#[aztec]
contract WebauthnModule {
    use dep::aztec::{
        macros::{functions::{external, view}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{
            address::AztecAddress,
            traits::ToField,
            hash::poseidon2_hash_with_separator,
        },
        state_vars::{Map, PrivateImmutable, Owned},
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::sha256::sha256_var;
    use dep::parser::{u8_32_to_field_array, u8_43_to_field_array};
    use dep::constants::SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR;

    use crate::webauthn_authwit::{WebauthnAuthWitness, get_webauthn_auth_witness, AUTHENTICATOR_DATA_LEN, CHALLENGE_LEN, MAX_CLIENT_DATA_JSON_LEN, SIGNATURE_LEN};
    use crate::base64::base64_encode_url_safe_no_pad;
    use crate::utils::concat;

    #[storage]
    struct Storage<Context> {
        /// Maps id -> account -> pubkey note.
        /// Uses `Owned` for account isolation.
        /// 
        /// Note: Uninstalling (revoking) keys is NOT supported due to the "devil's proof"
        /// problem in private state verification. See private-state-security-analysis.md.
        /// If a key is compromised, users must migrate to a new account.
        id_to_public_keys: Map<Field, Owned<PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>,
    }

    /// Install a public key at the given index for the calling account.
    /// 
    /// After nuke-lazy refactor: index 0 is now valid (no longer reserved for lazy).
    /// First key is typically installed at index 0 via entrypoint_setup.
    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {
        debug_log("[WebAuthnModule] install...");
        let sender = self.msg_sender().unwrap();

        debug_log_format("install.pubkey_index: {}", [pubkey_index]);

        let id = get_signing_pubkey_id(self.address, sender, pubkey_index);
        let pubkey_note = EcdsaPublicKeyNote { x: pub_key_x, y: pub_key_y };

        // Initialize the public key in storage.
        // Fails if already initialized at this index for this account.
        self.storage.id_to_public_keys.at(id).at(sender).initialize(pubkey_note).deliver(
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );

        debug_log("[WebAuthnModule] install done");
    }

    // NOTE: uninstall has been removed.
    // Uninstalling (revoking) keys is not supported due to the "devil's proof" problem.
    // See private-state-security-analysis.md for details.
    // If a key is compromised, users must migrate to a new account.

    /// Install a pubkey at index 0 AND validate signature in a single call.
    /// 
    /// This saves one kernel call (~107k gates) compared to separate install() + validate().
    /// Only used by entrypoint_setup where the first key is always installed at index 0.
    /// 
    /// Security: The pubkey comes from signed entrypoint parameters, and the signature
    /// verification proves the user has the corresponding private key.
    #[external("private")]
    fn install_and_validate(pub_key_x: [u8; 32], pub_key_y: [u8; 32], outer_hash: Field) -> bool {
        debug_log("[WebAuthnModule] install_and_validate...");
        let sender = self.context.msg_sender().unwrap();

        debug_log_format("install_and_validate.sender (account): {}", [sender.to_field()]);

        // 1. Install at index 0 (setup always uses index 0)
        let id = get_signing_pubkey_id(self.address, sender, 0);
        let pubkey_note = EcdsaPublicKeyNote { x: pub_key_x, y: pub_key_y };
        self.storage.id_to_public_keys.at(id).at(sender).initialize(pubkey_note).deliver(
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );

        debug_log("[WebAuthnModule] install done, validating...");

        // 2. Load witness for signature
        // Safety: witness validated below by signature verification
        let witness: WebauthnAuthWitness = unsafe { get_webauthn_auth_witness(outer_hash) };

        // 3. Validate using the pubkey we're installing (NOT from storage)
        validate_signature(
            pubkey_note,
            outer_hash,
            witness.authenticator_data,
            witness.client_data_json,
            witness.client_data_json_len,
            witness.signature
        )
    }

    /// Validate a signature by reading the public key from storage.
    /// 
    /// This works for both setup and normal entrypoints because:
    /// - Setup entrypoint calls install() BEFORE validation, so the note exists
    /// - Normal entrypoint requires the key to already be installed
    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[WebAuthnModule] validate...");

        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        // Safety: witness is validated below by signature verification
        let witness: WebauthnAuthWitness = unsafe { get_webauthn_auth_witness(outer_hash) };

        let id = get_signing_pubkey_id(self.address, sender, witness.pubkey_index);

        // Read the public key from storage.
        // This will fail if the key was never installed at this index.
        // Note: Keys cannot be uninstalled - see storage comment.
        let public_key = self.storage.id_to_public_keys.at(id).at(sender).get_note();
        debug_log_format("public_key x: {}", u8_32_to_field_array(public_key.x));
        debug_log_format("public_key y: {}", u8_32_to_field_array(public_key.y));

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

    // NOTE: validate_lazy has been removed as part of the nuke-lazy refactor.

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

        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        debug_log_format("outer_hash_bytes {}", u8_32_to_field_array(outer_hash_bytes));

        // Verify challenge (outer hash) matches the one in the client_data_json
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

    // NOTE: Public nullification methods have been removed.
    // Uninstalling (revoking) keys is not supported due to the "devil's proof" problem.

    ////////////////////////////////////////////////////////////////
    ///////////////////////// Utility methods //////////////////////
    ////////////////////////////////////////////////////////////////

    /// Returns the next available pubkey index for an account.
    /// Scans indices 0..30 and returns the first uninitialized slot.
    /// 
    /// After nuke-lazy refactor: starts from 0 (was 1 when index 0 was reserved).
    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        let mut latest_pubkey_index = 0;
        // Scan indices 0 to 29 to find the first uninitialized slot
        for i in 0..30 {
            let id = get_signing_pubkey_id(self.address, account, i as Field);
            if (!self.storage.id_to_public_keys.at(id).at(account).is_initialized()) {
                // Found first uninitialized index
               latest_pubkey_index = i as Field;
               break;
            }
        }
        // If all slots 0-29 are used, return 30
        latest_pubkey_index
    }

    /// Returns the pubkey index for a specific pubkey.
    /// Scans indices 0..100 to find a matching pubkey.
    /// 
    /// Returns a tuple with found: bool and index: Field.
    /// If not found, returns (false, 0).
    /// 
    /// Note: After nuke-lazy, 0 is a valid index, so we return a tuple
    /// instead of using 0 as sentinel.
    #[external("utility")]
    unconstrained fn get_pubkey_index(account: AztecAddress, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> pub (bool, Field) {
        debug_log("get_pubkey_index...");
        let mut found = false;
        let mut pubkey_index = 0;

        for i in 0..100 as u16 {
            let id = get_signing_pubkey_id(self.address, account, i as Field);
            let is_initialized = self.storage.id_to_public_keys.at(id).at(account).is_initialized();

            if (is_initialized) {
                let pubkey_note = self.storage.id_to_public_keys.at(id).at(account).view_note();
                let is_match = compare_pubkeys(pubkey_note, pubkey_x, pubkey_y);
                if is_match {
                   found = true;
                   pubkey_index = i as Field;
                   break;
                }
            }
        }

        (found, pubkey_index)
    }

    /// Get the public key note at a specific index for an account.
    #[external("utility")]
    unconstrained fn get_pubkey_note(account: AztecAddress, pubkey_index: Field) -> pub EcdsaPublicKeyNote {
        let id = get_signing_pubkey_id(self.address, account, pubkey_index);
        self.storage.id_to_public_keys.at(id).at(account).view_note()
    }

    // Get the id from account and the pubkey_index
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
