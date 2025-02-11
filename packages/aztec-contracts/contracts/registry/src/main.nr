// The EmailRegistry contract allows users to associate hashed email addresses with their Aztec addresses. Key features:
//      - Email Hash Registration: Users can link a hashed email to their address.
//      - Lookup Functionality: Retrieve the Aztec address associated with a given email hash.

mod jwt;
use dep::aztec::macros::aztec;

//TODO:
// Have some storage that stored the current google public keys to verify that the jwt comes from google
//something the admin can update
//otherwise the anyone can register an email with their own signed email.
#[aztec]
contract EmailRegistry {
    use crate::jwt::lib::{bytes_to_fields, parse_block_number};
    use crate::jwt::verifyJwt::{JWTInput, verify_jwt};
    use dep::aztec::{
        macros::{functions::{initializer, internal, private, public, view}, storage::storage},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PublicImmutable, PublicMutable, SharedMutable},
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
    global SCHEDULED_DELAY_CHANGE: u32 = 1;

    #[storage]
    struct Storage<Context> {
        admin: PublicImmutable<AztecAddress, Context>,
        emails: Map<Field, PublicMutable<AztecAddress, Context>, Context>,
        google_public_key_hash: SharedMutable<Field, SCHEDULED_DELAY_CHANGE, Context>,
    }

    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.initialize(admin);
    }

    #[public]
    fn update_google_public_key_hash(google_public_key_hash: Field) {
        let admin = storage.admin.read();
        assert(context.msg_sender() == admin, "only admin can update the google public key hash");

        storage.google_public_key_hash.schedule_value_change(google_public_key_hash);
    }

    #[private]
    fn add_email(jwt: JWTInput) {
        let address = context.msg_sender();
        assert(address != ZERO_ADDRESS, "cannot be zero address");

        //get the google public key hash from storage
        let google_public_key_hash = storage.google_public_key_hash.get_current_value();

        let hash = std::hash::pedersen_hash(jwt.public_key_limbs.concat(jwt.public_key_redc_limbs));
        // let hash = poseidon2::Poseidon2::hash(jwt.public_key_limbs.concat(jwt.public_key_redc_limbs), 1);

        // assert(
        //     hash == google_public_key_hash,
        //     f"public key hash mismatch: expected {google_public_key_hash}, got {hash}",
        // );

        verify_jwt(
            jwt.header_and_payload,
            jwt.payload_json,
            jwt.signature_limbs,
            jwt.jwt_iat,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.jwt_nonce,
            jwt.email_bytes,
        );

        let email_bytes_to_field: [Field; 64] = bytes_to_fields(jwt.email_bytes);

        // TODO: Why does pedersen work and poseidon2 not?
        // let email_hash = poseidon2::Poseidon2::hash(bytes_to_field, 1);
        let email_hash = std::hash::pedersen_hash(email_bytes_to_field);

        EmailRegistry::at(context.this_address())
            .add_email_pub(email_hash, jwt.jwt_nonce, jwt.jwt_iat, address)
            .enqueue(&mut context);
    }

    #[public]
    #[internal]
    fn add_email_pub(
        email_hash: Field,
        nonce: [u8; JWT_NONCE_LEN],
        iat: u64,
        address: AztecAddress,
    ) {
        // let address = context.msg_sender();
        debug_log_format("address that should be added {}", [address.to_field()]);
        let contract_bug = context.msg_sender();
        debug_log_format("contract bug {}", [contract_bug.to_field()]);

        let contract_address = context.this_address();
        debug_log_format("contract address {}", [contract_address.to_field()]);
        //there is a problem here, the msg.sender is the contract address
        //this needs to be solved

        let existing_address: AztecAddress = storage.emails.at(email_hash).read();

        if (existing_address != ZERO_ADDRESS) {
            assert(false, "Email already exists");
        }

        // let claimed_block = unsafe { parse_block_number(nonce) };
        // let current_block = context.block_number();

        // Allow 5-block window for network delays
        //changed this to 100 for testing
        // assert(
        //     current_block as u64 >= claimed_block
        //         & current_block as u64 - claimed_block as u64 <= 100,
        //     "Invalid or stale nonce",
        // );

        let timestamp = context.timestamp();
        let allowed_delay = 600;
        debug_log_format("timestamp {}", [timestamp.to_field()]);
        debug_log_format("iat {}", [iat.to_field()]);

        //timestamp can be within a few minutes of the iat
        // assert(timestamp <= (iat + allowed_delay), "Timestamp mismatch");

        storage.emails.at(email_hash).write(address);
    }

    #[private]
    fn change_email(old_email_hash: Field, jwt: JWTInput) {
        //Assert that the msg.sender is valid.
        let address = context.msg_sender();
        assert(address != ZERO_ADDRESS, "cannot be zero address");

        //verify the new email
        let google_public_key_hash = storage.google_public_key_hash.get_current_value();

        // let hash = std::hash::pedersen_hash(jwt.public_key_limbs.concat(jwt.public_key_redc_limbs));
        let hash =
            poseidon2::Poseidon2::hash(jwt.public_key_limbs.concat(jwt.public_key_redc_limbs), 1);

        // assert(
        //     hash == google_public_key_hash,
        //     f"public key hash mismatch: expected {google_public_key_hash}, got {hash}",
        // );

        verify_jwt(
            jwt.header_and_payload,
            jwt.payload_json,
            jwt.signature_limbs,
            jwt.jwt_iat,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.jwt_nonce,
            jwt.email_bytes,
        );

        let email_bytes_to_field: [Field; 64] = bytes_to_fields(jwt.email_bytes);

        let new_email_hash = std::hash::pedersen_hash(email_bytes_to_field);

        //enquue public call for ownership of old email to remove
        EmailRegistry::at(context.this_address())
            .change_email_pub(old_email_hash, new_email_hash, jwt.jwt_iat, address)
            .enqueue(&mut context);
    }

    #[public]
    #[internal]
    fn change_email_pub(
        old_email_hash: Field,
        new_email_hash: Field,
        iat: u64,
        address: AztecAddress,
    ) {
        let existing_address: AztecAddress = storage.emails.at(old_email_hash).read();
        assert(existing_address == address, "not the owner of the old email");

        let new_existing_address: AztecAddress = storage.emails.at(new_email_hash).read();
        if (new_existing_address != ZERO_ADDRESS) {
            assert(false, "new email already exists");
        }

        let timestamp = context.timestamp();
        let allowed_delay = 600;
        debug_log_format("timestamp {}", [timestamp.to_field()]);
        debug_log_format("iat {}", [iat.to_field()]);

        //timestamp can be within a few minutes of the iat
        // assert(timestamp <= (iat + allowed_delay), "Timestamp mismatch");

        storage.emails.at(old_email_hash).write(ZERO_ADDRESS);
        storage.emails.at(new_email_hash).write(address);
    }

    #[public]
    fn remove_email(email_hash: Field) {
        assert(context.msg_sender() != ZERO_ADDRESS, "cannot be zero address");
        debug_log_format("address {}", [context.msg_sender().to_field()]);

        let current_address = storage.emails.at(email_hash).read();
        debug_log_format("current_address {}", [current_address.to_field()]);
        assert(current_address == context.msg_sender(), "not the owner of the email");

        storage.emails.at(email_hash).write(ZERO_ADDRESS);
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

//TODO: make the check for the client id hardcoded to ours?
// - make the email updatable to the user
// - get poseidon2 working
