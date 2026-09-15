//! The two open ends `assert_root_shape` closes, and the digest packing that ties the leaves to
//! `bh=`.
//!
//! `fold` can never check these: they are the edges of the whole body, where there is no neighbour
//! to check against. If one of them stopped being asserted the joins would still succeed and the
//! proofs would still verify, so a test is the only thing standing behind them.

use crate::{
    assert_root_shape,
    assert_root_shape_attached,
    boundary::{zero_back_halo, zero_fwd_halo},
    candidate::CAND_CHAIN_SEED,
    inflate::INFLATE_BIT_START,
    KIND_FINAL,
    KIND_INTERIOR,
    MAX_CANDIDATES,
    pack_digest,
    RangeClaim,
    refscan::REF_STATE_START,
    SHA256_IV,
};
use invoice_destination::DEST_NONE;

/// A claim over a whole body: what the joins produce when every chain closed correctly.
fn whole_body() -> RangeClaim {
    RangeClaim {
        first_index: 0,
        chunk_count: 3,
        start_offset: 0,
        byte_len: 9216,
        sha_state_in: SHA256_IV,
        sha_state_out: [0; 8],
        kind: KIND_FINAL,
        body_digest: [1, 2],
        // Meaningless here: they exist for a neighbour and the whole body has none.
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
        dest: DEST_NONE,
        inflate_bit_in: INFLATE_BIT_START,
        inflate_bit_out: INFLATE_BIT_START,
        decoded_commit: 0,
        decoded_offset: 0,
        decoded_len: 0,
        sender_commit: 0,
        currency_mask: 0,
    }
}

#[test]
fn a_whole_body_claim_passes_and_reports_its_length() {
    assert(assert_root_shape(whole_body()) == 9216);
}

/// `head_commit` and `tail_commit` are deliberately unchecked. This pins that as intent rather than
/// oversight: moving them must not change the verdict.
#[test]
fn the_neighbour_commitments_are_ignored() {
    let mut claim = whole_body();
    claim.head_commit += 1;
    claim.tail_commit += 1;
    assert(assert_root_shape(claim) == 9216);
}

#[test(should_fail_with = "inflate walk does not start at the stream's first bit")]
fn a_walk_that_starts_mid_stream_is_rejected() {
    let mut claim = whole_body();
    claim.inflate_bit_in = 16;
    let _ = assert_root_shape(claim);
}

#[test(should_fail_with = "the body does not start at byte zero")]
fn a_body_that_does_not_start_at_zero_is_rejected() {
    let mut claim = whole_body();
    claim.start_offset = 4096;
    let _ = assert_root_shape(claim);
}

#[test(should_fail_with = "the body does not start at chunk zero")]
fn a_dropped_leading_chunk_is_rejected() {
    let mut claim = whole_body();
    claim.first_index = 1;
    let _ = assert_root_shape(claim);
}

/// Without this the prover picks the midstate the body hash starts from, and `bh=` says nothing
/// about the bytes the leaves scanned.
#[test(should_fail_with = "the hash does not start at the SHA-256 IV")]
fn a_chosen_starting_midstate_is_rejected() {
    let mut claim = whole_body();
    claim.sha_state_in[0] += 1;
    let _ = assert_root_shape(claim);
}

/// A non-final claim carries a midstate, not a digest, so `body_digest` would be zero and free.
#[test(should_fail_with = "the leaves do not reach the end of the body")]
fn a_reduction_that_stops_short_is_rejected() {
    let mut claim = whole_body();
    claim.kind = KIND_INTERIOR;
    let _ = assert_root_shape(claim);
}

/// The last chunk must have read zeros past the body's end — what the monolithic scan reads there.
/// A non-zero forward halo is the prover appending bytes the signature never covered.
#[test(should_fail_with = "last chunk read a non-zero forward halo")]
fn a_forward_halo_off_the_end_of_the_body_is_rejected() {
    let mut claim = whole_body();
    claim.fwd_halo_commit += 1;
    let _ = assert_root_shape(claim);
}

#[test(should_fail_with = "first chunk read a non-zero back halo")]
fn a_back_halo_before_the_start_of_the_body_is_rejected() {
    let mut claim = whole_body();
    claim.back_halo_commit += 1;
    let _ = assert_root_shape(claim);
}

/// The replay starts from the seed, so a chain that started elsewhere would open to a candidate
/// list the leaves never built.
#[test(should_fail_with = "candidate chain does not start at the seed")]
fn a_candidate_chain_that_skipped_the_seed_is_rejected() {
    let mut claim = whole_body();
    claim.cand_chain_in += 1;
    let _ = assert_root_shape(claim);
}

#[test(should_fail_with = "reference scanner does not start clean")]
fn a_prewarmed_reference_scanner_is_rejected() {
    let mut claim = whole_body();
    claim.ref_state_in[0] = 1;
    let _ = assert_root_shape(claim);
}

#[test(should_fail_with = "body carries more currency figures than MAX_CANDIDATES")]
fn more_candidates_than_the_score_pass_can_take_is_rejected() {
    let mut claim = whole_body();
    claim.cand_count = MAX_CANDIDATES + 1;
    let _ = assert_root_shape(claim);
}

/// 16 bytes big-endian per field, checked against a digest the leaves really produced: this is the
/// SHA-256 of a 9,216-byte body proved over three chunks.
#[test]
fn pack_digest_splits_a_real_body_hash_into_two_fields() {
    let digest: [u8; 32] = [
        0xc8, 0x45, 0x59, 0x29, 0x82, 0x60, 0x82, 0x6d, 0xbb, 0x86, 0x43, 0xb1, 0x75, 0x39, 0x8c,
        0x25, 0x97, 0x67, 0x5d, 0xd8, 0x56, 0x9e, 0x35, 0xb0, 0x5e, 0x69, 0x44, 0xff, 0x1a, 0x4d,
        0xe7, 0x95,
    ];
    let packed = pack_digest(digest);
    assert(packed[0] == 0xc84559298260826dbb8643b175398c25);
    assert(packed[1] == 0x97675dd8569e35b05e6944ff1a4de795);
}

/// A PDF invoice's body: no figure in the signed text, one decoded window published.
fn attached_body() -> RangeClaim {
    let mut body = whole_body();
    body.cand_count = 0;
    body.decoded_commit = 77;
    body.decoded_offset = 40;
    body.decoded_len = 512;
    body
}

#[test]
fn an_attached_body_passes_and_reports_its_length() {
    assert(assert_root_shape_attached(attached_body()) == 9216);
}

#[test(should_fail_with = "body publishes a decoded window it does not read")]
fn a_text_body_may_not_publish_a_window() {
    let mut body = whole_body();
    body.decoded_commit = 77;
    let _ = assert_root_shape(body);
}

#[test(should_fail_with = "body carries figures of its own beside an attachment")]
fn an_attached_body_may_not_print_figures_too() {
    let mut body = attached_body();
    body.cand_count = 1;
    let _ = assert_root_shape_attached(body);
}

#[test(should_fail_with = "no range published a decoded window")]
fn an_attached_body_needs_a_window() {
    let mut body = attached_body();
    body.decoded_commit = 0;
    let _ = assert_root_shape_attached(body);
}
