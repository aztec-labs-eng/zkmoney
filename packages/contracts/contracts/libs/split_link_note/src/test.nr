use crate::{
    ACTION_CANCEL, ACTION_CLOSE, ACTION_PAY, ACTION_REFUND, ACTION_SAVINGS_IN, ACTION_SAVINGS_OUT,
    ACTION_SWEEP, assert_approved, assert_close_action, assert_savings_route, cap_split, check_roster,
    checked_config_data, checked_legs, checked_member_index, compute_members_hash,
    compute_pot_approval_message, compute_pot_immutables_hash, compute_pot_proposal_hash,
    debited_slot, frame_slice, funded_slot, is_valid_signer_pubkey, legs_to_roster, MAX_MEMBERS,
    MODE_CREATOR_ONLY, MODE_MULTISIG, next_state, pack_config_data, POT_LEGS, pot_proposal_nullifier,
    pot_signature_valid, pot_terminal_nullifier, PotNote, PotStateNote, PROPOSAL_HASH_LEN,
    push_count, SAVINGS_FIELDS, savings_fields, settle_slot, sig_limbs_present, SLOT_FRAME, SLOT_PUSH,
    slot_padding_zero, slot_touched, unpack_config_data,
};
use aztec::protocol::{address::{AztecAddress, EthAddress}, traits::FromField};
use oxide_lib::constants::TX_AMOUNT_CAP;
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
fn test_immutables_bind_the_savings_token() {
    let token = AztecAddress::from_field(0x3000);
    let base = compute_pot_immutables_hash(1, 2, token, AztecAddress::zero());
    assert(base != compute_pot_immutables_hash(1, 2, token, AztecAddress::from_field(0x3001)));
    assert(base != compute_pot_immutables_hash(1, 2, AztecAddress::from_field(0x3001), AztecAddress::zero()));
    assert(base != compute_pot_immutables_hash(1, 3, token, AztecAddress::zero()));
    assert(base != compute_pot_immutables_hash(2, 2, token, AztecAddress::zero()));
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
    let _ = checked_member_index(config, members, pk_x, pk_y, AztecAddress::from_field(999), 5);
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
global PAY_HASH: Field = 0x240a7453c49a65c0381ac42e2503f5dfa302d31074b737bfbc437721aa872779;
global PAY_SIG0: [Field; 4] = [
    0x0000000000000000000000000000000056483525db76fb260e7dbe6b10a4f94b,
    0x00000000000000000000000000000000020ef2409b108bf69135868d73d31e52,
    0x00000000000000000000000000000000ac86012a594b9510add5ca599e928aeb,
    0x0000000000000000000000000000000015fad98fc74c58d7e0c188ea7b622fd4,
];
global PAY_SIG1: [Field; 4] = [
    0x00000000000000000000000000000000fb8da05a24a61999228dcfff17ae5024,
    0x000000000000000000000000000000001dfe360119d355d152fa7ca42c5195ff,
    0x000000000000000000000000000000004148c968cbeae11fef31504ae9b588a0,
    0x000000000000000000000000000000000cdc6e915499e9f90b0170055ff465c7,
];
global PAY_SIG2: [Field; 4] = [
    0x00000000000000000000000000000000101a808eb9721d96dde4e78cc14014d8,
    0x000000000000000000000000000000000eeb835cba54f80ab11157f7876cfc39,
    0x000000000000000000000000000000004ee826cc05d33d6e37dff78e6ad291e5,
    0x000000000000000000000000000000000779cc9c00cae053d05836a3aae87401,
];
global CLOSE_HASH: Field = 0x2241da3ff64de92147cd4070b0278a929aab9b7b22803ddce0cf6cf2bbd34c27;
global CLOSE_SIG0: [Field; 4] = [
    0x000000000000000000000000000000006c9dede70e1bf60f45e479f6f1d3ff30,
    0x000000000000000000000000000000002e711a1af2a4e9392238135cf1ebde73,
    0x000000000000000000000000000000005eb4def19d39b4caf4cd880980c4f081,
    0x0000000000000000000000000000000027a921c06c144ef69b3a84ffe351799f,
];
global REFUND_HASH: Field = 0x23748e800a7547b7c09156cfecb9d58582588b46e4692b9da50c0435ca18faa7;
global REFUND_SIG0: [Field; 4] = [
    0x000000000000000000000000000000002eb2436a1c1e3f31a8b2e5f1e89c7549,
    0x000000000000000000000000000000000a16bce6a59982e6fdb12157a5a65af1,
    0x0000000000000000000000000000000095326cc6037eb9d2b1277d9d97b78c4e,
    0x0000000000000000000000000000000015160cb691d0f2f7c93797798cab4487,
];
global SAVINGS_IN_HASH: Field = 0x005b60e8988e25ec59a4d8e520a5d7e112a3985c082e738223f92cd76b5369c6;
global SAVINGS_IN_SIG0: [Field; 4] = [
    0x0000000000000000000000000000000098b22e467fd609b1196ab9f89374f761,
    0x000000000000000000000000000000000ebe2c09f3ee9d0a73424bc2e1463ff5,
    0x00000000000000000000000000000000b8c3f3d5712b270696f840c2024d5949,
    0x0000000000000000000000000000000007b570cce2a51136e822e46208f29ff8,
];
global SAVINGS_OUT_HASH: Field = 0x133d141224ce00e9893aecf4beccb1d2d647d05479d4bb322c18dddae9ac2dc5;
global SAVINGS_OUT_SIG0: [Field; 4] = [
    0x000000000000000000000000000000007c1c1fd893b654d7466515e06d84d535,
    0x000000000000000000000000000000002372ff9bd658bd5cd048b0c769d8cf7a,
    0x000000000000000000000000000000009247502aa0373a543d3298cda87bbc9c,
    0x000000000000000000000000000000000367462c19ea1c46588595a8ff9a6db2,
];
global SWEEP_HASH: Field = 0x0b3ffa1002e96d48ecdde791edf74f29e2b78db52daf01db3d2a7d9974f06841;
global SWEEP_SIG0: [Field; 4] = [
    0x00000000000000000000000000000000ccd0f3964a57022c39d53ddd09c50e1f,
    0x000000000000000000000000000000000958bf120bbc40923c7371c6318895f9,
    0x00000000000000000000000000000000ce35a36ebf4dca9c62f08ea616148d05,
    0x000000000000000000000000000000000476feeeee29b2efcf3864e4adee96a2,
];
global CANCEL_HASH: Field = 0x29dfe234397f52181d30d20903ca37a244b2f7bcdd842dc332cf931f7f6050ce;
global CANCEL_SIG0: [Field; 4] = [
    0x00000000000000000000000000000000557e58652c6bae6323b2ce288e118f77,
    0x0000000000000000000000000000000025b226b5a4b5d1be1f44534693d22aac,
    0x000000000000000000000000000000007647443c7f046ec510585fa3f944c722,
    0x000000000000000000000000000000001a5ed3aa1033fec2bbb5f7418a7a8629,
];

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

fn vec_savings() -> [Field; SAVINGS_FIELDS] {
    savings_fields(EthAddress::from_field(0xab), 0x77, 1000, META_HASH)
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
        [0; SAVINGS_FIELDS],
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

fn approve(mode: u32, threshold: u32, member_count: u32, signatures: [[Field; 4]; MAX_MEMBERS], hash: Field) {
    let (pk_x, pk_y) = vec_keys();
    assert_approved(mode, threshold, member_count, pk_x, pk_y, signatures, vec_msg(hash));
}

fn creator_sig(s0: [Field; 4]) -> [[Field; 4]; MAX_MEMBERS] {
    sigs(s0, [0; 4], [0; 4])
}

#[test]
fn test_hash_width() {
    assert_eq(PROPOSAL_HASH_LEN, 34);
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
        [0; SAVINGS_FIELDS],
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
        [0; SAVINGS_FIELDS],
    );
    assert_eq(close, CLOSE_HASH);
    assert_eq(refund, REFUND_HASH);
}

#[test]
fn test_savings_hash_vectors() {
    let (recipients, amounts) = no_legs();
    let savings_in = compute_pot_proposal_hash(
        ACTION_SAVINGS_IN,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        recipients,
        amounts,
        [0; MAX_MEMBERS],
        [0; MAX_MEMBERS],
        vec_savings(),
    );
    let savings_out = compute_pot_proposal_hash(
        ACTION_SAVINGS_OUT,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        VEC_SUPERSEDES,
        recipients,
        amounts,
        [0; MAX_MEMBERS],
        [0; MAX_MEMBERS],
        vec_savings(),
    );
    assert_eq(savings_in, SAVINGS_IN_HASH);
    assert_eq(savings_out, SAVINGS_OUT_HASH);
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
        [0; SAVINGS_FIELDS],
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
        [0; SAVINGS_FIELDS],
    );
    assert_eq(sweep, SWEEP_HASH);
    assert_eq(cancel, CANCEL_HASH);
}

