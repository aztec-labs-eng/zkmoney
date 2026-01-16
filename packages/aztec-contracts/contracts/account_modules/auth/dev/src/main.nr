use dep::aztec::macros::aztec;

/// DevModule - Simple authenticator for development/testing.
/// Always returns true for validation - NOT FOR PRODUCTION USE.
#[aztec]
contract DevModule {
    use dep::aztec::{
        macros::{functions::external, storage::storage},
        oracle::debug_log::debug_log,
        protocol_types::address::AztecAddress,
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;

    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {
        // DevModule doesn't actually store keys - no-op
        debug_log("[DevModule] install (no-op)");
    }

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        // DevModule always returns true - for development/testing only
        debug_log("[DevModule] validate - always returns true");
        true
    }

    /// Combined install + validate for setup entrypoints.
    /// DevModule doesn't store keys, just validates (always true).
    #[external("private")]
    fn install_and_validate(pub_key_x: [u8; 32], pub_key_y: [u8; 32], outer_hash: Field) -> bool {
        debug_log("[DevModule] install_and_validate - always returns true");
        true
    }

    /// Returns the next available pubkey index for an account.
    /// DevModule always returns 0 since it doesn't track pubkeys.
    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        0
    }

    /// Returns the pubkey index for a specific pubkey.
    /// DevModule returns (false, 0) - pubkeys are never "found".
    #[external("utility")]
    unconstrained fn get_pubkey_index(account: AztecAddress, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> pub (bool, Field) {
        (false, 0)
    }

    #[external("utility")]
    unconstrained fn get_pubkey_note(account: AztecAddress, pubkey_index: Field) -> pub EcdsaPublicKeyNote {
        // DevModule returns empty pubkey note
        EcdsaPublicKeyNote { x: [0; 32], y: [0; 32] }
    }
}
