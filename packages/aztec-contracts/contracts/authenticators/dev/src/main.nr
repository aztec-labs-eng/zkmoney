use dep::aztec::macros::aztec;

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;

#[aztec]
contract DevModule {
    use dep::aztec::{
        macros::{functions::{initializer, private, public, view, internal, utility}},
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::address::AztecAddress,
        context::PrivateContext,
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use crate::MAX_WITNESS_LEN;

    #[private]
    fn install(keys: [Field; MAX_WITNESS_LEN]) {
        debug_log("[DevModule] install...");
    }

    #[private]
    fn uninstall() {
        debug_log("[DevModule] uninstall...");
    }

    #[private]
    fn rotate(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        debug_log("[DevModule] rotate...");
    }

    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[DevModule] validate...");

        true
    }

    #[utility]
    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        true
    }

    #[utility]
    unconstrained fn view_public_keys(account: AztecAddress) -> pub EcdsaPublicKeyNote {
        debug_log("[WebAuthnModule] view_public_keys...");
        EcdsaPublicKeyNote::new([0; 32], [0; 32], account)
    }

}
