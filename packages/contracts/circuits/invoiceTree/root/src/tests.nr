//! The two open ends `assert_root_shape` closes, and the digest packing that ties the tree to `bh=`.
//!
//! `fold` can never check these: they are the edges of the whole body, where there is no neighbour
//! to check against. If one of them stopped being asserted the tree would still fold cleanly and
//! the proof would still verify, so a test is the only thing standing behind them.

use invoice_destination::DEST_NONE;
use invoice_claim::{
    assert_root_shape,
    boundary::{zero_back_halo, zero_fwd_halo},
    candidate::CAND_CHAIN_SEED,
    inflate::INFLATE_BIT_START,
    pack_digest,
    RangeClaim,
    refscan::REF_STATE_START,
    SHA256_IV,
};

global LEAF: Field = 11;
global FINAL_LEAF: Field = 22;
global NODE: Field = 33;

/// A claim over a whole body: what the tree hands the root when every chain closed correctly.
fn whole_body() -> RangeClaim {
    RangeClaim {
        first_index: 0,
        chunk_count: 3,
        start_offset: 0,
        byte_len: 9216,
        sha_state_in: SHA256_IV,
        sha_state_out: [0; 8],
        is_final: true,
        body_digest: [1, 2],
        // Meaningless to the root: they exist for a neighbour and the whole body has none.
        head_commit: 12345,
        tail_commit: 67890,
        // These two are the open ends, and they are pinned.
        fwd_halo_commit: zero_fwd_halo(),
        back_halo_commit: zero_back_halo(),
        cand_chain_in: CAND_CHAIN_SEED,
        cand_chain_out: 999,
        cand_count: 4,
        max_minor: 123_456,
        ref_state_in: REF_STATE_START,
        ref_state_out: [5; 8],
        leaf_vk_hash: LEAF,
        final_leaf_vk_hash: FINAL_LEAF,
        node_vk_hash: NODE,
        dest: DEST_NONE,
        inflate_bit_in: INFLATE_BIT_START,
        inflate_bit_out: INFLATE_BIT_START,
    }
}

#[test]
fn a_whole_body_claim_passes_and_reports_its_length() {
    assert(assert_root_shape(whole_body(), LEAF, FINAL_LEAF, NODE) == 9216);
}

/// `head_commit` and `tail_commit` are deliberately unchecked. This pins that as intent rather than
/// oversight: moving them must not change the verdict.
#[test]
fn the_root_ignores_the_neighbour_commitments() {
    let mut claim = whole_body();
    claim.head_commit += 1;
    claim.tail_commit += 1;
    assert(assert_root_shape(claim, LEAF, FINAL_LEAF, NODE) == 9216);
}

#[test(should_fail_with = "inflate walk does not start at the stream's first bit")]
fn the_root_rejects_a_walk_that_starts_mid_stream() {
    let mut claim = whole_body();
    claim.inflate_bit_in = 16;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

#[test(should_fail_with = "tree does not start at byte zero")]
fn the_root_rejects_a_body_that_does_not_start_at_zero() {
    let mut claim = whole_body();
    claim.start_offset = 4096;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

#[test(should_fail_with = "tree does not start at chunk zero")]
fn the_root_rejects_a_dropped_leading_subtree() {
    let mut claim = whole_body();
    claim.first_index = 1;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

/// Without this the prover picks the midstate the body hash starts from, and `bh=` says nothing
/// about the bytes the tree scanned.
#[test(should_fail_with = "tree does not start at the SHA-256 IV")]
fn the_root_rejects_a_chosen_starting_midstate() {
    let mut claim = whole_body();
    claim.sha_state_in[0] += 1;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

/// A non-final claim carries a midstate, not a digest, so `body_digest` would be zero and free.
#[test(should_fail_with = "tree does not reach the end of the body")]
fn the_root_rejects_a_tree_that_stops_short() {
    let mut claim = whole_body();
    claim.is_final = false;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

/// The last chunk must have read zeros past the body's end — what the monolithic scan reads there.
/// A non-zero forward halo is the prover appending bytes the signature never covered.
#[test(should_fail_with = "last chunk read a non-zero forward halo")]
fn the_root_rejects_a_forward_halo_off_the_end_of_the_body() {
    let mut claim = whole_body();
    claim.fwd_halo_commit += 1;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

#[test(should_fail_with = "first chunk read a non-zero back halo")]
fn the_root_rejects_a_back_halo_before_the_start_of_the_body() {
    let mut claim = whole_body();
    claim.back_halo_commit += 1;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

/// The replay at the root starts from the seed, so a chain that started elsewhere would open to a
/// candidate list the leaves never built.
#[test(should_fail_with = "candidate chain does not start at the seed")]
fn the_root_rejects_a_candidate_chain_that_skipped_the_seed() {
    let mut claim = whole_body();
    claim.cand_chain_in += 1;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

#[test(should_fail_with = "reference scanner does not start clean")]
fn the_root_rejects_a_prewarmed_reference_scanner() {
    let mut claim = whole_body();
    claim.ref_state_in[0] = 1;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

#[test(should_fail_with = "body carries more currency figures than MAX_CANDIDATES")]
fn the_root_rejects_more_candidates_than_it_can_score() {
    let mut claim = whole_body();
    claim.cand_count = invoice_claim::MAX_CANDIDATES + 1;
    let _ = assert_root_shape(claim, LEAF, FINAL_LEAF, NODE);
}

/// The key set travels up as public input precisely so the root — the one circuit outside the set —
/// can pin it. A tree built by circuits this root does not admit must not verify.
#[test(should_fail_with = "tree carries the wrong leaf key")]
fn the_root_rejects_a_tree_built_by_a_foreign_leaf() {
    let _ = assert_root_shape(whole_body(), LEAF + 1, FINAL_LEAF, NODE);
}

#[test(should_fail_with = "tree carries the wrong node key")]
fn the_root_rejects_a_tree_built_by_a_foreign_node() {
    let _ = assert_root_shape(whole_body(), LEAF, FINAL_LEAF, NODE + 1);
}

/// 16 bytes big-endian per field, checked against a digest the tree really produced: this is the
/// SHA-256 of the 9,216-byte body the depth-2 tree was proved over.
#[test]
fn pack_digest_splits_a_real_body_hash_into_two_fields() {
    let digest: [u8; 32] = [
        0xc8, 0x45, 0x59, 0x29, 0x82, 0x60, 0x82, 0x6d, 0xbb, 0x86, 0x43, 0xb1, 0x75, 0x39, 0x8c, 0x25,
        0x97, 0x67, 0x5d, 0xd8, 0x56, 0x9e, 0x35, 0xb0, 0x5e, 0x69, 0x44, 0xff, 0x1a, 0x4d, 0xe7, 0x95,
    ];
    let packed = pack_digest(digest);
    assert(packed[0] == 0xc84559298260826dbb8643b175398c25);
    assert(packed[1] == 0x97675dd8569e35b05e6944ff1a4de795);
}
