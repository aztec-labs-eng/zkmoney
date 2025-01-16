//email registry for the lookups of the email to the addresses
//will make it a public lookup, then just reading the state

mod test;
use dep::aztec::macros::aztec;

#[aztec]
contract EmailRegistry {
    use dep::aztec::{
        macros::{functions::{initializer, private, public, view}, storage::storage},
        prelude::{AztecAddress, Map, PublicMutable},
    };

    global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );

    //TODO:: Should the email be mutable or not?
    //what other things should we consider,
    //make a demo then do a workbreakdown session to decide the future.
    #[storage]
    struct Storage<Context> {
        admin: PublicMutable<AztecAddress, Context>,
        emails: Map<Field, PublicMutable<AztecAddress, Context>, Context>,
    }

    //have constructor here for testing, may not be needed. Private for TXE testing
    #[private]
    #[initializer]
    fn constructor(admin: AztecAddress) {}

    #[public]
    fn add_email(email_hash: Field) {
        //check if the email is already in the map
        let address = context.msg_sender();
        //can u just check to see there is a value in there, what does it return if there is nothing.
        //will test
        let existing_address: AztecAddress = storage.emails.at(email_hash).read();

        if (existing_address != ZERO_ADDRESS) {
            assert(false, "Email already exists");
        }

        storage.emails.at(email_hash).write(address);
    }

    #[view]
    #[public]
    fn get_associated_address(email_hash: Field) -> AztecAddress {
        let address = storage.emails.at(email_hash).read();

        assert(address != ZERO_ADDRESS, "address does not exist");

        address
    }

    #[view]
    #[public]
    fn empty_test(email_hash: Field) -> AztecAddress {
        storage.emails.at(email_hash).read()
    }
}
