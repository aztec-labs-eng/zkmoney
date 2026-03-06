use aztec::macros::aztec;

#[aztec]
pub contract TokenBridge {
    use aztec::macros::functions::external;
    use aztec::protocol::address::{AztecAddress, EthAddress};

    #[external("private")]
    fn exit_to_l1_private(
        l1_recipient: EthAddress,
        amount: u128,
        authwit_nonce: Field,
    ) {}

    #[external("private")]
    fn claim_private(
        recipient: AztecAddress,
        amount: u128,
        derivation_index: u64,
        message_leaf_index: Field,
    ) {}
}
