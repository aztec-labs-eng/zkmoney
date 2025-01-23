mod test;

use dep::aztec::macros::aztec;



//how to make this safe?
//  fee juice is non transferrable

// so the issue will be making sure only authorised people can use it.
// or only use it for deployment 

//in order to exploit it, it needs to be registered in the pxe.
//can only be used once by each person, for deployment.
//can be adapted

//TODO: admin abiliies

#[aztec]
contract FPC_no_token {
    use dep::aztec::{
        macros::{functions::{initializer, internal, private, public, view}, storage::storage},
        protocol_types::{abis::function_selector::FunctionSelector, address::AztecAddress},
        state_vars::{Map, PrivateMutable, PublicImmutable, PublicMutable, SharedMutable},
        note::{
            lifecycle::{create_note, destroy_note_unsafe}, note_emission::NoteEmission,
            note_getter::{get_note, view_notes}, note_interface::{NoteInterface, NullifiableNote},
            utils::compute_note_hash_for_read_request,
        }, state_vars::storage::Storage::get_storage_slot,
    };
    use dep::value_note::value_note::ValueNote;

    global CHANGE_AUTHORIZED_DELAY_BLOCKS: u32 = 1;

    #[storage]
    struct Storage<Context> {
        admin: PublicImmutable<AztecAddress, Context>,
        counter: Map<AztecAddress, PublicImmutable<u8, Context>, Context>,
    }

    //have a     counter that a user can use this paymaster for deployment and that is it.
    /// from this contract).
    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.initialize(admin)
    }

    #[private]
    fn fee_entrypoint_private(max_fee: Field, nonce: Field) {
        let payer: AztecAddress = context.msg_sender();
        let counter = storage.counter.at(payer).read();

        assert(counter < 1, "Already paid for account deployment");
        context.set_as_fee_payer();

        context.set_public_teardown_function(
            context.this_address(),
            comptime { FunctionSelector::from_signature("increase_counter(Field)") },
            [payer.to_field()],
        );
    }

    #[private]
    fn fee_entrypoint_public(max_fee: Field, nonce: Field) {
        let payer: AztecAddress = context.msg_sender();
        let counter= storage.counter.at(payer).read();
        assert(counter < 1, "Already paid for account deployment");
        context.set_as_fee_payer();

        context.set_public_teardown_function(
            context.this_address(),
            comptime { FunctionSelector::from_signature("increase_counter(Field)") },
            [payer.to_field()],
        );
    }

    #[public]
    #[internal]
    fn increase_counter(payer: Field) {
        let payer: AztecAddress = AztecAddress::from_field(payer);
        storage.counter.at(payer).initialize(1);
    }

    #[view]
    #[public]
    fn get_counter(payer: AztecAddress) -> u8 {
        storage.counter.at(payer).read()
    }

    #[private]
    fn get_accepted_asset() -> AztecAddress {
        storage.admin.read()
    }
}
