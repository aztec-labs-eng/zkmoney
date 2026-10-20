use crate::{
    ACTION_CANCEL, ACTION_CLOSE, ACTION_PAY, ACTION_REFUND, ACTION_SWEEP, arrival_message_hash,
    arrival_nullifier, arrival_salt, assert_approved, assert_close_action, assert_debits_match_out,
    assert_out, assert_slots_total, cap_split, cap_split_shares, check_roster, checked_config_data,
    checked_legs, checked_member_index, compute_members_hash, compute_pot_approval_message,
    compute_pot_immutables_hash, compute_pot_proposal_hash, CREDIT_BATCH, credit_groups,
    debited_slot, ended_state, frame_slice, funded_slot, is_valid_signer_pubkey, legs_to_roster,
    MAX_MEMBERS, MODE_CREATOR_ONLY, MODE_MULTISIG, next_state, OUT_FIELDS, out_fields,
    pack_config_data, payout_ticket_message, POT_LEGS, pot_proposal_nullifier, pot_signature_valid,
    pot_terminal_nullifier, PotNote, PotStateNote, PROPOSAL_HASH_LEN, push_count, push_out_slot,
    seen_state, settle_slot, SHARE_CAP, sig_limbs_present, SLOT_CREDIT, SLOT_FRAME,
    slot_padding_zero, SLOT_PUSH, slot_touched, swept_state, unpack_config_data,
};
use aztec::protocol::{address::{AztecAddress, EthAddress}, traits::FromField};
use oxide_lib::constants::TX_AMOUNT_CAP;
use oxide_token_lib::deposit_message_hashing::compute_deposit_message_hash;
use poseidon::poseidon2::Poseidon2;
use std::embedded_curve_ops::EmbeddedCurvePoint;

// =============================================
// CONFIG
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
fn test_checked_config_data_accepts_both_modes() {
    let _ = checked_config_data(pack_config_data(MODE_MULTISIG, 2, 3, 1));
    let _ = checked_config_data(pack_config_data(MODE_CREATOR_ONLY, 1, 10, 1));
}

#[test]
fn test_checked_config_data_refund_date_is_optional() {
    let (_, _, _, expires_at) = checked_config_data(pack_config_data(MODE_MULTISIG, 2, 3, 0));
    assert_eq(expires_at, 0);
}

#[test(should_fail_with = "creator-only threshold must be 1")]
fn test_checked_config_data_creator_only_threshold() {
    let _ = checked_config_data(pack_config_data(MODE_CREATOR_ONLY, 2, 3, 1));
}

#[test(should_fail_with = "bad threshold")]
fn test_checked_config_data_threshold_over_count() {
    let _ = checked_config_data(pack_config_data(MODE_MULTISIG, 4, 3, 1));
}

#[test(should_fail_with = "bad threshold")]
fn test_checked_config_data_threshold_zero() {
    let _ = checked_config_data(pack_config_data(MODE_MULTISIG, 0, 3, 1));
}

#[test(should_fail_with = "bad member count")]
fn test_checked_config_data_member_cap() {
    let _ = checked_config_data(pack_config_data(MODE_MULTISIG, 2, 11, 1));
}

#[test(should_fail_with = "bad member count")]
fn test_checked_config_data_single_member() {
    let _ = checked_config_data(pack_config_data(MODE_MULTISIG, 1, 1, 1));
}

#[test(should_fail_with = "bad mode")]
fn test_checked_config_data_mode() {
    let _ = checked_config_data(pack_config_data(2, 1, 3, 1));
}

#[test]
fn test_immutables_bind_the_arrival_portal() {
    let token = AztecAddress::from_field(0x3000);
    let portal = EthAddress::from_field(0xbeef);
    let base = compute_pot_immutables_hash(1, 2, token, portal);
    assert_eq(base, IMMUTABLES_HASH);
    assert(base != compute_pot_immutables_hash(1, 2, token, EthAddress::zero()));
    assert(base != compute_pot_immutables_hash(1, 2, token, EthAddress::from_field(0xbeee)));
    assert(base != compute_pot_immutables_hash(1, 2, AztecAddress::from_field(0x3001), portal));
    assert(base != compute_pot_immutables_hash(1, 3, token, portal));
    assert(base != compute_pot_immutables_hash(2, 2, token, portal));
}

// =============================================
// ROSTER
// =============================================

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

fn five_member_config() -> (Field, [AztecAddress; MAX_MEMBERS], [Field; MAX_MEMBERS], [Field; MAX_MEMBERS]) {
    let (members, pk_x, pk_y) = five_member_roster();
    (compute_members_hash(members, pk_x, pk_y), members, pk_x, pk_y)
}

#[test]
fn test_check_roster_accepts_distinct_roster() {
    let (members, pk_x, pk_y) = five_member_roster();
    check_roster(members, pk_x, pk_y, 5);
}

#[test(should_fail_with = "duplicate member")]
fn test_check_roster_rejects_duplicate_member() {
    let (mut members, pk_x, pk_y) = five_member_roster();
    members[4] = members[1];
    check_roster(members, pk_x, pk_y, 5);
}

#[test(should_fail_with = "duplicate signer key")]
fn test_check_roster_rejects_duplicate_key() {
    let (members, mut pk_x, mut pk_y) = five_member_roster();
    pk_x[3] = pk_x[0];
    pk_y[3] = pk_y[0];
    check_roster(members, pk_x, pk_y, 5);
}

#[test(should_fail_with = "duplicate signer key")]
fn test_check_roster_rejects_negated_key() {
    let (members, mut pk_x, mut pk_y) = five_member_roster();
    pk_x[3] = pk_x[0];
    pk_y[3] = 0 - pk_y[0];
    check_roster(members, pk_x, pk_y, 5);
}

#[test(should_fail_with = "padding must be zero")]
fn test_check_roster_rejects_member_past_count() {
    let (members, pk_x, pk_y) = five_member_roster();
    check_roster(members, pk_x, pk_y, 4);
}

#[test(should_fail_with = "zero member")]
fn test_check_roster_rejects_zero_member() {
    let (mut members, pk_x, pk_y) = five_member_roster();
    members[2] = AztecAddress::zero();
    check_roster(members, pk_x, pk_y, 5);
}

#[test(should_fail_with = "bad signer pubkey")]
fn test_check_roster_rejects_off_curve_key() {
    let (members, pk_x, mut pk_y) = five_member_roster();
    pk_y[2] = pk_y[2] + 1;
    check_roster(members, pk_x, pk_y, 5);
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
    let _ = checked_member_index(
        config,
        members,
        pk_x,
        pk_y,
        AztecAddress::from_field(999),
        5,
    );
}

