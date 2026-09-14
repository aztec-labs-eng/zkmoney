use aztec::{
    macros::notes::note,
    protocol::{
        address::AztecAddress,
        traits::{Deserialize, FromField, Packable, Serialize, ToField},
    },
};
use poseidon::poseidon2::Poseidon2;
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar};

/// Shared-pot split link: N members contribute arbitrary amounts, a threshold of them
/// sign identical payout amounts off-chain (Schnorr over Grumpkin), and one member submits
/// the payout with the signatures verified in-circuit.
pub global MAX_MEMBERS: u32 = 10;

// Leading hash constants keeping the split link's Poseidon2 domains disjoint.
// 4812 (the on-chain approval nullifier) is retired; never reuse it.
pub global MEMBERS_HASH_SEP: Field = 4810;
pub global PROPOSAL_HASH_SEP: Field = 4811;
pub global SETTLE_NULLIFIER_SEP: Field = 4813;
pub global POT_APPROVAL_MSG_SEP: Field = 4814;
// Group-link domains. A group signs a different message shape than a pot, so its separators must
// stay disjoint or a pot signature would carry over.
pub global GROUP_PROPOSAL_HASH_SEP: Field = 4815;
pub global GROUP_APPROVAL_MSG_SEP: Field = 4816;
pub global GROUP_TERMINAL_NULLIFIER_SEP: Field = 4817;

/// Payout legs one group `payout` call may carry. The private call stack allows 8 nested calls and
/// an authwit-gated entry spends one, so 6 leaves headroom. A larger fan-out pays out over two txs.
pub global MAX_PAYOUT_LEGS: u32 = 6;

/// Immutable per-link config. Members and their signer pubkeys ride as calldata on every call
/// and are bound by `members_hash`, keeping the note small at 10 members.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct SplitConfigNote {
    pub members_hash: Field,
    pub data: Field,
    pub token_address: AztecAddress,
}

/// One roster slot's running total, created by the member's first contribution. A contribution
/// replaces the funder's own slot, a refund decrements it, and the payout consumes it terminally.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct PotNote {
    pub total: u128,
}

/// One contribution by one member; only read back for post-expiry refunds.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct ContributionNote {
    pub member_index: Field,
    pub amount: u128,
}

/// A decided payout share, minted by `distribute` and pulled by its member.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct PayoutNote {
    pub member_index: Field,
    pub amount: u128,
}

/// One leg of an executed group payout. Display only — the money already moved.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct PayoutLedgerNote {
    pub member_index: Field,
    pub amount: u128,
    pub proposal_hash: Field,
}

// =============================================
// CONFIG DATA PACKING
// =============================================

/// Who authorizes the payout: threshold-many member signatures, or the creator (roster slot 0)
/// alone.
pub global MODE_MULTISIG: u32 = 0;
pub global MODE_CREATOR_ONLY: u32 = 1;

/// Packs payout mode, threshold, member count, and expiry into one Field.
///
/// Memory layout (32 bytes, big-endian):
/// - Byte  21:    mode (u8)
/// - Byte  22:    threshold (u8)
/// - Byte  23:    member_count (u8)
/// - Bytes 24-31: expires_at (u64)
pub fn pack_config_data(mode: u32, threshold: u32, member_count: u32, expires_at: u64) -> Field {
    (mode as Field) * 0x100000000000000000000
        + (threshold as Field) * 0x1000000000000000000
        + (member_count as Field) * 0x10000000000000000
        + (expires_at as Field)
}

pub fn unpack_config_data(data: Field) -> (u32, u32, u32, u64) {
    let bytes: [u8; 32] = data.to_be_bytes();
    let mode = bytes[21] as u32;
    let threshold = bytes[22] as u32;
    let member_count = bytes[23] as u32;
    let mut expires_at: u64 = 0;
    for i in 0..8 {
        expires_at = expires_at * 256 + (bytes[24 + i] as u64);
    }
    (mode, threshold, member_count, expires_at)
}

/// A group never expires, so it packs the same byte layout with a zero expiry — one unpack shape
/// serves both link flavors.
pub fn pack_group_config_data(mode: u32, threshold: u32, member_count: u32) -> Field {
    pack_config_data(mode, threshold, member_count, 0)
}

pub fn unpack_group_config_data(data: Field) -> (u32, u32, u32) {
    let (mode, threshold, member_count, _) = unpack_config_data(data);
    (mode, threshold, member_count)
}

// =============================================
// HASHES
// =============================================

