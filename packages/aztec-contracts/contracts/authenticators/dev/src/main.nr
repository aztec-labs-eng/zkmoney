use dep::aztec::macros::aztec;

#[aztec]
contract DevModule {
    use dep::aztec::{
        macros::{functions::{external, view, internal}, storage::storage},
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{
            address::AztecAddress,
            traits::ToField,
            hash::poseidon2_hash_with_separator,
        },
        state_vars::{Map, PublicMutable},
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::constants::SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR;

    #[storage]
    struct Storage<Context> {
        // DevModule doesn't actually store pubkeys, but we keep the storage structure for interface compatibility
        id_to_nullified_public_keys: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {
        debug_log("[DevModule] install...");
        debug_log_format("pubkey_index: {}", [pubkey_index]);
        // DevModule is a no-op - doesn't actually store pubkeys
    }

    #[external("private")]
    fn uninstall(pubkey_index: Field) {
        debug_log("[DevModule] uninstall...");
        debug_log_format("pubkey_index: {}", [pubkey_index]);
        // DevModule is a no-op
    }

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[DevModule] validate...");
        // DevModule always returns true - for development/testing only
        true
    }

    #[external("private")]
    fn validate_lazy(outer_hash: Field) -> bool {
        debug_log("[DevModule] validate_lazy...");
        // DevModule always returns true - for development/testing only
        true
    }

    #[external("public")]
    fn assert_pubkey_not_nullified(id: Field) {
        debug_log("[DevModule] assert_pubkey_not_nullified...");
        // DevModule always passes - for development/testing only
    }

    #[external("public")]
    #[internal]
    fn _nullify_public_key(id: Field) {
        // DevModule is a no-op
    }

    #[external("public")]
    #[view]
    fn is_nullified(id: Field) -> pub bool {
        // DevModule always returns false
        false
    }

    /// Returns the next available pubkey index for an account.
    /// DevModule always returns 1 since it doesn't track pubkeys.
    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        1
    }

    /// Returns the pubkey index for a specific pubkey.
    /// DevModule always returns 0 since it doesn't track pubkeys.
    #[external("utility")]
    unconstrained fn get_pubkey_index(account: AztecAddress, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> pub Field {
        0
    }

    #[external("utility")]
    unconstrained fn get_pubkey_note(account: AztecAddress, pubkey_index: Field) -> pub EcdsaPublicKeyNote {
        debug_log("[DevModule] get_pubkey_note...");
        // DevModule returns empty pubkey note
        EcdsaPublicKeyNote::new([0; 32], [0; 32], account)
    }

    // get the id from account and the pubkey_index (matches EcdsaK256Module pattern)
    #[contract_library_method]
    fn get_signing_pubkey_id(this: AztecAddress, account: AztecAddress, pubkey_index: Field) -> Field {
        poseidon2_hash_with_separator([this.to_field(), account.to_field(), pubkey_index], SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR)
    }
}