#[test(should_fail_with = "members mismatch")]
fn test_checked_member_index_rejects_swapped_pubkey() {
    let (config, members, pk_x, mut pk_y) = five_member_config();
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

// =============================================
// SIGNATURE PRIMITIVES
// =============================================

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
// sk = 0xabcdef, msg = 0x0123...4321; limbs from `SchnorrSignature.toLimbFields()`.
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
fn test_ts_signature_rejects_tampered_limb() {
    let mut limbs = TS_SIG_LIMBS;
    limbs[2] = limbs[2] + 1;
    assert(!pot_signature_valid(TS_SIG_PK, limbs, TS_SIG_MSG));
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
// PROPOSAL VECTORS
// =============================================

// Produced by `packages/contracts/scripts/pot-vectors.ts` (@aztec/foundation v5.2.0). The SDK's
// `computePotProposalHash` must reproduce the hashes.
global VEC_POT: Field = 0x1234;
global VEC_CHAIN: Field = 31337;
global VEC_VERSION: Field = 1;
global VEC_SALT: Field = 0x5a17;
global VEC_VALID_UNTIL: u64 = 1790000000;
global VEC_MEMO: Field = 0x6d656d6f;
global VEC_SUPERSEDES: Field = 0xabcd;

global META_HASH: Field = 0x16f929bc0d216df4b05bdc44222463edf2b9791bd949ab926eebda06a502d238;
global PK0_X: Field = 0x0763b9280ea548fd4c51aa177f5575494b4c54966e3c7c12cbbdd5206d020671;
global PK0_Y: Field = 0x16411ef8119daf367f44d67370d294964a7f8913057e0dc86b4564ecd6ac02b5;
global PK1_X: Field = 0x0c4020a2f4a3d44b1c4ed08e3e6155fa9a78154f5e2e5f8b29c69a1073e386fb;
global PK1_Y: Field = 0x0268f0b8f765135cdd2b41d4b2b6edf0c895be0c928e3a33cce66efb90420c66;
global PK2_X: Field = 0x046563cec84c3b7fcc7c4e4894fba28a0245edadcdf26987525be186ac746bd5;
global PK2_Y: Field = 0x260f0d842b5e759c809c4cc926ffec5f06e81beba74608ec602820d087735ba9;
global PAY_HASH: Field = 0x009041ca12432e0c68b308050a2c809af902266e15b1c5d2ec942b6daff6e03d;
global PAY_SIG0: [Field; 4] = [
    0x000000000000000000000000000000001902fcaf900fe4468b1b03cdf7727d42,
    0x0000000000000000000000000000000020aff645024f4c8d7b1f912a3383685e,
    0x00000000000000000000000000000000e44e4eb6d424deb7c846778acec36ea1,
    0x0000000000000000000000000000000009caa1a6e95e8f9b5caf490c9fc2cb47,
];
global PAY_SIG1: [Field; 4] = [
    0x00000000000000000000000000000000055b0683d35092a1194109ea418d12a6,
    0x000000000000000000000000000000000684f3153c1fd374a177f87e12cf7a5f,
    0x00000000000000000000000000000000b930f55bfdf1ff9d3aa97667c6ef611c,
    0x00000000000000000000000000000000161aaaa228758c32ff95aec72ab945ca,
];
global PAY_SIG2: [Field; 4] = [
    0x000000000000000000000000000000003c625ae5ff0cb5f9da03d32342f2a0db,
    0x00000000000000000000000000000000299ab88f526ad38d0a16bf99257588bb,
    0x00000000000000000000000000000000b67f6099aaadd7f24117dac5e82dffb2,
    0x00000000000000000000000000000000234b9c9f0b41fbdca2be376cb10cba8a,
];
global PAY_OUT_HASH: Field = 0x0d9d4b0c711eb87a7edfc007e41521f05a2b58ca77a7aa720d8d60e76b4c4adc;
global PAY_OUT_SIG0: [Field; 4] = [
    0x00000000000000000000000000000000610b40ac6ea96fccc5302b3e08b8f987,
    0x0000000000000000000000000000000004145b3d25a045dd25adb5ca656ab4e2,
    0x000000000000000000000000000000004f1abd0d9e4fcaac8ff2f6b4a2d393c1,
    0x0000000000000000000000000000000010472250735707182f9b39ecc9076121,
];
global CLOSE_HASH: Field = 0x0f2f0772915bdf19db80640d8019d83f8595e253b3cf39b71d74260ac3b8fa96;
global CLOSE_SIG0: [Field; 4] = [
    0x00000000000000000000000000000000eea2269acb139d5a174f4f145be8c47f,
    0x00000000000000000000000000000000034886130ddd3d859b1b6da46d367304,
    0x00000000000000000000000000000000ddb7e63ec47457ca8f2322eb2ec6765f,
    0x0000000000000000000000000000000007c2ef9a6d0a1c3d0f408e750c8e0f84,
];
global REFUND_HASH: Field = 0x018eda3ba1772d436050b645128ee1370430ffda4934b5589ca34176dbed4a84;
global REFUND_SIG0: [Field; 4] = [
    0x00000000000000000000000000000000189481a3e523e5b61b93d707416927cb,
    0x000000000000000000000000000000000d6f281bfdcee7e623aeca46b1da4824,
    0x00000000000000000000000000000000239054ab6e9a6f1a76497b09b7b98219,
    0x0000000000000000000000000000000027c5cba95189eaa07519aa4899caf068,
];
global SWEEP_HASH: Field = 0x0bdf067f194235ccf28aab97c005e94feb79475149e220fa5da303c356273672;
global SWEEP_SIG0: [Field; 4] = [
    0x00000000000000000000000000000000d78ae3d5ec5f24c9755bb75fc496564f,
    0x0000000000000000000000000000000022a7dac5837bb67c3a30245fc1b8bc7c,
    0x000000000000000000000000000000009382c8e96e4b9b8bf7d7894c3fb3d609,
    0x000000000000000000000000000000000aa168c1ff3cd386e1d8baf3d781318a,
];
global CANCEL_HASH: Field = 0x22585976d67841c3f0583208f4cad78d5a4acf409bf92b3e16a3b2e05aaac31d;
global CANCEL_SIG0: [Field; 4] = [
    0x000000000000000000000000000000002288211def7d0e8ef4fa6ea85286c4b6,
    0x0000000000000000000000000000000018c429f5c47020c9e0d697863dfa5e49,
    0x00000000000000000000000000000000c318d121e26090a9bc1ba179760f78db,
    0x000000000000000000000000000000001cfd5d2b2f302ec7e5bd6b18661892df,
];
global TICKET_MSG: Field = 0x0236413a8ea116ebb954c63da2b0aad9ab00e45e858fa18184ba07e02a2b8438;
global TICKET_SIG1: [Field; 4] = [
    0x000000000000000000000000000000006ed90128294f9936e0c677e2dfa9ec3a,
    0x000000000000000000000000000000001f000e364c94d11e153330d1e2fe5e4d,
    0x00000000000000000000000000000000ce9350d906c51d963a73c9d6ca0f841f,
    0x00000000000000000000000000000000260e063c642573cecd989713dc5abd53,
];
global IMMUTABLES_HASH: Field = 0x255583a99371d8b95400ee9bee05aac0df892ff70add7335c3ae9a6b26ae04a9;
global ARRIVAL_SALT_1: Field = 0x25543016bc42aa4b4162a1a56f2680dc7293138bccfa728408a7f1da3af17dbb;
global ARRIVAL_NULLIFIER: Field =
    0x097b76d4a8fe2c2219815b550c68cd5aadf2bd22ecda80d18698a27b3f224fb8;

fn no_legs() -> ([AztecAddress; POT_LEGS], [u128; POT_LEGS]) {
    ([AztecAddress::zero(); POT_LEGS], [0; POT_LEGS])
}

fn legs(r0: Field, a0: u128, r1: Field, a1: u128) -> ([AztecAddress; POT_LEGS], [u128; POT_LEGS]) {
    ([AztecAddress::from_field(r0), AztecAddress::from_field(r1)], [a0, a1])
}

fn slots(a: u128, b: u128, c: u128) -> [u128; MAX_MEMBERS] {
    let mut out: [u128; MAX_MEMBERS] = [0; MAX_MEMBERS];
    out[0] = a;
    out[1] = b;
    out[2] = c;
    out
}

global VEC_META: [Field; 7] = [1, 2, 3, 4, 5, 6, 7];

fn vec_out() -> [Field; OUT_FIELDS] {
    out_fields(EthAddress::from_field(0xab), 0x77, 1000, VEC_META)
}

fn pay_hash_with(action: Field, salt: Field) -> Field {
    let (recipients, amounts) = legs(0x2000, 300, 0x2001, 200);
    compute_pot_proposal_hash(
        action,
        salt,
        VEC_VALID_UNTIL,
        VEC_MEMO,
        0,
        recipients,
        amounts,
        [0; MAX_MEMBERS],
        slots(100, 100, 50),
        [0; OUT_FIELDS],
        0,
    )
}

fn vec_msg(proposal_hash: Field) -> Field {
    compute_pot_approval_message(
        AztecAddress::from_field(VEC_POT),
        VEC_CHAIN,
        VEC_VERSION,
        proposal_hash,
    )
}

fn vec_keys() -> ([Field; MAX_MEMBERS], [Field; MAX_MEMBERS]) {
    let mut pk_x: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
    let mut pk_y: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
    pk_x[0] = PK0_X;
    pk_y[0] = PK0_Y;
    pk_x[1] = PK1_X;
    pk_y[1] = PK1_Y;
    pk_x[2] = PK2_X;
    pk_y[2] = PK2_Y;
    (pk_x, pk_y)
}

fn sigs(s0: [Field; 4], s1: [Field; 4], s2: [Field; 4]) -> [[Field; 4]; MAX_MEMBERS] {
    let mut out: [[Field; 4]; MAX_MEMBERS] = [[0; 4]; MAX_MEMBERS];
    out[0] = s0;
    out[1] = s1;
    out[2] = s2;
    out
}

fn approve(
    mode: u32,
    threshold: u32,
    member_count: u32,
    signatures: [[Field; 4]; MAX_MEMBERS],
    hash: Field,
) {
    let (pk_x, pk_y) = vec_keys();
    assert_approved(
        mode,
        threshold,
        member_count,
        pk_x,
        pk_y,
        signatures,
        vec_msg(hash),
    );
}

fn creator_sig(s0: [Field; 4]) -> [[Field; 4]; MAX_MEMBERS] {
    sigs(s0, [0; 4], [0; 4])
}

#[test]
fn test_hash_width() {
    assert_eq(PROPOSAL_HASH_LEN, 35);
}

#[test]
fn test_meta_hash_vector() {
    assert_eq(Poseidon2::hash([1, 2, 3, 4, 5, 6, 7], 7), META_HASH);
}

#[test]
fn test_pay_hash_vector() {
    assert_eq(pay_hash_with(ACTION_PAY, VEC_SALT), PAY_HASH);
}

#[test]
fn test_close_and_refund_hash_vectors() {
    let (recipients, amounts) = legs(0x2000, 50, 0, 0);
    let close = compute_pot_proposal_hash(
        ACTION_CLOSE,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        recipients,
        amounts,
        slots(500, 300, 150),
        [0; MAX_MEMBERS],
        [0; OUT_FIELDS],
        1000,
    );
    let (none_r, none_a) = no_legs();
    let refund = compute_pot_proposal_hash(
        ACTION_REFUND,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        none_r,
        none_a,
        slots(0, 40, 0),
        [0; MAX_MEMBERS],
        [0; OUT_FIELDS],
        700,
    );
    assert_eq(close, CLOSE_HASH);
    assert_eq(refund, REFUND_HASH);
}

fn pay_out_hash(out: [Field; OUT_FIELDS]) -> Field {
    let (recipients, amounts) = no_legs();
    compute_pot_proposal_hash(
        ACTION_PAY,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        recipients,
        amounts,
        [0; MAX_MEMBERS],
        slots(600, 400, 0),
        out,
        0,
    )
}

#[test]
fn test_pay_out_hash_vector() {
    assert_eq(vec_out()[3], META_HASH);
    assert_eq(pay_out_hash(vec_out()), PAY_OUT_HASH);
}

#[test]
fn test_no_out_leg_hashes_as_zero() {
    assert_eq(out_fields(EthAddress::from_field(0xab), 0x77, 0, VEC_META), [0; OUT_FIELDS]);
}

#[test]
fn test_sweep_and_cancel_hash_vectors() {
    let (recipients, amounts) = legs(0x101, 9, 0, 0);
    let sweep = compute_pot_proposal_hash(
        ACTION_SWEEP,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        recipients,
        amounts,
        slots(7, 8, 0),
        [0; MAX_MEMBERS],
        [0; OUT_FIELDS],
        15,
    );
    let (none_r, none_a) = no_legs();
    let cancel = compute_pot_proposal_hash(
        ACTION_CANCEL,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        VEC_SUPERSEDES,
        none_r,
        none_a,
        [0; MAX_MEMBERS],
        [0; MAX_MEMBERS],
        [0; OUT_FIELDS],
        0,
    );
    assert_eq(sweep, SWEEP_HASH);
    assert_eq(cancel, CANCEL_HASH);
}

#[test]
fn test_every_action_vector_signature_verifies() {
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(PAY_SIG0), PAY_HASH);
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(CLOSE_SIG0), CLOSE_HASH);
    approve(
        MODE_CREATOR_ONLY,
        1,
        3,
        creator_sig(REFUND_SIG0),
        REFUND_HASH,
    );
    approve(
        MODE_CREATOR_ONLY,
        1,
        3,
        creator_sig(PAY_OUT_SIG0),
        PAY_OUT_HASH,
    );
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(SWEEP_SIG0), SWEEP_HASH);
    approve(
        MODE_CREATOR_ONLY,
        1,
        3,
        creator_sig(CANCEL_SIG0),
        CANCEL_HASH,
    );
}

