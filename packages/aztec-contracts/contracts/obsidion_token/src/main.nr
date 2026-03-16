use aztec::macros::aztec;
mod notes;
mod balance_set_receipt;
mod note_with_randomness;

#[aztec]
pub contract ObsidionToken {
    use compressed_string::FieldCompressedString;

    use aztec::{
        authwit::auth::assert_current_call_valid_authwit,
        context::PrivateContext,
        macros::{events::event, functions::{external, initializer, internal, view}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::capsules,
        protocol::{address::AztecAddress, traits::ToField},
        state_vars::{Owned, PublicImmutable},
        oracle::logging::debug_log_format,
    };

    use aztec::protocol::hash::poseidon2_hash_with_separator;

    use crate::balance_set_receipt::BalanceSetReceipt;

    /// Domain separator for receipt nullifiers, preventing collision with note nullifiers.
    global RECEIPT_NULLIFIER_DOMAIN: u32 = 0x4f425352; // "OBSR" (receipt nullifier domain)

    #[event]
    struct RecipientEvent {
        note_hash_inner: Field,
        amount: Field,
        escrow_anchor_hash: Field,
        sender_tpk_m_hash: Field,
        l1_block_number: Field,
        crypto_a: Field,
        crypto_b: Field,
        crypto_c: Field,
        crypto_d: Field,
        crypto_e: Field,
    }

    #[event]
    struct SenderEvent {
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
    ///
    /// `note_randomness`: caller-provided randomness reused for both the recipient note and
    /// the change note, so the sender can precompute both `note_hash_inner` values and bind
    /// the recipient's into a receipt signed before execution.
    /// Also used as the capsule slot key for the merged transfer capsule.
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
        self.internal._increase_private_balance_with_randomness(to, amount, note_randomness);

        // Safety: capsule data is unconstrained oracle input; correctness is enforced by the
        // app's "only honor if note + receipt both exist and match" policy.
        //
        // Single merged capsule (16 fields) at slot = note_randomness.
        // Layout: [0] noteHashInner, [1] amount, [2] escrowAnchorHash,
        //         [3] noteRandomness, [4] senderTpkMHash, [5] l1BlockNumber,
        //         [6-10] recipient crypto, [11-15] sender crypto.
        // For zero-change transfers, [11-15] are all zeros (sentinel).
        let data: [Field; 16] = unsafe {
            let opt: Option<[Field; 16]> = capsules::load(self.address, note_randomness);
            assert(opt.is_some(), "missing transfer capsule");
            opt.unwrap()
        };

        debug_log_format("[TRANSFER] emitted encrypted recipient event, counter: {}", [self.context.side_effect_counter as Field]);

        // Emit the sender event ( for change note )
        let sender_event = SenderEvent {
            recipient_note_hash_inner: data[0],
            transfer_amount: data[1],
            note_randomness: data[3],
            sender_tpk_m_hash: data[4],
            l1_block_number: data[5],
            crypto_a: data[11],
            crypto_b: data[12],
            crypto_c: data[13],
            crypto_d: data[14],
            crypto_e: data[15],
        };

        self.emit(sender_event).deliver_to(from, MessageDelivery.ONCHAIN_UNCONSTRAINED);
        
        // Emit the recipient event
        let recipient_event = RecipientEvent {
            note_hash_inner: data[0],
            amount: data[1],
            escrow_anchor_hash: data[2],
            sender_tpk_m_hash: data[4],
            l1_block_number: data[5],
            crypto_a: data[6],
            crypto_b: data[7],
            crypto_c: data[8],
            crypto_d: data[9],
            crypto_e: data[10],
        };

        self.emit(recipient_event).deliver_to(to, MessageDelivery.ONCHAIN_UNCONSTRAINED);

        // Push a receipt nullifier to prevent replay of the same capsule data.
        // Keyed by noteHashInner (capsule[0]) with a domain separator. 1035 gates overhead
        let receipt_nullifier = poseidon2_hash_with_separator(
            [data[0]],
            RECEIPT_NULLIFIER_DOMAIN,
        );
        self.context.push_nullifier(receipt_nullifier);

        // Safety: best-effort cleanup to prevent accidental reuse.
        unsafe { capsules::delete(self.address, note_randomness) };
    }

    /// Mint tokens to a private balance. Intended for bridge usage.
    #[external("private")]
    fn mint_to_private(to: AztecAddress, amount: u128) {
        _validate_minter(self.msg_sender(), self.storage.minter.read());

        self.internal._increase_private_balance(to, amount);
    }

    /// Burn tokens from a private balance.
    /// Emits a SenderEvent for the change note (if any), mirroring transfer_private_to_private.
    /// `note_randomness` is the capsule slot key and change-note randomness.
    #[external("private")]
    fn burn_private(from: AztecAddress, amount: u128, _nonce: Field, note_randomness: Field) {
        _validate_from_private::<4>(self.context, from);

        self.internal._decrease_private_balance_with_change_randomness(from, amount, INITIAL_TRANSFER_CALL_MAX_NOTES, note_randomness);

        // Load merged capsule (same 16-field layout as transfer; recipient fields zeroed).
        let data: [Field; 16] = unsafe {
            let opt: Option<[Field; 16]> = capsules::load(self.address, note_randomness);
            assert(opt.is_some(), "missing burn capsule");
            opt.unwrap()
        };

        // Emit sender event for change note
        let sender_event = SenderEvent {
            recipient_note_hash_inner: data[0],
            transfer_amount: data[1],
            note_randomness: data[3],
            sender_tpk_m_hash: data[4],
            l1_block_number: data[5],
            crypto_a: data[11],
            crypto_b: data[12],
            crypto_c: data[13],
            crypto_d: data[14],
            crypto_e: data[15],
        };

        self.emit(sender_event).deliver_to(from, MessageDelivery.ONCHAIN_UNCONSTRAINED);

        // Safety: best-effort cleanup to prevent accidental reuse.
        unsafe { capsules::delete(self.address, note_randomness) };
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
            MessageDelivery.ONCHAIN_CONSTRAINED,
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
        if (!from.eq(context.maybe_msg_sender().unwrap())) {
            assert_current_call_valid_authwit::<N>(context, from);
        }
    }

    #[contract_library_method]
    fn _validate_minter(sender: AztecAddress, minter: AztecAddress) {
        assert(minter.eq(sender), "caller is not minter");
    }
}
