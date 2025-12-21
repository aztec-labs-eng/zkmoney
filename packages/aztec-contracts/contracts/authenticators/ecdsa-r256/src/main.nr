use dep::aztec::macros::aztec;

#[aztec]
contract EcdsaR256Module {
    use dep::aztec::{
        macros::{functions::{external, view, internal, only_self}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{address::AztecAddress, traits::ToField},
        state_vars::{DelayedPublicMutable, Map, PrivateImmutable, Owned},
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::sha256::sha256_var;

    use dep::constants::{INSTALL_KEYS_LEN, PUBKEY_MAX_INDEX, SHARED_MUTABLE_DELAY};
    use dep::ecdsa_authwit::{EcdsaAuthWitness, get_ecdsa_auth_witness};
    use dep::parser::{
        compute_ecdsa_salt, extract_pubkeys_32, parse_field_64_pubkey_to_u8_32,
        u8_32_to_field_array, verify_computed_address_from_witness,
    };

    #[storage]
    struct Storage<Context> {
        // also not sure if this is correct,
        // but was getting more errors for Owned<Map<Field, PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>
        public_keys: Map<AztecAddress, Map<Field, Owned<PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>, Context>,
        pubkey_index: Map<AztecAddress, DelayedPublicMutable<Field, SHARED_MUTABLE_DELAY, Context>, Context>,
    }

    #[external("private")]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[EcdsaR256Module] install...");
        let sender = self.msg_sender().unwrap();
        debug_log_format("keys {}", keys);

        let pubkey_index = 1;

        // extract the public key from the witness and construct the note
        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);

        let pubkey_note = EcdsaPublicKeyNote { x: pub_key_x, y: pub_key_y };

        // initialize the public key in the storage
        // does this have to be three, @Porco, not sure if this is correct
        self.storage.public_keys.at(sender).at(pubkey_index).at(sender).initialize(pubkey_note).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        // update the pubkey_index in the storage
        EcdsaR256Module::at(self.address)
            ._update_pubkey_index(sender, pubkey_index)
            .enqueue(self.context);

        debug_log("[EcdsaR256Module] install done");
    }

    #[external("private")]
    fn reinstall(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[EcdsaR256Module] reinstall...");
        let sender = self.msg_sender().unwrap();
        debug_log_format("keys {}", keys);

        let mut pubkey_index = self.storage.pubkey_index.at(sender).get_current_value();
        assert(pubkey_index as u32 > PUBKEY_MAX_INDEX as u32, "invalid pubkey_index reinstall");

        // if this module is uninstalled already, the index was set to 1000 + the last pubkey index,
        // so, we need to find the previous index first by doing PUBKEY_MAX_INDEX - pubkey_index
        let prev_index = pubkey_index - PUBKEY_MAX_INDEX;
        pubkey_index = prev_index + 1;

        debug_log_format("pubkey_index after: {}", [pubkey_index as Field]);

        // extract the public key from the witness and construct the note
        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);

        let mut pubkey_note = EcdsaPublicKeyNote { x: pub_key_x, y: pub_key_y };

        // initialize the public key in the storage
        self.storage.public_keys.at(sender).at(pubkey_index).at(sender).initialize(pubkey_note).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        // update the pubkey_index in the storage
        EcdsaR256Module::at(self.address)
            ._update_pubkey_index(sender, pubkey_index)
            .enqueue(self.context);

        debug_log("[EcdsaR256Module] reinstall done");
    }
    #[external("private")]
    fn uninstall() {
        debug_log("[EcdsaR256Module] uninstall...");
        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = self.storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");
        pubkey_index = pubkey_index + PUBKEY_MAX_INDEX;

        EcdsaR256Module::at(self.address)
            ._update_pubkey_index(sender, pubkey_index)
            .enqueue(self.context);

        debug_log("[EcdsaR256Module] uninstall done");
    }

    // NOTE: Now this method has to be called from "rotate()" in ObsidionAccount2 contract.
    // If directly called, subsequent validation will fail as authenticator_enabled remains false.
    #[external("private")]
    fn rotate(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        debug_log("[EcdsaR256Module] rotate...");
        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = self.storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");
        pubkey_index = pubkey_index + 1;

        // extract the public key from the witness and construct the note
        let mut pubkey_note = EcdsaPublicKeyNote { x: pub_key_x, y: pub_key_y };

        // initialize the public key in the storage
        self.storage.public_keys.at(sender).at(pubkey_index).at(sender).initialize(pubkey_note).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        // update the pubkey_index in the storage
        EcdsaR256Module::at(self.address)
            ._update_pubkey_index(sender, pubkey_index)
            .enqueue(self.context);

        debug_log("[EcdsaR256Module] rotate done");
    }

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[EcdsaR256Module] validate...");

        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        let witness: EcdsaAuthWitness = unsafe { get_ecdsa_auth_witness(outer_hash) };
        assert(!witness.is_stateless, "invalid flag");
        assert(witness.authmod_address.eq(self.address), "invalid module address");

        let pubkey_index = self.storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index as u32 > 0, "module is not installed");
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");

        let public_key = self.storage.public_keys.at(sender).at(pubkey_index).at(sender).get_note();
        debug_log_format("public_key x: {}", u8_32_to_field_array(public_key.x));
        debug_log_format("public_key y: {}", u8_32_to_field_array(public_key.y));

        // validate_signature(public_key, outer_hash, witness.signature)

        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        let hashed_message: [u8; 32] = sha256::digest(outer_hash_bytes);

        let ret = std::ecdsa_secp256r1::verify_signature(
            public_key.x,
            public_key.y,
            // signature,
            witness.signature,
            hashed_message,
        );

        debug_log_format("ret: {}", [ret.to_field()]);
        ret
    }

    #[external("private")]
    fn validate_stateless(outer_hash: Field) -> bool {
        debug_log("[EcdsaR256Module] validate_stateless...");
        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        let witness: EcdsaAuthWitness = unsafe { get_ecdsa_auth_witness(outer_hash) };
        assert(witness.is_stateless, "invalid flag");
        assert(witness.authmod_address.eq(self.address), "invalid module address");

        // Validation fails if a new pubkey has been installed already.
        let pubkey_index = self.storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index == 0, "pubkey index has to be 0");

        let salt = compute_ecdsa_salt(witness.authmod_address, witness.pubkeys);

        let is_valid = verify_computed_address_from_witness(sender, salt, witness.class_id);
        assert(is_valid, "invalid sender address");

        let (pub_key_x, pub_key_y) = parse_field_64_pubkey_to_u8_32(witness.pubkeys);
        let pubkey_note = EcdsaPublicKeyNote { x: pub_key_x, y: pub_key_y };

        // validate_signature(pubkey_note, outer_hash, witness.signature)

        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        let hashed_message: [u8; 32] = sha256::digest(outer_hash_bytes);

        let ret = std::ecdsa_secp256r1::verify_signature(
            pubkey_note.x,
            pubkey_note.y,
            // signature,
            witness.signature,
            hashed_message,
        );

        debug_log_format("ret: {}", [ret.to_field()]);
        ret
    }

    // #[contract_library_method]
    // fn validate_signature(
    //     public_key: EcdsaPublicKeyNote,
    //     outer_hash: Field,
    //     signature: [u8; 64],
    // ) -> bool {
    //     debug_log("[EcdsaR256Module] validate_signature...");

    //     // Verify payload signature using Ethereum's signing scheme
    //     // Note that noir expects the hash of the message/challenge as input to the ECDSA verification.
    //     let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
    //     let hashed_message: [u8; 32] = sha256::digest(outer_hash_bytes);

    //     let ret = std::ecdsa_secp256r1::verify_signature(
    //         public_key.x,
    //         public_key.y,
    //         signature,
    //         hashed_message
    //     );

    //     debug_log_format("ret: {}", [ret.to_field()]);
    //     ret
    // }

    #[external("public")]
    #[only_self]
    fn _update_pubkey_index(account: AztecAddress, pubkey_index: Field) {
        self.storage.pubkey_index.at(account).schedule_value_change(pubkey_index);
    }

    #[external("public")]
    #[view]
    fn get_current_pubkey_index(account: AztecAddress) -> pub Field {
        self.storage.pubkey_index.at(account).get_current_value()
    }

    #[external("utility")]
    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        let index = self.storage.pubkey_index.at(account).get_current_value();
        (index as u32 > 0) & (index as u32 < PUBKEY_MAX_INDEX as u32)
    }

    #[external("utility")]
    unconstrained fn view_public_keys(account: AztecAddress) -> pub EcdsaPublicKeyNote {
        debug_log("[EcdsaR256Module] view_public_keys...");
        let pubkey_index = self.storage.pubkey_index.at(account).get_current_value();
        if ((pubkey_index as u32 > 0) & (pubkey_index as u32 < PUBKEY_MAX_INDEX as u32)) {
            let index = self.storage.pubkey_index.at(account).get_current_value();
            self.storage.public_keys.at(account).at(index).at(account).view_note()
        } else {
            EcdsaPublicKeyNote { x: [0; 32], y: [0; 32] }
        }
    }
}