#[test]
fn test_every_action_vector_signature_verifies() {
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(PAY_SIG0), PAY_HASH);
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(CLOSE_SIG0), CLOSE_HASH);
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(REFUND_SIG0), REFUND_HASH);
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(SAVINGS_IN_SIG0), SAVINGS_IN_HASH);
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(SAVINGS_OUT_SIG0), SAVINGS_OUT_HASH);
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(SWEEP_SIG0), SWEEP_HASH);
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(CANCEL_SIG0), CANCEL_HASH);
}

/// The proposal hash over an explicit 34-field preimage, read back into the typed arguments.
fn hash_of(input: [Field; PROPOSAL_HASH_LEN]) -> Field {
    let mut recipients = [AztecAddress::zero(); POT_LEGS];
    let mut amounts = [0; POT_LEGS];
    let mut shares = [0; MAX_MEMBERS];
    let mut debits = [0; MAX_MEMBERS];
    let mut savings = [0; SAVINGS_FIELDS];
    for i in 0..POT_LEGS {
        recipients[i] = AztecAddress::from_field(input[6 + i]);
        amounts[i] = input[6 + POT_LEGS + i] as u128;
    }
    for i in 0..MAX_MEMBERS {
        shares[i] = input[6 + 2 * POT_LEGS + i] as u128;
        debits[i] = input[6 + 2 * POT_LEGS + MAX_MEMBERS + i] as u128;
    }
    for i in 0..SAVINGS_FIELDS {
        savings[i] = input[6 + 2 * POT_LEGS + 2 * MAX_MEMBERS + i];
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
        savings,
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
        [0; SAVINGS_FIELDS],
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
        [0; SAVINGS_FIELDS],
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
        [0; SAVINGS_FIELDS],
    );
    assert(as_shares != as_debits);
}

