use aztec::macros::aztec;

#[aztec]
pub contract L1SendToEmail {
    use aztec::macros::{functions::{external, initializer}};
    use aztec::protocol::address::AztecAddress;

    #[external("private")]
    #[initializer]
    fn constructor(
        amount: u128,
        emailhash: Field,
        token: AztecAddress,
        email_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
        sender_hash: Field,
    ) {}
}
