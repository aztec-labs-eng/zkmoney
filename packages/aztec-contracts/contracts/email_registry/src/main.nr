// The EmailRegistry contract allows users to associate hashed email addresses with their Aztec addresses. Key features:
//      - Email Hash Registration: Users can link a hashed email to their address.
//      - Lookup Functionality: Retrieve the Aztec address associated with a given email hash.

// mod test;
mod jwt;
use dep::aztec::macros::aztec;

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../src/artifacts

#[aztec]
contract EmailRegistry {
    use crate::jwt::helpers::{bytes_to_fields, emailHashFromBytes, verify_public_key};
    use crate::jwt::lib::{get_sub_hash, compute_aud_hash};
    use crate::jwt::verifyJwt::{JWTInput, verify_jwt};
    use dep::aztec::{
        macros::{functions::{initializer, internal, private, public, view}, storage::storage},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PublicImmutable, PublicMutable, SharedMutable},
        protocol_types::traits::{ToField, FromField},
    };
    use std::hash::poseidon2;

    global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );
    global EMAIL_LEN: u32 = 64;
    global JWT_HEADER_MAX_LEN: u32 = 256;
    global JWT_PAYLOAD_JSON_MAX_LEN: u32 = 768;
    global JWT_PAYLOAD_MAX_LEN: u32 =
        comptime { nodash::div_ceil(JWT_PAYLOAD_JSON_MAX_LEN, 3) * 4 };
    global JWT_NONCE_LEN: u32 = 64;
    global GOOGLE_PUBLIC_KEY_LIMBS_LEN: u32 = 36;

    //TODO: change, this is for testing
    global ALLOWED_DELAY: u64 = 10000;

    #[storage]
    struct Storage<Context> {
        admin: PublicMutable<AztecAddress, Context>, //for futureproofing
        emails: Map<Field, PublicMutable<AztecAddress, Context>, Context>,
        jwks_allowlist: Map<Field, PublicMutable<bool, Context>, Context>,
        aud_allowlist: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.write(admin);
    }

    //--------------------------JWK--------------------------

    #[public]
    fn add_jwk(jwk_id: Field) {
        let admin = storage.admin.read();
        assert(context.msg_sender() == admin, "only admin can add a jwk_id to the allowlist");

        storage.jwks_allowlist.at(jwk_id).write(true);
    }

    #[public]
    fn remove_jwk(jwk_id: Field) {
        let admin = storage.admin.read();
        assert(context.msg_sender() == admin, "only admin can update the google public key hash");

        storage.jwks_allowlist.at(jwk_id).write(false);
    }

    #[view]
    #[public]
    fn is_valid_jwk(jwk_id: Field) -> bool {
        storage.jwks_allowlist.at(jwk_id).read()
    }


    //--------------------------AUD--------------------------

    #[public]
    fn add_aud(aud: Field) {
        let admin = storage.admin.read();
        assert(context.msg_sender() == admin, "only admin can add a aud to the allowlist");

        storage.aud_allowlist.at(aud).write(true);
    }

    #[public]
    fn remove_aud(aud: Field) {
        let admin = storage.admin.read();
        assert(context.msg_sender() == admin, "only admin can remove a aud from the allowlist");

        storage.aud_allowlist.at(aud).write(false);
    }

    #[view]
    #[public]
    fn is_aud_allowed(aud: Field) -> bool {
        storage.aud_allowlist.at(aud).read()
    }

    #[view]
    #[public]
    fn is_aud_and_jwk_id_allowed(jwk_id: Field, aud: Field) -> bool {
        let is_valid_jwk_id = storage.jwks_allowlist.at(jwk_id).read();
        let is_valid_aud = storage.aud_allowlist.at(aud).read();
        assert(is_valid_jwk_id, "invalid jwk_id");
        assert(is_valid_aud, "invalid aud");
        true
    }

    //--------------------------ADD_EMAIL--------------------------

    #[private]
    fn add_email(jwt: JWTInput) {
        let address = context.msg_sender();
        assert(address != ZERO_ADDRESS, "cannot be zero address");

        //get the google public key hash from storage
        verify_public_key(
            jwt.jwk_id,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.public_key_e,
        );

        let aud_hash = compute_aud_hash(jwt.payload_json);

        verify_jwt(jwt);
        let sub_hash = get_sub_hash(jwt.payload_json);
        let pre_email_hash = emailHashFromBytes(jwt.email_bytes);
        let email_hash = poseidon2::Poseidon2::hash([sub_hash, pre_email_hash], 2);

        EmailRegistry::at(context.this_address())
            ._add_email_pub(email_hash, jwt.jwk_id, aud_hash, jwt.jwt_iat, address)
            .enqueue(&mut context);
    }

    #[public]
    #[internal]
    fn _add_email_pub(email_hash: Field, jwk_id: Field, aud_hash: Field, iat: u64, address: AztecAddress) {

        let jwk_allowed = storage.jwks_allowlist.at(jwk_id).read();
        assert(jwk_allowed, "jwk not found");

        let aud_allowed = storage.aud_allowlist.at(aud_hash).read();
        assert(aud_allowed, "aud not found");

        let existing_address: AztecAddress = storage.emails.at(email_hash).read();

        if (existing_address != ZERO_ADDRESS) {
            assert(false, "Email already exists");
        }

        let timestamp = context.timestamp();
        //timestamp can be within a few minutes of the iat
        assert(iat < timestamp & timestamp <= (iat + ALLOWED_DELAY), "Timestamp mismatch");

        storage.emails.at(email_hash).write(address);
    }

    //--------------------------CHANGE_EMAIL--------------------------

    #[private]
    fn change_email(old_email_hash: Field, jwt: JWTInput) {
        //Assert that the msg.sender is valid.
        let address = context.msg_sender();
        assert(address != ZERO_ADDRESS, "cannot be zero address");

        //verify the new email
        verify_public_key(
            jwt.jwk_id,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.public_key_e,
        );

        verify_jwt(jwt);

        let aud_hash = compute_aud_hash(jwt.payload_json);

        let sub_hash = get_sub_hash(jwt.payload_json);
        let pre_email_hash = emailHashFromBytes(jwt.email_bytes);
        let new_email_hash = poseidon2::Poseidon2::hash([sub_hash, pre_email_hash], 2);

        //enquue public call for ownership of old email to remove
        EmailRegistry::at(context.this_address())
            ._change_email_pub(old_email_hash, new_email_hash, jwt.jwk_id, aud_hash, jwt.jwt_iat, address)
            .enqueue(&mut context);
    }

    #[public]
    #[internal]
    fn _change_email_pub(
        old_email_hash: Field,
        new_email_hash: Field,
        jwk_id: Field,
        aud_hash: Field,
        iat: u64,
        address: AztecAddress,
    ) {

        let jwk_allowed = storage.jwks_allowlist.at(jwk_id).read();
        assert(jwk_allowed, "jwk not found");

        let aud_allowed = storage.aud_allowlist.at(aud_hash).read();
        assert(aud_allowed, "aud not found");

        let existing_address: AztecAddress = storage.emails.at(old_email_hash).read();
        assert(existing_address == address, "not the owner of the old email");

        let new_existing_address: AztecAddress = storage.emails.at(new_email_hash).read();
        if (new_existing_address != ZERO_ADDRESS) {
            assert(false, "new email already exists");
        }

        let timestamp = context.timestamp();
        //timestamp can be within a few minutes of the iat
        assert(iat < timestamp & timestamp <= (iat + ALLOWED_DELAY), "Timestamp mismatch");

        storage.emails.at(old_email_hash).write(ZERO_ADDRESS);
        storage.emails.at(new_email_hash).write(address);
    }

    //--------------------------REMOVE_EMAIL--------------------------

    #[public]
    fn remove_email(email_hash: Field) {
        assert(context.msg_sender() != ZERO_ADDRESS, "cannot be zero address");
        debug_log_format("address {}", [context.msg_sender().to_field()]);

        let current_address = storage.emails.at(email_hash).read();
        debug_log_format("current_address {}", [current_address.to_field()]);
        assert(current_address == context.msg_sender(), "not the owner of the email");

        storage.emails.at(email_hash).write(ZERO_ADDRESS);
    }

    //this allows a user to remove an email link from a different address
    #[private]
    fn remove_email_with_proof(jwt: JWTInput) {

        //get the google public key hash from storage
        verify_public_key(
            jwt.jwk_id,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.public_key_e,
        );

        let aud_hash = compute_aud_hash(jwt.payload_json);

        verify_jwt(jwt);
        let sub_hash = get_sub_hash(jwt.payload_json);
        let pre_email_hash = emailHashFromBytes(jwt.email_bytes);
        let email_hash = poseidon2::Poseidon2::hash([sub_hash, pre_email_hash], 2);

        EmailRegistry::at(context.this_address())
            ._remove_email_with_proof_pub(email_hash, jwt.jwk_id, aud_hash, jwt.jwt_iat)
            .enqueue(&mut context);
    }

    #[public]
    #[internal]
    fn _remove_email_with_proof_pub(email_hash: Field, jwk_id: Field, aud_hash: Field, iat: u64) {

        let jwk_allowed = storage.jwks_allowlist.at(jwk_id).read();
        assert(jwk_allowed, "jwk not found");

        let aud_allowed = storage.aud_allowlist.at(aud_hash).read();
        assert(aud_allowed, "aud not found");

        let existing_address: AztecAddress = storage.emails.at(email_hash).read();

        assert(existing_address != ZERO_ADDRESS, "email not found");

         let timestamp = context.timestamp();
        //timestamp can be within a few minutes of the iat
        assert(iat < timestamp & timestamp <= (iat + ALLOWED_DELAY), "Timestamp mismatch");

        storage.emails.at(email_hash).write(ZERO_ADDRESS);
    }

    //--------------------------GET_ASSOCIATED_ADDRESS--------------------------

    #[view]
    #[public]
    fn get_associated_address(email_hash: Field) -> AztecAddress {
        let address = storage.emails.at(email_hash).read();

        assert(address != ZERO_ADDRESS, "address does not exist");

        address
    }

}