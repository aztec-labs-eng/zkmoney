use aztec::macros::aztec;
mod notes;
mod balance_set_receipt;

#[aztec]
pub contract ObsidionToken {
    use compressed_string::FieldCompressedString;

    use aztec::{
        authwit::auth::assert_current_call_valid_authwit,
        context::PrivateContext,
        macros::{
            events::event,
            functions::{external, initializer, internal, view},
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        oracle::logging::debug_log_format,
        protocol::{address::AztecAddress, traits::ToField},
        state_vars::{Owned, PublicImmutable},
    };

    use crate::balance_set_receipt::BalanceSetReceipt;

    #[event]
    struct TransferEvent {
        pub from: AztecAddress,
        pub to: AztecAddress,
        pub amount: u128,
    }

    #[storage]
    struct Storage<Context> {
        name: PublicImmutable<FieldCompressedString, Context>,
        symbol: PublicImmutable<FieldCompressedString, Context>,
        decimals: PublicImmutable<u8, Context>,
        /// Private balances represented as a set of `UintNote`s.
        private_balances: Owned<BalanceSetReceipt<Context>, Context>,
        /// Permissioned minter (expected to be the token bridge).
        minter: PublicImmutable<AztecAddress, Context>,
        /// Admin address for future escape-hatch methods. Not used yet ( potentially for escape hatch method in prod)
        admin: PublicImmutable<AztecAddress, Context>,
    }

    /// Constructor with a permissioned minter and admin.
    #[external("public")]
    #[initializer]
    fn constructor_with_minter(
        name: str<31>,
        symbol: str<31>,
        decimals: u8,
        minter: AztecAddress,
        admin: AztecAddress,
    ) {
        self.storage.name.initialize(FieldCompressedString::from_string(name));
        self.storage.symbol.initialize(FieldCompressedString::from_string(symbol));
        self.storage.decimals.initialize(decimals);
        self.storage.minter.initialize(minter);
        self.storage.admin.initialize(admin);
    }

    /** ==========================================================
    * ========================= PRIVATE =========================
    * ======================================================== */

    /// Transfer tokens from private balance to another private balance.
    #[external("private")]
    fn transfer_private_to_private(
        from: AztecAddress,
        to: AztecAddress,
        amount: u128,
        _nonce: Field,
    ) {
        debug_log_format(
            "[TRANSFER] from={0} to={1}",
            [from.to_field(), to.to_field()],
        );
        debug_log_format("[TRANSFER] amount={0} nonce={1}", [amount as Field, _nonce]);
        debug_log_format("[TRANSFER] msg_sender={0}", [self.msg_sender().to_field()]);

        _validate_from_private::<4>(self.context, from);
        debug_log_format("[TRANSFER] validation passed", []);
        assert(!from.eq(to), "no self-send");

        self.storage.private_balances.at(from).sub(amount).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );
        self.internal._increase_private_balance(to, amount);

        // For the XMTP messaging, we are going to emit an offchain event here.
        // Need some feedback on this, as this might have to change in the future.
        self.emit(TransferEvent { from: from, to: to, amount: amount }).deliver_to(
            to,
            MessageDelivery.OFFCHAIN,
        );
    }

    /// Mint tokens to a private balance. Intended for bridge usage.
    #[external("private")]
    fn mint_to_private(to: AztecAddress, amount: u128) {
        _validate_minter(self.msg_sender(), self.storage.minter.read());

        self.internal._increase_private_balance(to, amount);
    }

    /// Burn tokens from a private balance.
    #[external("private")]
    fn burn_private(from: AztecAddress, amount: u128, _nonce: Field) {
        _validate_from_private::<3>(self.context, from);

        self.storage.private_balances.at(from).sub(amount).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );
    }

    /** ==========================================================
    * ====================== VIEW FUNCTIONS =====================
    * ======================================================== */

    #[external("public")]
    #[view]
    fn name() -> FieldCompressedString {
        self.storage.name.read()
    }

    #[external("public")]
    #[view]
    fn symbol() -> FieldCompressedString {
        self.storage.symbol.read()
    }

    #[external("public")]
    #[view]
    fn decimals() -> u8 {
        self.storage.decimals.read()
    }

    /** ==========================================================
    * ===================== UNCONSTRAINED =======================
    * ======================================================== */

    /// Returns the private balance of an account (unconstrained).
    #[external("utility")]
    unconstrained fn balance_of_private(owner: AztecAddress) -> u128 {
        self.storage.private_balances.at(owner).balance_of()
    }

    /** ==========================================================
    * ======================= INTERNAL ==========================
    * ======================================================== */

    #[internal("private")]
    fn _increase_private_balance(to: AztecAddress, amount: u128) {
        self.storage.private_balances.at(to).add(amount).deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
    }

    /// Validates that the caller possesses authwit from the `from` address or the caller is the `from` address.
    #[contract_library_method]
    fn _validate_from_private<let N: u32>(context: &mut PrivateContext, from: AztecAddress) {
        let sender = context.maybe_msg_sender().unwrap();
        debug_log_format(
            "[TOKEN_VALIDATE] from={0} sender={1}",
            [from.to_field(), sender.to_field()],
        );
        if (!from.eq(sender)) {
            debug_log_format(
                "[TOKEN_VALIDATE] from != sender, calling assert_current_call_valid_authwit",
                [],
            );
            assert_current_call_valid_authwit::<N>(context, from);
            debug_log_format("[TOKEN_VALIDATE] authwit validation passed", []);
        } else {
            debug_log_format("[TOKEN_VALIDATE] from == sender, no authwit needed", []);
        }
    }

    #[contract_library_method]
    fn _validate_minter(sender: AztecAddress, minter: AztecAddress) {
        assert(minter.eq(sender), "caller is not minter");
    }
}
