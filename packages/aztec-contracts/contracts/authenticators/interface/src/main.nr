use dep::aztec::macros::aztec;

#[aztec]
pub contract Authenticator {
    use dep::aztec::macros::functions::external;
    use dep::aztec::protocol_types::address::AztecAddress;
    use dep::constants::INSTALL_KEYS_LEN;

    #[external("private")]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {}

    #[external("private")]
    fn reinstall(keys: [Field; INSTALL_KEYS_LEN]) {}
    
    #[external("private")]
    fn uninstall() {}

    #[external("private")]
    fn rotate(
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32]
    ) {}

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {}

    #[external("private")]
    fn validate_stateless(outer_hash: Field) -> bool {}

}