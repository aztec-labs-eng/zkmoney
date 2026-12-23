use aztec::protocol::{
    address::{AztecAddress, EthAddress, SaltedInitializationHash},
    constants::DOM_SEP__PUBLIC_CALLDATA,
    contract_class_id::ContractClassId,
    hash::{poseidon2_hash_subarray, poseidon2_hash_with_separator},
    public_keys::PublicKeys,
    traits::{Deserialize, FromField, Packable, Serialize, ToField},
};
use std::meta::derive;

/// Longest public calldata a sponsored call may carry: the selector plus 15 argument fields. The
/// bound exists because the circuit has to hold the whole preimage to bind the selector (below);
/// private legs are unaffected, since only their args HASH rides the batch.
pub global MAX_PUBLIC_CALLDATA_FIELDS: u32 = 16;

pub global POLICY_TREE_DEPTH: u32 = 6;
pub global POLICY_TREE_LEAVES: u8 = 64;
pub global DOM_SEP__CLAIM_FPC_POLICY_LEAF: u32 = 1239;
pub global DOM_SEP__CLAIM_FPC_POLICY_NODE: u32 = 1240;

pub global KIND_BY_ADDRESS: u8 = 1;
pub global KIND_BY_CLASS: u8 = 2;
pub global KIND_BY_SELF: u8 = 3;
pub global KIND_BY_ANY: u8 = 4;
pub global KIND_RELAY: u8 = 5;

/// One leaf of a rail's policy.
///
/// Four kinds name an L2 call a batch may dispatch:
/// - `BY_ADDRESS`: the function `selector` of the contract at `target`.
/// - `BY_CLASS`: the function `selector` of any instance of the class `target`. Per-instance addresses, such as
///   paylink escrows and fresh accounts, are not known at deploy time. Their class is.
/// - `BY_SELF`: the function `selector` of this contract, which returns a `Charge` (gate.nr). `target` is zero.
/// - `BY_ANY`: any call to another contract. `target` and `selector` are zero.
///
/// A call into this contract matches only a `BY_SELF` entry, so every such call is charged. A call to the relay
/// ledger matches only a `BY_ADDRESS` entry: a request sent straight to the ledger would cost this contract's
/// balance and no allowance.
///
/// `RELAY` names an L1 call a batch may ask the ledger to relay: the function `selector` of the L1 contract `target`,
/// with a gas limit of at most `max_gas_limit`. Nothing else of the L1 call is checked, so name only a function that
/// checks its own arguments. `max_gas_limit` is zero for the other kinds.
///
/// A policy with a `BY_ANY` entry sponsors openly. Fee juice cannot be transferred and user assets stay behind
/// their own authorization, so the allowance bounds the only exposure, which is wasted gas.
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct WhitelistEntry {
    pub kind: u8,
    pub target: Field,
    pub selector: Field,
    pub max_gas_limit: u64,
}

/// Rail slots a deployment can carry. A deployment names as many as it needs and leaves the rest
/// empty; the count is fixed because the config is one `PublicImmutable` of fixed layout.
pub global MAX_RAILS: u32 = 4;

/// The `gate_selector` of a rail no one can subscribe on: its notes arrive by `gift_voucher` alone.
/// Nonzero, so the slot counts as configured, and no function's selector, so `subscribe` refuses
/// the rail before calling anything. Mirrored by `CLAIM_FPC_GATE_NONE` in the sdk.
pub global GATE_NONE: Field = 1;

/// One sponsorship rail: the gate that admits a user, the policy that bounds what their batches carry, the
/// allowance they spend, and the caps on the relays they request. Rails are independent: a user can hold an
/// allowance on several, and each gate answers only for its own.
///
/// `gate_selector` names an `#[only_self]` private function of this contract that returns a `GateReceipt`
/// (gate.nr). Zero marks an empty slot, and `GATE_NONE` a rail entered by gift alone.
///
/// `allowance` is the AZTEC a user spends per `refill_period`, in seconds. A period of zero never refills, and a
/// note on such a rail pays for one batch (allowance.nr).
///
/// A relayer is paid the gas it spent at up to `max_aztec_per_gas`, of which up to `max_priority_aztec_per_gas` is
/// its priority fee, and keeps the tips on top. So the tip caps bound what a user who relays their own request
/// takes out of an allowance per request.
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct Rail {
    pub gate_selector: Field,
    pub policy_root: Field,
    pub allowance: u128,
    pub refill_period: u64,
    pub max_aztec_per_gas: u128,
    pub max_priority_aztec_per_gas: u128,
    pub max_relay_tip: u128,
    pub max_latency_tip: u128,
}

