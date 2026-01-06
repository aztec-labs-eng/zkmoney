use dep::aztec::macros::aztec;

/// Authenticator interface contract.
/// 
/// This stub defines the interface that all authenticator modules must implement.
/// It is used for cross-contract calls from the account contract.
/// 
/// After the private control-plane refactor, `assert_pubkey_not_nullified` is removed
/// because revocation is now handled entirely through private note nullification.
#[aztec]
pub contract Authenticator {
    use dep::aztec::macros::functions::external;

    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {}

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {}

    /// Combined install + validate for setup entrypoints.
    /// Saves one kernel call (~107k gates) by installing at index 0 and validating in one call.
    #[external("private")]
    fn install_and_validate(pub_key_x: [u8; 32], pub_key_y: [u8; 32], outer_hash: Field) -> bool {}

    // NOTE: validate_lazy has been removed as part of the nuke-lazy refactor.
}
