use aztec::protocol::{
    address::{AztecAddress, SaltedInitializationHash},
    contract_class_id::ContractClassId,
    public_keys::PublicKeys,
    traits::{Deserialize, FromField, Packable, Serialize, ToField},
};
use std::meta::derive;

pub global MAX_WHITELIST_ENTRIES: u32 = 8;

pub global KIND_EMPTY: u8 = 0;
pub global KIND_BY_ADDRESS: u8 = 1;
pub global KIND_BY_CLASS: u8 = 2;

/// One sponsorable call shape. `target` is an address (BY_ADDRESS) or a contract class id
/// (BY_CLASS -- per-instance addresses like paylink escrows or fresh accounts are unknowable at
/// deploy time, their class is not).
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
    /// serialization: xlo, xhi, ylo, yhi), the pinned sipa_user_resolution VK hash, the
    /// per-(user, day) broadcast cap, and the entrypoint's fee ceiling.
    pub sipa_broadcaster: AztecAddress,
    pub sipa_resolver_pub_key_x_lo: Field,
    pub sipa_resolver_pub_key_x_hi: Field,
    pub sipa_resolver_pub_key_y_lo: Field,
    pub sipa_resolver_pub_key_y_hi: Field,
    pub sipa_vkey_hash: Field,
    pub max_daily_broadcasts: u32,
    pub sipa_broadcast_max_fee: u128,
    /// Refill window in seconds (86400 in production; short in test deployments).
    pub refill_period: u64,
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

/// Match one call against the whitelist; returns the matched entry's max_fee. BY_CLASS entries
/// additionally require the call's target to derive from the entry's class id via `witness`.
pub fn assert_call_whitelisted(
    target_address: AztecAddress,
    selector: Field,
    witness: ClassWitness,
    config: Config,
) -> u128 {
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
                witness.derive_address() == target_address,
                "class witness does not derive the call target",
            );
            matched = true;
            matched_max_fee = entry.max_fee;
        }
    }
    assert(matched, "call not whitelisted");
    matched_max_fee
}