/// The rail `rail_id` names. Both asserts are the fail-closed boundary of every entrypoint: a
/// deployment's rails are exactly the non-empty slots its config was configured with.
pub fn rail_at(config: Config, rail_id: u8) -> Rail {
    assert((rail_id as u32) < MAX_RAILS, "rail id out of range");
    let rail = config.rails[rail_id as u32];
    assert(rail.gate_selector != 0, "rail not configured");
    rail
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
    /// The rails this deployment offers, indexed by the `rail_id` its entrypoints take. Each root
    /// is a fixed-depth (64-leaf) Poseidon2 tree whose canonical manifest is public and lives
    /// off-chain; each sponsored call supplies its committed entry and six-sibling inclusion path.
    pub rails: [Rail; MAX_RAILS],
    /// Preimage of the secret hash the FPC funder attaches to every FeeJuicePortal deposit for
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

/// Merkle inclusion proof for one entry against the immutable policy root.
/// `sibling_path` is bottom-up; `leaf_index` is constrained to 0..63 before its low bits choose left/right.
#[derive(Deserialize, Eq, Serialize)]
pub struct PolicyMerkleProof {
    pub entry: WhitelistEntry,
    pub leaf_index: u8,
    pub sibling_path: [Field; POLICY_TREE_DEPTH],
}

fn policy_leaf(entry: WhitelistEntry) -> Field {
    poseidon2_hash_with_separator(
        [entry.kind as Field, entry.target, entry.selector, entry.max_gas_limit as Field],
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

/// The function a call actually runs, as a selector the policy can bind.
///
/// A PRIVATE call runs `function_selector` -- the protocol dispatches on it. A PUBLIC call does not:
/// it is enqueued with a CALLDATA HASH, and the target's `public_dispatch` reads the function from
/// the calldata's FIRST FIELD, so `function_selector` is decorative there. A caller could name a
/// committed selector and have something else execute.
///
/// So for a public call the selector is taken from the calldata itself, and the calldata is bound to
/// the hash being dispatched: `hash_calldata_array` is
/// `poseidon2_hash_with_separator(calldata, DOM_SEP__PUBLIC_CALLDATA)`, which for a `len`-field
/// preimage equals `poseidon2_hash_subarray` over `[separator, ...calldata]` at `len + 1` (pinned by
/// `subarray_hash_reproduces_the_protocol_calldata_hash` below). The preimage is a witness the
/// caller supplies; substituting a different one changes the hash, and the hash is what executes.
pub fn bound_selector(
    call_selector: Field,
    is_public: bool,
    calldata: [Field; MAX_PUBLIC_CALLDATA_FIELDS],
    calldata_len: u32,
    calldata_hash: Field,
) -> Field {
    if is_public {
        assert(calldata_len > 0, "public calldata must carry its selector");
        assert(calldata_len <= MAX_PUBLIC_CALLDATA_FIELDS, "public calldata too long to sponsor");
        let mut with_separator: [Field; MAX_PUBLIC_CALLDATA_FIELDS + 1] =
            [0; MAX_PUBLIC_CALLDATA_FIELDS + 1];
        with_separator[0] = DOM_SEP__PUBLIC_CALLDATA as Field;
        for i in 0..MAX_PUBLIC_CALLDATA_FIELDS {
            with_separator[i + 1] = calldata[i];
        }
        assert(
            poseidon2_hash_subarray(with_separator, calldata_len + 1) == calldata_hash,
            "public calldata does not hash to the dispatched call",
        );
        calldata[0]
    } else {
        call_selector
    }
}

/// Verifies one L2 call against the leaf `policy_root` commits, and returns whether the call returns a `Charge`,
/// which is so exactly when it matched a `BY_SELF` entry. `policy_root` is the rail's, so a leaf of another rail
/// proves nothing here.
///
/// `selector` is the call's BOUND selector (`bound_selector`), so a public call is matched by the function its
/// calldata runs. A `BY_SELF` entry matches only a private call, because only a private call returns to its caller.
/// `WhitelistEntry` says which kind matches which target.
pub fn assert_call_whitelisted(
    target_address: AztecAddress,
    selector: Field,
    is_public: bool,
    class_witness: ClassWitness,
    policy_witness: PolicyMerkleProof,
    this_address: AztecAddress,
    relay_ledger: AztecAddress,
    policy_root: Field,
) -> bool {
    assert(policy_merkle_root(policy_witness) == policy_root, "invalid policy merkle proof");

    let entry = policy_witness.entry;
    let derived_from_class = class_witness.derive_address();
    if entry.kind == KIND_BY_CLASS {
        assert(
            derived_from_class == target_address,
            "class witness does not derive the call target",
        );
    }
    let to_self = target_address == this_address;
    let to_ledger = target_address == relay_ledger;
    let matched_by_address = (entry.kind == KIND_BY_ADDRESS)
        & (entry.target == target_address.to_field())
        & (entry.selector == selector)
        & !to_self;
    let matched_by_class = (entry.kind == KIND_BY_CLASS)
        & (entry.target == class_witness.class_id)
        & (entry.selector == selector)
        & !to_self
        & !to_ledger;
    let matched_by_self = (entry.kind == KIND_BY_SELF)
        & (entry.target == 0)
        & (entry.selector == selector)
        & to_self
        & !is_public;
    let matched_by_any = (entry.kind == KIND_BY_ANY)
        & (entry.target == 0)
        & (entry.selector == 0)
        & !to_self
        & !to_ledger;
    assert(
        matched_by_address | matched_by_class | matched_by_self | matched_by_any,
        "call not whitelisted",
    );
    matched_by_self
}

/// The most gas a relay of the function `selector` of the L1 contract `target` may ask for, from the `RELAY` leaf
/// that `policy_root` commits for it.
pub fn relay_gas_cap(
    target: EthAddress,
    selector: u32,
    policy_witness: PolicyMerkleProof,
    policy_root: Field,
) -> u64 {
    assert(policy_merkle_root(policy_witness) == policy_root, "invalid policy merkle proof");
    let entry = policy_witness.entry;
    assert(
        (entry.kind == KIND_RELAY)
            & (entry.target == target.to_field())
            & (entry.selector == selector as Field),
        "relay not whitelisted",
    );
    entry.max_gas_limit
}

// -- tests -------------------------------------------------------------------

global TEST_SELF: AztecAddress = AztecAddress::from_field(0xfec);
global TEST_LEDGER: AztecAddress = AztecAddress::from_field(0x1ed);
global TEST_TARGET: AztecAddress = AztecAddress::from_field(0x1234);

fn entry_of(kind: u8, target: Field, selector: Field) -> WhitelistEntry {
    WhitelistEntry { kind, target, selector, max_gas_limit: 0 }
}

/// Whether a private call to `selector` of `target` matches `entry`, and is charged.
fn matches(entry: WhitelistEntry, target: AztecAddress, selector: Field) -> bool {
    matches_call(entry, target, selector, false)
}

fn matches_call(
    entry: WhitelistEntry,
    target: AztecAddress,
    selector: Field,
    is_public: bool,
) -> bool {
    let policy_witness = test_policy_merkle_proof(entry);
    assert_call_whitelisted(
        target,
        selector,
        is_public,
        test_witness(),
        policy_witness,
        TEST_SELF,
        TEST_LEDGER,
        policy_merkle_root(policy_witness),
    )
}

#[test]
fn an_address_entry_matches_its_function_and_is_not_charged() {
    assert(!matches(entry_of(KIND_BY_ADDRESS, 0x1234, 0xabcd), TEST_TARGET, 0xabcd));
}

#[test(should_fail_with = "call not whitelisted")]
fn an_address_entry_does_not_match_another_selector() {
    let _ = matches(entry_of(KIND_BY_ADDRESS, 0x1234, 0xabcd), TEST_TARGET, 0xabce);
}

#[test(should_fail_with = "call not whitelisted")]
fn an_address_entry_does_not_match_another_target() {
    let _ = matches(
        entry_of(KIND_BY_ADDRESS, 0x1234, 0xabcd),
        AztecAddress::from_field(0x1235),
        0xabcd,
    );
}

#[test]
fn an_address_entry_matches_the_ledger() {
    // How a batch credits this contract's relay balance.
    assert(!matches(entry_of(KIND_BY_ADDRESS, 0x1ed, 0xabcd), TEST_LEDGER, 0xabcd));
}

#[test(should_fail_with = "call not whitelisted")]
fn an_address_entry_does_not_match_this_contract() {
    // It would dispatch a charged function without reading its charge.
    let _ = matches(entry_of(KIND_BY_ADDRESS, 0xfec, 0xabcd), TEST_SELF, 0xabcd);
}

#[test]
fn a_self_entry_matches_its_function_and_is_charged() {
    assert(matches(entry_of(KIND_BY_SELF, 0, 0xabcd), TEST_SELF, 0xabcd));
}

#[test(should_fail_with = "call not whitelisted")]
fn a_self_entry_does_not_match_another_selector() {
    let _ = matches(entry_of(KIND_BY_SELF, 0, 0xabcd), TEST_SELF, 0xabce);
}

#[test(should_fail_with = "call not whitelisted")]
fn a_self_entry_does_not_match_a_foreign_target() {
    // The selector alone must not open a foreign contract: BY_SELF binds the target to the FPC.
    let _ = matches(entry_of(KIND_BY_SELF, 0, 0xabcd), TEST_TARGET, 0xabcd);
}

#[test(should_fail_with = "call not whitelisted")]
fn a_self_entry_with_a_nonzero_target_fails_closed() {
    let _ = matches(entry_of(KIND_BY_SELF, 0x1234, 0xabcd), TEST_SELF, 0xabcd);
}

#[test(should_fail_with = "call not whitelisted")]
fn a_self_entry_does_not_match_a_public_call() {
    // A public call returns nothing to its caller, so it has no charge to read.
    let calldata: [Field; 1] = [0xabcd];
    let dispatched = poseidon2_hash_with_separator(calldata, DOM_SEP__PUBLIC_CALLDATA);
    let mut padded: [Field; MAX_PUBLIC_CALLDATA_FIELDS] = [0; MAX_PUBLIC_CALLDATA_FIELDS];
    padded[0] = 0xabcd;
    let _ = matches_call(
        entry_of(KIND_BY_SELF, 0, 0xabcd),
        TEST_SELF,
        bound_selector(0xabcd, true, padded, 1, dispatched),
        true,
    );
}

#[test]
fn an_any_entry_matches_any_foreign_call_and_is_not_charged() {
    assert(!matches(entry_of(KIND_BY_ANY, 0, 0), TEST_TARGET, 0xabcd));
    assert(!matches_call(entry_of(KIND_BY_ANY, 0, 0), TEST_TARGET, 0xabcd, true));
}

#[test(should_fail_with = "call not whitelisted")]
fn an_any_entry_does_not_match_this_contract() {
    // Otherwise an open rail would dispatch a relay or a gift without reading its charge.
    let _ = matches(entry_of(KIND_BY_ANY, 0, 0), TEST_SELF, 0xabcd);
}

#[test(should_fail_with = "call not whitelisted")]
fn an_any_entry_does_not_match_the_ledger() {
    // Otherwise an open rail would request relays that cost no allowance.
    let _ = matches(entry_of(KIND_BY_ANY, 0, 0), TEST_LEDGER, 0xabcd);
}

#[test(should_fail_with = "call not whitelisted")]
fn an_any_entry_with_a_nonzero_target_fails_closed() {
    let _ = matches(entry_of(KIND_BY_ANY, 0x1234, 0), TEST_TARGET, 0xabcd);
}

#[test(should_fail_with = "call not whitelisted")]
fn an_any_entry_with_a_nonzero_selector_fails_closed() {
    // Zero selector is what keeps a BY_ANY leaf from doubling as a wildcard-target entry.
    let _ = matches(entry_of(KIND_BY_ANY, 0, 0xabcd), TEST_TARGET, 0xabcd);
}

#[test(should_fail_with = "class witness does not derive the call target")]
fn a_class_entry_needs_a_witness_that_derives_the_target() {
    let _ = matches(entry_of(KIND_BY_CLASS, 0, 0xabcd), TEST_TARGET, 0xabcd);
}

#[test]
fn a_class_entry_matches_an_instance_of_its_class() {
    let witness = ClassWitness {
        class_id: 0x777,
        salted_initialization_hash: 0x888,
        public_keys: PublicKeys::default(),
    };
    let entry = entry_of(KIND_BY_CLASS, 0x777, 0xabcd);
    let policy_witness = test_policy_merkle_proof(entry);
    let charged = assert_call_whitelisted(
        witness.derive_address(),
        0xabcd,
        false,
        witness,
        policy_witness,
        TEST_SELF,
        TEST_LEDGER,
        policy_merkle_root(policy_witness),
    );
    assert(!charged);
}

#[test(should_fail_with = "call not whitelisted")]
fn a_class_entry_does_not_match_the_ledger() {
    let witness = ClassWitness {
        class_id: 0x777,
        salted_initialization_hash: 0x888,
        public_keys: PublicKeys::default(),
    };
    let entry = entry_of(KIND_BY_CLASS, 0x777, 0xabcd);
    let policy_witness = test_policy_merkle_proof(entry);
    // The ledger is whatever address the config names, here the instance itself.
    let _ = assert_call_whitelisted(
        witness.derive_address(),
        0xabcd,
        false,
        witness,
        policy_witness,
        TEST_SELF,
        witness.derive_address(),
        policy_merkle_root(policy_witness),
    );
}

#[test(should_fail_with = "call not whitelisted")]
fn a_relay_entry_matches_no_l2_call() {
    // Its target is an L1 address. A call to the L2 address with the same value must not pass on it.
    let entry = WhitelistEntry {
        kind: KIND_RELAY,
        target: 0x1234,
        selector: 0xabcd,
        max_gas_limit: 300_000,
    };
    let _ = matches(entry, TEST_TARGET, 0xabcd);
}

fn relay_entry() -> WhitelistEntry {
    WhitelistEntry { kind: KIND_RELAY, target: 0x5001, selector: 0xdeadbeef, max_gas_limit: 300_000 }
}

fn gas_cap_of(entry: WhitelistEntry, target: Field, selector: u32) -> u64 {
    let policy_witness = test_policy_merkle_proof(entry);
    relay_gas_cap(
        EthAddress::from_field(target),
        selector,
        policy_witness,
        policy_merkle_root(policy_witness),
    )
}

#[test]
fn a_relay_entry_gives_the_gas_cap_of_its_l1_function() {
    assert_eq(gas_cap_of(relay_entry(), 0x5001, 0xdeadbeef), 300_000);
}

#[test(should_fail_with = "relay not whitelisted")]
fn a_relay_entry_does_not_cover_another_l1_selector() {
    let _ = gas_cap_of(relay_entry(), 0x5001, 0xdeadbeee);
}

#[test(should_fail_with = "relay not whitelisted")]
fn a_relay_entry_does_not_cover_another_l1_target() {
    let _ = gas_cap_of(relay_entry(), 0x5002, 0xdeadbeef);
}

#[test(should_fail_with = "relay not whitelisted")]
fn an_l2_entry_covers_no_relay() {
    // An open rail's BY_ANY leaf must not open every L1 call too.
    let _ = gas_cap_of(entry_of(KIND_BY_ANY, 0, 0), 0, 0);
}

#[test(should_fail_with = "relay not whitelisted")]
fn an_address_entry_with_the_same_values_covers_no_relay() {
    let _ = gas_cap_of(entry_of(KIND_BY_ADDRESS, 0x5001, 0xdeadbeef), 0x5001, 0xdeadbeef);
}

#[test(should_fail_with = "invalid policy merkle proof")]
fn a_relay_proof_cannot_raise_a_committed_gas_cap() {
    let committed = test_policy_merkle_proof(relay_entry());
    let mut raised = relay_entry();
    raised.max_gas_limit = 300_001;
    let _ = relay_gas_cap(
        EthAddress::from_field(0x5001),
        0xdeadbeef,
        test_policy_merkle_proof(raised),
        policy_merkle_root(committed),
    );
}

#[test(should_fail_with = "policy leaf index out of range")]
fn policy_merkle_proof_rejects_an_index_outside_the_fixed_tree() {
    let mut policy_witness = test_policy_merkle_proof(entry_of(KIND_BY_ADDRESS, 0x1234, 0xabcd));
    policy_witness.leaf_index = POLICY_TREE_LEAVES;
    let _ = policy_merkle_root(policy_witness);
}

#[test]
fn policy_root_matches_typescript_builder() {
    // packages/sdk/test/feePaymentMethod/claimFpc/claimFpcPolicy.test.ts: the second leaf in its four-entry
    // policy, padded with 60 canonical empty leaves. This catches separator, field-order, padding, index-bit,
    // and sibling-order drift across the ABI boundary.
    let witness = PolicyMerkleProof {
        entry: WhitelistEntry {
            kind: KIND_RELAY,
            target: 0x102,
            selector: 0x202,
            max_gas_limit: 12,
        },
        leaf_index: 1,
        sibling_path: [
            0x146b036c2df2d9521ffea2b656c2a4870d69227b54e78866c7236ac121876dfb,
            0x1e7427a26bd997daa7fbc657cd320bd3ea349253c87114dd68b73f8318080dd9,
            0x01a8d53d1fa97e760f19ea8385a777d2660b3615412ce4c381cfd562a89b7889,
            0x04f2429580a6148ef625520387e38373d6e7e09380f5ca9ce73288ab98e05b45,
            0x17645d95165a7995e5ad1c0771d685fa8f2575e20c6fcfc7729628b44e0e2682,
            0x1e6930d6c22422844f4a3988a2f8744e5179efdc4e13e5acb82cf4c5a16d2c41,
        ],
    };
    assert(
        policy_merkle_root(witness)
            == 0x19961c557fd0aa1ceab260ff0915d8f70aa11569c8a4c6c1d6ce8ef72ce2c5a4,
    );
}

#[test]
fn subarray_hash_reproduces_the_protocol_calldata_hash() {
    // `bound_selector`'s equality check only binds the calldata if this holds: the padded
    // separator-prefixed subarray hash IS `hash_calldata_array` for the same preimage.
    let calldata: [Field; 3] = [0xabcd, 11, 22];
    let dispatched = poseidon2_hash_with_separator(calldata, DOM_SEP__PUBLIC_CALLDATA);
    let mut padded: [Field; MAX_PUBLIC_CALLDATA_FIELDS] = [0; MAX_PUBLIC_CALLDATA_FIELDS];
    for i in 0..3 {
        padded[i] = calldata[i];
    }
    assert(bound_selector(0xdead, true, padded, 3, dispatched) == 0xabcd);
}

#[test]
fn a_private_call_is_bound_by_its_function_selector() {
    let empty: [Field; MAX_PUBLIC_CALLDATA_FIELDS] = [0; MAX_PUBLIC_CALLDATA_FIELDS];
    assert(bound_selector(0xabcd, false, empty, 0, 0) == 0xabcd);
}

#[test(should_fail_with = "public calldata does not hash to the dispatched call")]
fn a_public_call_cannot_claim_a_selector_its_calldata_does_not_run() {
    // THE attack: name a committed selector in `function_selector`, then dispatch calldata whose
    // first field runs something else. The calldata the FPC binds is the one that executes, so the
    // substituted preimage no longer hashes to it.
    let executed: [Field; 3] = [0xbeef, 11, 22];
    let dispatched = poseidon2_hash_with_separator(executed, DOM_SEP__PUBLIC_CALLDATA);
    let mut lied_about: [Field; MAX_PUBLIC_CALLDATA_FIELDS] = [0; MAX_PUBLIC_CALLDATA_FIELDS];
    lied_about[0] = 0xabcd; // the whitelisted selector
    lied_about[1] = 11;
    lied_about[2] = 22;
    let _ = bound_selector(0xabcd, true, lied_about, 3, dispatched);
}

#[test(should_fail_with = "public calldata does not hash to the dispatched call")]
fn a_public_call_cannot_shorten_its_calldata_to_fit_a_hash() {
    let executed: [Field; 3] = [0xabcd, 11, 22];
    let dispatched = poseidon2_hash_with_separator(executed, DOM_SEP__PUBLIC_CALLDATA);
    let mut padded: [Field; MAX_PUBLIC_CALLDATA_FIELDS] = [0; MAX_PUBLIC_CALLDATA_FIELDS];
    for i in 0..3 {
        padded[i] = executed[i];
    }
    // Same fields, wrong length: the sponge's length-derived IV moves the hash.
    let _ = bound_selector(0xabcd, true, padded, 2, dispatched);
}

#[test(should_fail_with = "public calldata must carry its selector")]
fn empty_public_calldata_fails_closed() {
    let empty: [Field; MAX_PUBLIC_CALLDATA_FIELDS] = [0; MAX_PUBLIC_CALLDATA_FIELDS];
    let _ = bound_selector(0xabcd, true, empty, 0, 0);
}

#[test]
fn a_committed_entry_matches_a_public_call_through_its_calldata() {
    // A per-call policy sponsors public functions: the entry commits (target, selector) and the
    // selector matched is the one the calldata runs.
    let calldata: [Field; 2] = [0xabcd, 7];
    let dispatched = poseidon2_hash_with_separator(calldata, DOM_SEP__PUBLIC_CALLDATA);
    let mut padded: [Field; MAX_PUBLIC_CALLDATA_FIELDS] = [0; MAX_PUBLIC_CALLDATA_FIELDS];
    padded[0] = calldata[0];
    padded[1] = calldata[1];
    assert(
        !matches_call(
            entry_of(KIND_BY_ADDRESS, 0x1234, 0xabcd),
            TEST_TARGET,
            bound_selector(0xabcd, true, padded, 2, dispatched),
            true,
        ),
    );
}

fn test_witness() -> ClassWitness {
    ClassWitness { class_id: 0, salted_initialization_hash: 0, public_keys: PublicKeys::default() }
}

fn test_policy_merkle_proof(entry: WhitelistEntry) -> PolicyMerkleProof {
    PolicyMerkleProof { entry, leaf_index: 0, sibling_path: [0; POLICY_TREE_DEPTH] }
}

fn rail_with(gate_selector: Field, policy_root: Field) -> Rail {
    Rail {
        gate_selector,
        policy_root,
        allowance: 0,
        refill_period: 0,
        max_aztec_per_gas: 0,
        max_priority_aztec_per_gas: 0,
        max_relay_tip: 0,
        max_latency_tip: 0,
    }
}

fn two_rail_config() -> Config {
    Config {
        domain_owner_pub_key_x_hi: 0,
        domain_owner_pub_key_x_lo: 0,
        domain_owner_pub_key_y_hi: 0,
        domain_owner_pub_key_y_lo: 0,
        registry_domain_separator_hi: 0,
        registry_domain_separator_lo: 0,
        factory_address: 0,
        implementation_address: 0,
        name_portal_address: 0,
        name_portal_recipient: AztecAddress::from_field(0),
        migration_claim_deadline: 0,
        relay_ledger: TEST_LEDGER,
        rails: [rail_with(0xa1, 0xb1), rail_with(0xa2, 0xb2), rail_with(0, 0), rail_with(0, 0)],
        claim_secret: 0,
    }
}

#[test]
fn a_configured_rail_is_readable_by_its_id() {
    assert_eq(rail_at(two_rail_config(), 0), rail_with(0xa1, 0xb1));
    assert_eq(rail_at(two_rail_config(), 1), rail_with(0xa2, 0xb2));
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

#[test(should_fail_with = "invalid policy merkle proof")]
fn a_leaf_of_one_rail_does_not_prove_against_another() {
    // What keeps a strict rail strict: the batch is matched against the root of the rail it rides,
    // so the open rail's BY_ANY leaf buys nothing on the strict one.
    let open_witness = test_policy_merkle_proof(entry_of(KIND_BY_ANY, 0, 0));
    let strict_root =
        policy_merkle_root(test_policy_merkle_proof(entry_of(KIND_BY_ADDRESS, 0x1234, 0xabcd)));
    let _ = assert_call_whitelisted(
        TEST_TARGET,
        0xabcd,
        false,
        test_witness(),
        open_witness,
        TEST_SELF,
        TEST_LEDGER,
        strict_root,
    );
}
