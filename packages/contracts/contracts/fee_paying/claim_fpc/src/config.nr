use aztec::protocol::{
    address::{AztecAddress, SaltedInitializationHash},
    contract_class_id::ContractClassId,
    hash::poseidon2_hash_with_separator,
    public_keys::PublicKeys,
    traits::{Deserialize, FromField, Packable, Serialize, ToField},
};
use std::meta::derive;

pub global POLICY_TREE_DEPTH: u32 = 6;
pub global POLICY_TREE_LEAVES: u8 = 64;
pub global DOM_SEP__CLAIM_FPC_POLICY_LEAF: u32 = 1239;
pub global DOM_SEP__CLAIM_FPC_POLICY_NODE: u32 = 1240;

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

/// The FPC's entire configuration, fixed by the one-shot `configure` in one `PublicImmutable`
/// (WithHash-backed: a private read is ONE historical storage proof regardless of size). Changing
/// anything means deploying (and funding) a new FPC -- an unfunded FPC is inert, so deployment is
/// the update mechanism and there is no admin surface.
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
    /// Root of a fixed-depth (64-leaf) Poseidon2 tree. The canonical manifest is public and lives
    /// off-chain; each sponsored call supplies its committed entry and six-sibling inclusion path.
    pub policy_root: Field,
    /// Preimage of the secret hash oxide's skim pool attaches to every FeeJuicePortal deposit for
    /// this FPC. PUBLIC BY DESIGN (published in oxide's manifest): it gates nothing -- the message
    /// content hash already pins recipient and amount -- it only lets anyone run `refuel`.
    pub claim_secret: Field,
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

/// Merkle inclusion proof for one call against the immutable policy root.
/// `sibling_path` is bottom-up; `leaf_index` is constrained to 0..63 before its low bits choose left/right.
#[derive(Deserialize, Eq, Serialize)]
pub struct PolicyMerkleProof {
    pub entry: WhitelistEntry,
    pub leaf_index: u8,
    pub sibling_path: [Field; POLICY_TREE_DEPTH],
}

fn policy_leaf(entry: WhitelistEntry) -> Field {
    poseidon2_hash_with_separator(
        [entry.kind as Field, entry.target, entry.selector, entry.max_fee as Field],
        DOM_SEP__CLAIM_FPC_POLICY_LEAF,
    )
}

fn policy_node(left: Field, right: Field) -> Field {
    poseidon2_hash_with_separator([left, right], DOM_SEP__CLAIM_FPC_POLICY_NODE)
}

pub fn policy_merkle_root(proof: PolicyMerkleProof) -> Field {
    assert(proof.leaf_index < POLICY_TREE_LEAVES, "policy leaf index out of range");
    let mut index = proof.leaf_index;
    let mut current = policy_leaf(proof.entry);
    for level in 0..POLICY_TREE_DEPTH {
        let sibling = proof.sibling_path[level];
        let is_right = (index & 1) == 1;
        let left = if is_right { sibling } else { current };
        let right = if is_right { current } else { sibling };
        current = policy_node(left, right);
        index = index >> 1;
    }
    current
}

