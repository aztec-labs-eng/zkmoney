use aztec::protocol::{
    address::{AztecAddress, SaltedInitializationHash},
    contract_class_id::ContractClassId,
    public_keys::PublicKeys,
    traits::{Deserialize, FromField, Packable, Serialize, ToField},
};
use std::meta::derive;

pub global MAX_WHITELIST_ENTRIES: u32 = 9;

pub global KIND_EMPTY: u8 = 0;
pub global KIND_BY_ADDRESS: u8 = 1;
pub global KIND_BY_CLASS: u8 = 2;
pub global KIND_BY_SELF: u8 = 3;

/// One sponsorable call shape. `target` is an address (BY_ADDRESS), a contract class id
/// (BY_CLASS -- per-instance addresses like paylink escrows or fresh accounts are unknowable at
/// deploy time, their class is not), or unused and zero (BY_SELF -- the FPC's own `#[only_self]`
/// functions, where the target is the FPC address by definition).
///
/// `max_fee` is the call's MARGINAL fee budget; a batch's cap is the entrypoint overhead
/// (`gas.nr`, priced at the config's fee-per-gas) plus the sum over its calls, so multi-call batches
/// pay that overhead once. Values come from differencing measured whole sponsored txs, priced at the
/// same fee-per-gas -- see the gas table in the deploy config.
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct WhitelistEntry {
    pub kind: u8,
    pub target: Field,
    pub selector: Field,
    pub max_fee: u128,
}

/// The FPC's entire configuration, fixed at deployment in one `PublicImmutable` (WithHash-backed:
/// a private read is ONE historical storage proof regardless of size). Changing anything means
/// deploying (and funding) a new FPC -- an unfunded FPC is inert, so deployment is the update
/// mechanism and there is no admin surface.
#[derive(Deserialize, Eq, Packable, Serialize)]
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
    /// Per-user sponsored tx allowance per refill window. The SubscriptionNote carries the
    /// remaining uses and refills to this cap once `refill_period` seconds of chain time have
    /// passed since its last refill (see notes.nr).
    pub max_daily_tx: u32,
    /// SIPA self-broadcast (`broadcast_sipa_with_proof`): the SIPABroadcaster to dispatch to, the
    /// resolver pubkey the resolution proof must target (limb order matches the circuit's K1Point
    /// serialization: xlo, xhi, ylo, yhi), and the pinned sipa_user_resolution VK hash. A zero vkey
    /// hash rejects every proof; the fee ceiling is the BY_SELF whitelist entry's, and volume is
    /// gated by the shared SubscriptionNote (`max_daily_tx`).
    pub sipa_broadcaster: AztecAddress,
    pub sipa_resolver_pub_key_x_lo: Field,
    pub sipa_resolver_pub_key_x_hi: Field,
    pub sipa_resolver_pub_key_y_lo: Field,
    pub sipa_resolver_pub_key_y_hi: Field,
    pub sipa_vkey_hash: Field,
    /// Refill window in seconds (86400 in production; short in test deployments).
    pub refill_period: u64,
    /// The price this FPC sponsors at, per gas dimension -- the single fee decision a deploy makes.
    /// The circuit prices its own `CLAIM_FPC_OVERHEAD_GAS` (gas.nr) at these, and every entry's
    /// `max_fee` is that call's marginal gas priced the same way. A network base fee above them
    /// stops sponsorship until it falls back or a new FPC is deployed.
    pub max_fee_per_da_gas: u128,
    pub max_fee_per_l2_gas: u128,
    pub entries: [WhitelistEntry; MAX_WHITELIST_ENTRIES],
}

/// Address-derivation witness for a BY_CLASS whitelist match: proves the call's target address is
/// an instance of the whitelisted class.
#[derive(Deserialize, Eq, Serialize)]
pub struct ClassWitness {
    pub class_id: Field,
    pub salted_initialization_hash: Field,
    pub public_keys: PublicKeys,
}

impl ClassWitness {
    pub fn derive_address(self) -> AztecAddress {
        AztecAddress::compute_from_class_id(
            ContractClassId::from_field(self.class_id),
            SaltedInitializationHash::from_field(self.salted_initialization_hash),
            self.public_keys,
        )
    }
}

/// Match one call against the whitelist; returns the matched entry's max_fee.
///
/// BY_CLASS entries additionally require the call's target to derive from the entry's class id via
/// `witness`. BY_SELF entries match calls back into the FPC itself (`this_address`) and ignore
/// `entry.target`, which must be zero -- a non-zero one simply never matches, so a mis-built config
/// fails closed. A BY_SELF entry authorizes the FPC's own code: each named function is either
/// `#[only_self]` (reachable only inside a dispatched batch) or intentionally permissionless
/// (`claim_fee_juice`, whose recipient and secret are fixed so an outside caller can redirect nothing).
pub fn assert_call_whitelisted(
    target_address: AztecAddress,
    selector: Field,
    is_public: bool,
    witness: ClassWitness,
    this_address: AztecAddress,
    config: Config,
) -> u128 {
    // A public call runs the function in its args_hash, not function_selector, so the
    // whitelist can't bind what it does. Every whitelisted function is private; reject public.
    assert(!is_public, "sponsored calls must be private");
    // Hoisted: the derivation does not depend on the entry, and a conditional in Noir still
    // constrains its body -- inside the loop this cost MAX_WHITELIST_ENTRIES address computations
    // per call instead of one.
    let derived_from_class = witness.derive_address();
    let mut matched = false;
    let mut matched_max_fee: u128 = 0;
    for i in 0..MAX_WHITELIST_ENTRIES {
        let entry = config.entries[i];
        if (entry.kind == KIND_BY_ADDRESS)
            & (entry.target == target_address.to_field())
            & (entry.selector == selector)
            & !matched {
            matched = true;
            matched_max_fee = entry.max_fee;
        }
        if (entry.kind == KIND_BY_CLASS)
            & (entry.target == witness.class_id)
            & (entry.selector == selector)
            & !matched {
            assert(
                derived_from_class == target_address,
                "class witness does not derive the call target",
            );
            matched = true;
            matched_max_fee = entry.max_fee;
        }
        if (entry.kind == KIND_BY_SELF)
            & (entry.target == 0)
            & (target_address == this_address)
            & (entry.selector == selector)
            & !matched {
            matched = true;
            matched_max_fee = entry.max_fee;
        }
    }
    assert(matched, "call not whitelisted");
    matched_max_fee
}

