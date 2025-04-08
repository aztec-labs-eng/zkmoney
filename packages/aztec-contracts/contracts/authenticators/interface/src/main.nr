use dep::aztec::macros::aztec;

// VERSION=0.81.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.81.0 aztec codegen ./ -o ../../../src/artifacts

global INSTALL_KEYS_LEN: u32 = 500;

#[aztec]
contract Authenticator {
    use dep::aztec::macros::functions::private;
    use crate::{INSTALL_KEYS_LEN};

    #[private]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {}

    #[private]
    fn reinstall(keys: [Field; INSTALL_KEYS_LEN]) {}
    
    #[private]
    fn uninstall() {}

    #[private]
    fn validate(outer_hash: Field) -> bool {}

}
