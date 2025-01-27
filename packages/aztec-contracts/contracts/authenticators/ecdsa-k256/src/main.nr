use dep::aztec::macros::aztec;

// VERSION=0.72.1 aztec-nargo compile
// rm codegenCache.json && VERSION=0.72.1 aztec codegen ./ -o ../../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;

#[aztec]
contract EcdsaK256Module {
    use dep::aztec::{
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        keys::getters::get_public_keys,
        macros::{functions::{initializer, noinitcheck, private, view}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{
            AztecAddress, FunctionSelector, Map, NoteGetterOptions, NoteHeader, PrivateContext,
            PrivateMutable,
        },
        state_vars::storage::Storage::get_storage_slot,
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::std;

    use crate::MAX_WITNESS_LEN;
    use dep::parser::{
        concat_u8_32, extract_pubkeys_32, parse_witness_to_key, u8_32_to_field_array,
        u8_64_to_field_array,
    };

    #[storage]
    struct Storage<Context> {
        public_keys: Map<AztecAddress, PrivateMutable<EcdsaPublicKeyNote, Context>, Context>,
    }

    #[private]
    fn install(keys: [Field; MAX_WITNESS_LEN]) {
        debug_log("[EcdsaK256Module] install...");
        let sender = context.msg_sender();

        debug_log_format("keys {}", keys);

        let (pub_key_x, pub_key_y) = extract_pubkeys_32(keys);

        // TODO: assert if already initialized
        let mut pub_key_note = EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, sender);
        storage.public_keys.at(sender).initialize(&mut pub_key_note).emit(encode_and_encrypt_note(
            &mut context,
            sender,
            sender,
        ));
    }

    #[private]
    fn uninstall(outer_hash: Field) {
        debug_log("[EcdsaK256Module] uninstall...");
        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut public_key: EcdsaPublicKeyNote = storage.public_keys.at(sender).get_note().note;

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };

        let ret = validate_signature(public_key, outer_hash, witness);
        debug_log_format("ret: {}", [ret as Field]);

        assert(ret, "verification failed in uninstall");

        public_key.x = [0; 32];
        public_key.y = [0; 32];

        storage.public_keys.at(sender).replace(&mut public_key).emit(encode_and_encrypt_note(
            &mut context,
            sender,
            sender,
        ));

        debug_log("[EcdsaK256Module] uninstall done");
    }

    #[private]
    fn rotate(outer_hash: Field) {
        debug_log("[EcdsaK256Module] rotate...");
        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut public_key: EcdsaPublicKeyNote = storage.public_keys.at(sender).get_note().note;

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };

        let ret = validate_signature(public_key, outer_hash, witness);
        debug_log_format("ret: {}", [ret as Field]);

        assert(ret, "verification failed in rotate");

        // rotation
        let (x, y) = parse_witness_to_key(witness);
        public_key.x = x;
        public_key.y = y;

        storage.public_keys.at(sender).replace(&mut public_key).emit(encode_and_encrypt_note(
            &mut context,
            sender,
            sender,
        ));

        debug_log("[EcdsaK256Module] rotate done");
    }

    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate...");

        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };

        let public_key_note_emission = storage.public_keys.at(sender).get_note();
        public_key_note_emission.emit(encode_and_encrypt_note(&mut context, sender, sender));
        let mut public_key: EcdsaPublicKeyNote = public_key_note_emission.note;

        validate_signature(public_key, outer_hash, witness)
    }

    #[contract_library_method]
    fn validate_signature(
        public_key: EcdsaPublicKeyNote,
        outer_hash: Field,
        witness: [Field; MAX_WITNESS_LEN],
    ) -> bool {
        debug_log("[EcdsaK256Module] validate_signature...");
        let base_index = 2;
        let mut signature: [u8; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[base_index + i] as u8;
        }

        // Verify payload signature using Ethereum's signing scheme
        // Note that noir expects the hash of the message/challenge as input to the ECDSA verification.
        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        let hashed_message: [u8; 32] = std::hash::sha256(outer_hash_bytes);

        std::ecdsa_secp256k1::verify_signature(
            public_key.x,
            public_key.y,
            signature,
            hashed_message,
        )
    }

    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        storage.public_keys.at(account).is_initialized()
    }

    unconstrained fn view_public_keys(account: AztecAddress) -> pub EcdsaPublicKeyNote {
        debug_log("[EcdsaK256Module] view_public_keys...");
        storage.public_keys.at(account).view_note()
    }

}
