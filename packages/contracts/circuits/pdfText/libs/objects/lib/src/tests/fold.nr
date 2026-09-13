//! The block tree and the walk's state, pinned to values `src/prove/objects` computes over the same
//! inputs (`test/objects/plan.test.ts` pins the same numbers), and the chain's refusals.

use crate::blocks::{block_hash, BLOCK, DEPTH, file_root, node_hash, open, Region};
use crate::steps::sponge;
use invoice_commit::FILE_SEED;
use crate::fold::{close, commit, DRAW_ANNOT, empty, join, PAGES_TAG, PENDING_RESOURCE, push_draw, State, Step};
use poseidon::poseidon2::Poseidon2;

fn ramp() -> [u8; BLOCK] {
    let mut b: [u8; BLOCK] = [0; BLOCK];
    for i in 0..BLOCK {
        b[i] = (i % 251) as u8;
    }
    b
}

fn abc() -> [u8; BLOCK] {
    let mut b: [u8; BLOCK] = [0; BLOCK];
    b[0] = 97;
    b[1] = 98;
    b[2] = 99;
    b
}

#[test]
fn a_block_hashes_as_the_prover_hashes_it() {
    assert_eq(block_hash(ramp()), 0x2bf60c8262a0a9d397ed1cc9481bffe23296d1b98ab2239c00e8a32e5185d6fd);
}

#[test]
fn a_file_roots_as_the_prover_roots_it() {
    assert_eq(file_root(abc()), 0x1339824d0a3a9539157d3fd4ecf9ffae03e224e255b5e0fbc2d640c321948857);
}

/// Block zero of a one-block file: every sibling is a zero subtree.
fn first_block() -> Region<1> {
    let mut path: [Field; DEPTH] = [0; DEPTH];
    let mut zero = block_hash([0; BLOCK]);
    for d in 0..DEPTH {
        path[d] = zero;
        zero = node_hash(zero, zero);
    }
    Region { first: 0, blocks: [abc()], paths: [path] }
}

#[test]
fn an_open_block_reads_the_file_and_nothing_past_its_end() {
    let (src, base) = open::<1, BLOCK>(first_block(), file_root(abc()), 3, true);
    assert_eq(base, 0);
    assert_eq(src.at(1), 98);
    assert_eq(src.at(3), 0);
}

#[test(should_fail_with = "block is not the file's")]
fn refuses_a_block_the_root_does_not_hold() {
    let mut r = first_block();
    r.blocks[0][2] = 100;
    let _ = open::<1, BLOCK>(r, file_root(abc()), 3, true);
}

/// The file's own sponge, and one object stacked for a `draws` step: the prover reaches both.
#[test]
fn a_file_and_a_draw_entry_hash_as_the_prover_hashes_them() {
    assert_eq(sponge(abc(), 3), 0x26f7cf0fc48eb26b7dad7fb07ff387e44969bb9f940b04ecd1cb9d0f2c063fb9);
    assert_eq(push_draw(0, 9, DRAW_ANNOT), 0xcb9a9a241dc426f9862e96a827bc4dbf694d23e4b628801b66c25a7b257ae21);
}

#[test]
fn a_state_commits_as_the_prover_commits_it() {
    assert_eq(commit(empty()), 0xd46d7f91211de432c88ecbe343c6154871f4d852bbe4e098c4b60bda2fc60e5);
    let mut s = empty();
    s.file_root = 5;
    s.file_len = 3;
    s.pending[0] = 2;
    s.pending[1] = 9;
    s.pending_res[1] = true;
    s.sp = 2;
    s.font_name[0] = 70;
    s.font_num[0] = 4;
    s.font_count = 1;
    assert_eq(commit(s), 0x13f77cbd13a7acbf77dea97275389a97bd23e4b74f7e02e28f13e0464e7a941a);
}

#[test]
fn a_page_folds_as_the_escrow_folds_it() {
    assert_eq(
        Poseidon2::hash([PAGES_TAG, 1, 2], 3),
        0x1165b2deadbbec44aa503d6e1b6eadcdeff1f3d2e7530fe8bba4e8121fe9ef4e,
    );
}

#[test(should_fail_with = "objects steps do not chain")]
fn refuses_steps_that_do_not_chain() {
    let _ = join(
        Step { state_in: 0, state_out: 1, keys_commit: 7 },
        Step { state_in: 2, state_out: 3, keys_commit: 7 },
    );
}

#[test(should_fail_with = "objects steps name other keys")]
fn refuses_steps_under_other_keys() {
    let _ = join(
        Step { state_in: 0, state_out: 1, keys_commit: 7 },
        Step { state_in: 1, state_out: 3, keys_commit: 8 },
    );
}

fn walked() -> State {
    let mut s = empty();
    s.file_len = 3;
    s.page_count = 1;
    s.font_count = 1;
    s.table_fonts = 1;
    s.fonts_done = 1;
    s.table_rows = 2;
    s.rows_end = 2;
    s
}

#[test]
fn a_finished_walk_publishes_its_table_its_pages_and_its_file() {
    let mut s = walked();
    s.fonts_commit = 11;
    s.pages_acc = 12;
    s.file_sponge = 13;
    assert_eq(close(s), (11, 12, 13, 3));
}

#[test(should_fail_with = "a page draws through an object no step read")]
fn refuses_a_walk_with_an_object_no_draws_step_read() {
    let mut s = walked();
    s.draws_acc = push_draw(0, 9, DRAW_ANNOT);
    s.draws_count = 1;
    let _ = close(s);
}

#[test(should_fail_with = "the page tree has nodes left to visit")]
fn refuses_a_walk_with_nodes_pending() {
    let mut s = walked();
    s.sp = 1;
    let _ = close(s);
}

#[test(should_fail_with = "the page tree has nodes left to visit")]
fn refuses_a_walk_with_unread_referenced_resources() {
    let mut s = walked();
    s.sp = 1;
    s.pending[0] = PENDING_RESOURCE + 6;
    let _ = close(s);
}

#[test(should_fail_with = "a table slot is not justified")]
fn refuses_a_table_slot_no_font_step_justified() {
    let mut s = walked();
    s.fonts_done = 0;
    let _ = close(s);
}

#[test(should_fail_with = "the table holds rows no font justified")]
fn refuses_rows_no_font_claimed() {
    let mut s = walked();
    s.rows_end = 1;
    let _ = close(s);
}