/// Verify one call against its committed policy leaf; returns that leaf's max_fee.
///
/// Membership binds all four fields (kind, target/class, selector, max_fee) to the root. BY_CLASS
/// entries additionally require the call's target to derive from the entry's class id via
/// `class_witness`. BY_SELF entries match calls back into the FPC itself (`this_address`) and
/// require a zero target. What a BY_SELF entry authorizes is the FPC's own code, and the function
/// it names carries `#[only_self]`, so no caller outside a dispatched batch can reach it either.
pub fn assert_call_whitelisted(
    target_address: AztecAddress,
    selector: Field,
    is_public: bool,
    class_witness: ClassWitness,
    policy_witness: PolicyMerkleProof,
    this_address: AztecAddress,
    config: Config,
) -> u128 {
    // A public call runs the function in its args_hash, not function_selector, so the
    // whitelist can't bind what it does. Every whitelisted function is private; reject public.
    assert(!is_public, "sponsored calls must be private");
    assert(
        policy_merkle_root(policy_witness) == config.policy_root,
        "invalid policy merkle proof",
    );

    let entry = policy_witness.entry;
    let derived_from_class = class_witness.derive_address();
    if entry.kind == KIND_BY_CLASS {
        assert(
            derived_from_class == target_address,
            "class witness does not derive the call target",
        );
    }
    let matched_by_address = (entry.kind == KIND_BY_ADDRESS)
        & (entry.target == target_address.to_field())
        & (entry.selector == selector);
    let matched_by_class = (entry.kind == KIND_BY_CLASS)
        & (entry.target == class_witness.class_id)
        & (entry.selector == selector);
    let matched_by_self = (entry.kind == KIND_BY_SELF)
        & (entry.target == 0)
        & (target_address == this_address)
        & (entry.selector == selector);
    let matched = matched_by_address | matched_by_class | matched_by_self;
    assert(matched, "call not whitelisted");
    entry.max_fee
}

// -- tests -------------------------------------------------------------------

global TEST_SELF: AztecAddress = AztecAddress::from_field(0xfec);

#[test]
fn whitelist_matches_a_private_call() {
    let target = AztecAddress::from_field(0x1234);
    let entry =
        WhitelistEntry { kind: KIND_BY_ADDRESS, target: 0x1234, selector: 0xabcd, max_fee: 7 };
    let policy_witness = test_policy_merkle_proof(entry);
    let fee = assert_call_whitelisted(
        target,
        0xabcd,
        false,
        test_witness(),
        policy_witness,
        TEST_SELF,
        test_config(policy_witness),
    );
    assert(fee == 7);
}

#[test(should_fail_with = "sponsored calls must be private")]
fn whitelist_rejects_a_public_call() {
    // Whitelisted (target, selector) but public: rejected, because a public call's
    // function comes from args_hash, so the selector match wouldn't bind it.
    let target = AztecAddress::from_field(0x1234);
    let entry =
        WhitelistEntry { kind: KIND_BY_ADDRESS, target: 0x1234, selector: 0xabcd, max_fee: 7 };
    let policy_witness = test_policy_merkle_proof(entry);
    let _ = assert_call_whitelisted(
        target,
        0xabcd,
        true,
        test_witness(),
        policy_witness,
        TEST_SELF,
        test_config(policy_witness),
    );
}

#[test]
fn whitelist_matches_a_self_call() {
    let entry = WhitelistEntry { kind: KIND_BY_SELF, target: 0, selector: 0xabcd, max_fee: 9 };
    let policy_witness = test_policy_merkle_proof(entry);
    let fee = assert_call_whitelisted(
        TEST_SELF,
        0xabcd,
        false,
        test_witness(),
        policy_witness,
        TEST_SELF,
        test_config(policy_witness),
    );
    assert(fee == 9);
}

#[test(should_fail_with = "call not whitelisted")]
fn self_entry_does_not_match_a_foreign_target() {
    // The selector alone must not open a foreign contract: BY_SELF binds the target to the FPC.
    let entry = WhitelistEntry { kind: KIND_BY_SELF, target: 0, selector: 0xabcd, max_fee: 9 };
    let other = AztecAddress::from_field(0x1234);
    let policy_witness = test_policy_merkle_proof(entry);
    let _ = assert_call_whitelisted(
        other,
        0xabcd,
        false,
        test_witness(),
        policy_witness,
        TEST_SELF,
        test_config(policy_witness),
    );
}

#[test(should_fail_with = "call not whitelisted")]
fn self_entry_with_a_nonzero_target_fails_closed() {
    let entry = WhitelistEntry { kind: KIND_BY_SELF, target: 0x1234, selector: 0xabcd, max_fee: 9 };
    let policy_witness = test_policy_merkle_proof(entry);
    let _ = assert_call_whitelisted(
        TEST_SELF,
        0xabcd,
        false,
        test_witness(),
        policy_witness,
        TEST_SELF,
        test_config(policy_witness),
    );
}