/// Commits the roster AND its signer pubkeys in one hash, so `checked_member_index` binds both.
/// Padding slots past `member_count` are zero addresses with zero pubkey coordinates.
pub fn compute_members_hash(
    members: [AztecAddress; MAX_MEMBERS],
    signer_pk_x: [Field; MAX_MEMBERS],
    signer_pk_y: [Field; MAX_MEMBERS],
) -> Field {
    let mut input: [Field; 3 * MAX_MEMBERS + 1] = [0; 3 * MAX_MEMBERS + 1];
    input[0] = MEMBERS_HASH_SEP;
    for i in 0..MAX_MEMBERS {
        input[i + 1] = members[i].to_field();
        input[MAX_MEMBERS + i + 1] = signer_pk_x[i];
        input[2 * MAX_MEMBERS + i + 1] = signer_pk_y[i];
    }
    Poseidon2::hash(input, 3 * MAX_MEMBERS + 1)
}

pub fn compute_proposal_hash(amounts: [u128; MAX_MEMBERS]) -> Field {
    let mut input: [Field; MAX_MEMBERS + 1] = [0; MAX_MEMBERS + 1];
    input[0] = PROPOSAL_HASH_SEP;
    for i in 0..MAX_MEMBERS {
        input[i + 1] = amounts[i] as Field;
    }
    Poseidon2::hash(input, MAX_MEMBERS + 1)
}

/// The Field a member's pot-signing key signs. Binds the DST, the pot address (no cross-pot
/// replay), and chain id + protocol version (the same key material yields the same escrow
/// address on every network, so the address alone does not separate them).
pub fn compute_pot_approval_message(
    pot_address: AztecAddress,
    chain_id: Field,
    version: Field,
    proposal_hash: Field,
) -> Field {
    Poseidon2::hash(
        [POT_APPROVAL_MSG_SEP, pot_address.to_field(), chain_id, version, proposal_hash],
        5,
    )
}

/// Commits one group payout proposal: the recipient roster slot and amount of each leg, the client
/// salt that makes an otherwise identical repeat a distinct proposal, and whether executing it also
/// closes the group — a closing signature must never be reusable as a plain payout, or an executor
/// could terminate a group the signers only meant to pay out of.
pub fn compute_group_proposal_hash(
    recipients: [u32; MAX_MEMBERS],
    amounts: [u128; MAX_MEMBERS],
    salt: Field,
    is_close: bool,
) -> Field {
    let mut input: [Field; 2 * MAX_MEMBERS + 3] = [0; 2 * MAX_MEMBERS + 3];
    input[0] = GROUP_PROPOSAL_HASH_SEP;
    for i in 0..MAX_MEMBERS {
        input[i + 1] = recipients[i] as Field;
        input[MAX_MEMBERS + i + 1] = amounts[i] as Field;
    }
    input[2 * MAX_MEMBERS + 1] = salt;
    input[2 * MAX_MEMBERS + 2] = is_close as Field;
    Poseidon2::hash(input, 2 * MAX_MEMBERS + 3)
}

/// The Field a member's signing key signs to approve a group proposal. Binds the group address and
/// the chain exactly as the pot message does.
pub fn compute_group_approval_message(
    group_address: AztecAddress,
    chain_id: Field,
    version: Field,
    proposal_hash: Field,
) -> Field {
    Poseidon2::hash(
        [GROUP_APPROVAL_MSG_SEP, group_address.to_field(), chain_id, version, proposal_hash],
        5,
    )
}

/// The single nullifier a group payout emits. A plain payout tags it with its proposal hash, so the
/// same signed proposal executes at most once; a close tags it with zero, so the value is the
/// group's terminal marker — probed by `contribute`, by later payouts, and off-chain for status.
pub fn group_terminal_nullifier(
    group_address: AztecAddress,
    proposal_hash: Field,
    is_close: bool,
) -> Field {
    let tag = if is_close {
        0
    } else {
        proposal_hash
    };
    Poseidon2::hash([GROUP_TERMINAL_NULLIFIER_SEP, group_address.to_field(), tag], 3)
}

pub fn group_close_nullifier(group_address: AztecAddress) -> Field {
    group_terminal_nullifier(group_address, 0, true)
}

// =============================================
// SIGNATURES
// =============================================

/// (s, e) scalar pair from the [s.lo, s.hi, e.lo, e.hi] limb encoding of the TS
/// `SchnorrSignature.toLimbFields()`.
pub fn schnorr_sig_from_limbs(limbs: [Field; 4]) -> (EmbeddedCurveScalar, EmbeddedCurveScalar) {
    (
        EmbeddedCurveScalar::new(limbs[0], limbs[1]),
        EmbeddedCurveScalar::new(limbs[2], limbs[3]),
    )
}