/// The proposal hash over an explicit 35-field preimage, read back into the typed arguments.
fn hash_of(input: [Field; PROPOSAL_HASH_LEN]) -> Field {
    let mut recipients = [AztecAddress::zero(); POT_LEGS];
    let mut amounts = [0; POT_LEGS];
    let mut shares = [0; MAX_MEMBERS];
    let mut debits = [0; MAX_MEMBERS];
    let mut out = [0; OUT_FIELDS];
    for i in 0..POT_LEGS {
        recipients[i] = AztecAddress::from_field(input[6 + i]);
        amounts[i] = input[6 + POT_LEGS + i] as u128;
    }
    for i in 0..MAX_MEMBERS {
        shares[i] = input[6 + 2 * POT_LEGS + i] as u128;
        debits[i] = input[6 + 2 * POT_LEGS + MAX_MEMBERS + i] as u128;
    }
    for i in 0..OUT_FIELDS {
        out[i] = input[6 + 2 * POT_LEGS + 2 * MAX_MEMBERS + i];
    }
    compute_pot_proposal_hash(
        input[1],
        input[2],
        input[3] as u64,
        input[4],
        input[5],
        recipients,
        amounts,
        shares,
        debits,
        out,
        input[PROPOSAL_HASH_LEN - 1],
    )
}

#[test]
fn test_proposal_hash_covers_every_field() {
    let mut input: [Field; PROPOSAL_HASH_LEN] = [0; PROPOSAL_HASH_LEN];
    input[0] = 4819;
    for i in 1..PROPOSAL_HASH_LEN {
        input[i] = (i as Field) + 7;
    }
    let base = hash_of(input);
    assert_eq(base, Poseidon2::hash(input, PROPOSAL_HASH_LEN));
    for i in 1..PROPOSAL_HASH_LEN {
        let mut flipped = input;
        flipped[i] = input[i] + 1;
        assert(base != hash_of(flipped));
    }
}

#[test]
fn test_proposal_hash_is_leg_order_sensitive() {
    let (recipients, amounts) = legs(0x2000, 300, 0x2001, 200);
    let (swapped_r, swapped_a) = legs(0x2001, 200, 0x2000, 300);
    let h = |r, a| compute_pot_proposal_hash(
        ACTION_PAY,
        VEC_SALT,
        VEC_VALID_UNTIL,
        VEC_MEMO,
        0,
        r,
        a,
        [0; MAX_MEMBERS],
        slots(100, 100, 50),
        [0; OUT_FIELDS],
        0,
    );
    assert_eq(h(recipients, amounts), PAY_HASH);
    assert(h(recipients, amounts) != h(swapped_r, swapped_a));
}

#[test]
fn test_shares_and_debits_do_not_alias() {
    let (r, a) = no_legs();
    let as_shares = compute_pot_proposal_hash(
        ACTION_CLOSE,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        r,
        a,
        slots(1, 2, 3),
        [0; MAX_MEMBERS],
        [0; OUT_FIELDS],
        6,
    );
    let as_debits = compute_pot_proposal_hash(
        ACTION_CLOSE,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        r,
        a,
        [0; MAX_MEMBERS],
        slots(1, 2, 3),
        [0; OUT_FIELDS],
        6,
    );
    assert(as_shares != as_debits);
}

// =============================================
// APPROVALS AND REPLAY
// =============================================

#[test]
fn test_multisig_threshold_met() {
    approve(
        MODE_MULTISIG,
        2,
        3,
        sigs(PAY_SIG0, PAY_SIG1, [0; 4]),
        PAY_HASH,
    );
    approve(
        MODE_MULTISIG,
        2,
        3,
        sigs([0; 4], PAY_SIG1, PAY_SIG2),
        PAY_HASH,
    );
    approve(
        MODE_MULTISIG,
        3,
        3,
        sigs(PAY_SIG0, PAY_SIG1, PAY_SIG2),
        PAY_HASH,
    );
}

#[test(should_fail_with = "not enough signatures")]
fn test_multisig_under_threshold() {
    approve(
        MODE_MULTISIG,
        2,
        3,
        sigs([0; 4], PAY_SIG1, [0; 4]),
        PAY_HASH,
    );
}

#[test(should_fail_with = "not enough signatures")]
fn test_multisig_no_signatures() {
    approve(MODE_MULTISIG, 1, 3, sigs([0; 4], [0; 4], [0; 4]), PAY_HASH);
}

#[test(should_fail_with = "invalid signature")]
fn test_signature_at_another_slot() {
    approve(
        MODE_MULTISIG,
        2,
        3,
        sigs(PAY_SIG1, PAY_SIG0, [0; 4]),
        PAY_HASH,
    );
}

