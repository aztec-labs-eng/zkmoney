use dep::aztec::macros::aztec;


#[aztec]
pub contract Authenticator {
    use dep::aztec::macros::functions::external;

    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {}

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {}

    #[external("private")]
    fn validate_lazy(outer_hash: Field) -> bool {}

    #[external("public")]
    fn assert_pubkey_not_nullified(id: Field) {}

}