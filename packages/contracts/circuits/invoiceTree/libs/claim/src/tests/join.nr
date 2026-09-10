//! Which slots are the body's, in what order, and what a seam between two calls costs.
//!
//! `join` is the half of `fold_batch` a test can reach — `verify_leaf` decides nothing without real
//! UltraHonk proofs. What is checked here is the part the verifications cannot cover anyway: that a
//! slot past `count` is inert, that the slots are read in byte order, and that a batch boundary is
//! not a place where a rule stops applying.

use crate::{
    assert_root_shape,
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

/// The sentinel the first batch is called with. `have_carry` false is what makes it unreadable.
fn no_carry() -> RangeClaim {
    chunk(0, 0, 0)
}

/// A body under one chunk needs no join at all, and the same call handles it.
#[test]
fn one_leaf_is_a_whole_body() {
    let whole = join(no_carry(), false, body::<1>(), 1);
    assert(whole.chunk_count == 1);
    assert(assert_root_shape(whole) == 4096);
    assert(whole.body_digest == [7, 8]);
}

#[test]
fn four_leaves_reduce_to_one_claim() {
    let leaves = body::<4>();
    let whole = join(no_carry(), false, leaves, 4);
    assert(whole.chunk_count == 4);
    assert(assert_root_shape(whole) == 16384);
    assert(whole.sha_state_in == SHA256_IV);
    assert(whole.cand_chain_out == leaves[3].cand_chain_out);
    assert(whole.ref_state_out == leaves[3].ref_state_out);
}

/// THE PROPERTY THE WHOLE SHAPE RESTS ON. Six chunks folded in one batch and the same six folded as
/// two batches of three, the second carrying the first, are the same claim. A seam between calls is
/// a seam.
#[test]
fn a_batch_boundary_changes_nothing() {
    let six = body::<6>();
    let at_once = join(no_carry(), false, six, 6);

    let first: [RangeClaim; 3] = [six[0], six[1], six[2]];
    let second: [RangeClaim; 3] = [six[3], six[4], six[5]];
    let carried = join(join(no_carry(), false, first, 3), true, second, 3);

    assert(carried.first_index == at_once.first_index);
    assert(carried.chunk_count == at_once.chunk_count);
    assert(carried.start_offset == at_once.start_offset);
    assert(carried.byte_len == at_once.byte_len);
    assert(carried.sha_state_in == at_once.sha_state_in);
    assert(carried.body_digest == at_once.body_digest);
    assert(carried.cand_chain_out == at_once.cand_chain_out);
    assert(carried.ref_state_out == at_once.ref_state_out);
    assert(carried.inflate_bit_out == at_once.inflate_bit_out);
    assert(assert_root_shape(carried) == assert_root_shape(at_once));
}

/// A carry is a left operand, so the seam is checked by the same rule that checks a seam inside a
/// batch. A batch that does not start where the carry ended has no witness.
#[test(should_fail_with = "chunk indices are not adjacent")]
fn a_batch_that_does_not_follow_its_carry_is_rejected() {
    let six = body::<6>();
    let first: [RangeClaim; 3] = [six[0], six[1], six[2]];
    let skips: [RangeClaim; 2] = [six[4], six[5]];
    let _ = join(join(no_carry(), false, first, 3), true, skips, 2);
}

/// The slot count is the circuit's and the leaf count is the invoice's. A short batch fills the
/// spare slots with a leaf it already has, and nothing those slots carry reaches the answer.
#[test]
fn slots_past_the_count_cannot_reach_the_answer() {
    let two = body::<2>();
    let mut slots: [RangeClaim; 5] = [two[0], two[1], two[1], two[1], two[1]];
    let expected = join(no_carry(), false, slots, 2);
    assert(assert_root_shape(expected) == 8192);

    slots[2].byte_len = 999;
    slots[3].first_index = 77;
    slots[4].cand_chain_out += 1;
    let whole = join(no_carry(), false, slots, 2);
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
    let _ = join(no_carry(), false, slots, 3);
}

/// A padding slot counted as the body's is a chunk index the range does not reach.
#[test(should_fail_with = "chunk indices are not adjacent")]
fn counting_a_repeated_slot_is_rejected() {
    let two = body::<2>();
    let slots: [RangeClaim; 4] = [two[0], two[1], two[1], two[1]];
    let _ = join(no_carry(), false, slots, 3);
}

/// The joins run left to right, so the slot order IS the byte order.
#[test(should_fail_with = "chunk indices are not adjacent")]
fn reordered_slots_are_rejected() {
    let three = body::<3>();
    let slots: [RangeClaim; 3] = [three[0], three[2], three[1]];
    let _ = join(no_carry(), false, slots, 3);
}

#[test(should_fail_with = "a batch folds no leaf")]
fn a_count_of_zero_is_rejected() {
    let _ = join(no_carry(), false, body::<2>(), 0);
}

#[test(should_fail_with = "a batch has more leaves than the escrow verifies")]
fn a_count_past_the_slots_is_rejected() {
    let _ = join(no_carry(), false, body::<2>(), 3);
}

/// The leftmost slot carries the body's near end. `assert_root_shape` runs once, on the whole body,
/// so it reaches that slot through however many batches folded it.
#[test(should_fail_with = "the hash does not start at the SHA-256 IV")]
fn a_first_slot_that_starts_mid_hash_is_rejected() {
    let mut leaves = body::<3>();
    leaves[0].sha_state_in[0] += 1;
    let _ = assert_root_shape(join(no_carry(), false, leaves, 3));
}

/// A prover who stops the chain early hands `finalize` a claim that never reached the body's end.
#[test(should_fail_with = "the leaves do not reach the end of the body")]
fn a_chain_that_stops_short_is_rejected() {
    let six = body::<6>();
    let first: [RangeClaim; 3] = [six[0], six[1], six[2]];
    let _ = assert_root_shape(join(no_carry(), false, first, 3));
}
