use dep::aztec::macros::aztec;

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../../src/artifacts

global INSTALL_KEYS_LEN: u32 = 500;

#[aztec]
contract Authenticator {
    use dep::aztec::macros::functions::private;
    use dep::aztec::prelude::AztecAddress;

    use crate::{INSTALL_KEYS_LEN};

    #[private]
    fn install(sender: AztecAddress, keys: [Field; INSTALL_KEYS_LEN]) {}

    #[private]
    fn reinstall(sender: AztecAddress, keys: [Field; INSTALL_KEYS_LEN]) {}
    
    #[private]
    fn uninstall(sender: AztecAddress) {}

    #[private]
    fn validate(sender: AztecAddress, outer_hash: Field) -> bool {}

}