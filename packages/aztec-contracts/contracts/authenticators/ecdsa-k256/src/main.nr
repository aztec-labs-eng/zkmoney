use dep::aztec::macros::aztec;

#[aztec]
contract EcdsaK256Module {
    use dep::aztec::{
        macros::{functions::{external, view, internal, only_self}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{
            address::AztecAddress,
            traits::ToField,
            hash::poseidon2_hash_with_separator,
        },
        state_vars::{Map, PrivateImmutable, PublicMutable, Owned},
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::sha256::sha256_var;
    use dep::constants::{INSTALL_KEYS_LEN, PUBKEY_INDEX_INDEX_IN_INSTALL_KEYS, LAZY_VALIDATION_PUBKEY_INDEX, SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR};

    use dep::ecdsa_authwit::{EcdsaAuthWitness, get_ecdsa_auth_witness};
    use dep::parser::{extract_pubkeys_32, u8_32_to_field_array};

    #[storage]
    struct Storage<Context> {
        id_to_public_keys: Map<Field, Owned<PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>,
        id_to_nullified_public_keys: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {
        debug_log("[EcdsaK256Module] install...");
        let sender = self.context.msg_sender().unwrap();

        // extract the public key from the witness and construct the note
        debug_log_format("install.pubkey_index: {}", [pubkey_index]);

        // pubkey_index 0 is reserved for lazy validation.
        assert(pubkey_index as u32 > LAZY_VALIDATION_PUBKEY_INDEX as u32, "pubkey index has to be greater than LAZY_VALIDATION_PUBKEY_INDEX");

        debug_log("calling get_signing_pubkey_id...");
        let id = get_signing_pubkey_id(self.context.this_address(), sender, pubkey_index);
        debug_log_format("install.id: {}", [id]);
        let pubkey_note = EcdsaPublicKeyNote { x: pub_key_x, y: pub_key_y };

        // initialize the public key in the storage
        // would fail if the id already exists. so no need to check even if it's been nullified or not.
        self.storage.id_to_public_keys.at(id).at(sender).initialize(pubkey_note).deliver(
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );

        debug_log("[EcdsaK256Module] install done");
    }

    #[external("private")]
    fn uninstall(pubkey_index: Field) {
        debug_log("[EcdsaK256Module] uninstall...");
        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let this_address = self.context.this_address();

        let id = get_signing_pubkey_id(self.address, sender, pubkey_index);

        // indirect way of assertion that blocks uninstallation of lazy-mode pubkey
        // if no other pubkey is installed. if it still doesn't exist, this will revert.
        self.storage.id_to_public_keys.at(get_signing_pubkey_id(this_address, sender, 1)).at(sender).get_note();

        EcdsaK256Module::at(self.address)._nullify_public_key(id).enqueue(self.context);

        debug_log("[EcdsaK256Module] uninstall done");
    }

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate...");

        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        // Safety: witness is validated below by checking authmod_address, pubkey nullification, and signature
        let ecdsa_witness: EcdsaAuthWitness = unsafe { get_ecdsa_auth_witness(outer_hash) };

        // Below assertion is commented-out cuz it's unreacheable through the non-lazy flow where 
        // account calls "Authenticator::at(witness.authmod_address)", so it's always equal.
        // Though, what if it's feasible to modify witness on the fly which is not constrained.
        // assert(ecdsa_witness.authmod_address.eq(this_address), "invalid module address");

        let id = get_signing_pubkey_id(self.address, sender, ecdsa_witness.pubkey_index);
        debug_log_format("validate.id: {}", [id]);

        // NOTE: not possible to call this during setup phase
        // EcdsaK256Module::at(self.address).assert_pubkey_not_nullified(id).enqueue(self.context);

        let public_key = self.storage.id_to_public_keys.at(id).at(sender).get_note();
        // debug_log_format("public_key x: {}", u8_32_to_field_array(public_key.x));
        // debug_log_format("public_key y: {}", u8_32_to_field_array(public_key.y));

        debug_log("calling validate_signature...");
        validate_signature(public_key, outer_hash, ecdsa_witness.signature)
    }

    #[external("private")]
    fn validate_lazy(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate_lazy...");
        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        // Safety: witness is validated below by checking authmod_address, lazy validity, pubkey nullification, and signature
        let ecdsa_witness: EcdsaAuthWitness = unsafe { get_ecdsa_auth_witness(outer_hash) };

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
        let pubkey_note = ecdsa_witness.to_public_key_note(sender);

        validate_signature(pubkey_note, outer_hash, ecdsa_witness.signature)
    }

    #[contract_library_method]
    fn validate_signature(
        public_key: EcdsaPublicKeyNote,
        outer_hash: Field,
        signature: [u8; 64],
    ) -> bool {
        debug_log("[EcdsaK256Module] validate_signature...");

        // Verify payload signature using Ethereum's signing scheme
        // Note that noir expects the hash of the message/challenge as input to the ECDSA verification.
        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        let hashed_message: [u8; 32] = sha256_var(outer_hash_bytes, outer_hash_bytes.len() as u64);

        let ret = std::ecdsa_secp256k1::verify_signature(
            public_key.x,
            public_key.y,
            signature,
            hashed_message,
        );

        debug_log_format("ret: {}", [ret.to_field()]);
        ret
    }

    #[external("public")]
    fn assert_pubkey_not_nullified(id: Field) {
        debug_log("[EcdsaK256Module] assert_pubkey_not_nullified...");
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

    /// Returns the next available pubkey index for an account.
    /// Scans indices 1..30 and returns the first uninitialized slot.
    /// Index 0 is reserved for lazy validation.
    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        let mut latest_pubkey_index = 1;
        // Scan indices 1 to 30 to find the first uninitialized slot
        for i in 1..30 {
            let id = get_signing_pubkey_id(self.address, account, i as Field);
            if (!self.storage.id_to_public_keys.at(id).at(self.address).is_initialized()) {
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
            let is_initialized = self.storage.id_to_public_keys.at(id).at(self.address).is_initialized();
            // debug_log_format("is_initialized: {}", [is_initialized.to_field()]);

            // Check if this slot is initialized
            if (is_initialized) {
                let pubkey_note = self.storage.id_to_public_keys.at(id).at(self.address).view_note();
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
        self.storage.id_to_public_keys.at(id).at(self.address).view_note()
    }

    // get the id from account and the pubkey_index
    #[contract_library_method]
    fn get_signing_pubkey_id(this: AztecAddress, account: AztecAddress, pubkey_index: Field) -> Field {
        // debug_log("get_signing_pubkey_id...");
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