pub fn sig_limbs_present(limbs: [Field; 4]) -> bool {
    (limbs[0] != 0) | (limbs[1] != 0) | (limbs[2] != 0) | (limbs[3] != 0)
}

/// Grumpkin on-curve check (y^2 = x^3 - 17); rejects (0, 0) and any off-curve point.
pub fn is_valid_signer_pubkey(x: Field, y: Field) -> bool {
    y * y == x * x * x - 17
}

/// Total (never-asserting) Schnorr check of one member's limb-encoded signature over `msg`.
/// `pubkey` must be on-curve: callers substitute the generator for empty roster slots.
pub fn pot_signature_valid(pubkey: EmbeddedCurvePoint, limbs: [Field; 4], msg: Field) -> bool {
    schnorr::verify_signature(pubkey, schnorr_sig_from_limbs(limbs), msg)
}

/// Constrains `members` + `signer_pubkeys` against the config commitment and returns
/// `member`'s index.
pub fn checked_member_index(
    config: SplitConfigNote,
    members: [AztecAddress; MAX_MEMBERS],
    signer_pk_x: [Field; MAX_MEMBERS],
    signer_pk_y: [Field; MAX_MEMBERS],
    member: AztecAddress,
    member_count: u32,
) -> u32 {
    assert(
        compute_members_hash(members, signer_pk_x, signer_pk_y) == config.members_hash,
        "members mismatch",
    );
    let mut found = false;
    let mut idx: u32 = 0;
    for i in 0..MAX_MEMBERS {
        if (i < member_count) & (members[i] == member) {
            found = true;
            idx = i;
        }
    }
    assert(found, "not a member");
    idx
}

// =============================================
// TESTS
// =============================================

#[test]
fn test_pack_unpack_config_data() {
    let packed = pack_config_data(MODE_CREATOR_ONLY, 7, 10, 1787200000);
    let (mode, threshold, member_count, expires_at) = unpack_config_data(packed);
    assert_eq(mode, MODE_CREATOR_ONLY);
    assert_eq(threshold, 7);
    assert_eq(member_count, 10);
    assert_eq(expires_at, 1787200000);
}

#[test]
fn test_pack_unpack_config_data_bounds() {
    let packed = pack_config_data(255, 255, 255, 0xffffffffffffffff);
    let (mode, threshold, member_count, expires_at) = unpack_config_data(packed);
    assert_eq(mode, 255);
    assert_eq(threshold, 255);
    assert_eq(member_count, 255);
    assert_eq(expires_at, 0xffffffffffffffff);
}

#[test]
fn test_pack_config_data_mode_zero_is_multisig() {
    let (mode, _, _, _) = unpack_config_data(pack_config_data(MODE_MULTISIG, 2, 3, 1));
    assert_eq(mode, MODE_MULTISIG);
}

fn five_member_roster() -> ([AztecAddress; MAX_MEMBERS], [Field; MAX_MEMBERS], [Field; MAX_MEMBERS]) {
    let mut members: [AztecAddress; MAX_MEMBERS] = [AztecAddress::zero(); MAX_MEMBERS];
    let mut pk_x: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
    let mut pk_y: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
    let g = EmbeddedCurvePoint::generator();
    for i in 0..5 {
        members[i] = AztecAddress::from_field((i as Field) + 100);
        // Distinct valid points: (i+1) * G.
        let mut p = g;
        for _ in 0..i {
            p = p + g;
        }
        pk_x[i] = p.x;
        pk_y[i] = p.y;
    }
    (members, pk_x, pk_y)
}

fn five_member_config() -> (SplitConfigNote, [AztecAddress; MAX_MEMBERS], [Field; MAX_MEMBERS], [Field; MAX_MEMBERS]) {
    let (members, pk_x, pk_y) = five_member_roster();
    let config = SplitConfigNote {
        members_hash: compute_members_hash(members, pk_x, pk_y),
        data: pack_config_data(MODE_MULTISIG, 5, 5, 1787200000),
        token_address: AztecAddress::from_field(7),
    };
    (config, members, pk_x, pk_y)
}

#[test]
fn test_checked_member_index_five_members() {
    let (config, members, pk_x, pk_y) = five_member_config();
    for i in 0..5 {
        assert_eq(checked_member_index(config, members, pk_x, pk_y, members[i], 5), i);
    }
}