#[test(should_fail_with = "invalid signature")]
fn test_one_bad_signature_fails_even_over_threshold() {
    approve(
        MODE_MULTISIG,
        2,
        3,
        sigs(PAY_SIG0, PAY_SIG1, CLOSE_SIG0),
        PAY_HASH,
    );
}

#[test(should_fail_with = "signature outside roster")]
fn test_signature_outside_roster() {
    approve(
        MODE_MULTISIG,
        2,
        2,
        sigs(PAY_SIG0, PAY_SIG1, PAY_SIG2),
        PAY_HASH,
    );
}

#[test]
fn test_creator_only_needs_creator() {
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(PAY_SIG0), PAY_HASH);
}

#[test(should_fail_with = "creator signature required")]
fn test_creator_only_rejects_members() {
    approve(
        MODE_CREATOR_ONLY,
        1,
        3,
        sigs([0; 4], PAY_SIG1, PAY_SIG2),
        PAY_HASH,
    );
}

#[test(should_fail_with = "invalid signature")]
fn test_signatures_do_not_carry_to_a_new_salt() {
    approve(
        MODE_MULTISIG,
        2,
        3,
        sigs(PAY_SIG0, PAY_SIG1, [0; 4]),
        pay_hash_with(ACTION_PAY, VEC_SALT + 1),
    );
}

#[test(should_fail_with = "invalid signature")]
fn test_signatures_do_not_carry_to_another_action() {
    approve(
        MODE_MULTISIG,
        2,
        3,
        sigs(PAY_SIG0, PAY_SIG1, [0; 4]),
        pay_hash_with(ACTION_CLOSE, VEC_SALT),
    );
}

#[test(should_fail_with = "invalid signature")]
fn test_refund_approval_does_not_run_as_close() {
    let (r, a) = no_legs();
    let as_close = compute_pot_proposal_hash(
        ACTION_CLOSE,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        r,
        a,
        slots(0, 40, 0),
        [0; MAX_MEMBERS],
        [0; OUT_FIELDS],
        700,
    );
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(REFUND_SIG0), as_close);
}

// An approved out leg pays only the destination it names: another executor, payload or amount is
// another proposal.
#[test(should_fail_with = "invalid signature")]
fn test_out_approval_does_not_carry_to_another_executor() {
    let out = out_fields(EthAddress::from_field(0xac), 0x77, 1000, VEC_META);
    approve(
        MODE_CREATOR_ONLY,
        1,
        3,
        creator_sig(PAY_OUT_SIG0),
        pay_out_hash(out),
    );
}

#[test(should_fail_with = "invalid signature")]
fn test_out_approval_does_not_carry_to_another_payload() {
    let out = out_fields(EthAddress::from_field(0xab), 0x78, 1000, VEC_META);
    approve(
        MODE_CREATOR_ONLY,
        1,
        3,
        creator_sig(PAY_OUT_SIG0),
        pay_out_hash(out),
    );
}

#[test(should_fail_with = "invalid signature")]
fn test_out_approval_does_not_carry_to_another_amount() {
    let out = out_fields(EthAddress::from_field(0xab), 0x77, 1001, VEC_META);
    approve(
        MODE_CREATOR_ONLY,
        1,
        3,
        creator_sig(PAY_OUT_SIG0),
        pay_out_hash(out),
    );
}

#[test(should_fail_with = "invalid signature")]
fn test_close_approval_does_not_carry_to_another_slot_sum() {
    let (recipients, amounts) = legs(0x2000, 50, 0, 0);
    let stale = compute_pot_proposal_hash(
        ACTION_CLOSE,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        recipients,
        amounts,
        slots(500, 300, 150),
        [0; MAX_MEMBERS],
        [0; OUT_FIELDS],
        1001,
    );
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(CLOSE_SIG0), stale);
}

#[test(should_fail_with = "invalid signature")]
fn test_signatures_do_not_carry_to_another_pot() {
    let (pk_x, pk_y) = vec_keys();
    let msg = compute_pot_approval_message(
        AztecAddress::from_field(VEC_POT + 1),
        VEC_CHAIN,
        VEC_VERSION,
        PAY_HASH,
    );
    assert_approved(
        MODE_MULTISIG,
        2,
        3,
        pk_x,
        pk_y,
        sigs(PAY_SIG0, PAY_SIG1, [0; 4]),
        msg,
    );
}

#[test(should_fail_with = "invalid signature")]
fn test_signatures_do_not_carry_to_another_chain() {
    let (pk_x, pk_y) = vec_keys();
    let msg =
        compute_pot_approval_message(AztecAddress::from_field(VEC_POT), 1, VEC_VERSION, PAY_HASH);
    assert_approved(
        MODE_MULTISIG,
        2,
        3,
        pk_x,
        pk_y,
        sigs(PAY_SIG0, PAY_SIG1, [0; 4]),
        msg,
    );
}

#[test]
fn test_close_accepts_close_and_refund() {
    assert_close_action(ACTION_CLOSE);
    assert_close_action(ACTION_REFUND);
}

#[test(should_fail_with = "bad action")]
fn test_close_refuses_pay() {
    assert_close_action(ACTION_PAY);
}

#[test(should_fail_with = "bad action")]
fn test_close_refuses_sweep() {
    assert_close_action(ACTION_SWEEP);
}

// =============================================
// NULLIFIERS
// =============================================

// The executed-proposal nullifier is a pure function of (hash, key): the second execution of one
// proposal pushes the same value and the tx is rejected as a duplicate.
#[test]
fn test_proposal_nullifier_is_once_only_per_hash() {
    let n = pot_proposal_nullifier(PAY_HASH, 42);
    assert_eq(n, pot_proposal_nullifier(PAY_HASH, 42));
    assert(n != pot_proposal_nullifier(pay_hash_with(ACTION_PAY, VEC_SALT + 1), 42));
    assert(n != pot_proposal_nullifier(PAY_HASH, 43));
    assert(n != PAY_HASH);
}

// A superseding proposal pushes its target's nullifier, which is exactly what the target pushes, so
// whichever runs second is a duplicate. CANCEL is a proposal that does only that.
#[test]
fn test_supersede_and_cancel_spend_the_target() {
    let target = pot_proposal_nullifier(VEC_SUPERSEDES, 42);
    assert_eq(target, pot_proposal_nullifier(VEC_SUPERSEDES, 42));
    assert(target != pot_proposal_nullifier(CANCEL_HASH, 42));
    assert(target != pot_proposal_nullifier(PAY_OUT_HASH, 42));
}

#[test]
fn test_nullifier_domains_are_disjoint() {
    let close = pot_terminal_nullifier(ACTION_CLOSE, 42);
    let refund = pot_terminal_nullifier(ACTION_REFUND, 42);
    assert_eq(close, pot_terminal_nullifier(ACTION_CLOSE, 42));
    assert(close != refund);
    assert(close != pot_terminal_nullifier(ACTION_CLOSE, 43));
    assert(close != pot_proposal_nullifier(ACTION_CLOSE, 42));
    assert(refund != pot_proposal_nullifier(ACTION_REFUND, 42));
}

// =============================================
// LEGS, CAPS, ROUTES
// =============================================

#[test]
fn test_checked_legs_counts_and_sums() {
    let (recipients, amounts) = legs(0x2000, 300, 0x2001, 200);
    let (count, sum) = checked_legs(recipients, amounts, AztecAddress::from_field(VEC_POT));
    assert_eq(count, 2);
    assert_eq(sum, 500);
    let (none_r, none_a) = no_legs();
    let (zero, _) = checked_legs(none_r, none_a, AztecAddress::from_field(VEC_POT));
    assert_eq(zero, 0);
}

#[test]
fn test_checked_legs_allows_repeat_recipient() {
    let (recipients, amounts) = legs(0x2000, 300, 0x2000, 200);
    let (count, sum) = checked_legs(recipients, amounts, AztecAddress::from_field(VEC_POT));
    assert_eq(count, 2);
    assert_eq(sum, 500);
}

#[test(should_fail_with = "malformed leg")]
fn test_checked_legs_rejects_amount_without_recipient() {
    let (recipients, amounts) = legs(0x2000, 300, 0, 200);
    let _ = checked_legs(recipients, amounts, AztecAddress::from_field(VEC_POT));
}

#[test(should_fail_with = "malformed leg")]
fn test_checked_legs_rejects_recipient_without_amount() {
    let (recipients, amounts) = legs(0x2000, 300, 0x2001, 0);
    let _ = checked_legs(recipients, amounts, AztecAddress::from_field(VEC_POT));
}

