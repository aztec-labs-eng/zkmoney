//email registry for the lookups of the email to the addresses
//will make it a public lookup, then just reading the state

mod test;
use dep::aztec::macros::aztec;

#[aztec]
contract EmailRegistry {
    use dep::aztec::{
        macros::{functions::{initializer, public, view}, storage::storage},
        prelude::{AztecAddress, Map, PublicMutable},
    };

    //TODO:: Should the email be mutable or not?
    #[storage]
    struct Storage<Context> {
        admin: PublicMutable<AztecAddress, Context>,
        emails: Map<Field, PublicMutable<AztecAddress, Context>, Context>,
    }

    //have constructor here for testing, may not be needed.
    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.write(admin);
    }

    #[public]
    fn add_email(email_hash: Field, address: AztecAddress) {
        //check if the email is already in the map
        //can u just check to see there is a value in there, what does it return if there is nothing.
        //will test
        let existing_address: AztecAddress = storage.emails.at(email_hash).read();

        if (existing_address.is_zero()) {
            assert(false, "Email already exists");
        }

        storage.emails.at(email_hash).write(address);
    }

    #[view]
    #[public]
    fn get_associated_address(email_hash: Field) -> AztecAddress {
        let address = storage.emails.at(email_hash).read();

        assert(address.is_zero(), "address does not exist");

        address
    }
}
