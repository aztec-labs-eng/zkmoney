// The EmailRegistry contract allows users to associate hashed email addresses with their Aztec addresses. Key features:
//      - Email Hash Registration: Users can link a hashed email to their address.
//      - Lookup Functionality: Retrieve the Aztec address associated with a given email hash.

// Idea is to make this a router contract, maybe that can be more private?

pub mod jwt;
use dep::aztec::macros::aztec;

#[aztec]
pub contract EmailRegistry {
    use crate::jwt::helpers::{bytes_to_fields, emailHashFromBytes, verify_public_key};
    use crate::jwt::lib::{compute_aud_hash, get_sub_hash};
    use crate::jwt::verifyJwt::{JWTInput, verify_jwt};
    use contract_instance_registry::ContractInstanceRegistry;
    use dep::aztec::{
        context::PrivateContext,
        macros::{functions::{external, initializer, internal, only_self, view}, storage::storage},
        protocol_types::{address::AztecAddress, traits::{FromField, ToField}, contract_class_id::ContractClassId, constants::CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS},
        state_vars::{Map, PrivateImmutable, PublicMutable},
        oracle::debug_log::{debug_log, debug_log_format},
    };

    global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );
    global JWT_PAYLOAD_JSON_MAX_LEN: u32 = 768;

    //TODO: change, this is for testing
    global ALLOWED_DELAY: u64 = 10000;

    #[storage]
    struct Storage<Context> {
        admin: PublicMutable<AztecAddress, Context>, //for futureproofing
        emails: Map<Field, PublicMutable<AztecAddress, Context>, Context>,
        jwks_allowlist: Map<Field, PublicMutable<bool, Context>, Context>,
        aud_allowlist: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        self.storage.admin.write(admin);
    }

    /// Upgradability methods
    #[external("public")]
    fn upgrade_contract(new_contract_class_id: Field) {
        let sender = self.context.msg_sender().unwrap();
        let admin = self.storage.admin.read();
        assert(sender == admin, "only admin can upgrade contract");

        self.call(ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS).update(
            ContractClassId::from_field(new_contract_class_id),
        ));
    }


    //--------------------------JWK--------------------------

    #[external("public")]
    fn add_jwk(jwk_id: Field) {
        let admin = self.storage.admin.read();
        assert(
            self.context.msg_sender().unwrap() == admin,
            "only admin can add a jwk_id to the allowlist",
        );

        self.storage.jwks_allowlist.at(jwk_id).write(true);
    }

    #[external("public")]
    fn remove_jwk(jwk_id: Field) {
        let admin = self.storage.admin.read();
        assert(
            self.context.msg_sender().unwrap() == admin,
            "only admin can update the google public key hash",
        );

        self.storage.jwks_allowlist.at(jwk_id).write(false);
    }

    #[view]
    #[external("public")]
    fn is_valid_jwk(jwk_id: Field) -> bool {
        self.storage.jwks_allowlist.at(jwk_id).read()
    }

    //--------------------------AUD--------------------------

    #[external("public")]
    fn add_aud(aud: Field) {
        let admin = self.storage.admin.read();
        assert(self.context.msg_sender().unwrap() == admin, "only admin can add a aud to the allowlist");

        self.storage.aud_allowlist.at(aud).write(true);
    }

    #[external("public")]
    fn remove_aud(aud: Field) {
        let admin = self.storage.admin.read();
        assert(
            self.context.msg_sender().unwrap() == admin,
            "only admin can remove a aud from the allowlist",
        );

        self.storage.aud_allowlist.at(aud).write(false);
    }

    #[view]
    #[external("public")]
    fn is_aud_allowed(aud: Field) -> bool {
        self.storage.aud_allowlist.at(aud).read()
    }

    #[view]
    #[external("public")]
    fn is_aud_and_jwk_id_allowed(jwk_id: Field, aud: Field) -> bool {
        let is_valid_jwk_id = self.storage.jwks_allowlist.at(jwk_id).read();
        let is_valid_aud = self.storage.aud_allowlist.at(aud).read();
        assert(is_valid_jwk_id, "invalid jwk_id");
        assert(is_valid_aud, "invalid aud");
        true
    }

    //--------------------------ADD_EMAIL--------------------------

    #[external("private")]
    fn add_email(jwt: JWTInput) {
        debug_log("add_email");

        let address = self.context.msg_sender().unwrap();
        debug_log_format("address: {}", [address.to_field()]);
        assert(address != ZERO_ADDRESS, "cannot be zero address");

        //get the google public key hash from storage
        verify_public_key(
            jwt.jwk_id,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.public_key_e,
        );

        debug_log("verify_public_key passed");

        let aud_hash = compute_aud_hash(jwt.payload_json);

        debug_log_format("aud_hash: {}", [aud_hash]);

        verify_jwt(jwt);

        debug_log("verify_jwt passed");


        let sub_hash = get_sub_hash(jwt.payload_json);
        debug_log_format("sub_hash: {}", [sub_hash]);
        let pre_email_hash = emailHashFromBytes(jwt.email_bytes);
        debug_log_format("pre_email_hash: {}", [pre_email_hash]);
        let email_hash = dep::poseidon::poseidon2::Poseidon2::hash([sub_hash, pre_email_hash], 2);

        debug_log_format("email_hash: {}", [email_hash]);

        self.enqueue_self
            ._add_email_pub(email_hash, jwt.jwk_id, aud_hash, jwt.jwt_iat, address);

        debug_log("enqueue_self passed");
    }

    #[external("public")]
    #[only_self]
    fn _add_email_pub(
        email_hash: Field,
        jwk_id: Field,
        aud_hash: Field,
        iat: u64,
        address: AztecAddress,
    ) {
        let jwk_allowed = self.storage.jwks_allowlist.at(jwk_id).read();
        assert(jwk_allowed, "jwk not found");

        let aud_allowed = self.storage.aud_allowlist.at(aud_hash).read();
        assert(aud_allowed, "aud not found");

        let existing_address: AztecAddress = self.storage.emails.at(email_hash).read();

        if (existing_address != ZERO_ADDRESS) {
            assert(false, "Email already exists");
        }

        let timestamp = self.context.timestamp();
        //timestamp can be within a few minutes of the iat
        assert(iat < timestamp & timestamp <= (iat + ALLOWED_DELAY), "Timestamp mismatch");

        self.storage.emails.at(email_hash).write(address);
    }

    //--------------------------CHANGE_EMAIL--------------------------

    #[external("private")]
    fn change_email(old_email_hash: Field, jwt: JWTInput) {
        //Assert that the msg.sender is valid.
        let address = self.context.msg_sender().unwrap();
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
        let new_email_hash =
            dep::poseidon::poseidon2::Poseidon2::hash([sub_hash, pre_email_hash], 2);

        //enquue public call for ownership of old email to remove
        self.enqueue_self
            ._change_email_pub(
                old_email_hash,
                new_email_hash,
                jwt.jwk_id,
                aud_hash,
                jwt.jwt_iat,
                address,
            );
    }

    #[external("public")]
    #[only_self]
    fn _change_email_pub(
        old_email_hash: Field,
        new_email_hash: Field,
        jwk_id: Field,
        aud_hash: Field,
        iat: u64,
        address: AztecAddress,
    ) {
        let jwk_allowed = self.storage.jwks_allowlist.at(jwk_id).read();
        assert(jwk_allowed, "jwk not found");

        let aud_allowed = self.storage.aud_allowlist.at(aud_hash).read();
        assert(aud_allowed, "aud not found");

        let existing_address: AztecAddress = self.storage.emails.at(old_email_hash).read();
        assert(existing_address == address, "not the owner of the old email");

        let new_existing_address: AztecAddress = self.storage.emails.at(new_email_hash).read();
        if (new_existing_address != ZERO_ADDRESS) {
            assert(false, "new email already exists");
        }

        let timestamp = self.context.timestamp();
        //timestamp can be within a few minutes of the iat
        assert(iat < timestamp & timestamp <= (iat + ALLOWED_DELAY), "Timestamp mismatch");

        self.storage.emails.at(old_email_hash).write(ZERO_ADDRESS);
        self.storage.emails.at(new_email_hash).write(address);
    }

    //--------------------------REMOVE_EMAIL--------------------------

    #[external("public")]
    fn remove_email(email_hash: Field) {
        assert(self.context.msg_sender().unwrap() != ZERO_ADDRESS, "cannot be zero address");

        let current_address = self.storage.emails.at(email_hash).read();
        assert(current_address == self.context.msg_sender().unwrap(), "not the owner of the email");

        self.storage.emails.at(email_hash).write(ZERO_ADDRESS);
    }

    //this allows a user to remove an email link from a different address
    #[external("private")]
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
        let email_hash = dep::poseidon::poseidon2::Poseidon2::hash([sub_hash, pre_email_hash], 2);

        self.enqueue_self
            ._remove_email_with_proof_pub(email_hash, jwt.jwk_id, aud_hash, jwt.jwt_iat);
    }

    #[external("public")]
    #[only_self]
    fn _remove_email_with_proof_pub(email_hash: Field, jwk_id: Field, aud_hash: Field, iat: u64) {
        let jwk_allowed = self.storage.jwks_allowlist.at(jwk_id).read();
        assert(jwk_allowed, "jwk not found");

        let aud_allowed = self.storage.aud_allowlist.at(aud_hash).read();
        assert(aud_allowed, "aud not found");

        let existing_address: AztecAddress = self.storage.emails.at(email_hash).read();

        assert(existing_address != ZERO_ADDRESS, "email not found");

        let timestamp = self.context.timestamp();
        //timestamp can be within a few minutes of the iat
        assert(iat < timestamp & timestamp <= (iat + ALLOWED_DELAY), "Timestamp mismatch");

        self.storage.emails.at(email_hash).write(ZERO_ADDRESS);
    }

    //--------------------------GET_ASSOCIATED_ADDRESS--------------------------

    #[view]
    #[external("public")]
    fn get_associated_address(email_hash: Field) -> AztecAddress {
        let address = self.storage.emails.at(email_hash).read();

        assert(address != ZERO_ADDRESS, "address does not exist");

        address
    }

}
