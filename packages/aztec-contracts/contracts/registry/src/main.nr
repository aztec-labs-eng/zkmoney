// The EmailRegistry contract allows users to associate hashed email addresses with their Aztec addresses. Key features:
//      - Email Hash Registration: Users can link a hashed email to their address.
//      - Lookup Functionality: Retrieve the Aztec address associated with a given email hash.

mod test;
mod jwt;
use dep::aztec::macros::aztec;
mod lib {
    global JWT_NONCE_LEN: u32 = 64;
}

#[aztec]
contract EmailRegistry {
    use crate::jwt::lib::bytes_to_fields;
    use crate::jwt::verifyJwt::{JWTInput, verify_jwt};
    use dep::aztec::{
        macros::{functions::{initializer, internal, private, public, view}, storage::storage},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PublicImmutable, PublicMutable},
        protocol_types::abis::function_selector::FunctionSelector,
    };
    use std::hash::poseidon2;

    global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );

    global JWT_HEADER_MAX_LEN: u32 = 256;
    global JWT_PAYLOAD_JSON_MAX_LEN: u32 = 768;
    global JWT_PAYLOAD_MAX_LEN: u32 =
        comptime { nodash::div_ceil(JWT_PAYLOAD_JSON_MAX_LEN, 3) * 4 };
    global JWT_NONCE_LEN: u32 = 64;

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

    #[private]
    fn new_add_email(jwt: JWTInput) {
        let address = context.msg_sender();
        assert(address != ZERO_ADDRESS, "cannot be zero address");

        verify_jwt(
            jwt.header_and_payload,
            jwt.payload_json,
            jwt.signature_limbs,
            // jwt.account_id,
            // jwt.salt,
            jwt.jwt_iat,
            jwt.public_key_hash,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.jwt_nonce,
            jwt.email_bytes,
        );
        //need to convert the email bytes to a field array.

        let bytes_to_field: [Field; 64] = bytes_to_fields(jwt.email_bytes);
        debug_log_format("bytes_to_field: {}", bytes_to_field);
        debug_log("bytes_to_field:");
        // let email_hash = poseidon2::Poseidon2::hash(bytes_to_field, 1);
        let email_hash = std::hash::pedersen_hash(bytes_to_field);

        debug_log_format("email_hash: {}", [email_hash; 1]);

        context.set_public_teardown_function(
            context.this_address(),
            comptime { FunctionSelector::from_signature("add_email(Field)") },
            [email_hash],
            //could add the iat and assert block number
        )
    }

    #[public]
    #[internal]
    fn add_email(email_hash: Field) {
        //need to introduce a proof of ownership here.
        //otherwise anyone can add an email.

        //or prove that they have come from us, ie. makes a request to a server we own and we add them in.

        let address = context.msg_sender();
        debug_log_format("address: {}", [address.to_field(); 1]);
        debug_log_format("email_hash: {}", [email_hash; 1]);

        assert(address != ZERO_ADDRESS, "cannot be zero address");

        let existing_address: AztecAddress = storage.emails.at(email_hash).read();
        debug_log_format("existing_address: {}", [existing_address.to_field(); 1]);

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
