// docs:start:setup
use dep::aztec::macros::aztec;

#[aztec]
contract Counter {
    // docs:end:setup
    // docs:start:imports
    use dep::aztec::{
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note,
        keys::getters::get_public_keys,
        prelude::Map,
    };
    use aztec::macros::{functions::{initializer, internal, private}, storage::storage};
    use aztec::prelude::{AztecAddress, PrivateMutable};
    use value_note::value_note::ValueNote;
    // docs:end:imports

    // docs:start:storage_struct
    #[storage]
    struct Storage<Context> {
        counter: Map<AztecAddress, PrivateMutable<ValueNote, Context>, Context>,
    }
    // docs:end:storage_struct

    // docs:start:constructor
    #[initializer]
    #[private]
    // We can name our initializer anything we want as long as it's marked as aztec(initializer)
    fn initialize(headstart: Field, owner: AztecAddress) {
        // let counter = storage.counter;
        let ovpk_m = get_public_keys(owner).ovpk_m;
        let mut counter_note = ValueNote::new(headstart, owner);
        // counter.at(owner).add(headstart, owner, outgoing_viewer, context.msg_sender());
        storage.counter.at(owner).initialize(&mut counter_note).emit(
            encode_and_encrypt_note(&mut context, ovpk_m, owner, owner),
        );
    }
    // docs:end:constructor

    // docs:start:increment
    #[private]
    fn increment(owner: AztecAddress) {
        unsafe {
            dep::aztec::oracle::debug_log::debug_log_format(
                "Incrementing counter for owner {0}",
                [owner.to_field()],
            );
        }
        let counter = storage.counter;
        let ovpk_m = get_public_keys(owner).ovpk_m;

        let mut note = counter.at(owner).get_note().note;
        note.value += 1;
        counter.at(owner).replace(&mut note).emit(
            encode_and_encrypt_note(&mut context, ovpk_m, owner, owner),
        );

        Counter::at(context.this_address()).read_constrained_internal(owner).call(&mut context);
    }

    #[private]
    fn read_constrained(owner: AztecAddress) {
        let ovpk_m = get_public_keys(owner).ovpk_m;
        // let mut note = storage.counter.get_note().note;
        let counter_note_emission = storage.counter.at(owner).get_note();
        counter_note_emission.emit(encode_and_encrypt_note(&mut context, ovpk_m, owner, owner));
        let mut counter = counter_note_emission.note;

        dep::aztec::oracle::debug_log::debug_log_format("counter.value: {}", [counter.value]);

        Counter::at(context.this_address()).increment_internal(owner).call(&mut context);
    }

    #[private]
    #[internal]
    fn increment_internal(owner: AztecAddress) {
        let counter = storage.counter;
        let ovpk_m = get_public_keys(owner).ovpk_m;

        let mut note = counter.at(owner).get_note().note;
        note.value += 1;
        counter.at(owner).replace(&mut note).emit(
            encode_and_encrypt_note(&mut context, ovpk_m, owner, owner),
        );
    }

    #[private]
    #[internal]
    fn read_constrained_internal(owner: AztecAddress) {
        let ovpk_m = get_public_keys(owner).ovpk_m;
        // let mut note = storage.counter.get_note().note;
        let counter_note_emission = storage.counter.at(owner).get_note();
        counter_note_emission.emit(encode_and_encrypt_note(&mut context, ovpk_m, owner, owner));
        let mut counter = counter_note_emission.note;

        dep::aztec::oracle::debug_log::debug_log_format("counter.value: {}", [counter.value]);
    }


    unconstrained fn get_counter(owner: AztecAddress) -> pub Field {
        storage.counter.at(owner).view_note().value
    }
}
