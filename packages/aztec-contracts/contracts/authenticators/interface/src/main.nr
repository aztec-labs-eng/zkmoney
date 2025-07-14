use dep::aztec::macros::aztec;

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../../src/artifacts

global INSTALL_KEYS_LEN: u32 = 500;

#[aztec]
contract Authenticator {
    use dep::aztec::macros::functions::private;
    use dep::aztec::protocol_types::address::AztecAddress;
    use crate::{INSTALL_KEYS_LEN};

    #[private]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {}

    #[private]
    fn reinstall(keys: [Field; INSTALL_KEYS_LEN]) {}
    
    #[private]
    fn uninstall() {}

    #[private]
    fn rotate(
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32]
    ) {}

    #[private]
    fn validate(outer_hash: Field) -> bool {}

    #[private]
    fn validate_with_initial_pubkeys(outer_hash: Field) -> bool {}

}