// =============================================
// APPROVALS AND REPLAY
// =============================================

#[test]
fn test_multisig_threshold_met() {
    approve(MODE_MULTISIG, 2, 3, sigs(PAY_SIG0, PAY_SIG1, [0; 4]), PAY_HASH);
    approve(MODE_MULTISIG, 2, 3, sigs([0; 4], PAY_SIG1, PAY_SIG2), PAY_HASH);
    approve(MODE_MULTISIG, 3, 3, sigs(PAY_SIG0, PAY_SIG1, PAY_SIG2), PAY_HASH);
}

#[test(should_fail_with = "not enough signatures")]
fn test_multisig_under_threshold() {
    approve(MODE_MULTISIG, 2, 3, sigs([0; 4], PAY_SIG1, [0; 4]), PAY_HASH);
}

#[test(should_fail_with = "not enough signatures")]
fn test_multisig_no_signatures() {
    approve(MODE_MULTISIG, 1, 3, sigs([0; 4], [0; 4], [0; 4]), PAY_HASH);
}

#[test(should_fail_with = "invalid signature")]
fn test_signature_at_another_slot() {
    approve(MODE_MULTISIG, 2, 3, sigs(PAY_SIG1, PAY_SIG0, [0; 4]), PAY_HASH);
}

#[test(should_fail_with = "invalid signature")]
fn test_one_bad_signature_fails_even_over_threshold() {
    approve(MODE_MULTISIG, 2, 3, sigs(PAY_SIG0, PAY_SIG1, CLOSE_SIG0), PAY_HASH);
}

#[test(should_fail_with = "signature outside roster")]
fn test_signature_outside_roster() {
    approve(MODE_MULTISIG, 2, 2, sigs(PAY_SIG0, PAY_SIG1, PAY_SIG2), PAY_HASH);
}

#[test]
fn test_creator_only_needs_creator() {
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(PAY_SIG0), PAY_HASH);
}

#[test(should_fail_with = "creator signature required")]
fn test_creator_only_rejects_members() {
    approve(MODE_CREATOR_ONLY, 1, 3, sigs([0; 4], PAY_SIG1, PAY_SIG2), PAY_HASH);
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
        [0; SAVINGS_FIELDS],
    );
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(REFUND_SIG0), as_close);
}

#[test(should_fail_with = "invalid signature")]
fn test_savings_in_approval_does_not_run_as_savings_out() {
    let (r, a) = no_legs();
    let as_out = compute_pot_proposal_hash(
        ACTION_SAVINGS_OUT,
        VEC_SALT,
        VEC_VALID_UNTIL,
        0,
        0,
        r,
        a,
        [0; MAX_MEMBERS],
        [0; MAX_MEMBERS],
        vec_savings(),
    );
    approve(MODE_CREATOR_ONLY, 1, 3, creator_sig(SAVINGS_IN_SIG0), as_out);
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
    assert_approved(MODE_MULTISIG, 2, 3, pk_x, pk_y, sigs(PAY_SIG0, PAY_SIG1, [0; 4]), msg);
}

