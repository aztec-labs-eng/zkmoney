use dep::aztec::macros::aztec;

#[aztec]
pub contract SponsorFPC {
    use dep::aztec::{
        macros::{
            functions::{external, initializer, nophasecheck, view},
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        protocol_types::address::AztecAddress,
        state_vars::{PrivateImmutable, Owned},
    };
    use address_note::address_note::AddressNote;

    #[storage]
    struct Storage<Context> {
        admin: Owned<PrivateImmutable<AddressNote, Context>, Context>,
    }

    ///////////////////////////////////////
    ///////  Account Contract Logic  //////
    ///////////////////////////////////////

   // Constructs the contract
    #[external("private")]
    #[initializer]
    fn constructor() {
        let admin = self.msg_sender().unwrap();
        let note = AddressNote { address: admin };
        self.storage.admin.at(admin).initialize(note).deliver(MessageDelivery.CONSTRAINED_ONCHAIN);
    }


    ///////////////////////////////////////
    ///////  FPC Contract Logic  //////
    ///////////////////////////////////////

    #[external("private")]
    #[nophasecheck]
    fn fee_entrypoint_private(max_fee: u128, nonce: Field) {
        self.context.set_as_fee_payer();
        self.context.end_setup();
    }

    #[external("private")]
    #[nophasecheck]
    fn fee_entrypoint_public(max_fee: u128, nonce: Field) {
        self.context.set_as_fee_payer();
        self.context.end_setup();
    }

    #[external("private")]
    #[view]
    fn get_accepted_asset() -> AztecAddress {
        self.context.this_address()
    }
}
