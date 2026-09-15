//! The guards `fold` puts on a seam, one test each.
//!
//! `fold` is pure, so these run without a proof and cost nothing in CI. What they do NOT cover is
//! the binding between a claim and the proof of it — that is `verify_leaf`'s job and only shows up
//! at proving time.

use crate::{
    boundary::{zero_back_halo, zero_fwd_halo},
    candidate::CAND_CHAIN_SEED,
    deserialize,
    fold,
    serialize,
    KIND_FINAL,
    RangeClaim,
    refscan::REF_STATE_START,
    SHA256_IV,
};
use crate::tests::{behind, chunk};
use invoice_destination::{DEST_NONE, DestState};

/// Two chunks that meet cleanly.
fn adjacent_pair() -> (RangeClaim, RangeClaim) {
    let left = chunk(0, 0, 4096);
    (left, behind(left, chunk(1, 4096, 4096)))
}

#[test]
fn fold_joins_two_adjacent_chunks() {
    let (left, right) = adjacent_pair();
    let joined = fold(left, right);

    assert(joined.first_index == 0);
    assert(joined.chunk_count == 2);
    assert(joined.start_offset == 0);
    assert(joined.byte_len == 8192);
    // Each chained value comes from the end it belongs to.
    assert(joined.sha_state_in == left.sha_state_in);
    assert(joined.sha_state_out == right.sha_state_out);
    assert(joined.head_commit == left.head_commit);
    assert(joined.back_halo_commit == left.back_halo_commit);
    assert(joined.fwd_halo_commit == right.fwd_halo_commit);
    assert(joined.tail_commit == right.tail_commit);
    assert(joined.cand_chain_in == left.cand_chain_in);
    assert(joined.cand_chain_out == right.cand_chain_out);
    assert(joined.ref_state_in == left.ref_state_in);
    assert(joined.ref_state_out == right.ref_state_out);
    assert(joined.inflate_bit_in == left.inflate_bit_in);
    assert(joined.inflate_bit_out == right.inflate_bit_out);
}

/// A joined pair is shaped exactly like a leaf, which is what lets the reduction run one loop over
/// however many leaves an invoice has.
#[test]
fn a_joined_claim_joins_again() {
    let (left, right) = adjacent_pair();
    let inner = fold(left, right);

    let mut third = behind(inner, chunk(2, 8192, 1024));
    third.kind = KIND_FINAL;
    third.sha_state_out = [0; 8];
    third.body_digest = [7, 8];

    let whole = fold(inner, third);
    assert(whole.chunk_count == 3);
    assert(whole.byte_len == 9216);
    assert(whole.kind == KIND_FINAL);
    assert(whole.body_digest == [7, 8]);
}

#[test(should_fail_with = "ranges are not adjacent")]
fn fold_rejects_a_byte_gap() {
    let (left, mut right) = adjacent_pair();
    right.start_offset += 64;
    let _ = fold(left, right);
}

#[test(should_fail_with = "ranges are not adjacent")]
fn fold_rejects_an_overlap() {
    let (left, mut right) = adjacent_pair();
    right.start_offset -= 256;
    let _ = fold(left, right);
}

#[test(should_fail_with = "chunk indices are not adjacent")]
fn fold_rejects_a_dropped_range() {
    let (left, mut right) = adjacent_pair();
    right.first_index += 1;
    let _ = fold(left, right);
}

/// Swapping the operands is the reorder attack: the join is directional, so the order it runs in is
/// the byte order.
#[test(should_fail_with = "chunk indices are not adjacent")]
fn fold_rejects_reordered_operands() {
    let (left, right) = adjacent_pair();
    let _ = fold(right, left);
}

#[test(should_fail_with = "left covers no chunk")]
fn fold_rejects_an_empty_left() {
    let (mut left, right) = adjacent_pair();
    left.chunk_count = 0;
    let _ = fold(left, right);
}

/// Only the body's last chunk finalises its hash, so a final claim can only ever be a right
/// operand. Without this an interior chunk could be hidden behind a finalised one.
#[test(should_fail_with = "a left range cannot be the final one")]
fn fold_rejects_a_final_left_operand() {
    let (mut left, right) = adjacent_pair();
    left.kind = KIND_FINAL;
    let _ = fold(left, right);
}

#[test(should_fail_with = "sha state does not chain")]
fn fold_rejects_a_broken_sha_chain() {
    let (left, mut right) = adjacent_pair();
    right.sha_state_in[0] += 1;
    let _ = fold(left, right);
}

/// The boundary rule itself: the left chunk must have read the right chunk's real first bytes.
#[test(should_fail_with = "left read a forward halo that is not right's prefix")]
fn fold_rejects_a_forged_forward_halo() {
    let (left, mut right) = adjacent_pair();
    right.head_commit += 1;
    let _ = fold(left, right);
}

#[test(should_fail_with = "right read a back halo that is not left's suffix")]
fn fold_rejects_a_forged_back_halo() {
    let (left, mut right) = adjacent_pair();
    right.back_halo_commit += 1;
    let _ = fold(left, right);
}

#[test(should_fail_with = "candidate chain does not join")]
fn fold_rejects_a_broken_candidate_chain() {
    let (left, mut right) = adjacent_pair();
    right.cand_chain_in += 1;
    let _ = fold(left, right);
}

#[test(should_fail_with = "reference scanner state does not chain")]
fn fold_rejects_a_broken_reference_chain() {
    let (left, mut right) = adjacent_pair();
    right.ref_state_in[0] += 1;
    let _ = fold(left, right);
}

