use dep::aztec::macros::aztec;
mod public_key_note;

// aztec codegen ./ -o ../../../../test/artifacts

global MAX_WITNESS_LEN: u32 = 500;

#[aztec]
contract SchnorrModule {
    use dep::aztec::{
        prelude::{AztecAddress, FunctionSelector, NoteHeader, NoteGetterOptions, Map, PrivateContext, PrivateMutable},
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note_with_keys,
        keys::getters::get_public_keys,
        oracle::debug_log::{debug_log, debug_log_format},
        macros::{storage::storage, functions::{private, initializer, view, noinitcheck}},
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::std;
    use dep::parser::{u8_64_to_field_array};
    
    use crate::public_key_note::PublicKeyNote;
    use crate::{MAX_WITNESS_LEN};

    #[storage]
    struct Storage<Context> {
        public_keys: Map<AztecAddress, PrivateMutable<PublicKeyNote, Context>, Context>,
    }

    #[private]
    fn install(keys: [Field; MAX_WITNESS_LEN]) {
                
        debug_log("schnorr install....");
        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        debug_log_format("keys {}", keys);

        // TODO: assert if already initialized
        let mut pub_key_note = PublicKeyNote::new(keys[0], keys[1], this_keys.npk_m.hash());
        storage.public_keys.at(sender).initialize(&mut pub_key_note).emit(
            encode_and_encrypt_note_with_keys(
                &mut context, 
                this_keys.ovpk_m, 
                this_keys.ivpk_m, 
                sender
            )
        );
    }

        #[private]
    fn uninstall() {
        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        // make sure this reverts when not initialized
        let public_key: PublicKeyNote = storage.public_keys.at(sender).get_note().note;

        let mut empty_publickey_note = PublicKeyNote::new(0, 0, 0);
        storage.public_keys.at(sender).replace(&mut empty_publickey_note).emit(
            encode_and_encrypt_note_with_keys(
                &mut context, 
                this_keys.ovpk_m, 
                this_keys.ivpk_m, 
                sender
            )
        );
    }

    #[private]
    fn set_new_public_key(pub_key_x: Field, pub_key_y: Field) {
        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        let mut pub_key_note = PublicKeyNote::new(pub_key_x, pub_key_y,  this_keys.npk_m.hash());
        // TODO: check if storage.public_keys.at(sender) already initialized
        storage.public_keys.at(sender).replace(&mut pub_key_note).emit(
            encode_and_encrypt_note_with_keys(
                &mut context, 
                this_keys.ovpk_m, 
                this_keys.ivpk_m, 
                sender
            )
        );  
    }

    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[SchnorrModule] validate...");

        // Load public key from storage
        let sender = context.msg_sender();
        // debug_log_format("sender: {}", [sender.to_field()]);

        let public_key: PublicKeyNote = storage.public_keys.at(sender).get_note().note;
        // debug_log_format("public_key.x: {}", u8_32_to_field_array(public_key.x));
        // debug_log_format("public_key.y: {}", u8_32_to_field_array(public_key.y));

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(outer_hash);
        let mut signature: [u8; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[i + 1] as u8;
        }

        // debug_log_format("signature: {}", u8_64_to_field_array(signature));

        // Verify payload signature using Ethereum's signing scheme
        // Note that noir expects the hash of the message/challenge as input to the ECDSA verification.
        let outer_hash_bytes: [u8; 32] = outer_hash.to_be_bytes();
        let hashed_message: [u8; 32] = std::hash::sha256(outer_hash_bytes);
        // debug_log_format("hashed_message: {}", u8_32_to_field_array(hashed_message));
        
        std::schnorr::verify_signature_slice(public_key.x, public_key.y, signature, hashed_message)
    }


    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        storage.public_keys.at(account).is_initialized()
    }

    unconstrained fn view_public_keys(account: AztecAddress) -> pub [Field;2] {
        let note = storage.public_keys.at(account).view_note();
        [note.x, note.y]
    }
}