#[test(should_fail_with = "call not whitelisted")]
fn a_self_call_needs_its_own_entry() {
    // A BY_ADDRESS entry for some other contract must not let a call into the FPC through.
    let entry =
        WhitelistEntry { kind: KIND_BY_ADDRESS, target: 0x1234, selector: 0xabcd, max_fee: 7 };
    let policy_witness = test_policy_merkle_proof(entry);
    let _ = assert_call_whitelisted(
        TEST_SELF,
        0xabcd,
        false,
        test_witness(),
        policy_witness,
        TEST_SELF,
        test_config(policy_witness),
    );
}

#[test(should_fail_with = "invalid policy merkle proof")]
fn policy_merkle_proof_cannot_change_a_committed_fee() {
    let target = AztecAddress::from_field(0x1234);
    let entry =
        WhitelistEntry { kind: KIND_BY_ADDRESS, target: 0x1234, selector: 0xabcd, max_fee: 7 };
    let committed = test_policy_merkle_proof(entry);
    let changed = test_policy_merkle_proof(
        WhitelistEntry { kind: KIND_BY_ADDRESS, target: 0x1234, selector: 0xabcd, max_fee: 8 },
    );
    let _ = assert_call_whitelisted(
        target,
        0xabcd,
        false,
        test_witness(),
        changed,
        TEST_SELF,
        test_config(committed),
    );
}

#[test(should_fail_with = "policy leaf index out of range")]
fn policy_merkle_proof_rejects_an_index_outside_the_fixed_tree() {
    let entry =
        WhitelistEntry { kind: KIND_BY_ADDRESS, target: 0x1234, selector: 0xabcd, max_fee: 7 };
    let mut policy_witness = test_policy_merkle_proof(entry);
    policy_witness.leaf_index = POLICY_TREE_LEAVES;
    let _ = policy_merkle_root(policy_witness);
}

#[test]
fn policy_root_matches_typescript_builder() {
    // packages/sdk/test/feePaymentMethod/claimFpcPolicy.test.ts: the second leaf in its three-entry
    // policy, padded with 61 canonical empty leaves. This catches separator, field-order,
    // padding, index-bit, and sibling-order drift across the ABI boundary.
    let witness = PolicyMerkleProof {
        entry: WhitelistEntry { kind: KIND_BY_CLASS, target: 0x102, selector: 0x202, max_fee: 12 },
        leaf_index: 1,
        sibling_path: [
            0x257857454af9dde5f54aa0307948d0d1d6f41c92cee16c7a8599979d5b0abe8c,
            0x2de03ff10a62c8347db7e10667b34a35aebd608f98ebf46ba191bb15c4b0aaea,
            0x01a8d53d1fa97e760f19ea8385a777d2660b3615412ce4c381cfd562a89b7889,
            0x04f2429580a6148ef625520387e38373d6e7e09380f5ca9ce73288ab98e05b45,
            0x17645d95165a7995e5ad1c0771d685fa8f2575e20c6fcfc7729628b44e0e2682,
            0x1e6930d6c22422844f4a3988a2f8744e5179efdc4e13e5acb82cf4c5a16d2c41,
        ],
    };
    assert(
        policy_merkle_root(witness)
            == 0x137155a814cbe1b4698468c4f8df80a01e5788e2f7ffa6f0fec1d7b8978f1fdd,
    );
}

fn test_witness() -> ClassWitness {
    ClassWitness { class_id: 0, salted_initialization_hash: 0, public_keys: PublicKeys::default() }
}

fn test_policy_merkle_proof(entry: WhitelistEntry) -> PolicyMerkleProof {
    PolicyMerkleProof { entry, leaf_index: 0, sibling_path: [0; POLICY_TREE_DEPTH] }
}

fn test_config(policy_witness: PolicyMerkleProof) -> Config {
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
        policy_root: policy_merkle_root(policy_witness),
        claim_secret: 0,
    }
}