#[test(should_fail_with = "leg to the pot")]
fn test_checked_legs_rejects_leg_to_pot() {
    let (recipients, amounts) = legs(VEC_POT, 300, 0, 0);
    let _ = checked_legs(recipients, amounts, AztecAddress::from_field(VEC_POT));
}

#[test]
fn test_legs_to_roster_accepts_members() {
    let (members, _, _) = five_member_roster();
    let (recipients, _) = legs(100, 1, 104, 1);
    legs_to_roster(recipients, members, 5);
    let (none_r, _) = no_legs();
    legs_to_roster(none_r, members, 5);
}

#[test(should_fail_with = "leg outside roster")]
fn test_legs_to_roster_rejects_outsider() {
    let (members, _, _) = five_member_roster();
    let (recipients, _) = legs(100, 1, 0x9999, 1);
    legs_to_roster(recipients, members, 5);
}

#[test(should_fail_with = "leg outside roster")]
fn test_legs_to_roster_rejects_slot_past_count() {
    let (members, _, _) = five_member_roster();
    let (recipients, _) = legs(104, 1, 0, 0);
    legs_to_roster(recipients, members, 4);
}

#[test]
fn test_slot_padding_inside_roster() {
    slot_padding_zero(slots(1, 2, 3), 3);
}

#[test(should_fail_with = "padding slot amount")]
fn test_slot_padding_rejects_amount_past_roster() {
    slot_padding_zero(slots(1, 2, 3), 2);
}

#[test]
fn test_cap_split() {
    assert_eq(cap_split(0), (0, 0));
    assert_eq(cap_split(5), (5, 0));
    assert_eq(cap_split(TX_AMOUNT_CAP), (TX_AMOUNT_CAP, 0));
    assert_eq(cap_split(TX_AMOUNT_CAP + 1), (TX_AMOUNT_CAP, 1));
    assert_eq(cap_split(3 * TX_AMOUNT_CAP), (TX_AMOUNT_CAP, 2 * TX_AMOUNT_CAP));
}

#[test]
fn test_share_cap() {
    assert_eq(SHARE_CAP, 2_066_400_000_000_000_000_000);
    assert_eq(cap_split_shares(5), (5, 0));
    assert_eq(cap_split_shares(SHARE_CAP), (SHARE_CAP, 0));
    assert_eq(cap_split_shares(TX_AMOUNT_CAP), (SHARE_CAP, TX_AMOUNT_CAP - SHARE_CAP));
}

// =============================================
// OUT LEGS
// =============================================

fn portal() -> EthAddress {
    EthAddress::from_field(0xbeef)
}

fn exec() -> EthAddress {
    EthAddress::from_field(0xab)
}

#[test]
fn test_out_leg_rules() {
    // DAI pot: legs, no out.
    assert(!assert_out(EthAddress::zero(), 0, EthAddress::zero(), 2));
    // A pot that saves: one out leg up to SHARE_CAP, or none.
    assert(assert_out(exec(), 1, portal(), 0));
    assert(assert_out(exec(), SHARE_CAP, portal(), 0));
    assert(!assert_out(exec(), 0, portal(), 0));
}

#[test(should_fail_with = "out leg in a DAI pot")]
fn test_dai_pot_refuses_an_out_leg() {
    let _ = assert_out(exec(), 1000, EthAddress::zero(), 0);
}

#[test(should_fail_with = "a pot that saves pays no legs")]
fn test_saving_pot_refuses_legs() {
    let _ = assert_out(exec(), 1000, portal(), 1);
}

#[test(should_fail_with = "a pot that saves pays no legs")]
fn test_saving_pot_refuses_legs_without_out() {
    let _ = assert_out(EthAddress::zero(), 0, portal(), 2);
}

#[test(should_fail_with = "out over the share cap")]
fn test_out_over_share_cap_fails() {
    let _ = assert_out(exec(), SHARE_CAP + 1, portal(), 0);
}

#[test(should_fail_with = "executor required")]
fn test_out_without_executor_fails() {
    let _ = assert_out(EthAddress::zero(), 1000, portal(), 0);
}

#[test]
fn test_pay_burns_exactly_the_debits() {
    assert_debits_match_out(slots(600, 400, 0), 1000);
}

#[test(should_fail_with = "debits must equal the out amount")]
fn test_pay_with_debits_under_the_out_fails() {
    assert_debits_match_out(slots(600, 399, 0), 1000);
}

#[test(should_fail_with = "debits must equal the out amount")]
fn test_pay_with_debits_over_the_out_fails() {
    assert_debits_match_out(slots(600, 401, 0), 1000);
}

#[test]
fn test_slots_total_matches() {
    assert_slots_total(950, 950);
}

#[test(should_fail_with = "slots changed since signing")]
fn test_stale_slots_total_fails() {
    assert_slots_total(951, 950);
}

// =============================================
// ARRIVALS AND CREDIT
// =============================================

global NHK: Field = 0x42;
global CHAIN: Field = 31337;
fn token() -> AztecAddress {
    AztecAddress::from_field(0x3000)
}

fn pot() -> AztecAddress {
    AztecAddress::from_field(VEC_POT)
}

fn arrival(member: u32) -> Field {
    arrival_message_hash(
        portal(),
        CHAIN,
        token(),
        VEC_VERSION,
        NHK,
        member,
        pot(),
        1000,
        7,
    )
}

#[test]
fn test_arrival_vectors() {
    assert_eq(arrival_salt(NHK, 1), ARRIVAL_SALT_1);
    assert_eq(arrival_nullifier(0x99, NHK), ARRIVAL_NULLIFIER);
}

// The pot proves the message a deposit for member i made: the portal's message under member i's salt
// with the pot as recipient.
#[test]
fn test_arrival_is_the_portal_deposit_for_that_member() {
    let deposit = compute_deposit_message_hash(
        portal(),
        CHAIN,
        token(),
        VEC_VERSION,
        arrival_salt(NHK, 1),
        pot(),
        1000,
        7,
    );
    assert_eq(arrival(1), deposit);
}

// Any other member, portal, token, recipient, amount or leaf is a message no deposit made, so its
// membership proof fails.
#[test]
fn test_arrival_binds_member_portal_token_recipient_amount_and_leaf() {
    let base = arrival(1);
    assert(base != arrival(0));
    assert(base != arrival(2));
    assert(
        base
            != arrival_message_hash(
                EthAddress::from_field(0xbeee),
                CHAIN,
                token(),
                VEC_VERSION,
                NHK,
                1,
                pot(),
                1000,
                7,
            ),
    );
    assert(
        base
            != arrival_message_hash(
                portal(),
                CHAIN,
                AztecAddress::from_field(0x3001),
                VEC_VERSION,
                NHK,
                1,
                pot(),
                1000,
                7,
            ),
    );
    assert(
        base
            != arrival_message_hash(
                portal(),
                CHAIN,
                token(),
                VEC_VERSION,
                NHK,
                1,
                AztecAddress::from_field(0x1235),
                1000,
                7,
            ),
    );
    assert(
        base
            != arrival_message_hash(
                portal(),
                CHAIN,
                token(),
                VEC_VERSION,
                NHK,
                1,
                pot(),
                1001,
                7,
            ),
    );
    assert(
        base
            != arrival_message_hash(
                portal(),
                CHAIN,
                token(),
                VEC_VERSION,
                NHK,
                1,
                pot(),
                1000,
                8,
            ),
    );
    assert(
        base
            != arrival_message_hash(
                portal(),
                CHAIN,
                token(),
                VEC_VERSION,
                NHK + 1,
                1,
                pot(),
                1000,
                7,
            ),
    );
}

// A deposit made to the pot under a salt outsiders could compute (here, a plain recipient salt) is
// no member's arrival.
#[test]
fn test_deposit_under_another_salt_is_no_arrival() {
    let deposit = compute_deposit_message_hash(
        portal(),
        CHAIN,
        token(),
        VEC_VERSION,
        0x5a17,
        pot(),
        1000,
        7,
    );
    for i in 0..MAX_MEMBERS {
        assert(deposit != arrival(i));
    }
}

// Each deposit is credited once, ever: the second credit pushes the same nullifier.
#[test]
fn test_arrival_nullifier_is_once_per_deposit() {
    let n = arrival_nullifier(arrival(1), NHK);
    assert_eq(n, arrival_nullifier(arrival(1), NHK));
    assert(n != arrival_nullifier(arrival(2), NHK));
    assert(n != arrival_nullifier(arrival(1), NHK + 1));
    assert(n != pot_proposal_nullifier(arrival(1), NHK));
    assert(n != arrival(1));
}

