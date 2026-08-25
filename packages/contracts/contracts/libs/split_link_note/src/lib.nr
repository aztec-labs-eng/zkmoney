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

/// Immutable per-link config. Members and their signer pubkeys ride as calldata on every call
/// and are bound by `members_hash`, keeping the note small at 10 members.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct SplitConfigNote {
    pub members_hash: Field,
    pub data: Field,
    pub token_address: AztecAddress,
}

/// The running pot total. Single mutable note: every contribution replaces it, the payout
/// consumes it terminally, so it doubles as the fund/distribute/refund serialization point.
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