#[test(should_fail_with = "not a member")]
fn test_checked_member_index_rejects_non_member() {
    let (config, members, pk_x, pk_y) = five_member_config();
    let _ = checked_member_index(config, members, pk_x, pk_y, AztecAddress::from_field(999), 5);
}

#[test(should_fail_with = "members mismatch")]
fn test_checked_member_index_rejects_swapped_pubkey() {
    let (config, members, pk_x, mut pk_y) = five_member_config();
    // Negate one member's pubkey — same x, other root. The combined hash must not match.
    pk_y[2] = 0 - pk_y[2];
    let _ = checked_member_index(config, members, pk_x, pk_y, members[2], 5);
}

#[test]
fn test_members_hash_covers_pubkeys() {
    let (members, pk_x, pk_y) = five_member_roster();
    let base = compute_members_hash(members, pk_x, pk_y);
    let mut other_x = pk_x;
    other_x[0] = pk_x[1];
    let mut other_y = pk_y;
    other_y[0] = pk_y[1];
    assert(base != compute_members_hash(members, other_x, other_y));
}

#[test]
fn test_signer_pubkey_validation() {
    let g = EmbeddedCurvePoint::generator();
    assert(is_valid_signer_pubkey(g.x, g.y));
    assert(is_valid_signer_pubkey(g.x, 0 - g.y));
    assert(!is_valid_signer_pubkey(0, 0));
    assert(!is_valid_signer_pubkey(g.x, g.y + 1));
    assert(!is_valid_signer_pubkey(1, 1));
}

#[test]
fn test_sig_limbs_present() {
    assert(!sig_limbs_present([0; 4]));
    assert(sig_limbs_present([1, 0, 0, 0]));
    assert(sig_limbs_present([0, 0, 0, 1]));
}

// Vector produced by @aztec/foundation `Schnorr.constructSignature` (bb.js v5.2.0) over
// sk = 0xabcdef, msg = 0x0123...4321; limbs from `SchnorrSignature.toLimbFields()`. Pins the
// TS-signed -> Noir-verified pairing the pot signatures depend on.
global TS_SIG_PK: EmbeddedCurvePoint = EmbeddedCurvePoint::new(
    0x2f9ea3ceffb1c5758707ca48435d64ed1ff4567ae7b815cf12acc2b83a7ed908,
    0x2e05a265a7fee987949e9d56adf499db4d46b5cd2492d8f0dfaba1a060f10f5d,
);
global TS_SIG_LIMBS: [Field; 4] = [
    0x0000000000000000000000000000000000a236415c73f42c4428780d5307b5bb,
    0x000000000000000000000000000000002a2c08cd624c05baff36c44dc075c45c,
    0x00000000000000000000000000000000b8ea333f5193a8bb12a3390ef23bcb76,
    0x000000000000000000000000000000000484017da325b3aefbf0b17e9e7fe80d,
];
global TS_SIG_MSG: Field = 0x0123456789abcdef0fedcba9876543210123456789abcdef0fedcba987654321;

#[test]
fn test_ts_signature_verifies() {
    assert(pot_signature_valid(TS_SIG_PK, TS_SIG_LIMBS, TS_SIG_MSG));
}

#[test]
fn test_ts_signature_rejects_other_message() {
    assert(!pot_signature_valid(TS_SIG_PK, TS_SIG_LIMBS, TS_SIG_MSG + 1));
}

#[test]
fn test_ts_signature_rejects_other_key() {
    assert(!pot_signature_valid(EmbeddedCurvePoint::generator(), TS_SIG_LIMBS, TS_SIG_MSG));
}

#[test]
fn test_empty_signature_is_invalid() {
    assert(!pot_signature_valid(EmbeddedCurvePoint::generator(), [0; 4], TS_SIG_MSG));
}

#[test]
fn test_pot_approval_message_binds_pot_and_chain() {
    let base = compute_pot_approval_message(AztecAddress::from_field(1), 31337, 1, 77);
    assert(base != compute_pot_approval_message(AztecAddress::from_field(2), 31337, 1, 77));
    assert(base != compute_pot_approval_message(AztecAddress::from_field(1), 1, 1, 77));
    assert(base != compute_pot_approval_message(AztecAddress::from_field(1), 31337, 2, 77));
    assert(base != compute_pot_approval_message(AztecAddress::from_field(1), 31337, 1, 78));
}

// =============================================
// GROUP TESTS
// =============================================

