use dep::aztec::macros::aztec;
use dep::sha256;

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../../src/artifacts

// global PUBKEY_OFFSET: u32 = 66;

#[aztec]
contract EcdsaK256Module2 {
    use dep::aztec::{
        messages::logs::note::encode_and_encrypt_note_unconstrained,
        keys::getters::get_public_keys,
        macros::{functions::{initializer, noinitcheck, private, public, view, internal, utility}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{
            FunctionSelector, Map, NoteGetterOptions, PublicContext, PrivateContext,
            PrivateMutable, SharedMutable, PrivateImmutable,
        },
        protocol_types::{traits::{ToField, FromField}, address::AztecAddress},
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::std;
    use dep::sha256::sha256_var;

    use dep::parser::{extract_pubkeys_32, verify_computed_address_from_witness, compute_ecdsa_init_args_hash, parse_field_64_pubkey_to_u8_32, u8_32_to_field_array};
    use dep::constants::{CHANGE_AUTHORIZED_DELAY_BLOCKS, INITIAL_DELAY_BLOCKS, MAX_WITNESS_LEN, PUBKEY_MAX_INDEX};
    use dep::authenticator_interface::INSTALL_KEYS_LEN;

    #[storage]
    struct Storage<Context> {
        public_keys: Map<AztecAddress, Map<Field, PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>,
        pubkey_index: Map<AztecAddress, SharedMutable<Field, CHANGE_AUTHORIZED_DELAY_BLOCKS, Context>, Context>,
    }

    #[private]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[EcdsaK256Module2] install...");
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
        EcdsaK256Module2::at(context.this_address())._update_pubkey_index(sender, pubkey_index).enqueue(&mut context);

        debug_log("[EcdsaK256Module2] install done");
    }

    #[private]
    fn reinstall(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[EcdsaK256Module2] reinstall...");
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
        EcdsaK256Module2::at(context.this_address())._update_pubkey_index(sender, pubkey_index).enqueue(&mut context);

        debug_log("[EcdsaK256Module2] reinstall done");
    }
    #[private]
    fn uninstall() {
        debug_log("[EcdsaK256Module2] uninstall...");
        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");
        pubkey_index = pubkey_index + PUBKEY_MAX_INDEX;

        EcdsaK256Module2::at(context.this_address())._update_pubkey_index(sender, pubkey_index).enqueue(&mut context);

        debug_log("[EcdsaK256Module2] uninstall done");
    }

    // NOTE: Now this method has to be called from "rotate()" in ObsidionAccount2 contract.
    // If directly called, subsequent validation will fail as authenticator_enabled remains false.
    #[private]
    fn rotate(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        debug_log("[EcdsaK256Module2] rotate...");
        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");
        pubkey_index = pubkey_index + 1;

        // extract the public key from the witness and construct the note
        let mut pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        // initialize the public key in the storage
        storage.public_keys.at(sender).at(pubkey_index).initialize(pubkey_note).emit(
            encode_and_encrypt_note_unconstrained(&mut context, sender, sender),
        );

        // update the pubkey_index in the storage
        EcdsaK256Module2::at(context.this_address())._update_pubkey_index(sender, pubkey_index).enqueue(&mut context);

        debug_log("[EcdsaK256Module2] rotate done");
    }

    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module2] validate...");

        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        assert(witness[0] == 1, "invalid flag");
        assert(witness[1] == context.this_address().to_field(), "invalid module address");

        let pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index as u32 > 0, "module is not installed");
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");

        let public_key = storage.public_keys.at(sender).at(pubkey_index).get_note();
        debug_log_format("public_key x: {}", u8_32_to_field_array(public_key.x));
        debug_log_format("public_key y: {}", u8_32_to_field_array(public_key.y));

        let mut signature: [u8; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[i + 2] as u8;
        }

        validate_signature(public_key, outer_hash, signature)
    }

    #[private]
    fn validate_with_initial_pubkeys(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module2] validate_with_initial_pubkeys...");
        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        assert(witness[0] == 0, "invalid flag");
        assert(witness[1] == context.this_address().to_field(), "invalid module address");

        // Validation fails if a new pubkey has been installed already.
        let pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index == 0, "pubkey index has to be 0");

        // TODO: if initialization, should call update pubkey index plus init flag..?

        let mut signature: [u8; 64] = [0; 64];
        let mut pubkeys: [Field; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[i + 2] as u8;
            pubkeys[i] = witness[i + 66];
        }

        let init_args_hash = compute_ecdsa_init_args_hash(AztecAddress::from_field(witness[1]), pubkeys);

        let is_valid = verify_computed_address_from_witness(sender, init_args_hash, witness[131]);
        assert(is_valid, "invalid sender address");

        let (pub_key_x, pub_key_y) = parse_field_64_pubkey_to_u8_32(pubkeys);
        let pubkey_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);

        validate_signature(pubkey_note, outer_hash, signature)
    }

    #[contract_library_method] 
    fn validate_signature(
        public_key: EcdsaPublicKeyNote, 
        outer_hash: Field,
        signature: [u8; 64]
    ) -> bool {
        debug_log("[EcdsaK256Module2] validate_signature...");   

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

    #[public]
    #[internal]
    fn _update_pubkey_index(account: AztecAddress, pubkey_index: Field) {
        debug_log("[EcdsaK256Module2] _update_pubkey_index...");
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        storage.pubkey_index.at(account).schedule_value_change(pubkey_index);
    }


    #[public]
    #[view]
    fn get_current_pubkey_index_delay(account: AztecAddress) -> pub u32 {
        storage.pubkey_index.at(account).get_current_delay()
    }

    #[public]
    #[view]
    fn get_current_pubkey_index(account: AztecAddress) -> pub Field {
        storage.pubkey_index.at(account).get_current_value()
    }

    // #[utility]
    // unconstrained fn get_current_pubkey_index(account: AztecAddress) -> pub Field {
    //     storage.pubkey_index.at(account).get_current_value()
    // }

    #[utility]
    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        let index = storage.pubkey_index.at(account).get_current_value();
        (index as u32 > 0) & (index as u32 < PUBKEY_MAX_INDEX as u32)
    }

    #[utility]
    unconstrained fn view_public_keys(account: AztecAddress) -> pub EcdsaPublicKeyNote {
        debug_log("[EcdsaK256Module2] view_public_keys...");
        let pubkey_index = storage.pubkey_index.at(account).get_current_value();
        if ((pubkey_index as u32 > 0) & (pubkey_index as u32 < PUBKEY_MAX_INDEX as u32)) {
            let index = storage.pubkey_index.at(account).get_current_value();
            storage.public_keys.at(account).at(index).view_note()
        } else {
            EcdsaPublicKeyNote::new([0; 32], [0; 32], account)
        }
    }

}