#[test]
fn test_credit_groups_fold_per_member() {
    let groups = credit_groups([1, 2, 1, 0], [10, 20, 5, 0], 3);
    assert_eq(groups, [15, 20, 0, 0]);
    let groups = credit_groups([2, 2, 2, 2], [1, 2, 3, 4], 3);
    assert_eq(groups, [10, 0, 0, 0]);
    let groups = credit_groups([0, 0, 1, 0], [0, 0, 7, 0], 3);
    assert_eq(groups, [0, 0, 7, 0]);
}

#[test]
fn test_credit_groups_keep_slot_zero_apart_from_padding() {
    let groups = credit_groups([0, 0, 0, 0], [3, 0, 4, 0], 3);
    assert_eq(groups, [7, 0, 0, 0]);
}

#[test]
fn test_credit_batch_size() {
    assert_eq(CREDIT_BATCH, 4);
}

#[test(should_fail_with = "credit outside roster")]
fn test_credit_outside_roster_fails() {
    let _ = credit_groups([3, 0, 0, 0], [10, 0, 0, 0], 3);
}

#[test(should_fail_with = "malformed credit")]
fn test_credit_padding_with_a_member_fails() {
    let _ = credit_groups([1, 2, 0, 0], [10, 0, 0, 0], 3);
}

#[test(should_fail_with = "nothing to credit")]
fn test_empty_credit_fails() {
    let _ = credit_groups([0; CREDIT_BATCH], [0; CREDIT_BATCH], 3);
}

#[test]
fn test_credit_adds_to_an_open_or_closed_slot() {
    let (open, _) = settle_slot(
        Option::some(PotNote { total: 10, closed: false }),
        SLOT_CREDIT,
        5,
        false,
        false,
    );
    assert_eq(open, PotNote { total: 15, closed: false });
    let (closed, _) = settle_slot(
        Option::some(PotNote { total: 0, closed: true }),
        SLOT_CREDIT,
        5,
        false,
        false,
    );
    assert_eq(closed, PotNote { total: 5, closed: true });
    let (fresh, _) = settle_slot(Option::none(), SLOT_CREDIT, 5, false, false);
    assert_eq(fresh, PotNote { total: 5, closed: false });
}

#[test(should_fail_with = "a credit never pushes")]
fn test_credit_with_push_fails() {
    let _ = settle_slot(
        Option::some(PotNote { total: 0, closed: true }),
        SLOT_CREDIT,
        5,
        true,
        false,
    );
}

// =============================================
// PAYOUT TICKETS AND PUSH OUT
// =============================================

fn ticket(slot: u32, executor: Field, payload: Field, min_out: u128, valid_until: u64) -> Field {
    payout_ticket_message(
        pot(),
        VEC_CHAIN,
        VEC_VERSION,
        slot,
        EthAddress::from_field(executor),
        payload,
        min_out,
        valid_until,
    )
}

fn pk(i: u32) -> EmbeddedCurvePoint {
    let (pk_x, pk_y) = vec_keys();
    EmbeddedCurvePoint::new(pk_x[i], pk_y[i])
}

#[test]
fn test_ticket_vector_verifies_for_its_owner() {
    let msg = ticket(1, 0xab, 0x77, 900, VEC_VALID_UNTIL);
    assert_eq(msg, TICKET_MSG);
    assert(pot_signature_valid(pk(1), TICKET_SIG1, msg));
}

// A push checks the ticket against the slot's own key, so another member's ticket never moves it.
#[test]
fn test_ticket_from_another_member_fails() {
    let msg = ticket(1, 0xab, 0x77, 900, VEC_VALID_UNTIL);
    assert(!pot_signature_valid(pk(0), TICKET_SIG1, msg));
    assert(!pot_signature_valid(pk(2), TICKET_SIG1, msg));
}

#[test]
fn test_ticket_binds_every_field() {
    let sig_ok = |msg| pot_signature_valid(pk(1), TICKET_SIG1, msg);
    assert(!sig_ok(ticket(0, 0xab, 0x77, 900, VEC_VALID_UNTIL)));
    assert(!sig_ok(ticket(1, 0xac, 0x77, 900, VEC_VALID_UNTIL)));
    assert(!sig_ok(ticket(1, 0xab, 0x78, 900, VEC_VALID_UNTIL)));
    assert(!sig_ok(ticket(1, 0xab, 0x77, 899, VEC_VALID_UNTIL)));
    assert(!sig_ok(ticket(1, 0xab, 0x77, 900, VEC_VALID_UNTIL + 1)));
    let other_pot = payout_ticket_message(
        AztecAddress::from_field(VEC_POT + 1),
        VEC_CHAIN,
        VEC_VERSION,
        1,
        EthAddress::from_field(0xab),
        0x77,
        900,
        VEC_VALID_UNTIL,
    );
    assert(!sig_ok(other_pot));
    let other_chain = payout_ticket_message(
        pot(),
        1,
        VEC_VERSION,
        1,
        EthAddress::from_field(0xab),
        0x77,
        900,
        VEC_VALID_UNTIL,
    );
    assert(!sig_ok(other_chain));
}

#[test]
fn test_ticket_and_approval_domains_are_disjoint() {
    assert(TICKET_MSG != vec_msg(TICKET_MSG));
    assert(
        ticket(1, 0xab, 0x77, 900, VEC_VALID_UNTIL)
            != compute_pot_approval_message(pot(), VEC_CHAIN, VEC_VERSION, 1),
    );
}

#[test]
fn test_push_out_burns_a_closed_slot() {
    let (after, paid) = push_out_slot(
        Option::some(PotNote { total: 1000, closed: true }),
        900,
        false,
    );
    assert_eq(paid, 1000);
    assert_eq(after, PotNote { total: 0, closed: true });
}

#[test]
fn test_push_out_chunks_at_the_share_cap() {
    let slot = Option::some(PotNote { total: SHARE_CAP + 5, closed: true });
    let (after, first) = push_out_slot(slot, 1, false);
    assert_eq(first, SHARE_CAP);
    assert_eq(after, PotNote { total: 5, closed: true });
    let (after, second) = push_out_slot(Option::some(after), 1, false);
    assert_eq(second, 5);
    assert_eq(after.total, 0);
}

#[test(should_fail_with = "payout under the ticket minimum")]
fn test_push_out_under_min_out_fails() {
    let _ = push_out_slot(
        Option::some(PotNote { total: 899, closed: true }),
        900,
        false,
    );
}

#[test(should_fail_with = "pot is still open")]
fn test_push_out_on_an_open_slot_before_the_refund_date_fails() {
    let _ = push_out_slot(
        Option::some(PotNote { total: 1000, closed: false }),
        900,
        false,
    );
}

#[test]
fn test_push_out_after_the_refund_date_returns_an_open_slot() {
    let (after, paid) = push_out_slot(
        Option::some(PotNote { total: 1000, closed: false }),
        900,
        true,
    );
    assert_eq(paid, 1000);
    assert_eq(after, PotNote { total: 0, closed: false });
}

#[test]
fn test_push_out_on_an_empty_slot_burns_nothing() {
    let (after, paid) = push_out_slot(Option::some(PotNote { total: 0, closed: true }), 900, false);
    assert_eq(paid, 0);
    assert_eq(after, PotNote { total: 0, closed: true });
    let (after, paid) = push_out_slot(Option::none(), 900, false);
    assert_eq(paid, 0);
    assert_eq(after, PotNote { total: 0, closed: false });
}

// =============================================
// BACKING
// =============================================

