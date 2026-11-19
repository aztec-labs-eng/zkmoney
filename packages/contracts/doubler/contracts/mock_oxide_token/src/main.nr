use aztec::macros::aztec;

/// A test stand-in for OxideToken with the same `transfer` signature, so a call built from OxideToken's interface
/// lands here. It skips the enclave-signed notes, the deposits and the withdrawals.
#[aztec]
pub contract MockOxideToken {
    use aztec::{
        macros::{functions::{authorize_once, external}, storage::storage},
        messages::{delivery::MessageDelivery, logs::event::MAX_EVENT_SERIALIZED_LEN},
        protocol::address::AztecAddress,
        state_vars::Owned,
    };
    use balance_set::BalanceSet;

    pub global TRANSFER_META_LEN: u32 = MAX_EVENT_SERIALIZED_LEN - 3;

    #[storage]
    struct Storage<Context> {
        balances: Owned<BalanceSet<Context>, Context>,
    }

    #[external("private")]
    fn mint(to: AztecAddress, amount: u128) {
        self.storage.balances.at(to).add(amount).deliver(MessageDelivery::onchain_constrained());
    }

    #[authorize_once("from", "authwit_nonce")]
    #[external("private")]
    fn transfer(
        from: AztecAddress,
        to: AztecAddress,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        authwit_nonce: Field,
    ) {
        let _ = meta;
        self.storage.balances.at(from).sub(amount).deliver(MessageDelivery::onchain_constrained());
        self.storage.balances.at(to).add(amount).deliver(MessageDelivery::onchain_constrained());
    }

    #[external("utility")]
    unconstrained fn balance_of(owner: AztecAddress) -> u128 {
        self.storage.balances.at(owner).balance_of()
    }
}