/// The cursor is the one piece of DEFLATE state a halo cannot cover, so a seam that lets it jump
/// lets a leaf resume the stream wherever it likes.
#[test(should_fail_with = "inflate bit cursor does not chain")]
fn fold_rejects_a_broken_inflate_cursor() {
    let (left, mut right) = adjacent_pair();
    right.inflate_bit_in += 1;
    let _ = fold(left, right);
}

/// `max_minor` is ordered as a `u64`, which is only injective below `MINOR_MAX`. A value above it
/// would truncate into range and make every real figure read as smaller.
#[test(should_fail_with = "amount exceeds MINOR_MAX")]
fn fold_rejects_a_max_minor_over_the_bound() {
    let (mut left, right) = adjacent_pair();
    left.max_minor = 100_000_000_000;
    let _ = fold(left, right);
}

#[test]
fn fold_takes_the_larger_max_minor_from_either_side() {
    let (mut left, mut right) = adjacent_pair();
    left.max_minor = 500;
    right.max_minor = 12_345;
    assert(fold(left, right).max_minor == 12_345);

    left.max_minor = 999_999;
    right.max_minor = 12_345;
    assert(fold(left, right).max_minor == 999_999);
}

/// The all-zero halos `assert_root_shape` pins the two open ends to are what `at` and `back_at`
/// return off either end of the monolithic body, and the two lengths must not collide.
#[test]
fn the_two_zero_halos_are_distinct() {
    assert(zero_fwd_halo() != zero_back_halo());
    assert(zero_fwd_halo() != 0);
    assert(zero_back_halo() != 0);
}

/// Domain separation: a chain value must never be readable as a halo commitment.
#[test]
fn the_candidate_seed_is_not_a_halo_commitment() {
    assert(CAND_CHAIN_SEED != zero_fwd_halo());
    assert(CAND_CHAIN_SEED != zero_back_halo());
}

#[test]
fn the_sha_iv_is_the_fips_initial_state() {
    assert(SHA256_IV[0] == 0x6a09e667);
    assert(SHA256_IV[7] == 0x5be0cd19);
    assert(REF_STATE_START == [0; 8]);
}

// ---------------------------------------------------------------------------------------------
// the payout destination
// ---------------------------------------------------------------------------------------------

fn naming(account: Field) -> DestState {
    DestState {
        iban: account,
        iban_split: false,
        sort: 0,
        sort_split: false,
        account: 0,
        account_split: false,
    }
}

/// The destination folds rather than chains, so a chunk that named nothing takes its neighbour's
/// answer and the order of the joins cannot change it.
#[test]
fn a_chunk_that_named_no_account_takes_its_neighbour_s() {
    let (mut left, mut right) = adjacent_pair();
    left.dest = naming(7);
    assert_eq(fold(left, right).dest.iban, 7);
    left.dest = DEST_NONE;
    right.dest = naming(7);
    assert_eq(fold(left, right).dest.iban, 7);
}

/// Two chunks naming different accounts is a body that says two things. `invoice_destination`'s
/// `finalize` is what refuses it; `fold` is where the disagreement is recorded.
#[test]
fn two_chunks_naming_different_accounts_disagree() {
    let (mut left, mut right) = adjacent_pair();
    left.dest = naming(7);
    right.dest = naming(8);
    assert(fold(left, right).dest.iban_split);

    right.dest = naming(7);
    assert(!fold(left, right).dest.iban_split);
}

#[test]
fn fold_carries_a_decoded_window_from_either_side() {
    let (mut left, right) = adjacent_pair();
    left.decoded_commit = 7;
    left.decoded_offset = 40;
    left.decoded_len = 512;
    let joined = fold(left, right);
    assert_eq(joined.decoded_commit, 7);
    assert_eq(joined.decoded_offset, 40);
    assert_eq(joined.decoded_len, 512);

    let (left, mut right) = adjacent_pair();
    right.decoded_commit = 9;
    right.decoded_offset = 3;
    right.decoded_len = 64;
    let joined = fold(left, right);
    assert_eq(joined.decoded_commit, 9);
    assert_eq(joined.decoded_offset, 3);
    assert_eq(joined.decoded_len, 64);
}

#[test(should_fail_with = "two ranges publish a decoded window")]
fn fold_refuses_two_decoded_windows() {
    let (mut left, mut right) = adjacent_pair();
    left.decoded_commit = 7;
    right.decoded_commit = 9;
    let _ = fold(left, right);
}

#[test]
fn a_decoded_window_survives_serialisation() {
    let (mut left, _) = adjacent_pair();
    left.decoded_commit = 11;
    left.decoded_offset = 5;
    left.decoded_len = 6;
    let back = deserialize(serialize(left));
    assert_eq(back.decoded_commit, 11);
    assert_eq(back.decoded_offset, 5);
    assert_eq(back.decoded_len, 6);
}

/// The masks union: a currency named on either side is one the body names.
#[test]
fn fold_unions_the_currency_masks() {
    let (mut left, mut right) = adjacent_pair();
    left.currency_mask = 1;
    right.currency_mask = 4;
    assert_eq(fold(left, right).currency_mask, 5);
    right.currency_mask = 1;
    assert_eq(fold(left, right).currency_mask, 1);
}

/// A range that names no sender carries its neighbour's; the first named one is what the escrow
/// reads.
#[test]
fn fold_carries_the_sender_from_either_side() {
    let (left, mut right) = adjacent_pair();
    right.sender_commit = 9;
    assert_eq(fold(left, right).sender_commit, 9);

    let (mut left, mut right) = adjacent_pair();
    left.sender_commit = 7;
    right.sender_commit = 9;
    assert_eq(fold(left, right).sender_commit, 7);
}