fn group_legs() -> ([u32; MAX_MEMBERS], [u128; MAX_MEMBERS]) {
    let mut recipients: [u32; MAX_MEMBERS] = [0; MAX_MEMBERS];
    let mut amounts: [u128; MAX_MEMBERS] = [0; MAX_MEMBERS];
    recipients[0] = 1;
    amounts[0] = 500;
    recipients[1] = 3;
    amounts[1] = 250;
    (recipients, amounts)
}

#[test]
fn test_pack_unpack_group_config_data() {
    let packed = pack_group_config_data(MODE_MULTISIG, 3, 5);
    let (mode, threshold, member_count) = unpack_group_config_data(packed);
    assert_eq(mode, MODE_MULTISIG);
    assert_eq(threshold, 3);
    assert_eq(member_count, 5);
    // A group has no expiry, so the low 8 bytes must stay clear.
    let (_, _, _, expires_at) = unpack_config_data(packed);
    assert_eq(expires_at, 0);
}

#[test]
fn test_group_proposal_hash_covers_every_field() {
    let (recipients, amounts) = group_legs();
    let base = compute_group_proposal_hash(recipients, amounts, 42, false);

    let mut other_recipients = recipients;
    other_recipients[1] = 4;
    assert(base != compute_group_proposal_hash(other_recipients, amounts, 42, false));

    let mut other_amounts = amounts;
    other_amounts[1] = 251;
    assert(base != compute_group_proposal_hash(recipients, other_amounts, 42, false));

    assert(base != compute_group_proposal_hash(recipients, amounts, 43, false));
    assert(base != compute_group_proposal_hash(recipients, amounts, 42, true));
}

#[test]
fn test_group_proposal_hash_distinguishes_leg_order() {
    let (recipients, amounts) = group_legs();
    let mut swapped_r: [u32; MAX_MEMBERS] = [0; MAX_MEMBERS];
    let mut swapped_a: [u128; MAX_MEMBERS] = [0; MAX_MEMBERS];
    swapped_r[0] = recipients[1];
    swapped_a[0] = amounts[1];
    swapped_r[1] = recipients[0];
    swapped_a[1] = amounts[0];
    assert(
        compute_group_proposal_hash(recipients, amounts, 7, false)
            != compute_group_proposal_hash(swapped_r, swapped_a, 7, false),
    );
}

#[test]
fn test_group_proposal_domain_is_disjoint_from_pot() {
    // The pot hashes amounts alone; a group with the same amounts and a zero salt must not collide.
    let mut amounts: [u128; MAX_MEMBERS] = [0; MAX_MEMBERS];
    amounts[0] = 500;
    let recipients: [u32; MAX_MEMBERS] = [0; MAX_MEMBERS];
    assert(
        compute_proposal_hash(amounts)
            != compute_group_proposal_hash(recipients, amounts, 0, false),
    );
}

#[test]
fn test_group_approval_message_binds_group_and_chain() {
    let base = compute_group_approval_message(AztecAddress::from_field(1), 31337, 1, 77);
    assert(base != compute_group_approval_message(AztecAddress::from_field(2), 31337, 1, 77));
    assert(base != compute_group_approval_message(AztecAddress::from_field(1), 1, 1, 77));
    assert(base != compute_group_approval_message(AztecAddress::from_field(1), 31337, 2, 77));
    assert(base != compute_group_approval_message(AztecAddress::from_field(1), 31337, 1, 78));
    // A pot signature over the same proposal hash must not authorize a group payout.
    assert(base != compute_pot_approval_message(AztecAddress::from_field(1), 31337, 1, 77));
}

#[test]
fn test_group_terminal_nullifier_separates_payouts_and_close() {
    let group = AztecAddress::from_field(9);
    let close = group_close_nullifier(group);
    assert_eq(close, group_terminal_nullifier(group, 123, true));
    assert(close != group_terminal_nullifier(group, 123, false));
    assert(
        group_terminal_nullifier(group, 123, false) != group_terminal_nullifier(group, 124, false),
    );
    assert(close != group_close_nullifier(AztecAddress::from_field(10)));
}

#[test]
fn test_group_mode_validation_matches_pot() {
    // Creator-only groups pin threshold 1; multisig groups carry the real threshold.
    let (mode, threshold, member_count) = unpack_group_config_data(
        pack_group_config_data(MODE_CREATOR_ONLY, 1, 4),
    );
    assert_eq(mode, MODE_CREATOR_ONLY);
    assert_eq(threshold, 1);
    assert_eq(member_count, 4);
}
