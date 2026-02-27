use aztec::macros::aztec;

#[aztec]
pub contract TokenBridge {
    use aztec::macros::functions::external;
    use aztec::protocol::address::{AztecAddress, EthAddress};

    #[external("private")]
    fn exit_to_l1_private(
        token: AztecAddress,
        portal: EthAddress,
        l1_chain_id: Field,
        l1_recipient: EthAddress,
        amount: u128,
        authwit_nonce: Field,
    ) {}
}