// -- tests -------------------------------------------------------------------

global TEST_SELF: AztecAddress = AztecAddress::from_field(0xfec);

#[test]
fn whitelist_matches_a_private_call() {
    let target = AztecAddress::from_field(0x1234);
    let entry = WhitelistEntry { kind: KIND_BY_ADDRESS, target: 0x1234, selector: 0xabcd, max_fee: 7 };
    let fee =
        assert_call_whitelisted(target, 0xabcd, false, test_witness(), TEST_SELF, test_config(entry));
    assert(fee == 7);
}

#[test(should_fail_with = "sponsored calls must be private")]
fn whitelist_rejects_a_public_call() {
    // Whitelisted (target, selector) but public: rejected, because a public call's
    // function comes from args_hash, so the selector match wouldn't bind it.
    let target = AztecAddress::from_field(0x1234);
    let entry = WhitelistEntry { kind: KIND_BY_ADDRESS, target: 0x1234, selector: 0xabcd, max_fee: 7 };
    let _ =
        assert_call_whitelisted(target, 0xabcd, true, test_witness(), TEST_SELF, test_config(entry));
}

#[test]
fn whitelist_matches_a_self_call() {
    let entry = WhitelistEntry { kind: KIND_BY_SELF, target: 0, selector: 0xabcd, max_fee: 9 };
    let fee =
        assert_call_whitelisted(TEST_SELF, 0xabcd, false, test_witness(), TEST_SELF, test_config(entry));
    assert(fee == 9);
}

#[test(should_fail_with = "call not whitelisted")]
fn self_entry_does_not_match_a_foreign_target() {
    // The selector alone must not open a foreign contract: BY_SELF binds the target to the FPC.
    let entry = WhitelistEntry { kind: KIND_BY_SELF, target: 0, selector: 0xabcd, max_fee: 9 };
    let other = AztecAddress::from_field(0x1234);
    let _ =
        assert_call_whitelisted(other, 0xabcd, false, test_witness(), TEST_SELF, test_config(entry));
}

#[test(should_fail_with = "call not whitelisted")]
fn self_entry_with_a_nonzero_target_fails_closed() {
    let entry = WhitelistEntry { kind: KIND_BY_SELF, target: 0x1234, selector: 0xabcd, max_fee: 9 };
    let _ =
        assert_call_whitelisted(TEST_SELF, 0xabcd, false, test_witness(), TEST_SELF, test_config(entry));
}

#[test(should_fail_with = "call not whitelisted")]
fn a_self_call_needs_its_own_entry() {
    // A BY_ADDRESS entry for some other contract must not let a call into the FPC through.
    let entry = WhitelistEntry { kind: KIND_BY_ADDRESS, target: 0x1234, selector: 0xabcd, max_fee: 7 };
    let _ =
        assert_call_whitelisted(TEST_SELF, 0xabcd, false, test_witness(), TEST_SELF, test_config(entry));
}

fn test_witness() -> ClassWitness {
    ClassWitness { class_id: 0, salted_initialization_hash: 0, public_keys: PublicKeys::default() }
}

fn test_config(entry: WhitelistEntry) -> Config {
    let mut entries = [
        WhitelistEntry { kind: KIND_EMPTY, target: 0, selector: 0, max_fee: 0 };
             MAX_WHITELIST_ENTRIES
    ];
    entries[0] = entry;
    Config {
        domain_owner_pub_key_x_hi: 0,
        domain_owner_pub_key_x_lo: 0,
        domain_owner_pub_key_y_hi: 0,
        domain_owner_pub_key_y_lo: 0,
        registry_domain_separator_hi: 0,
        registry_domain_separator_lo: 0,
        factory_address: 0,
        implementation_address: 0,
        max_daily_tx: 0,
        sipa_broadcaster: AztecAddress::from_field(0),
        sipa_resolver_pub_key_x_lo: 0,
        sipa_resolver_pub_key_x_hi: 0,
        sipa_resolver_pub_key_y_lo: 0,
        sipa_resolver_pub_key_y_hi: 0,
        sipa_vkey_hash: 0,
        refill_period: 0,
        max_fee_per_da_gas: 0,
        max_fee_per_l2_gas: 0,
        entries,
    }
}