/// The pot's share balance and slots through credits, a pay, a close and the pushes. Every credit
/// adds exactly its proven deposit to the balance and one slot; every burn takes exactly what it
/// removes from slots; so the slots never claim more than the pot holds.
#[test]
fn test_backing_invariant_through_a_pot_that_saves() {
    let mut balance: u128 = 0;
    let mut slot = [Option::none(); MAX_MEMBERS];
    let sum = |s: [Option<PotNote>; MAX_MEMBERS]| {
        let mut t: u128 = 0;
        for i in 0..MAX_MEMBERS {
            t += s[i].map_or(0, |n: PotNote| n.total);
        }
        t
    };

    // Four arrivals in one credit: two for member 1.
    let indices = [0, 1, 2, 1];
    let amounts = [400, 250, 300, 50];
    let groups = credit_groups(indices, amounts, 3);
    for k in 0..CREDIT_BATCH {
        balance += amounts[k];
        if groups[k] != 0 {
            let (note, _) = settle_slot(slot[indices[k]], SLOT_CREDIT, groups[k], false, false);
            slot[indices[k]] = Option::some(note);
        }
    }
    assert_eq(slot[1].unwrap().total, 300);
    assert_eq(sum(slot), balance);

    // A pay out leg of 200, debited 120 + 80.
    let debits = slots(120, 80, 0);
    assert_debits_match_out(debits, 200);
    for i in 0..3 {
        slot[i] = Option::some(debited_slot(slot[i].unwrap(), debits[i]));
    }
    balance -= 200;
    assert_eq(sum(slot), balance);

    // Close as added, against the slot sum the signers saw.
    let seen = sum(slot);
    assert_slots_total(seen, 800);
    let shares = slots(280, 220, 300);
    for i in 0..3 {
        let (note, _) = settle_slot(slot[i], ACTION_CLOSE, shares[i], false, false);
        slot[i] = Option::some(note);
    }
    assert(sum(slot) <= balance);

    // A late arrival for member 2 goes to their closed slot.
    let (note, _) = settle_slot(slot[2], SLOT_CREDIT, 10, false, false);
    slot[2] = Option::some(note);
    balance += 10;

    // Every slot pushed out on its owner's ticket.
    for i in 0..3 {
        let before = slot[i].unwrap().total;
        let (note, paid) = push_out_slot(slot[i], 1, false);
        assert(paid <= before);
        assert(paid <= SHARE_CAP);
        balance -= paid;
        slot[i] = Option::some(note);
        assert(sum(slot) <= balance);
    }
    assert_eq(sum(slot), 0);
    assert_eq(balance, 0);
}

// =============================================
// LIFECYCLE
// =============================================

#[test]
fn test_state_counts_actions_until_close() {
    let s = next_state(Option::none(), 0);
    assert_eq(s, PotStateNote { ended: 0, actions: 1 });
    let s = next_state(Option::some(s), 0);
    let s = next_state(Option::some(s), ACTION_CLOSE);
    assert_eq(s, PotStateNote { ended: ACTION_CLOSE, actions: 3 });
}

#[test(should_fail_with = "pot is closed")]
fn test_pay_after_close_reverts() {
    let closed = next_state(Option::none(), ACTION_CLOSE);
    let _ = next_state(Option::some(closed), 0);
}

#[test(should_fail_with = "pot is closed")]
fn test_second_close_reverts() {
    let refunded = next_state(Option::none(), ACTION_REFUND);
    let _ = next_state(Option::some(refunded), ACTION_CLOSE);
}

#[test]
fn test_seen_state_keeps_the_slot_sum_when_no_action_ran() {
    assert_eq(seen_state(1000, 0), 1000);
    assert(seen_state(1000, 1) != seen_state(1000, 0));
    assert(seen_state(0, 1) != seen_state(0xffffffffffffffffffffffffffffffff, 0));
}

#[test]
fn test_close_runs_on_the_action_count_it_saw() {
    let paid = next_state(Option::none(), 0);
    assert_eq(
        ended_state(Option::some(paid), ACTION_CLOSE, 1),
        PotStateNote { ended: ACTION_CLOSE, actions: 2 },
    );
}

#[test(should_fail_with = "pot changed since signing")]
fn test_close_after_another_payment_reverts() {
    let paid = next_state(Option::none(), 0);
    let _ = ended_state(Option::some(paid), ACTION_CLOSE, 0);
}

#[test]
fn test_sweeps_count_as_actions() {
    let closed = ended_state(Option::none(), ACTION_CLOSE, 0);
    let swept = swept_state(Option::some(closed), ACTION_CLOSE, 1);
    assert_eq(swept, PotStateNote { ended: ACTION_CLOSE, actions: 2 });
    assert_eq(swept_state(Option::some(swept), ACTION_CLOSE, 2).actions, 3);
}

#[test(should_fail_with = "pot changed since signing")]
fn test_second_sweep_on_the_same_state_reverts() {
    let closed = ended_state(Option::none(), ACTION_CLOSE, 0);
    let swept = swept_state(Option::some(closed), ACTION_CLOSE, 1);
    let _ = swept_state(Option::some(swept), ACTION_CLOSE, 1);
}

#[test(should_fail_with = "pot has not ended")]
fn test_sweep_of_an_open_pot_reverts() {
    let paid = next_state(Option::none(), 0);
    let _ = swept_state(Option::some(paid), ACTION_CLOSE, 1);
}

#[test(should_fail_with = "pot has not ended")]
fn test_sweep_names_how_the_pot_ended() {
    let refunded = ended_state(Option::none(), ACTION_REFUND, 0);
    let _ = swept_state(Option::some(refunded), ACTION_CLOSE, 1);
}

#[test]
fn test_fund_adds_to_the_slot() {
    let s = funded_slot(Option::none(), 70);
    assert_eq(s, PotNote { total: 70, closed: false });
    assert_eq(funded_slot(Option::some(s), 30), PotNote { total: 100, closed: false });
}

#[test]
fn test_debit_reduces_the_slot() {
    assert_eq(
        debited_slot(PotNote { total: 150, closed: false }, 100),
        PotNote { total: 50, closed: false },
    );
}

#[test(should_fail_with = "debit over slot")]
fn test_debit_over_slot_reverts() {
    let _ = debited_slot(PotNote { total: 10, closed: false }, 11);
}

#[test(should_fail_with = "pot is closed")]
fn test_fund_after_close_reverts() {
    let _ = funded_slot(Option::some(PotNote { total: 0, closed: true }), 1);
}

#[test(should_fail_with = "pot is closed")]
fn test_debit_after_close_reverts() {
    let _ = debited_slot(PotNote { total: 50, closed: true }, 1);
}

// =============================================
// SLOT FRAMES: CLOSE, SWEEP, PUSH
// =============================================

global CALLER: Field = 0xca11e4;

/// Runs one roster-wide pass the way `settle_frames` and `settle_slots` do: frame by frame, each
/// touched slot through `settle_slot`, each payout sent to the frame's member at that slot.
fn run_frames(
    prev: [Option<PotNote>; MAX_MEMBERS],
    kind: Field,
    members: [AztecAddress; MAX_MEMBERS],
    amounts: [u128; MAX_MEMBERS],
    pushes: [bool; MAX_MEMBERS],
    refund_date_passed: bool,
    member_count: u32,
) -> ([Option<PotNote>; MAX_MEMBERS], [AztecAddress; MAX_MEMBERS], [u128; MAX_MEMBERS]) {
    let mut after = prev;
    let mut paid_to = [AztecAddress::zero(); MAX_MEMBERS];
    let mut paid = [0; MAX_MEMBERS];
    for f in 0..(MAX_MEMBERS / SLOT_FRAME) {
        let start = f * SLOT_FRAME;
        let frame_members = frame_slice(members, start);
        let frame_amounts = frame_slice(amounts, start);
        let frame_pushes = frame_slice(pushes, start);
        for j in 0..SLOT_FRAME {
            let i = start + j;
            if slot_touched(kind, i, member_count, frame_amounts[j], frame_pushes[j]) {
                let (note, out) = settle_slot(
                    prev[i],
                    kind,
                    frame_amounts[j],
                    frame_pushes[j],
                    refund_date_passed,
                );
                after[i] = Option::some(note);
                if out != 0 {
                    paid_to[i] = frame_members[j];
                    paid[i] = out;
                }
            }
        }
    }
    (after, paid_to, paid)
}

fn three_funded() -> [Option<PotNote>; MAX_MEMBERS] {
    let mut s = [Option::none(); MAX_MEMBERS];
    s[0] = Option::some(PotNote { total: 400, closed: false });
    s[1] = Option::some(PotNote { total: 300, closed: false });
    s[2] = Option::some(PotNote { total: 300, closed: false });
    s
}

#[test]
fn test_close_sets_every_roster_slot_and_closes_it() {
    let (members, _, _) = five_member_roster();
    let (after, _, paid) = run_frames(
        three_funded(),
        ACTION_CLOSE,
        members,
        slots(500, 300, 200),
        [false; MAX_MEMBERS],
        false,
        5,
    );
    assert_eq(after[0].unwrap(), PotNote { total: 500, closed: true });
    assert_eq(after[2].unwrap(), PotNote { total: 200, closed: true });
    // Never-funded slots are sealed too, so a later `fund` finds them closed.
    assert_eq(after[3].unwrap(), PotNote { total: 0, closed: true });
    assert_eq(after[4].unwrap(), PotNote { total: 0, closed: true });
    assert(after[5].is_none());
    assert_eq(paid, [0; MAX_MEMBERS]);
}

