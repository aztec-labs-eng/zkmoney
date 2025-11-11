use dep::aztec::macros::aztec;

#[aztec]
contract DevModule {
    use dep::aztec::{
        macros::{functions::{external, view}},
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{address::AztecAddress},
    };

    use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
    use dep::constants::INSTALL_KEYS_LEN;

    #[external("private")]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[DevModule] install...");
    }

    #[external("private")]
    fn reinstall(keys: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[DevModule] reinstall...");
    }

    #[external("private")]
    fn uninstall() {
        debug_log("[DevModule] uninstall...");
    }

    #[external("private")]
    fn rotate(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        debug_log("[DevModule] rotate...");
    }

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[DevModule] validate...");

        true
    }

    #[external("private")]
    fn validate_stateless(outer_hash: Field) -> bool {
        debug_log("[DevModule] validate_stateless...");

        true
    }

    #[external("public")]
    #[view]
    fn get_current_pubkey_index(account: AztecAddress) -> pub Field {
        0
    }


    #[external("utility")]
    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        true
    }

    #[external("utility")]
    unconstrained fn view_public_keys(account: AztecAddress) -> pub EcdsaPublicKeyNote {
        debug_log("[DevModule] view_public_keys...");
        EcdsaPublicKeyNote::new([0; 32], [0; 32], account)
    }

}
