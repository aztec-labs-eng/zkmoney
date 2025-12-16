use dep::aztec::macros::aztec;

#[aztec]
pub contract Authenticator {
    use dep::aztec::macros::functions::external;
    use dep::aztec::protocol_types::address::AztecAddress;
    use dep::constants::INSTALL_KEYS_LEN;

    #[external("private")]
    fn install(keys: [Field; INSTALL_KEYS_LEN]) {}
    
    #[external("private")]
    fn uninstall(id: Field) {}

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {}

    #[external("private")]
    fn validate_lazy(outer_hash: Field) -> bool {}

}