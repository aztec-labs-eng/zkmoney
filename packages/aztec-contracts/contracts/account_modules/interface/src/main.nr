use dep::aztec::macros::aztec;

/// AuthModule interface contract.
/// 
/// This stub defines the interface that all auth modules must implement.
/// It is used for cross-contract calls from the account contract.
/// 
/// After the private control-plane refactor, `assert_pubkey_not_nullified` is removed
/// because revocation is now handled entirely through private note nullification.
#[aztec]
pub contract Module {
    use dep::aztec::macros::functions::external;
    use dep::aztec::protocol_types::address::AztecAddress;

    #[external("private")]
    fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {}

    #[external("private")]
    fn validate(outer_hash: Field) -> bool {}

    /// Combined install + validate for setup entrypoints.
    /// Saves one kernel call (~107k gates) by installing at index 0 and validating in one call.
    #[external("private")]
    fn install_and_validate(pub_key_x: [u8; 32], pub_key_y: [u8; 32], outer_hash: Field) -> bool {}

    #[external("private")]
    fn propose_recovery(outer_hash: Field) {}

    #[external("private")]
    fn is_recovery_executable(recovery_index: Field) -> (bool, AztecAddress, AztecAddress) {}

    #[external("private")]
    fn is_delegate_executable(delegate_index: Field) -> bool {}
}