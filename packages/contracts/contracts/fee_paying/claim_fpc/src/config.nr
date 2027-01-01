use aztec::{
    oracle::{capsules, get_contract_instance::get_contract_instance},
    protocol::{
        address::{AztecAddress, EthAddress},
        hash::{poseidon2_hash, poseidon2_hash_bytes},
        traits::{Deserialize, Serialize},
    },
};
use std::meta::derive;

/// Rail slots a deployment can carry. A deployment names as many as it needs and leaves the rest
/// empty; the count is fixed because the config has a fixed layout.
pub global MAX_RAILS: u32 = 4;

/// The `gate_selector` of a rail no one can subscribe on: its notes arrive by `gift_voucher` alone.
/// Nonzero, so the slot counts as configured, and no function's selector, so `subscribe` refuses
/// the rail before calling anything. Mirrored by `CLAIM_FPC_GATE_NONE` in the sdk.
pub global GATE_NONE: Field = 1;

/// One sponsorship rail: the gate that admits a user, the allowance they spend, and the caps on the relays they
/// request. Rails are independent: a user can hold an allowance on several, and each gate answers only for its own.
///
/// `gate_selector` names an `#[only_self]` private function of this contract that returns a `GateReceipt`
/// (gate.nr). Zero marks an empty slot, and `GATE_NONE` a rail entered by gift alone.
///
/// `relay_target` and `relay_selector` name the one L1 function the rail relays. A zero target relays any L1 call.
/// Name one on a rail whose gate admits users before they paid: a relayer keeps the relay tip, so such a user could
/// otherwise relay calls that do nothing and pocket the allowance.
///
/// `allowance` is the AZTEC a user spends per `refill_period`, in seconds. A period of zero never refills, and a
/// note on such a rail pays for one batch (allowance.nr).
///
/// A relayer is paid the gas it spent at up to `max_aztec_per_gas`, of which up to `max_priority_aztec_per_gas` is
/// its priority fee, and keeps the tips on top. So the tip caps bound what a user who relays their own request
/// takes out of an allowance per request.
///
/// `max_relay_lifetime` is how many seconds a request may stay runnable. A request holds its max cost until it is
/// claimed or refunded, and a refund waits for its deadline.
///
/// `min_relay_balance` is the relay balance that a request must leave, for the other rails. Every rail draws on the
/// one balance, so set it on a rail whose users can request relays that never run.
///
/// `max_l2_fee` is the most fee juice one batch can cost.
#[derive(Deserialize, Eq, Serialize)]
pub struct Rail {
    pub gate_selector: Field,
    pub relay_target: EthAddress,
    pub relay_selector: u32,
    pub allowance: u128,
    pub refill_period: u64,
    pub max_aztec_per_gas: u128,
    pub max_priority_aztec_per_gas: u128,
    pub max_relay_tip: u128,
    pub max_latency_tip: u128,
    pub max_relay_lifetime: u64,
    pub min_relay_balance: u128,
    pub max_l2_fee: u128,
}

impl Rail {
    /// Whether the rail relays every L1 call.
    pub fn relays_any_call(self) -> bool {
        self.relay_target.is_zero()
    }
}

/// The rail `rail_id` names. Both asserts are the fail-closed boundary of every entrypoint: a
/// deployment's rails are exactly the non-empty slots of its config.
pub fn rail_at(config: Config, rail_id: u8) -> Rail {
    assert((rail_id as u32) < MAX_RAILS, "rail id out of range");
    let rail = config.rails[rail_id as u32];
    assert(rail.gate_selector != 0, "rail not configured");
    rail
}

/// The FPC's entire configuration. The address commits to its hash, so changing anything means deploying (and
/// funding) a new FPC -- an unfunded FPC is inert, so deployment is the update mechanism and there is no admin
/// surface.
#[derive(Deserialize, Eq, Serialize)]
pub struct Config {
    /// The domain owner's full secp256k1 pubkey, each coordinate split into 16-byte halves (a
    /// coordinate exceeds the field modulus). The circuit verifies claim signatures against it
    /// directly; the deploy-time audit is checking keccak(pubkey)[12..] == `Registry.domainOwner`.
    pub domain_owner_pub_key_x_hi: Field,
    pub domain_owner_pub_key_x_lo: Field,
    pub domain_owner_pub_key_y_hi: Field,
    pub domain_owner_pub_key_y_lo: Field,
    /// The Registry's EIP-712 domain separator, split into two 16-byte halves.
    pub registry_domain_separator_hi: Field,
    pub registry_domain_separator_lo: Field,
    /// L1 `OxideAccountFactory` address and its `implementation` (ERC-1167 clone target).
    pub factory_address: Field,
    pub implementation_address: Field,
    /// L1 `NamePortal`: the ONLY sender whose name-ownership message the registration gate
    /// accepts. The content is public and `notify` is permissionless, so any other L1 address
    /// could emit the same bytes -- pinning the sender is what makes the message proof that the
    /// NameRegistry holds the name rather than proof of someone's willingness to pay L1 gas.
    pub name_portal_address: Field,
    /// The L2 recipient of the NamePortal messages the registration gate accepts. Every ClaimFPC of one rollup
    /// names the same recipient, so a user's one message admits them to each.
    pub name_portal_recipient: AztecAddress,
    /// The latest deadline of a NameClaim the migration gate accepts, as an L1 timestamp. It separates the accounts
    /// of the previous generation from newer ones.
    pub migration_claim_deadline: u64,
    /// The `RelayLedger` that holds this contract's relay balance.
    pub relay_ledger: AztecAddress,
    /// The rails this deployment offers, indexed by the `rail_id` its entrypoints take.
    pub rails: [Rail; MAX_RAILS],
    /// Preimage of the secret hash the FPC funder attaches to every FeeJuicePortal deposit for
    /// this FPC. PUBLIC BY DESIGN (published in oxide's manifest): it gates nothing -- the message
    /// content hash already pins recipient and amount -- it only lets anyone run `refuel`.
    pub claim_secret: Field,
}

