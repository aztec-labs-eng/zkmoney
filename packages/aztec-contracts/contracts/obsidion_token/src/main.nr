use compressed_string::FieldCompressedString;

use dep::aztec::macros::aztec;

mod notes;
mod balance_set_receipt;

#[aztec]
pub contract ObsidionToken {
    use dep::aztec::{
        authwit::auth::assert_current_call_valid_authwit,
        context::PrivateContext,
        macros::{functions::{external, initializer, internal, only_self, view}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::capsules,
        protocol_types::{address::AztecAddress, traits::{FromField, ToField}},
        state_vars::{Owned, public_immutable::PublicImmutable, public_mutable::PublicMutable},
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
        /// Total supply tracked publicly (no public balances exist).
        total_supply: PublicMutable<u128, Context>,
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
    /// Obsidion extension: include `receipt_id` in the recipient's note so the recipient can link
    /// an incoming note to an encrypted receipt private log.
    ///
    /// Requirement: no self-send for private-to-private transfers.
    #[external("private")]
    fn transfer_private_to_private(
        from: AztecAddress,
        to: AztecAddress,
        amount: u128,
        receipt_id: Field,
        _nonce: Field,
    ) {
        _validate_from_private::<5>(self.context, from);
        assert(!from.eq(to), "no self-send");

        self.internal._decrease_private_balance(from, amount, INITIAL_TRANSFER_CALL_MAX_NOTES);
        self.internal._increase_private_balance(to, amount, receipt_id);

        // Load encrypted receipt log payload from PXE capsules, keyed by `receipt_id`.
        // This keeps the contract ABI small (no huge log payload arguments).
        //
        // Note: capsule access is unconstrained; correctness is enforced by the app and by the
        // recipient's "only honor if note+receipt both exist and match receipt_id" policy.
        let encrypted_receipt_log_opt: Option<[Field; dep::aztec::protocol_types::constants::PRIVATE_LOG_SIZE_IN_FIELDS]> =
            capsules::load(self.address, receipt_id);
        assert(encrypted_receipt_log_opt.is_some(), "missing receipt capsule");
        let encrypted_receipt_log = encrypted_receipt_log_opt.unwrap();

        // Emit encrypted receipt log so recipient can discover sender receipt data.
        self.context.emit_private_log(
            encrypted_receipt_log,
            dep::aztec::protocol_types::constants::PRIVATE_LOG_SIZE_IN_FIELDS,
        );

        // Best-effort cleanup to prevent accidental reuse.
        capsules::delete(self.address, receipt_id);
    }

    /// Mint tokens to a private balance. Intended for bridge usage.
    /// `receipt_id` can be 0 for non-transfer mints.
    #[external("private")]
    fn mint_to_private(to: AztecAddress, amount: u128, receipt_id: Field) {
        _validate_minter(self.msg_sender().unwrap(), self.storage.minter.read());

        self.internal._increase_private_balance(to, amount, receipt_id);
        self.enqueue_self.increase_total_supply_internal(amount);
    }

    /// Burn tokens from a private balance.
    #[external("private")]
    fn burn_private(from: AztecAddress, amount: u128, _nonce: Field) {
        _validate_from_private::<3>(self.context, from);

        self.internal._decrease_private_balance(from, amount, INITIAL_TRANSFER_CALL_MAX_NOTES);
        self.enqueue_self.decrease_total_supply_internal(amount);
    }

    /** ==========================================================
    * ========================= PUBLIC ==========================
    * ======================================================== */

    #[external("public")]
    #[only_self]
    fn increase_total_supply_internal(amount: u128) {
        self.storage.total_supply.write(self.storage.total_supply.read() + amount);
    }

    #[external("public")]
    #[only_self]
    fn decrease_total_supply_internal(amount: u128) {
        self.storage.total_supply.write(self.storage.total_supply.read() - amount);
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

    #[external("public")]
    #[view]
    fn total_supply() -> u128 {
        self.storage.total_supply.read()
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

