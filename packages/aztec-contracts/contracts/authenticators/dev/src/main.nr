use dep::aztec::macros::aztec;

#[aztec]
contract DevModule {
    use dep::aztec::{
        macros::{functions::external, storage::storage},
        protocol_types::address::AztecAddress,
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;

    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {}

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        // DevModule always returns true - for development/testing only
        true
    }

    /// Returns the next available pubkey index for an account.
    /// DevModule always returns 1 since it doesn't track pubkeys.
    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        0
    }

    /// Returns the pubkey index for a specific pubkey.
    /// DevModule always returns 0 since it doesn't track pubkeys.
    #[external("utility")]
    unconstrained fn get_pubkey_index(account: AztecAddress, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> pub Field {
        0
    }

    #[external("utility")]
    unconstrained fn get_pubkey_note(account: AztecAddress, pubkey_index: Field) -> pub EcdsaPublicKeyNote {
        // DevModule returns empty pubkey note
        EcdsaPublicKeyNote { x: [0; 32], y: [0; 32] }
    }
}
