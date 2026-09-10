//! Which slots are the body's, and in what order.
//!
//! `join` is the half of `reduce` a test can reach — `verify_leaf` decides nothing without real
//! UltraHonk proofs. What is checked here is the part the verifications cannot cover anyway: that a
//! slot past `leaf_count` is inert, that the slots are read in byte order, and that both ends of
//! the body are pinned.

use crate::{
    boundary::{zero_back_halo, zero_fwd_halo},
    candidate::CAND_CHAIN_SEED,
    inflate::INFLATE_BIT_START,
    KIND_FINAL,
    RangeClaim,
    reduce::join,
    refscan::REF_STATE_START,
    SHA256_IV,
};
use crate::tests::{behind, chunk};

/// A whole body in `N` chunks of 4,096 bytes: chained end to end, open at neither end.
fn body<let N: u32>() -> [RangeClaim; N] {
    let mut first = chunk(0, 0, 4096);
    first.sha_state_in = SHA256_IV;
    first.back_halo_commit = zero_back_halo();
    first.cand_chain_in = CAND_CHAIN_SEED;
    first.ref_state_in = REF_STATE_START;
    first.inflate_bit_in = INFLATE_BIT_START;
    first.cand_count = 1;

    let mut out: [RangeClaim; N] = [first; N];
    for i in 1..N {
        out[i] = behind(out[i - 1], chunk(i, i * 4096, 4096));
    }

    let last = N - 1;
    out[last].kind = KIND_FINAL;
    out[last].sha_state_out = [0; 8];
    out[last].body_digest = [7, 8];
    out[last].fwd_halo_commit = zero_fwd_halo();
    out
}

/// A body under one chunk needs no join at all, and the same call handles it.
#[test]
fn one_leaf_is_a_whole_body() {
    let (whole, len) = join(body::<1>(), 1);
    assert(whole.chunk_count == 1);
    assert(len == 4096);
    assert(whole.body_digest == [7, 8]);
}

#[test]
fn four_leaves_reduce_to_one_claim() {
    let leaves = body::<4>();
    let (whole, len) = join(leaves, 4);
    assert(whole.chunk_count == 4);
    assert(len == 16384);
    assert(whole.sha_state_in == SHA256_IV);
    assert(whole.cand_chain_out == leaves[3].cand_chain_out);
    assert(whole.ref_state_out == leaves[3].ref_state_out);
}

/// The slot count is the circuit's and the leaf count is the invoice's. A short invoice fills the
/// spare slots with a leaf it already has, and nothing those slots carry reaches the answer.
#[test]
fn slots_past_the_count_cannot_reach_the_answer() {
    let two = body::<2>();
    let mut slots: [RangeClaim; 5] = [two[0], two[1], two[1], two[1], two[1]];
    let (expected, len) = join(slots, 2);
    assert(len == 8192);

    slots[2].byte_len = 999;
    slots[3].first_index = 77;
    slots[4].cand_chain_out += 1;
    let (whole, again) = join(slots, 2);
    assert(again == len);
    assert(whole.byte_len == expected.byte_len);
    assert(whole.chunk_count == expected.chunk_count);
    assert(whole.cand_chain_out == expected.cand_chain_out);
}

/// Nothing extends the body past the leaf that finalised its hash, however well the extra slot
/// chains onto it.
#[test(should_fail_with = "a left range cannot be the final one")]
fn a_slot_after_the_final_leaf_is_rejected() {
    let two = body::<2>();
    let slots: [RangeClaim; 3] = [two[0], two[1], behind(two[1], chunk(2, 8192, 4096))];
    let _ = join(slots, 3);
}

/// A padding slot counted as the body's is a chunk index the range does not reach.
#[test(should_fail_with = "chunk indices are not adjacent")]
fn counting_a_repeated_slot_is_rejected() {
    let two = body::<2>();
    let slots: [RangeClaim; 4] = [two[0], two[1], two[1], two[1]];
    let _ = join(slots, 3);
}

/// The joins run left to right, so the slot order IS the byte order.
#[test(should_fail_with = "chunk indices are not adjacent")]
fn reordered_slots_are_rejected() {
    let three = body::<3>();
    let slots: [RangeClaim; 3] = [three[0], three[2], three[1]];
    let _ = join(slots, 3);
}

#[test(should_fail_with = "an invoice has no leaf")]
fn a_count_of_zero_is_rejected() {
    let _ = join(body::<2>(), 0);
}

#[test(should_fail_with = "invoice has more leaves than the escrow verifies")]
fn a_count_past_the_slots_is_rejected() {
    let _ = join(body::<2>(), 3);
}

/// The leftmost slot carries the body's near end, so the pinning `assert_root_shape` does reaches
/// it through the joins.
#[test(should_fail_with = "the hash does not start at the SHA-256 IV")]
fn a_first_slot_that_starts_mid_hash_is_rejected() {
    let mut leaves = body::<3>();
    leaves[0].sha_state_in[0] += 1;
    let _ = join(leaves, 3);
}
