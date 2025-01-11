use dep::aztec::macros::aztec;
mod session;

// VERSION=0.67.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.67.0 aztec codegen ./ -o ../../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;

#[aztec]
contract SessionKeyModule {
    use dep::aztec::{
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        keys::getters::get_public_keys,
        macros::{functions::{initializer, noinitcheck, private, internal, view}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{
            AztecAddress, FunctionSelector, Map, NoteGetterOptions, NoteHeader, PrivateContext,
            PrivateMutable,
        },
        state_vars::storage::Storage::get_storage_slot,
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::authwit::entrypoint::app::AppPayload;
    // use dep::std;
    use crate::session::{SessionKeyNote, PublicKey};
    use crate::MAX_WITNESS_LEN;

    #[storage]
    struct Storage<Context> {
        sessions: Map<AztecAddress, Map<Field, PrivateMutable<SessionKeyNote, Context>, Context>, Context>,
    }

    #[private]
    fn install(keys: [Field; MAX_WITNESS_LEN]) {
        debug_log("[SessionKeyModule] install...");
        let sender = context.msg_sender();

        let mut session_note = SessionKeyNote::from_bytes(keys);
        assert(session_note.is_valid(), "invalid session note");

        session_note.owner = sender;
        session_note.enabled = true;

        storage.sessions.at(sender).at(session_note.get_id()).initialize(&mut session_note).emit(encode_and_encrypt_note(
            &mut context,
            sender,
            sender,
        ));
    }

    // TODO: figure out how to uninstall this module or disable a session key
    #[private]
    fn uninstall() {
        debug_log("[SessionKeyModule] uninstall...");
        let sender = context.msg_sender();

        // make sure this reverts when not initialized
        // let session_note: SessionKeyNote = storage.sessions.at(sender).at(session_id).get_note().note;

        // let mut empty_session_note = SessionKeyNote::empty();
        // storage.sessions.at(sender).at(session_id).replace(&mut empty_session_note).emit(
        //     encode_and_encrypt_note(&mut context, sender, sender),
        // );  
    }

    #[private]
    fn add_new_session_key(target: AztecAddress, selector: u32, pub_key_x: Field, pub_key_y: Field) {
        debug_log("[SessionKeyModule] add_new_session_key...");
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let pub_key = PublicKey { x: pub_key_x, y: pub_key_y };
        let mut session_key = SessionKeyNote::new(target, pub_key, selector, true, sender);

        storage.sessions.at(sender).at(session_key.get_id()).initialize(&mut session_key).emit(
            encode_and_encrypt_note(&mut context, sender, sender),
        ); 
    }

    #[private]
    fn modify_session_key(session_key_id: Field, target: AztecAddress, selector: u32, pub_key_x: Field, pub_key_y: Field) {
        debug_log("[SessionKeyModule] modify_session_key...");
        let sender = context.msg_sender();
        debug_log_format("sender: {}", [sender.to_field()]);

        let mut session_key_note: SessionKeyNote = storage.sessions.at(sender).at(session_key_id).get_note().note;
        assert(session_key_note.enabled, "session key is not enabled");

        let pub_key = PublicKey { x: pub_key_x, y: pub_key_y };
        session_key_note.target = target;
        session_key_note.selector = selector;
        session_key_note.key = pub_key;

        storage.sessions.at(sender).at(session_key_id).replace(&mut session_key_note).emit(
            encode_and_encrypt_note(&mut context, sender, sender),
        ); 
    }

    #[private]
    fn validate_with_payload(outer_hash: Field, app_payload: AppPayload) -> bool {
        debug_log("[SessionKeyModule] validate...");

        // Load public key from storage
        let sender = context.msg_sender();

        let call = app_payload.function_calls[0];

        let session_id = SessionKeyNote::get_id_from_args(call.target_address, call.function_selector.to_field(), sender);
        let session_key_note_emission = storage.sessions.at(sender).at(session_id).get_note();
        session_key_note_emission.emit(encode_and_encrypt_note(&mut context, sender, sender));
        let session_key: SessionKeyNote = session_key_note_emission.note;

        assert(session_key.enabled, "session key is not enabled");

        // Load auth witness
        let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(outer_hash);

        // extract signature from witness
        let base_index = 2;
        let mut signature: [u8; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[base_index + i] as u8;
        }

        let pub_key = std::embedded_curve_ops::EmbeddedCurvePoint {
            x: session_key.key.x,
            y: session_key.key.y,
            is_infinite: false,
        };

        let ret = SessionKeyModule::at(context.this_address()).verify_schnorr(pub_key, signature, outer_hash).call(&mut context);
        debug_log_format("ret in validate_with_payload: {}", [ret as Field]);
        ret
    }

    // This method is created separately from validate_with_payload only because
    // it'd throw `munmap_chunk(): invalid pointer` error in compile, which is basically vk generation failure for the method.
    #[private]
    #[internal]
    fn verify_schnorr(pub_key: std::embedded_curve_ops::EmbeddedCurvePoint, signature: [u8; 64], outer_hash: Field) -> bool {
        let ret = schnorr::verify_signature(pub_key, signature, outer_hash.to_be_bytes::<32>());
        debug_log_format("ret in verify_schnorr: {}", [ret as Field]);
        ret
    }

    unconstrained fn is_installed(account: AztecAddress, session_id: Field) -> pub bool {
        storage.sessions.at(account).at(session_id).is_initialized()
    }

    unconstrained fn view_session_key(account: AztecAddress, session_id: Field) -> pub SessionKeyNote {
        storage.sessions.at(account).at(session_id).view_note()
    }
    
    unconstrained fn is_session_key_initialized(account: AztecAddress, session_id: Field) -> pub bool {
        storage.sessions.at(account).at(session_id).is_initialized()
    }
}