impl Config {
    /// The `immutables_hash` of the instance that runs with this config.
    pub fn hash(self) -> Field {
        poseidon2_hash(self.serialize())
    }
}

/// Where a PXE keeps the config of each ClaimFPC, under the global scope.
global CONFIG_SLOT: Field = comptime { poseidon2_hash_bytes("CLAIM_FPC_CONFIG".as_bytes()) };

/// The config of the ClaimFPC at `fpc`, from the PXE and proven by the address.
pub fn config_of(fpc: AztecAddress) -> Config {
    // Safety: `assert_committed` binds the hint to the address.
    let stored: Option<Config> = unsafe { capsules::load(fpc, CONFIG_SLOT, AztecAddress::zero()) };
    let config =
        stored.unwrap_or_else(|| panic("config not stored in the PXE: call store_config first"));
    assert_committed(fpc, config);
    config
}

/// Keeps `config` in the PXE for `config_of`. Refuses a config that the address of `fpc` does not commit to.
pub unconstrained fn store_config(fpc: AztecAddress, config: Config) {
    assert_committed(fpc, config);
    capsules::store(fpc, CONFIG_SLOT, config, AztecAddress::zero());
}

fn assert_committed(fpc: AztecAddress, config: Config) {
    assert_eq(
        config.hash(),
        get_contract_instance(fpc).immutables_hash,
        "config differs from the one the address commits to",
    );
}

mod test {
    use super::{Config, MAX_RAILS, Rail, rail_at};
    use aztec::protocol::{address::{AztecAddress, EthAddress}, traits::FromField};

    fn rail_with(gate_selector: Field, relay_target: Field) -> Rail {
        Rail {
            gate_selector,
            relay_target: EthAddress::from_field(relay_target),
            relay_selector: 0,
            allowance: 0,
            refill_period: 0,
            max_aztec_per_gas: 0,
            max_priority_aztec_per_gas: 0,
            max_relay_tip: 0,
            max_latency_tip: 0,
            max_relay_lifetime: 0,
            min_relay_balance: 0,
            max_l2_fee: 0,
        }
    }

    fn two_rail_config() -> Config {
        Config {
            domain_owner_pub_key_x_hi: 1,
            domain_owner_pub_key_x_lo: 2,
            domain_owner_pub_key_y_hi: 3,
            domain_owner_pub_key_y_lo: 4,
            registry_domain_separator_hi: 5,
            registry_domain_separator_lo: 6,
            factory_address: 7,
            implementation_address: 8,
            name_portal_address: 9,
            name_portal_recipient: AztecAddress::from_field(10),
            migration_claim_deadline: 11,
            relay_ledger: AztecAddress::from_field(12),
            rails: [
                Rail {
                    gate_selector: 0xa1,
                    relay_target: EthAddress::from_field(0xb1),
                    relay_selector: 0xc1,
                    allowance: 13,
                    refill_period: 14,
                    max_aztec_per_gas: 15,
                    max_priority_aztec_per_gas: 16,
                    max_relay_tip: 17,
                    max_latency_tip: 18,
                    max_relay_lifetime: 19,
                    min_relay_balance: 20,
                    max_l2_fee: 21,
                },
                rail_with(0xa2, 0),
                rail_with(0, 0),
                rail_with(0, 0),
            ],
            claim_secret: 22,
        }
    }

    #[test]
    fn a_configured_rail_is_readable_by_its_id() {
        assert_eq(rail_at(two_rail_config(), 0).gate_selector, 0xa1);
        assert_eq(rail_at(two_rail_config(), 1), rail_with(0xa2, 0));
    }

    #[test(should_fail_with = "rail id out of range")]
    fn a_rail_id_past_the_last_slot_is_refused() {
        let _ = rail_at(two_rail_config(), MAX_RAILS as u8);
    }

    #[test(should_fail_with = "rail not configured")]
    fn an_empty_rail_slot_is_not_a_rail() {
        // Zero gate_selector is the empty marker, so unused slots can never be subscribed to.
        let _ = rail_at(two_rail_config(), 2);
    }

    #[test]
    fn a_rail_relays_any_call_unless_it_names_a_target() {
        assert(!rail_at(two_rail_config(), 0).relays_any_call());
        assert(rail_at(two_rail_config(), 1).relays_any_call());
    }

    #[test]
    fn the_hash_matches_the_typescript_builder() {
        // packages/sdk/test/feePaymentMethod/claimFpc/claimFpcConfig.test.ts hashes the same config.
        assert_eq(
            two_rail_config().hash(),
            0x15a3dfaa3ba2383f4781e68001534f6bcb30f4a5e1d27434bae3ff3e79bddd86,
        );
    }
}
