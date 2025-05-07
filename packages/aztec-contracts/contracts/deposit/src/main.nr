use dep::aztec::macros::aztec;

// VERSION=0.81.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.81.0 aztec codegen ./ -o ../../src/artifacts

#[aztec]
pub contract Deposit {
    use dep::aztec::{
        messages::logs::note::encode_and_encrypt_note,
        prelude::{AztecAddress, PrivateContext, PrivateImmutable, PrivateMutable, SharedMutable},
        macros::{functions::{private, public, internal}, storage::storage},
        oracle::debug_log::{debug_log, debug_log_format},
        note::note_getter::get_note,
        note::retrieved_note::RetrievedNote,
        state_vars::storage::Storage::get_storage_slot,
    };

    use dep::token::Token;
    use dep::value_note::value_note::ValueNote;

    #[storage]
    struct Storage<Context> {
        shared_mutable: SharedMutable<Field, 1, Context>,
        private_immutable: PrivateImmutable<ValueNote, Context>,
        private_mutable: PrivateMutable<ValueNote, Context>,
    }

    #[private]
    fn deposit_private(
        from: AztecAddress,
        amount: u128,
        nonce: Field,
        asset: AztecAddress,
    ) {
        Token::at(asset).transfer_private_to_private(
            from, 
            context.this_address(), 
            amount, 
            nonce
        ).call(&mut context);
    }

    #[private]
    fn get_shared_mutable() -> Field {
        storage.shared_mutable.get_current_value()
    }
    
    #[private]
    fn get_private_immutable() -> Field {
        storage.private_immutable.get_note().value
    }

    #[private]
    fn get_private_mutable() -> Field {
        let note_emission = storage.private_mutable.get_note();
        note_emission.emit(
            encode_and_encrypt_note(&mut context, AztecAddress::zero(), AztecAddress::zero()),
        );
        let note = note_emission.note;

        note.value
    }

    #[private]
    fn get_private_mutable_no_emit() -> Field {
        let storage_slot = storage.private_mutable.storage_slot;    
        let mut (authenticator_note, note_hash_for_read_request):(RetrievedNote<ValueNote>, Field) = get_note(&mut context, storage_slot);

        note_hash_for_read_request
    }

    #[private]
    fn get_everything() -> [Field; 4] {
       // let shared_mutable = storage.shared_mutable.get_current_value();

        let private_immutable = storage.private_immutable.get_note().value;

        let note_emission = storage.private_mutable.get_note();
        note_emission.emit(
            encode_and_encrypt_note(&mut context, AztecAddress::zero(), AztecAddress::zero()),
        );
        let private_mutable = note_emission.note.value;

        let mut result = [0; 4];
        // result[0] = shared_mutable;
        result[0] = 0;
        result[1] = private_immutable;
        result[2] = private_mutable;
        result[3] = dep::std::hash::poseidon2::Poseidon2::hash([result[0], result[1], result[2]], 3); // 78 lol

        result
    }

    // everything: 59925
    // shared_mutable: 4919 (59925 - 55006)
    // private_immutable: 1418 (59925 - 58507)
    // private_mutable: 48350 (59925 - 11575)

}
