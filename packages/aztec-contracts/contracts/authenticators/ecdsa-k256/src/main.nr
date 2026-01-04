use dep::aztec::macros::aztec;
mod utils;

#[aztec]
contract EcdsaK256Module {
    use dep::aztec::{
        macros::{functions::{external, view, internal, only_self}, storage::storage},
        messages::message_delivery::MessageDelivery,
        context::note_hash_read::NoteHashRead,
        note::{
            note_getter::get_note,
            lifecycle::destroy_note_unsafe,
            retrieved_note::RetrievedNote,
        },
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{
            address::AztecAddress,
            traits::ToField,
        },
        state_vars::{Map, PrivateImmutable, Owned, state_variable::StateVariable},
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::sha256::sha256_var;
    use dep::constants::{INSTALL_KEYS_LEN, PUBKEY_INDEX_INDEX_IN_INSTALL_KEYS, LAZY_VALIDATION_PUBKEY_INDEX};

    use dep::ecdsa_authwit::{EcdsaAuthWitness, get_ecdsa_auth_witness};
    use dep::parser::{extract_pubkeys_32, u8_32_to_field_array};

    use crate::utils::{is_note_nullified, view_note_unconstrained};

    #[storage]
    struct Storage<Context> {
        /// Maps pubkey_index -> account -> pubkey note.
        /// Uses `Owned` for account isolation, so the key is just `pubkey_index`.
        /// "Uninstall" = nullify the private note (no separate nullified flag).
        index_to_public_keys: Map<Field, Owned<PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>,
    }

    /// Install a public key at the given index for the calling account.
    /// 
    /// ## Parameters
    /// - `pubkey_index`: Must be > 0 (index 0 is reserved for lazy validation).
    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {
        debug_log("[EcdsaK256Module] install...");
        let sender = self.context.msg_sender().unwrap();
        let this_address = self.context.this_address();

        debug_log_format("install.this_address (module): {}", [this_address.to_field()]);
        debug_log_format("install.sender (account): {}", [sender.to_field()]);
        debug_log_format("install.pubkey_index: {}", [pubkey_index]);

        // pubkey_index 0 is reserved for lazy validation.
        assert(pubkey_index as u32 > LAZY_VALIDATION_PUBKEY_INDEX as u32, "pubkey index has to be greater than LAZY_VALIDATION_PUBKEY_INDEX");

        let pubkey_note = EcdsaPublicKeyNote { x: pub_key_x, y: pub_key_y };

        // Debug: log the storage slot that will be used
        let owned = self.storage.index_to_public_keys.at(pubkey_index);
        let storage_slot = owned.get_storage_slot();
        debug_log_format("install.storage_slot (Owned): {}", [storage_slot]);

        // Initialize the public key in storage.
        // Key is pubkey_index, Owned provides account isolation via sender.
        // Fails if already initialized at this index for this account.
        self.storage.index_to_public_keys.at(pubkey_index).at(sender).initialize(pubkey_note).deliver(
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );

        debug_log("[EcdsaK256Module] install done");
    }

    /// Uninstall (revoke) a public key by nullifying its private note.
    /// 
    /// ## Parameters
    /// - `pubkey_index`: The index of the pubkey to uninstall.
    /// 
    /// ## Note
    /// This is irreversible. Once uninstalled, the same index cannot be reused.
    /// Blocks uninstalling index 0 (lazy key) if no other key is installed (index 1).
    #[external("private")]
    fn uninstall(pubkey_index: Field) {
        debug_log("[EcdsaK256Module] uninstall...");
        let sender = self.msg_sender().unwrap();
        
        debug_log_format("uninstall.sender (account): {}", [sender.to_field()]);
        debug_log_format("uninstall.pubkey_index: {}", [pubkey_index]);

        // Safety check: block uninstalling the lazy-mode pubkey (index 0) if no other pubkey
        // is installed. This ensures user doesn't lock themselves out.
        // Check that index 1 exists (will revert if not initialized).
        // IMPORTANT: Only check this if we're uninstalling index 0, and do NOT read index 1
        // before we read the note we want to nullify (reading twice fails).
        if pubkey_index == LAZY_VALIDATION_PUBKEY_INDEX as Field {
            // Read index 1 to verify it exists - this consumes that note slot for this tx
            self.storage.index_to_public_keys.at(1).at(sender).get_note();
        }

        // Get the storage slot from the Owned wrapper.
        // This is the slot that PrivateImmutable uses internally.
        let owned = self.storage.index_to_public_keys.at(pubkey_index);
        let storage_slot = owned.get_storage_slot();
        debug_log_format("uninstall.storage_slot: {}", [storage_slot]);

        // Retrieve the note using the same approach as PrivateImmutable.get_note() internally:
        // Call get_note(context, owner, storage_slot) - this returns (RetrievedNote, NoteHashRead)
        // which we need for destroy_note_unsafe.
        let (retrieved_note, note_hash_for_read_request): (RetrievedNote<EcdsaPublicKeyNote>, NoteHashRead)
            = get_note(self.context, Option::some(sender), storage_slot);

        debug_log("uninstall: get_note succeeded, destroying note...");

        // Nullify the note (emits a nullifier, making the key unusable)
        destroy_note_unsafe(self.context, retrieved_note, note_hash_for_read_request);

        debug_log("[EcdsaK256Module] uninstall done");
    }

    /// Validate a signature for non-lazy mode.
    /// Reads the public key from storage at the index specified in the witness.
    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate...");

        let sender = self.msg_sender().unwrap();
        let this_address = self.context.this_address();
        
        debug_log_format("validate.this_address (module): {}", [this_address.to_field()]);
        debug_log_format("validate.sender (account): {}", [sender.to_field()]);

        // Load auth witness
        // Safety: witness is validated below by signature verification
        let ecdsa_witness: EcdsaAuthWitness = unsafe { get_ecdsa_auth_witness(outer_hash) };

        debug_log_format("validate.pubkey_index: {}", [ecdsa_witness.pubkey_index]);

        // Debug: log the storage slot
        let owned = self.storage.index_to_public_keys.at(ecdsa_witness.pubkey_index);
        let storage_slot = owned.get_storage_slot();
        debug_log_format("validate.storage_slot (Owned): {}", [storage_slot]);

        // Read the public key from storage.
        // This will fail if:
        // - The key was never installed at this index
        // - The key was uninstalled (note nullified)
        let public_key = self.storage.index_to_public_keys.at(ecdsa_witness.pubkey_index).at(sender).get_note();

        debug_log("calling validate_signature...");
        validate_signature(public_key, outer_hash, ecdsa_witness.signature)
    }

    /// Validate a signature for lazy mode.
    /// Uses the public key from the witness (not from storage).
    #[external("private")]
    fn validate_lazy(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate_lazy...");
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        // Safety: witness is validated below by signature verification
        let ecdsa_witness: EcdsaAuthWitness = unsafe { get_ecdsa_auth_witness(outer_hash) };

        // In lazy mode, pubkey comes from the witness, not storage.
        // Lazy mode disable is enforced by ObsidionAccount.lazy_mode_enabled.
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

    ////////////////////////////////////////////////////////////////
    ///////////////////////// Utility methods //////////////////////
    ////////////////////////////////////////////////////////////////

    /// Returns the next available pubkey index for an account.
    /// Scans indices 1..30 and returns the first uninitialized slot.
    /// Index 0 is reserved for lazy validation.
    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        let mut latest_pubkey_index = 1;
        // Scan indices 1 to 30 to find the first uninitialized slot
        for i in 1..30 {
            if (!self.storage.index_to_public_keys.at(i as Field).at(account).is_initialized()) {
                // Found first uninitialized index
               latest_pubkey_index = i as Field;
               break;
            }
        }
        // All slots 1-29 are used, return 30
        latest_pubkey_index
    }

    /// Returns the pubkey index for a specific pubkey, or 0 if not found.
    /// Scans indices 0..100 to find a matching pubkey.
    /// Returns 0 if the pubkey is not installed (0 indicates not found, since 0 is reserved for lazy).
    #[external("utility")]
    unconstrained fn get_pubkey_index(account: AztecAddress, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> pub Field {
        debug_log("get_pubkey_index...");
        let mut _pubkey_index = 0;

        for i in 0..100 as u16 {
            let is_initialized = self.storage.index_to_public_keys.at(i as Field).at(account).is_initialized();
     
            // Check if this slot is initialized
            if (is_initialized) {
                let storage_slot = self.storage.index_to_public_keys.at(i as Field).get_storage_slot();
                let pubkey_note = unsafe { view_note_unconstrained(storage_slot, account) };
                let is_match = compare_pubkeys(pubkey_note.note, pubkey_x, pubkey_y);
                if is_match {
                   _pubkey_index = i as Field;
                   break;
                }
            }
        }

        // Pubkey not found, return 0 to indicate not installed
        _pubkey_index
    }

    /// Get the public key note at a specific index for an account.
    #[external("utility")]
    unconstrained fn get_pubkey_note(account: AztecAddress, pubkey_index: Field) -> pub EcdsaPublicKeyNote {
        self.storage.index_to_public_keys.at(pubkey_index).at(account).view_note()
    }

    /// Check if a public key at the given index has been uninstalled (nullified).
    /// 
    /// ## Parameters
    /// - `account`: The account address that owns the public key.
    /// - `pubkey_index`: The index of the public key to check.
    /// 
    /// ## Returns
    /// - `true` if the public key has been uninstalled, `false` otherwise.
    #[external("utility")]
    unconstrained fn is_uninstalled(account: AztecAddress, pubkey_index: Field) -> pub bool {
        debug_log_format("is_uninstalled.account: {}", [account.to_field()]);
        debug_log_format("is_uninstalled.pubkey_index: {}", [pubkey_index]);

        let is_initialized = self.storage.index_to_public_keys.at(pubkey_index).at(account).is_initialized();
        debug_log_format("is_uninstalled.is_initialized: {}", [is_initialized.to_field()]);
        assert(is_initialized, "Public key is not initialized");

        let storage_slot = self.storage.index_to_public_keys.at(pubkey_index).get_storage_slot();
        debug_log_format("is_uninstalled.storage_slot: {}", [storage_slot]);
        let nullifier_exists = is_note_nullified(storage_slot, account);
        debug_log_format("is_uninstalled.nullifier_exists: {}", [nullifier_exists.to_field()]);
        nullifier_exists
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
