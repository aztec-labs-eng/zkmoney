//! The chain over two small streams: links that tile a stream chain to its end, and links that
//! enter, leave or finish anywhere else are refused.

mod vectors;

use crate::chain::{Cursor, LinkWitness, verify_link};
use vectors::{B, C, flushed, idle, one_block, P, T, Vector};

/// The stream's first link enters at its first block.
fn first(v: Vector) -> Cursor {
    Cursor { bit: 0, header_bit: v.start_bit, p_off: 0 }
}

/// Tokens `[from, to)` of a vector as one link, entered in `entry_block` and reading `n_blocks`.
fn link(v: Vector, from: u32, to: u32, entry_block: u32, n_blocks: u32, advance: u32, finish: bool) -> LinkWitness<C, P, T, B> {
    let mut tok_sym: [u32; T] = [0; T];
    let mut tok_dist_sym: [u32; T] = [0; T];
    let mut tok_block: [u32; T] = [0; T];
    for i in 0..T {
        let live = i + from < to;
        let k = if live { i + from } else { 0 };
        tok_sym[i] = if live { v.tok_sym[k] } else { 0 };
        tok_dist_sym[i] = if live { v.tok_dist_sym[k] } else { 0 };
        tok_block[i] = if live { v.tok_block[k] - entry_block } else { 0 };
    }
    let mut blocks = [idle(); B];
    for b in 0..B {
        let live = (b < n_blocks) & (b + entry_block < B);
        let k = if live { b + entry_block } else { 0 };
        blocks[b] = if live { v.blocks[k] } else { idle() };
    }
    LinkWitness {
        c: v.c,
        start_bit: v.start_bit,
        end_byte: v.end_byte,
        p: v.p,
        p_len: v.p_len,
        n_blocks,
        blocks,
        n_tokens: to - from,
        tok_sym,
        tok_dist_sym,
        tok_block,
        advance,
        finish,
    }
}

fn spelled(v: Vector, to: u32) -> u32 {
    let mut total: u32 = 0;
    for i in 0..T {
        total += if i < to { v.tok_run[i] } else { 0 };
    }
    total
}

fn walk(w: LinkWitness<C, P, T, B>, entry: Cursor, is_first: bool) -> Cursor {
    verify_link::<C, P, T, B, P>(w, entry, is_first)
}

#[test]
fn one_link_walks_a_whole_stream() {
    let v = one_block();
    let exit = walk(link(v, 0, v.n_tokens, 0, 1, 0, true), first(v), true);
    assert_eq(exit.p_off, v.p_len);
    assert_eq(exit.bit, v.blocks[0].eob_bit);
    assert_eq(exit.header_bit, v.start_bit);
}

#[test]
fn two_links_chain_through_one_block() {
    let v = one_block();
    let cut = 80;
    let mid = walk(link(v, 0, cut, 0, 1, 0, false), first(v), true);
    assert_eq(mid.p_off, spelled(v, cut));
    assert_eq(mid.bit, v.tok_end[cut - 1]);
    assert_eq(mid.header_bit, v.start_bit);
    let exit = walk(link(v, cut, v.n_tokens, 0, 1, 0, true), mid, false);
    assert_eq(exit.p_off, v.p_len);
    assert_eq(exit.bit, v.blocks[0].eob_bit);
}

/// The flushed stream: block 0 holds 121 tokens, block 1 is the empty stored block, block 2 is
/// final. The walk steps one block at a time, so even a link reading three slots cannot cross the
/// empty one with its tokens.
#[test(should_fail)]
fn the_walk_does_not_step_over_an_empty_block() {
    let v = flushed();
    let _ = walk(link(v, 0, 130, 0, 3, 0, false), first(v), true);
}

/// The edge is crossed by `advance`: the first link ends on block 0's tokens and moves the cursor
/// over the empty block; the next enters there and opens the final block.
#[test]
fn advance_moves_the_cursor_over_an_empty_block() {
    let v = flushed();
    let cut = 121;
    let mid = walk(link(v, 0, cut, 0, 2, 1, false), first(v), true);
    assert_eq(mid.header_bit, v.header_bit[1]);
    assert_eq(mid.bit, v.blocks[1].eob_bit);
    assert_eq(mid.p_off, spelled(v, cut));
    let exit = walk(link(v, cut, v.n_tokens, 1, 2, 0, true), mid, false);
    assert_eq(exit.p_off, v.p_len);
    assert_eq(exit.header_bit, v.header_bit[2]);
}

#[test]
fn a_link_with_no_tokens_still_advances() {
    let v = flushed();
    let cut = 121;
    let done = walk(link(v, 0, cut, 0, 1, 0, false), first(v), true);
    let moved = walk(link(v, cut, cut, 0, 2, 1, false), done, false);
    assert_eq(moved.header_bit, v.header_bit[1]);
    assert_eq(moved.p_off, done.p_off);
}

#[test(should_fail_with = "the stream does not end in a final block")]
fn finishing_before_the_final_block_is_refused() {
    let v = flushed();
    let _ = walk(link(v, 0, 121, 0, 1, 0, true), first(v), true);
}

#[test(should_fail_with = "tokens do not reach end-of-block")]
fn advancing_off_a_block_with_tokens_left_is_refused() {
    let v = flushed();
    let _ = walk(link(v, 0, 100, 0, 2, 1, false), first(v), true);
}

#[test(should_fail_with = "an advanced-over block has tokens")]
fn advancing_over_a_block_with_tokens_is_refused() {
    let v = flushed();
    let mid = walk(link(v, 0, 121, 0, 2, 1, false), first(v), true);
    let _ = walk(link(v, 121, 121, 1, 2, 1, false), mid, false);
}

#[test(should_fail_with = "the plaintext is not spelled to its end")]
fn finishing_short_of_the_plaintext_is_refused() {
    let v = one_block();
    let mut w = link(v, 0, v.n_tokens, 0, 1, 0, true);
    w.p_len += 1;
    let _ = walk(w, first(v), true);
}

#[test(should_fail_with = "the first link does not enter at the stream's first block")]
fn the_first_link_enters_at_offset_zero() {
    let v = one_block();
    let mut entry = first(v);
    entry.p_off = 1;
    let _ = walk(link(v, 0, v.n_tokens, 0, 1, 0, true), entry, true);
}

#[test(should_fail_with = "plaintext byte is not what the token says")]
fn a_link_reads_its_own_slice_of_the_plaintext() {
    let v = one_block();
    let cut = 80;
    let mid = walk(link(v, 0, cut, 0, 1, 0, false), first(v), true);
    let mut w = link(v, cut, v.n_tokens, 0, 1, 0, true);
    w.p[mid.p_off + 3] += 1;
    let _ = walk(w, mid, false);
}

#[test(should_fail)]
fn a_link_entered_off_its_cursor_is_refused() {
    let v = one_block();
    let cut = 80;
    let mut mid = walk(link(v, 0, cut, 0, 1, 0, false), first(v), true);
    mid.bit += 1;
    let _ = walk(link(v, cut, v.n_tokens, 0, 1, 0, true), mid, false);
}

#[test(should_fail_with = "a block is read after the final one")]
fn reading_past_the_final_block_is_refused() {
    let v = one_block();
    let _ = walk(link(v, 0, v.n_tokens, 0, 2, 0, true), first(v), true);
}
