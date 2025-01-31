use dep::aztec::macros::aztec;

// VERSION=0.72.1 aztec-nargo compile
// rm codegenCache.json && VERSION=0.72.1 aztec codegen ./ -o ../../../src/artifacts

global INSTALL_KEYS_LEN: u32 = 500;

#[aztec]
contract Authenticator {
    use dep::aztec::macros::functions::private;
    use crate::{INSTALL_KEYS_LEN};

    #[private]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {}

    #[private]
    fn uninstall(outer_hash: Field) {}

    #[private]
    fn rotate(outer_hash: Field) {}

    #[private]
    fn validate(outer_hash: Field) -> bool {}

}
