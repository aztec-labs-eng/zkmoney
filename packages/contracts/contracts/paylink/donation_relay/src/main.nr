use aztec::macros::aztec;

mod test;

/// A one-time relay that hides a donor from the pot they give to. The donor's wallet makes a fresh
/// instance from a random secret it alone holds, funds it in one transaction, and calls `donate` in the
/// next, so the pot's `Transfer` names this instance, never the donor. No storage, no initializer.
#[aztec]
pub contract DonationRelay {
    use aztec::{macros::functions::external, protocol::address::AztecAddress};
    use oxide_token_contract::OxideToken;

    /// Sends `amount` of the instance's `token` balance to `pot` with empty meta. The instance is both
    /// caller and `from`, so the token needs no authwit; only a PXE holding its keys can spend its notes.
    #[external("private")]
    fn donate(token: AztecAddress, pot: AztecAddress, amount: u128) {
        assert(amount > 0, "amount required");
        assert(!pot.is_zero(), "pot required");
        OxideToken::at(token)
            .transfer(self.address, pot, amount, [0; OxideToken::TRANSFER_META_LEN], 0)
            .call(self.context);
    }
}
