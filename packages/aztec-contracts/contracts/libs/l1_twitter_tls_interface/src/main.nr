use aztec::macros::aztec;

#[aztec]
pub contract L1TwitterTLS {
    use aztec::macros::{functions::{external, initializer}};
    use aztec::protocol::address::AztecAddress;

    #[external("private")]
    #[initializer]
    fn constructor(
        amount: u128,
        user_hash: Field,
        token: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
        sender_hash: Field,
    ) {}
}
