// mod test;

use dep::aztec::macros::aztec;

//This will sponsor the deployment of an account. 

//This can be modified for different purposes. 
//   - Using notes to maintain privacy
//   - Sponsor a certain number of transactions within a time period
//   - Currently set to one transaction with the batching. 
//   - Can be upgraded to 2 transactions without batching

global CHANGE_AUTHORIZED_DELAY_BLOCKS: u32 = 1;

#[aztec]
contract FPC_Sponsor_Once {
    use dep::aztec::{
        macros::{functions::{initializer, internal, private, public, view}, storage::storage},
        protocol_types::{abis::function_selector::FunctionSelector, address::AztecAddress},
        protocol_types::traits::{ToField, FromField},
        state_vars::{Map, PrivateMutable, PublicImmutable, PublicMutable, SharedMutable},
        note::{
            lifecycle::{create_note, destroy_note_unsafe}, note_emission::NoteEmission,
            note_getter::{get_note, view_notes},
            utils::compute_note_hash_for_read_request,
        }, state_vars::storage::Storage::get_storage_slot,  
    };

    use crate::CHANGE_AUTHORIZED_DELAY_BLOCKS;


    #[storage]
    struct Storage<Context> {
        admin: PublicImmutable<AztecAddress, Context>,
        counter: Map<AztecAddress, PublicImmutable<u8, Context>, Context>,
    }

    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.initialize(admin)
    }

    #[private]
    fn fee_entrypoint_private(max_fee: u128, nonce: Field) {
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
    fn fee_entrypoint_public(max_fee: u128, nonce: Field) {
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
