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
            hash::poseidon2_hash,
            traits::Serialize,
        },
        state_vars::PublicImmutable,
    };
    use compressed_string::FieldCompressedString;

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
