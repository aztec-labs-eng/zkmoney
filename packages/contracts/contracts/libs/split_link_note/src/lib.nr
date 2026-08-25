use aztec::{
    macros::notes::note,
    protocol::{
        address::AztecAddress,
        traits::{Deserialize, FromField, Packable, Serialize, ToField},
    },
};
use poseidon::poseidon2::Poseidon2;

/// Shared-pot split link: N members contribute arbitrary amounts, a threshold of them
/// sign identical payout amounts, and the pot pays out once.
pub global MAX_MEMBERS: u32 = 10;

// Leading hash constants keeping the split link's Poseidon2 domains disjoint.
pub global MEMBERS_HASH_SEP: Field = 4810;
pub global PROPOSAL_HASH_SEP: Field = 4811;
pub global APPROVAL_NULLIFIER_SEP: Field = 4812;
pub global SETTLE_NULLIFIER_SEP: Field = 4813;

/// Immutable per-link config. Members ride as calldata on every call and are bound by
/// `members_hash`, keeping the note small at 10 members.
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

/// A member's signature over one payout proposal (`proposal_hash` commits the amounts).
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct ApprovalNote {
    pub member_index: Field,
    pub proposal_hash: Field,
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

/// Packs threshold, member count, and expiry into one Field.
///
/// Memory layout (32 bytes, big-endian):
/// - Byte  22:    threshold (u8)
/// - Byte  23:    member_count (u8)
/// - Bytes 24-31: expires_at (u64)
pub fn pack_config_data(threshold: u32, member_count: u32, expires_at: u64) -> Field {
    (threshold as Field) * 0x1000000000000000000
        + (member_count as Field) * 0x10000000000000000
        + (expires_at as Field)
}

pub fn unpack_config_data(data: Field) -> (u32, u32, u64) {
    let bytes: [u8; 32] = data.to_be_bytes();
    let threshold = bytes[22] as u32;
    let member_count = bytes[23] as u32;
    let mut expires_at: u64 = 0;
    for i in 0..8 {
        expires_at = expires_at * 256 + (bytes[24 + i] as u64);
    }
    (threshold, member_count, expires_at)
}

// =============================================
// HASHES
// =============================================

pub fn compute_members_hash(members: [AztecAddress; MAX_MEMBERS]) -> Field {
    let mut input: [Field; MAX_MEMBERS + 1] = [0; MAX_MEMBERS + 1];
    input[0] = MEMBERS_HASH_SEP;
    for i in 0..MAX_MEMBERS {
        input[i + 1] = members[i].to_field();
    }
    Poseidon2::hash(input, MAX_MEMBERS + 1)
}

pub fn compute_proposal_hash(amounts: [u128; MAX_MEMBERS]) -> Field {
    let mut input: [Field; MAX_MEMBERS + 1] = [0; MAX_MEMBERS + 1];
    input[0] = PROPOSAL_HASH_SEP;
    for i in 0..MAX_MEMBERS {
        input[i + 1] = amounts[i] as Field;
    }
    Poseidon2::hash(input, MAX_MEMBERS + 1)
}

/// Constrains `members` against the config commitment and returns `member`'s index.
pub fn checked_member_index(
    config: SplitConfigNote,
    members: [AztecAddress; MAX_MEMBERS],
    member: AztecAddress,
    member_count: u32,
) -> u32 {
    assert(compute_members_hash(members) == config.members_hash, "members mismatch");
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
    let packed = pack_config_data(7, 10, 1787200000);
    let (threshold, member_count, expires_at) = unpack_config_data(packed);
    assert_eq(threshold, 7);
    assert_eq(member_count, 10);
    assert_eq(expires_at, 1787200000);
}

#[test]
fn test_pack_unpack_config_data_bounds() {
    let packed = pack_config_data(255, 255, 0xffffffffffffffff);
    let (threshold, member_count, expires_at) = unpack_config_data(packed);
    assert_eq(threshold, 255);
    assert_eq(member_count, 255);
    assert_eq(expires_at, 0xffffffffffffffff);
}

fn five_member_roster() -> [AztecAddress; MAX_MEMBERS] {
    let mut members: [AztecAddress; MAX_MEMBERS] = [AztecAddress::zero(); MAX_MEMBERS];
    for i in 0..5 {
        members[i] = AztecAddress::from_field((i as Field) + 100);
    }
    members
}

#[test]
fn test_checked_member_index_five_members() {
    let members = five_member_roster();
    let config = SplitConfigNote {
        members_hash: compute_members_hash(members),
        data: pack_config_data(5, 5, 1787200000),
        token_address: AztecAddress::from_field(7),
    };
    for i in 0..5 {
        assert_eq(checked_member_index(config, members, members[i], 5), i);
    }
}

#[test(should_fail_with = "not a member")]
fn test_checked_member_index_rejects_non_member() {
    let members = five_member_roster();
    let config = SplitConfigNote {
        members_hash: compute_members_hash(members),
        data: pack_config_data(5, 5, 1787200000),
        token_address: AztecAddress::from_field(7),
    };
    let _ = checked_member_index(config, members, AztecAddress::from_field(999), 5);
}
