// The EmailRegistry contract allows users to associate hashed email addresses with their Aztec addresses. Key features:
//      - Email Hash Registration: Users can link a hashed email to their address.
//      - Lookup Functionality: Retrieve the Aztec address associated with a given email hash.

mod test;
use dep::aztec::macros::aztec;

#[aztec]
contract EmailRegistry {
    use dep::aztec::{
        macros::{functions::{initializer, private, public, view}, storage::storage},
        prelude::{AztecAddress, Map, PublicImmutable, PublicMutable},
    };

    global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );

    #[storage]
    struct Storage<Context> {
        admin: PublicImmutable<AztecAddress, Context>,
        emails: Map<Field, PublicMutable<AztecAddress, Context>, Context>,
    }

    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.initialize(admin);
    }

    #[public]
    fn add_email(email_hash: Field) {
        //need to introduce a proof of ownership here.
        //otherwise anyone can add an email.

        //or prove that they have come from us, ie. makes a request to a server we own and we add them in.

        let address = context.msg_sender();

        assert(address != ZERO_ADDRESS, "cannot be zero address");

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
