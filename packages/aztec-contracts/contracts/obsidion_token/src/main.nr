use dep::aztec::macros::aztec;

mod notes;
mod balance_set_receipt;
mod note_with_randomness;

#[aztec]
pub contract ObsidionToken {
    use compressed_string::FieldCompressedString;

    use dep::aztec::{
        authwit::auth::assert_current_call_valid_authwit,
        context::PrivateContext,
        macros::{functions::{external, initializer, internal, view}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::capsules,
        protocol_types::{address::AztecAddress, traits::{FromField, ToField}},
        state_vars::{Owned, public_immutable::PublicImmutable},
    };

    use crate::balance_set_receipt::BalanceSetReceipt;

    global INITIAL_TRANSFER_CALL_MAX_NOTES: u32 = 2;
    global RECURSIVE_TRANSFER_CALL_MAX_NOTES: u32 = 8;

    #[storage]
    struct Storage<Context> {
        name: PublicImmutable<FieldCompressedString, Context>,
        symbol: PublicImmutable<FieldCompressedString, Context>,
        decimals: PublicImmutable<u8, Context>,
        /// Private balances represented as a set of `ObsidionTransferNote`s.
        private_balances: Owned<BalanceSetReceipt<Context>, Context>,
        /// Permissioned minter (expected to be the token bridge).
        minter: PublicImmutable<AztecAddress, Context>,
    }

    /// Minimal constructor with a permissioned minter.
    #[external("public")]
    #[initializer]
    fn constructor_with_minter(
        name: str<31>,
        symbol: str<31>,
        decimals: u8,
        minter: AztecAddress,
    ) {
        self.storage.name.initialize(FieldCompressedString::from_string(name));
        self.storage.symbol.initialize(FieldCompressedString::from_string(symbol));
        self.storage.decimals.initialize(decimals);
        self.storage.minter.initialize(minter);
    }

    /** ==========================================================
    * ========================= PRIVATE =========================
    * ======================================================== */

    /// Transfer tokens from private balance to another private balance.
    ///
    /// `note_randomness`: caller-provided randomness for the recipient's note so the sender can
    /// precompute `note_hash_inner` and bind it into a receipt signed before execution.
    ///
    /// `receipt_id`: join key linking the recipient's note to an encrypted receipt private log
    /// loaded from PXE capsules.
    #[external("private")]
    fn transfer_private_to_private(
        from: AztecAddress,
        to: AztecAddress,
        amount: u128,
        receipt_id: Field,
        note_randomness: Field,
        _nonce: Field,
    ) {
        _validate_from_private::<6>(self.context, from);
        assert(!from.eq(to), "no self-send");

        self.internal._decrease_private_balance(from, amount, INITIAL_TRANSFER_CALL_MAX_NOTES);
        self.internal._increase_private_balance_with_randomness(
            to, amount, receipt_id, note_randomness,
        );

        // Safety: capsule data is unconstrained oracle input; correctness is enforced by the
        // app's "only honor if note + receipt both exist and match receipt_id" policy.
        let encrypted_receipt_log: [Field; dep::aztec::protocol_types::constants::PRIVATE_LOG_SIZE_IN_FIELDS] = unsafe {
            let opt: Option<[Field; dep::aztec::protocol_types::constants::PRIVATE_LOG_SIZE_IN_FIELDS]> =
                capsules::load(self.address, receipt_id);
            assert(opt.is_some(), "missing receipt capsule");
            opt.unwrap()
        };

        self.context.emit_private_log(
            encrypted_receipt_log,
            dep::aztec::protocol_types::constants::PRIVATE_LOG_SIZE_IN_FIELDS,
        );

        // Safety: best-effort cleanup to prevent accidental reuse.
        unsafe { capsules::delete(self.address, receipt_id) };
    }

    /// Mint tokens to a private balance. Intended for bridge usage.
    /// `receipt_id` can be 0 for non-transfer mints.
    #[external("private")]
    fn mint_to_private(to: AztecAddress, amount: u128, receipt_id: Field) {
        _validate_minter(self.msg_sender().unwrap(), self.storage.minter.read());

        self.internal._increase_private_balance(to, amount, receipt_id);
    }

    /// Burn tokens from a private balance.
    #[external("private")]
    fn burn_private(from: AztecAddress, amount: u128, _nonce: Field) {
        _validate_from_private::<3>(self.context, from);

        self.internal._decrease_private_balance(from, amount, INITIAL_TRANSFER_CALL_MAX_NOTES);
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
    fn _increase_private_balance(to: AztecAddress, amount: u128, receipt_id: Field) {
        self.storage.private_balances.at(to).add(amount, receipt_id).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );
    }

    #[internal("private")]
    fn _increase_private_balance_with_randomness(
        to: AztecAddress,
        amount: u128,
        receipt_id: Field,
        randomness: Field,
    ) {
        self.storage.private_balances.at(to).add_with_randomness(amount, receipt_id, randomness);
    }

    #[internal("private")]
    fn _decrease_private_balance(account: AztecAddress, amount: u128, max_notes: u32) {
        let subtracted = self.storage.private_balances.at(account).try_sub(amount, max_notes);
        assert(subtracted >= amount, "Balance too low");

        let change = subtracted - amount;
        // Change note uses receipt_id=0.
        self.storage.private_balances.at(account).add(change, 0).deliver(MessageDelivery.CONSTRAINED_ONCHAIN);
    }

    /// Validates that the caller possesses authwit from the `from` address or the caller is the `from` address.
    #[contract_library_method]
    fn _validate_from_private<let N: u32>(context: &mut PrivateContext, from: AztecAddress) {
        if (!from.eq(context.msg_sender().unwrap())) {
            assert_current_call_valid_authwit::<N>(context, from);
        }
    }

    #[contract_library_method]
    fn _validate_minter(sender: AztecAddress, minter: AztecAddress) {
        assert(minter.eq(sender), "caller is not minter");
    }
}

