use dep::aztec::macros::aztec;
use dep::sha256;

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global CHANGE_AUTHORIZED_DELAY_BLOCKS: u32 = 6;
global PUBKEY_MAX_INDEX: Field = 1000;
global INITIAL_DELAY_BLOCKS: u32 = 0;

#[aztec]
contract EcdsaK256Module {
    use dep::aztec::{
        messages::logs::note::encode_and_encrypt_note_unconstrained,
        keys::getters::get_public_keys,
        macros::{functions::{initializer, noinitcheck, private, public, view, internal, utility}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{
            AztecAddress, FunctionSelector, Map, NoteGetterOptions, PublicContext, PrivateContext,
            PrivateMutable, SharedMutable, PrivateImmutable,
        },
        protocol_types::traits::{ToField, FromField},
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::std;
    use dep::sha256::sha256_var;

    use crate::{MAX_WITNESS_LEN, CHANGE_AUTHORIZED_DELAY_BLOCKS, INITIAL_DELAY_BLOCKS, PUBKEY_MAX_INDEX};
    use dep::parser::{field_32_to_u8_32, concat_u8_32, extract_pubkeys_32, u8_32_to_field_array, u8_64_to_field_array, parse_witness_to_key};

    #[storage]
    struct Storage<Context> {
        public_keys: Map<AztecAddress, Map<Field, PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>,
        pubkey_index: Map<AztecAddress, SharedMutable<Field, INITIAL_DELAY_BLOCKS, Context>, Context>,
    }

    #[private]
    fn install(keys: [Field; MAX_WITNESS_LEN]) {
        debug_log("[EcdsaK256Module] install...");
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
        EcdsaK256Module::at(context.this_address())._update_pubkey_index(sender, pubkey_index, true).enqueue(&mut context);

        debug_log("[EcdsaK256Module] install done");
    }

    #[private]
    fn reinstall(keys: [Field; MAX_WITNESS_LEN]) {
        debug_log("[EcdsaK256Module] reinstall...");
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
        EcdsaK256Module::at(context.this_address())._update_pubkey_index(sender, pubkey_index, false).enqueue(&mut context);

        debug_log("[EcdsaK256Module] reinstall done");
    }
    #[private]
    fn uninstall() {
        debug_log("[EcdsaK256Module] uninstall...");
        // Load public key from storage
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut pubkey_index = storage.pubkey_index.at(sender).get_current_value();
        debug_log_format("pubkey_index: {}", [pubkey_index as Field]);
        assert(pubkey_index as u32 > 0, "module is not installed");
        assert(pubkey_index as u32 < PUBKEY_MAX_INDEX as u32, "this module has been uninstalled");
        pubkey_index = pubkey_index + PUBKEY_MAX_INDEX;

        EcdsaK256Module::at(context.this_address())._update_pubkey_index(sender, pubkey_index, false).enqueue(&mut context);

        debug_log("[EcdsaK256Module] uninstall done");
    }

    #[private]
    fn rotate(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        debug_log("[EcdsaK256Module] rotate...");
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
        EcdsaK256Module::at(context.this_address())._update_pubkey_index(sender, pubkey_index, false).enqueue(&mut context);

        debug_log("[EcdsaK256Module] rotate done");
    }


    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[EcdsaK256Module] validate...");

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
        debug_log("[EcdsaK256Module] validate_signature...");   
        let base_index = 1;
        let mut signature: [u8; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[base_index + i] as u8;
        }

        // Verify payload signature using Ethereum's signing scheme
        // Note that noir expects the hash of the message/challenge as input to the ECDSA verification.
        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        let hashed_message: [u8; 32] = sha256_var(outer_hash_bytes, outer_hash_bytes.len() as u64);

        std::ecdsa_secp256k1::verify_signature(
            public_key.x,
            public_key.y,
            signature,
            hashed_message,
        )
    }

    #[public]
    #[internal]
    fn _update_pubkey_index(account: AztecAddress, pubkey_index: Field, deployment: bool) {
        debug_log("[EcdsaK256Module] _update_pubkey_index...");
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
        debug_log("[EcdsaK256Module] view_public_keys...");
        let pubkey_index = storage.pubkey_index.at(account).get_current_value();
        if ((pubkey_index as u32 > 0) & (pubkey_index as u32 < PUBKEY_MAX_INDEX as u32)) {
            let index = storage.pubkey_index.at(account).get_current_value();
            storage.public_keys.at(account).at(index).view_note()
        } else {
            EcdsaPublicKeyNote::new([0; 32], [0; 32], account)
        }
    }

}