#[test]
fn test_refund_adds_extras_to_every_slot() {
    let (members, _, _) = five_member_roster();
    let mut prev = three_funded();
    // A `fund` landed after signing; the refund still returns it.
    prev[1] = Option::some(PotNote { total: 301, closed: false });
    let (after, _, _) = run_frames(
        prev,
        ACTION_REFUND,
        members,
        slots(0, 40, 0),
        [false; MAX_MEMBERS],
        false,
        3,
    );
    assert_eq(after[0].unwrap(), PotNote { total: 400, closed: true });
    assert_eq(after[1].unwrap(), PotNote { total: 341, closed: true });
    assert_eq(after[2].unwrap(), PotNote { total: 300, closed: true });
}

#[test]
fn test_close_with_inline_push_pays_a_small_roster_in_the_close() {
    let (members, _, _) = five_member_roster();
    let mut pushes = [false; MAX_MEMBERS];
    pushes[0] = true;
    pushes[1] = true;
    pushes[2] = true;
    let (after, paid_to, paid) = run_frames(
        three_funded(),
        ACTION_CLOSE,
        members,
        slots(500, 300, 200),
        pushes,
        false,
        3,
    );
    for i in 0..3 {
        assert_eq(paid_to[i], members[i]);
        assert_eq(after[i].unwrap(), PotNote { total: 0, closed: true });
    }
    assert_eq(paid, slots(500, 300, 200));
}

#[test]
fn test_a_third_party_push_reaches_the_slot_owner() {
    let (members, _, _) = five_member_roster();
    let (closed, _, _) = run_frames(
        three_funded(),
        ACTION_CLOSE,
        members,
        slots(500, 300, 200),
        [false; MAX_MEMBERS],
        false,
        5,
    );
    // Whoever runs the push (here an outsider) is not an input: slot 1 pays member 1.
    let mut pushes = [false; MAX_MEMBERS];
    pushes[1] = true;
    let (after, paid_to, paid) = run_frames(
        closed,
        SLOT_PUSH,
        members,
        [0; MAX_MEMBERS],
        pushes,
        false,
        5,
    );
    assert_eq(paid_to[1], members[1]);
    assert(paid_to[1] != AztecAddress::from_field(CALLER));
    assert_eq(paid[1], 300);
    assert_eq(after[1].unwrap(), PotNote { total: 0, closed: true });
    assert_eq(after[0].unwrap().total, 500);
    assert_eq(paid[0], 0);
}

#[test]
fn test_batched_push_pays_every_credited_slot_across_frames() {
    let mut members = [AztecAddress::zero(); MAX_MEMBERS];
    let mut prev = [Option::none(); MAX_MEMBERS];
    let mut shares = [0; MAX_MEMBERS];
    for i in 0..MAX_MEMBERS {
        members[i] = AztecAddress::from_field((i as Field) + 100);
        prev[i] = Option::some(PotNote { total: 10, closed: false });
        shares[i] = (i as u128) + 1;
    }
    let (closed, _, _) = run_frames(
        prev,
        ACTION_CLOSE,
        members,
        shares,
        [false; MAX_MEMBERS],
        false,
        10,
    );
    let (after, paid_to, paid) = run_frames(
        closed,
        SLOT_PUSH,
        members,
        [0; MAX_MEMBERS],
        [true; MAX_MEMBERS],
        false,
        10,
    );
    for i in 0..MAX_MEMBERS {
        assert_eq(paid_to[i], members[i]);
        assert_eq(paid[i], shares[i]);
        assert_eq(after[i].unwrap(), PotNote { total: 0, closed: true });
    }
}

#[test]
fn test_double_push_is_harmless() {
    let (members, _, _) = five_member_roster();
    let mut pushes = [false; MAX_MEMBERS];
    pushes[0] = true;
    pushes[2] = true;
    let (closed, _, _) = run_frames(
        three_funded(),
        ACTION_CLOSE,
        members,
        slots(500, 300, 200),
        pushes,
        false,
        3,
    );
    let (after, _, paid) = run_frames(
        closed,
        SLOT_PUSH,
        members,
        [0; MAX_MEMBERS],
        pushes,
        false,
        3,
    );
    assert_eq(paid, [0; MAX_MEMBERS]);
    assert_eq(after[0].unwrap(), PotNote { total: 0, closed: true });
    assert_eq(after[1].unwrap(), PotNote { total: 300, closed: true });
}

#[test]
fn test_push_moves_a_large_share_in_cap_sized_chunks() {
    let slot = Option::some(PotNote { total: TX_AMOUNT_CAP + 5, closed: true });
    let (after, first) = settle_slot(slot, SLOT_PUSH, 0, true, false);
    assert_eq(first, TX_AMOUNT_CAP);
    assert_eq(after, PotNote { total: 5, closed: true });
    let (after, second) = settle_slot(Option::some(after), SLOT_PUSH, 0, true, false);
    assert_eq(second, 5);
    assert_eq(after.total, 0);
}

#[test(should_fail_with = "pot is still open")]
fn test_push_on_an_open_pot_without_refund_date_fails() {
    let _ = settle_slot(
        Option::some(PotNote { total: 50, closed: false }),
        SLOT_PUSH,
        0,
        true,
        false,
    );
}

#[test]
fn test_push_after_the_refund_date_returns_an_open_slot() {
    let (after, paid) = settle_slot(
        Option::some(PotNote { total: 50, closed: false }),
        SLOT_PUSH,
        0,
        true,
        true,
    );
    assert_eq(paid, 50);
    assert_eq(after, PotNote { total: 0, closed: false });
    let (empty, nothing) = settle_slot(Option::none(), SLOT_PUSH, 0, true, true);
    assert_eq(nothing, 0);
    assert_eq(empty, PotNote { total: 0, closed: false });
}

#[test]
fn test_push_touches_only_chosen_slots() {
    assert(slot_touched(SLOT_PUSH, 1, 3, 0, true));
    assert(!slot_touched(SLOT_PUSH, 1, 3, 0, false));
    assert(!slot_touched(SLOT_PUSH, 3, 3, 0, true));
    assert(slot_touched(ACTION_CLOSE, 2, 3, 0, false));
    assert(!slot_touched(ACTION_CLOSE, 3, 3, 0, false));
    assert(slot_touched(ACTION_SWEEP, 0, 3, 5, false));
    assert(slot_touched(ACTION_SWEEP, 0, 3, 0, false));
    assert(!slot_touched(ACTION_SWEEP, 3, 3, 5, false));
}

#[test(should_fail_with = "push outside roster")]
fn test_push_outside_roster_fails() {
    let mut pushes = [false; MAX_MEMBERS];
    pushes[3] = true;
    let _ = push_count(pushes, 3);
}

#[test]
fn test_sweep_adds_late_money_to_closed_slots() {
    let (after, paid) = settle_slot(
        Option::some(PotNote { total: 0, closed: true }),
        ACTION_SWEEP,
        9,
        true,
        false,
    );
    assert_eq(paid, 9);
    assert_eq(after, PotNote { total: 0, closed: true });
}

#[test(should_fail_with = "pot is open")]
fn test_sweep_on_an_open_slot_fails() {
    let _ = settle_slot(
        Option::some(PotNote { total: 5, closed: false }),
        ACTION_SWEEP,
        9,
        false,
        false,
    );
}

#[test(should_fail_with = "pot is closed")]
fn test_closing_a_closed_slot_reverts() {
    let _ = settle_slot(
        Option::some(PotNote { total: 5, closed: true }),
        ACTION_REFUND,
        0,
        false,
        false,
    );
}

#[test(should_fail_with = "push carries no amount")]
fn test_push_with_an_amount_fails() {
    let _ = settle_slot(
        Option::some(PotNote { total: 5, closed: true }),
        SLOT_PUSH,
        1,
        true,
        false,
    );
}

#[test]
fn test_frame_slice() {
    let values = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    assert_eq(frame_slice(values, 0), [0, 1, 2, 3, 4]);
    assert_eq(frame_slice(values, SLOT_FRAME), [5, 6, 7, 8, 9]);
}