#[test(should_fail_with = "invalid signature")]
fn test_signatures_do_not_carry_to_another_chain() {
    let (pk_x, pk_y) = vec_keys();
    let msg = compute_pot_approval_message(AztecAddress::from_field(VEC_POT), 1, VEC_VERSION, PAY_HASH);
    assert_approved(MODE_MULTISIG, 2, 3, pk_x, pk_y, sigs(PAY_SIG0, PAY_SIG1, [0; 4]), msg);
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
    assert(target != pot_proposal_nullifier(SAVINGS_OUT_HASH, 42));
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
fn test_savings_routes() {
    assert_savings_route(ACTION_SAVINGS_IN, 0);
    assert_savings_route(ACTION_SAVINGS_OUT, 0);
    assert_savings_route(ACTION_SAVINGS_OUT, ACTION_CLOSE);
    assert_savings_route(ACTION_SAVINGS_OUT, ACTION_REFUND);
}

#[test(should_fail_with = "pot is closed")]
fn test_savings_in_with_closed_hint_fails() {
    assert_savings_route(ACTION_SAVINGS_IN, ACTION_CLOSE);
}

#[test(should_fail_with = "bad closed hint")]
fn test_savings_out_with_bad_hint_fails() {
    assert_savings_route(ACTION_SAVINGS_OUT, ACTION_PAY);
}

#[test(should_fail_with = "bad action")]
fn test_move_savings_refuses_pay() {
    assert_savings_route(ACTION_PAY, 0);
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
    let (after, paid_to, paid) =
        run_frames(three_funded(), ACTION_CLOSE, members, slots(500, 300, 200), pushes, false, 3);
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
    let (after, paid_to, paid) =
        run_frames(closed, SLOT_PUSH, members, [0; MAX_MEMBERS], pushes, false, 5);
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
    let (closed, _, _) =
        run_frames(prev, ACTION_CLOSE, members, shares, [false; MAX_MEMBERS], false, 10);
    let (after, paid_to, paid) =
        run_frames(closed, SLOT_PUSH, members, [0; MAX_MEMBERS], [true; MAX_MEMBERS], false, 10);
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
    let (closed, _, _) =
        run_frames(three_funded(), ACTION_CLOSE, members, slots(500, 300, 200), pushes, false, 3);
    let (after, _, paid) = run_frames(closed, SLOT_PUSH, members, [0; MAX_MEMBERS], pushes, false, 3);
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
    let _ = settle_slot(Option::some(PotNote { total: 50, closed: false }), SLOT_PUSH, 0, true, false);
}

#[test]
fn test_push_after_the_refund_date_returns_an_open_slot() {
    let (after, paid) =
        settle_slot(Option::some(PotNote { total: 50, closed: false }), SLOT_PUSH, 0, true, true);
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
    assert(!slot_touched(ACTION_SWEEP, 0, 3, 0, false));
}

#[test(should_fail_with = "push outside roster")]
fn test_push_outside_roster_fails() {
    let mut pushes = [false; MAX_MEMBERS];
    pushes[3] = true;
    let _ = push_count(pushes, 3);
}

#[test]
fn test_sweep_adds_late_money_to_closed_slots() {
    let (after, paid) =
        settle_slot(Option::some(PotNote { total: 0, closed: true }), ACTION_SWEEP, 9, true, false);
    assert_eq(paid, 9);
    assert_eq(after, PotNote { total: 0, closed: true });
}

#[test(should_fail_with = "pot is open")]
fn test_sweep_on_an_open_slot_fails() {
    let _ = settle_slot(Option::some(PotNote { total: 5, closed: false }), ACTION_SWEEP, 9, false, false);
}

#[test(should_fail_with = "pot is closed")]
fn test_closing_a_closed_slot_reverts() {
    let _ = settle_slot(Option::some(PotNote { total: 5, closed: true }), ACTION_REFUND, 0, false, false);
}

#[test(should_fail_with = "push carries no amount")]
fn test_push_with_an_amount_fails() {
    let _ = settle_slot(Option::some(PotNote { total: 5, closed: true }), SLOT_PUSH, 1, true, false);
}

#[test]
fn test_frame_slice() {
    let values = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    assert_eq(frame_slice(values, 0), [0, 1, 2, 3, 4]);
    assert_eq(frame_slice(values, SLOT_FRAME), [5, 6, 7, 8, 9]);
}
