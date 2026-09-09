//! The guards `fold` puts on a seam, one test each.
//!
//! `fold` is pure, so these run without a proof and cost nothing in CI. What they do NOT cover is
//! the binding between a claim and the proof of it — that is `verify_child`'s job and only shows up
//! at proving time. Both halves were exercised by hand against real UltraHonk proofs; these are the
//! half a regression can reach.

use invoice_claim::{
    boundary::{zero_back_halo, zero_fwd_halo},
    candidate::CAND_CHAIN_SEED,
    fold,
    RangeClaim,
    refscan::REF_STATE_START,
    SHA256_IV,
};
use invoice_destination::{DEST_NONE, DestState};

global KEYS: [Field; 3] = [11, 22, 33];

/// Midstates and commitments are opaque to `fold` — it only checks that a left value equals the
/// right one it is paired with. So the tests use small distinct constants rather than real hashes,
/// and a test that needs a seam to disagree changes exactly one of them.
fn chunk(first_index: u32, start_offset: u32, byte_len: u32) -> RangeClaim {
    RangeClaim {
        first_index,
        chunk_count: 1,
        start_offset,
        byte_len,
        sha_state_in: [first_index + 100; 8],
        sha_state_out: [first_index + 101; 8],
        is_final: false,
        body_digest: [0, 0],
        head_commit: (first_index as Field) + 200,
        fwd_halo_commit: (first_index as Field) + 300,
        tail_commit: (first_index as Field) + 400,
        back_halo_commit: (first_index as Field) + 500,
        cand_chain_in: (first_index as Field) + 600,
        cand_chain_out: (first_index as Field) + 601,
        cand_count: 0,
        max_minor: 0,
        ref_state_in: [(first_index as Field) + 700; 8],
        ref_state_out: [(first_index as Field) + 701; 8],
        leaf_vk_hash: KEYS[0],
        final_leaf_vk_hash: KEYS[1],
        node_vk_hash: KEYS[2],
        dest: DEST_NONE,
        inflate_bit_in: first_index * 10 + 800,
        inflate_bit_out: first_index * 10 + 801,
    }
}

/// Two chunks that meet cleanly: every chained value on the left's out-edge equals the right's
/// in-edge.
fn adjacent_pair() -> (RangeClaim, RangeClaim) {
    let left = chunk(0, 0, 4096);
    let mut right = chunk(1, 4096, 4096);
    right.sha_state_in = left.sha_state_out;
    right.head_commit = left.fwd_halo_commit;
    right.back_halo_commit = left.tail_commit;
    right.cand_chain_in = left.cand_chain_out;
    right.ref_state_in = left.ref_state_out;
    right.inflate_bit_in = left.inflate_bit_out;
    (left, right)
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

/// A folded pair is shaped exactly like a leaf, which is what lets a parent take either. Folding
/// the result again with a third chunk is the whole tree in miniature.
#[test]
fn a_folded_claim_folds_again() {
    let (left, right) = adjacent_pair();
    let inner = fold(left, right);

    let mut third = chunk(2, 8192, 1024);
    third.sha_state_in = inner.sha_state_out;
    third.head_commit = inner.fwd_halo_commit;
    third.back_halo_commit = inner.tail_commit;
    third.cand_chain_in = inner.cand_chain_out;
    third.ref_state_in = inner.ref_state_out;
    third.inflate_bit_in = inner.inflate_bit_out;
    third.is_final = true;
    third.sha_state_out = [0; 8];
    third.body_digest = [7, 8];

    let whole = fold(inner, third);
    assert(whole.chunk_count == 3);
    assert(whole.byte_len == 9216);
    assert(whole.is_final);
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
fn fold_rejects_a_dropped_subtree() {
    let (left, mut right) = adjacent_pair();
    right.first_index += 1;
    let _ = fold(left, right);
}

/// Swapping the children is the reorder attack: the fold is directional, so the tree's in-order
/// traversal is the byte order.
#[test(should_fail_with = "chunk indices are not adjacent")]
fn fold_rejects_reordered_children() {
    let (left, right) = adjacent_pair();
    let _ = fold(right, left);
}

#[test(should_fail_with = "left covers no chunk")]
fn fold_rejects_an_empty_left() {
    let (mut left, right) = adjacent_pair();
    left.chunk_count = 0;
    let _ = fold(left, right);
}

/// Only the body's last chunk finalises its hash, so a final claim can only ever be a right child.
/// Without this an interior chunk could be hidden behind a finalised one.
#[test(should_fail_with = "a left child cannot be the final range")]
fn fold_rejects_a_final_left_child() {
    let (mut left, right) = adjacent_pair();
    left.is_final = true;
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

#[test(should_fail_with = "children disagree on the leaf key")]
fn fold_rejects_children_from_different_key_sets() {
    let (left, mut right) = adjacent_pair();
    right.leaf_vk_hash += 1;
    let _ = fold(left, right);
}

#[test(should_fail_with = "children disagree on the node key")]
fn fold_rejects_children_disagreeing_on_the_node_key() {
    let (left, mut right) = adjacent_pair();
    right.node_vk_hash += 1;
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

/// The all-zero halos the root pins the two open ends to are what `at` and `back_at` return off
/// either end of the monolithic body, and the two lengths must not collide.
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
/// answer and the tree's shape cannot change it.
#[test]
fn a_chunk_that_named_no_account_takes_its_neighbour_s() {
    let (mut left, mut right) = adjacent_pair();
    left.dest = naming(7);
    assert_eq(fold(left, right).dest.iban, 7);
    left.dest = DEST_NONE;
    right.dest = naming(7);
    assert_eq(fold(left, right).dest.iban, 7);
}

/// Two chunks naming different accounts is a body that says two things. The root's `finalize` is
/// what refuses it; `fold` is where the disagreement is recorded.
#[test]
fn two_chunks_naming_different_accounts_disagree() {
    let (mut left, mut right) = adjacent_pair();
    left.dest = naming(7);
    right.dest = naming(8);
    assert(fold(left, right).dest.iban_split);

    right.dest = naming(7);
    assert(!fold(left, right).dest.iban_split);
}
