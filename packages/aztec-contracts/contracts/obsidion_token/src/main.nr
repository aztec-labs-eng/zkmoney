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
        macros::{events::event, functions::{external, initializer, internal, view}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::capsules,
        protocol_types::{address::AztecAddress, debug_log::debug_log_format, traits::{FromField, ToField}},
        state_vars::{Owned, public_immutable::PublicImmutable},
    };

    use crate::balance_set_receipt::BalanceSetReceipt;

    #[event]
    struct ReceiptEvent {
        note_hash_inner: Field,
        amount: Field,
        recipient_user_id: Field,
        sender_tpk_m_hash: Field,
        l1_block_number: Field,
        crypto_a: Field,
        crypto_b: Field,
        crypto_c: Field,
        crypto_d: Field,
        crypto_e: Field,
    }

    #[event]
    struct SenderChangeEvent {
        recipient_note_hash_inner: Field,
        transfer_amount: Field,
        note_randomness: Field,
        sender_tpk_m_hash: Field,
        l1_block_number: Field,
        crypto_a: Field,
        crypto_b: Field,
        crypto_c: Field,
        crypto_d: Field,
        crypto_e: Field,
    }

    global INITIAL_TRANSFER_CALL_MAX_NOTES: u32 = 2;
    global RECURSIVE_TRANSFER_CALL_MAX_NOTES: u32 = 8;

    #[storage]
    struct Storage<Context> {
        name: PublicImmutable<FieldCompressedString, Context>,
        symbol: PublicImmutable<FieldCompressedString, Context>,
        decimals: PublicImmutable<u8, Context>,
        /// Private balances represented as a set of `UintNote`s.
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
    /// `note_randomness`: caller-provided randomness reused for both the recipient note and
    /// the change note, so the sender can precompute both `note_hash_inner` values and bind
    /// the recipient's into a receipt signed before execution.
    /// Also used as the capsule slot key for the encrypted receipt data.
    #[external("private")]
    fn transfer_private_to_private(
        from: AztecAddress,
        to: AztecAddress,
        amount: u128,
        note_randomness: Field,
        _nonce: Field,
    ) {
        debug_log_format("[TRANSFER] note_randomness arg: {}", [note_randomness]);
        debug_log_format("[TRANSFER] amount arg: {}", [amount as Field]);
        debug_log_format("[TRANSFER] to: {}", [to.to_field()]);

        _validate_from_private::<5>(self.context, from);
        assert(!from.eq(to), "no self-send");

        self.internal._decrease_private_balance_with_change_randomness(from, amount, INITIAL_TRANSFER_CALL_MAX_NOTES, note_randomness);
        self.internal._increase_private_balance_with_randomness(
            to, amount, note_randomness,
        );

        // Safety: capsule data is unconstrained oracle input; correctness is enforced by the
        // app's "only honor if note + receipt both exist and match" policy.
        let receipt_data: [Field; 10] = unsafe {
            let opt: Option<[Field; 10]> = capsules::load(self.address, note_randomness);
            assert(opt.is_some(), "missing receipt capsule");
            opt.unwrap()
        };

        let receipt_event = ReceiptEvent {
            note_hash_inner: receipt_data[0],
            amount: receipt_data[1],
            recipient_user_id: receipt_data[2],
            sender_tpk_m_hash: receipt_data[3],
            l1_block_number: receipt_data[4],
            crypto_a: receipt_data[5],
            crypto_b: receipt_data[6],
            crypto_c: receipt_data[7],
            crypto_d: receipt_data[8],
            crypto_e: receipt_data[9],
        };

        self.emit(receipt_event).deliver_to(to, MessageDelivery.UNCONSTRAINED_ONCHAIN);

        debug_log_format("[TRANSFER] emitted encrypted receipt event, counter: {}", [self.context.side_effect_counter as Field]);

        // Safety: best-effort cleanup to prevent accidental reuse.
        unsafe { capsules::delete(self.address, note_randomness) };

        // Emit SenderChangeEvent unconditionally to avoid conditional side effects
        // in the circuit (which break kernel counter validation).
        // When change > 0, the TS SDK attaches a capsule at k_sender = note_randomness + 1.
        // When change == 0, no capsule is stored; the oracle returns None and we emit
        // an all-zeros sentinel that the TS layer filters out (transfer_amount == 0).
        let k_sender = note_randomness + 1;
        let sender_data: [Field; 10] = unsafe {
            let opt: Option<[Field; 10]> = capsules::load(self.address, k_sender);
            if opt.is_some() { opt.unwrap() } else { [0; 10] }
        };

        let sender_event = SenderChangeEvent {
            recipient_note_hash_inner: sender_data[0],
            transfer_amount: sender_data[1],
            note_randomness: sender_data[2],
            sender_tpk_m_hash: sender_data[3],
            l1_block_number: sender_data[4],
            crypto_a: sender_data[5],
            crypto_b: sender_data[6],
            crypto_c: sender_data[7],
            crypto_d: sender_data[8],
            crypto_e: sender_data[9],
        };

        self.emit(sender_event).deliver_to(from, MessageDelivery.UNCONSTRAINED_ONCHAIN);

        // Best-effort cleanup (no-op if slot was empty).
        unsafe { capsules::delete(self.address, k_sender) };
    }

    /// Mint tokens to a private balance. Intended for bridge usage.
    #[external("private")]
    fn mint_to_private(to: AztecAddress, amount: u128) {
        _validate_minter(self.msg_sender().unwrap(), self.storage.minter.read());

        self.internal._increase_private_balance(to, amount);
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
    fn _increase_private_balance(to: AztecAddress, amount: u128) {
        self.storage.private_balances.at(to).add(amount).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );
    }

    #[internal("private")]
    fn _increase_private_balance_with_randomness(
        to: AztecAddress,
        amount: u128,
        randomness: Field,
    ) {
        debug_log_format("[INCREASE_W_RAND] to: {}, amount: {}, randomness: {}", [to.to_field(), amount as Field, randomness]);
        self.storage.private_balances.at(to).add_with_randomness(amount, randomness);
    }

    #[internal("private")]
    fn _decrease_private_balance(account: AztecAddress, amount: u128, max_notes: u32) {
        let subtracted = self.storage.private_balances.at(account).try_sub(amount, max_notes);
        assert(subtracted >= amount, "Balance too low");

        let change = subtracted - amount;
        self.storage.private_balances.at(account).add(change).deliver(MessageDelivery.CONSTRAINED_ONCHAIN);
    }

    /// Like `_decrease_private_balance` but creates the change note with caller-provided
    /// randomness so the sender can precompute `changeNoteHashInner` for accounting verification.
    /// `add_with_randomness` is a no-op when change == 0 (no note created).
    #[internal("private")]
    fn _decrease_private_balance_with_change_randomness(
        account: AztecAddress,
        amount: u128,
        max_notes: u32,
        change_randomness: Field,
    ) {
        let subtracted = self.storage.private_balances.at(account).try_sub(amount, max_notes);
        assert(subtracted >= amount, "Balance too low");

        let change = subtracted - amount;
        self.storage.private_balances.at(account).add_with_randomness(change, change_randomness);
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
