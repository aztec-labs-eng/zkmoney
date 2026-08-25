use aztec::macros::aztec;

#[aztec]
pub contract PasswordFPC {
    use aztec::{
        macros::{
            functions::{allow_phase_change, external, initializer, only_self, view},
            storage::storage,
        },
        protocol::{
            abis::gas_settings::GasSettings,
            address::AztecAddress,
            constants::FEE_JUICE_ADDRESS,
            hash::poseidon2_hash,
            traits::Serialize,
        },
        state_vars::PublicImmutable,
    };
    use compressed_string::FieldCompressedString;
    use fee_juice_interface::FeeJuice;
    use fpc_lib::MAX_AUTHORIZATION_TTL_SECONDS;

    /// Ceiling on what a single `refuel` may cost the reserve.
    ///
    /// This bounds the DECLARED fee, not the fee actually paid, so it has to clear whatever gas
    /// limits the caller declares. A caller that declares the network's transaction ceiling is
    /// asking for far more than a refuel uses — measured at 14.19 FJ on testnet — so the ceiling
    /// sits above that rather than near real cost. Callers should still declare tight limits
    /// (as `claimFpcRefuelFee` does for ClaimFPC); this is the backstop, not the budget.
    ///
    /// Still 20x under `max_fee`, so someone who learns a claim secret burns a bounded slice of a
    /// deposit rather than all of it.
    global REFUEL_MAX_FEE: u128 = 50000000000000000000; // 50 FJ

    #[storage]
    struct Storage<Context> {
        // Public immutable storage. Delivering a private note from the constructor fails with
        // "Public keys not registered for account" (the note recipient's keys aren't registered
        // at deploy time), so the password *hash* lives in public state. This is safe because
        // FPC_PASSWORD is a high-entropy CSPRNG secret (enforced by assertFpcPassword): the
        // poseidon2 pre-image cannot be brute-forced from the public hash. The hash is the only
        // sensitive value; admin and max_fee are not secret.
        admin: PublicImmutable<AztecAddress, Context>,
        password: PublicImmutable<Field, Context>,
        max_fee: PublicImmutable<u128, Context>,
    }

    ///////////////////////////////////////
    ///////  Account Contract Logic  //////
    ///////////////////////////////////////

    // Constructs the contract.
    // `password` gates *who* may pay fees; `max_fee` is a generous per-tx ceiling
    // (parity with ObsidionFPC) enforced in private before becoming the fee payer.
    #[external("private")]
    #[initializer]
    fn constructor(password: str<31>, max_fee: u128) {
        let admin = self.msg_sender();
        let password_hash = get_password_hash(password);
        // PublicImmutable must be written from public context, so enqueue an init call.
        self.enqueue(PasswordFPC::at(self.address)._set_storage(admin, password_hash, max_fee));
    }

    /// Bootstrap constructor: becomes the fee payer of the transaction that deploys it, so fee
    /// juice bridged to this deterministic address and claimed earlier in the same payload funds
    /// the reserve that transaction spends from. Lets a fresh chain get an FPC with no pre-funded
    /// account.
    ///
    /// Takes the password HASH, not the password: the caller derives the address from these
    /// arguments, and the deploying entrypoint is not the admin, so `admin` is explicit rather
    /// than `msg_sender()`.
    #[external("private")]
    #[initializer]
    #[allow_phase_change]
    fn constructor_and_pay(admin: AztecAddress, password_hash: Field, max_fee: u128) {
        assert_fee_within_max(self.context.gas_settings(), max_fee);
        self.context.set_as_fee_payer();
        self.context.end_setup();
        self.enqueue(PasswordFPC::at(self.address)._set_storage(admin, password_hash, max_fee));
    }

    /// Consume an L1->L2 fee-juice message addressed to this FPC and credit the reserve, paying
    /// for the claim out of the juice it claims. That is what makes it usable at a balance of
    /// zero, which is the only case an ordinary password-paid transaction cannot serve.
    ///
    /// Permissionless by construction: the message content hash binds recipient and amount, so
    /// the sole possible effect of anyone calling it is funding this FPC, once, before the
    /// message nullifier closes it. Losing a claim race costs nothing — the duplicate is dropped
    /// on the nullifier before fees are charged.
    ///
    /// Top-of-stack only. Wrapped in an account transaction, the fee cap would subsidise the
    /// wrapper's other calls.
    #[external("private")]
    #[allow_phase_change]
    fn refuel(amount: u128, claim_secret: Field, message_leaf_index: Field) {
        assert(
            self.context.maybe_msg_sender() == Option::none(),
            "msg_sender must be none for refuel",
        );

        let cap = if REFUEL_MAX_FEE <= amount { REFUEL_MAX_FEE } else { amount };
        assert_fee_within_max(self.context.gas_settings(), cap);

        // Races make stale proven refuels the common case; keep them out of the mempool.
        let anchor_ts = self.context.get_anchor_block_header().timestamp();
        self.context.set_expiration_timestamp(anchor_ts + MAX_AUTHORIZATION_TTL_SECONDS);

        self.context.set_as_fee_payer();
        FeeJuice::at(FEE_JUICE_ADDRESS)
            .claim_and_end_setup(
                self.context.this_address(),
                amount,
                claim_secret,
                message_leaf_index,
            )
            .call(self.context);
    }

    #[external("public")]
    #[only_self]
    fn _set_storage(admin: AztecAddress, password_hash: Field, max_fee: u128) {
        self.storage.admin.initialize(admin);
        self.storage.password.initialize(password_hash);
        self.storage.max_fee.initialize(max_fee);
    }

    ///////////////////////////////////////
    ///////  FPC Contract Logic  //////
    ///////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_private(max_fee: u128, nonce: Field, password: str<31>) {
        let password_hash = get_password_hash(password);
        assert(password_hash == self.storage.password.read(), "invalid password");
        assert_fee_within_max(self.context.gas_settings(), self.storage.max_fee.read());
        self.context.set_as_fee_payer();
        self.context.end_setup();
    }

    #[external("private")]
    #[view]
    fn get_accepted_asset() -> AztecAddress {
        self.context.this_address()
    }

    /// Asserts the transaction's max possible fee is within the FPC's allowance (`max_fee`).
    ///
    /// Done in private (not public teardown) so a transaction that would exceed the allowance
    /// cannot have its private portion proven, and therefore cannot be included by a sequencer
    /// with the FPC on the hook for more than `max_fee`. Mirrors ObsidionFPC::assert_fee_within_max.
    #[contract_library_method]
    fn assert_fee_within_max(gas_settings: GasSettings, max_fee: u128) {
        let total_gas = gas_settings.gas_limits + gas_settings.teardown_gas_limits;
        let max_possible_fee: u128 = (total_gas.da_gas as u128)
            * gas_settings.max_fees_per_gas.fee_per_da_gas
            + (total_gas.l2_gas as u128) * gas_settings.max_fees_per_gas.fee_per_l2_gas;
        assert(max_possible_fee <= max_fee, "Gas settings exceed subscription max_fee");
    }

    #[contract_library_method]
    fn get_password_hash(password: str<31>) -> Field {
        let field_compressed_str = FieldCompressedString::from_string(password);
        poseidon2_hash(field_compressed_str.serialize())
    }
}
