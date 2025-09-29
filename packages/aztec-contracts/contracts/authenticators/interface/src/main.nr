use dep::aztec::macros::aztec;

#[aztec]
pub contract Authenticator {
    use dep::aztec::macros::functions::private;
    use dep::aztec::protocol_types::address::AztecAddress;
    use dep::constants::INSTALL_KEYS_LEN;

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
    fn validate_stateless(outer_hash: Field) -> bool {}

}