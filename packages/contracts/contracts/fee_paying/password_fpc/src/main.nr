use aztec::macros::aztec;

#[aztec]
pub contract PasswordFPC {
    use aztec::{
        hash::hash_args,
        macros::{
            functions::{allow_phase_change, external, initializer, only_self, view},
            functions::initialization_utils::compute_initialization_hash,
            storage::storage,
        },
        oracle::get_contract_instance::get_contract_instance_initialization_hash_avm,
        protocol::{
            abis::function_selector::FunctionSelector,
            abis::gas_settings::GasSettings,
            address::AztecAddress,
            hash::poseidon2_hash,
            traits::{Serialize, ToField},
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

    // Bootstrap constructor: becomes the fee payer of the very transaction that deploys it, so
    // fee juice bridged to this (deterministic) address and claimed earlier in the same payload
    // funds the reserve the transaction spends from. Lets a fresh chain get an FPC without any
    // pre-funded account.
    //
    // Ends setup and enqueues nothing. A sequencer only admits allow-listed public calls during
    // setup (FeeJuice's claim credit is on that list; app calls are not), so everything this
    // deployment needs in public — class and instance publication, the storage write — has to be
    // ordered after this call, in the revertible phase.
    //
    // Single-use by construction: an instance's address commits to the initializer selector and
    // args, and the initialization nullifier can only ever be emitted once. `admin` is explicit
    // rather than `msg_sender()` because the deploying entrypoint is not the admin.
    #[external("private")]
    #[initializer]
    #[allow_phase_change]
    fn constructor_and_pay(admin: AztecAddress, password_hash: Field, max_fee: u128) {
        assert_fee_within_max(self.context.gas_settings(), max_fee);
        self.context.set_as_fee_payer();
        self.context.end_setup();
    }

    // Storage write for the bootstrap path, which cannot enqueue it from the constructor (see
    // above). Callable by anyone on purpose, and safe for it: the asserted initialization hash
    // pins every argument to this contract's address, so the only values anyone can write are the
    // ones the address already committed to, and PublicImmutable's own nullifier makes the write
    // single-use. Takes the hash, never the password — this is public calldata.
    #[external("public")]
    fn bootstrap_set_storage(admin: AztecAddress, password_hash: Field, max_fee: u128) {
        let expected = compute_initialization_hash(
            comptime {
                FunctionSelector::from_signature("constructor_and_pay((Field),Field,u128)")
            },
            hash_args([admin.to_field(), password_hash, max_fee.to_field()]),
        );
        let actual = get_contract_instance_initialization_hash_avm(self.address).unwrap();
        assert(actual == expected, "arguments do not match this address");

        self.storage.admin.initialize(admin);
        self.storage.password.initialize(password_hash);
        self.storage.max_fee.initialize(max_fee);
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
