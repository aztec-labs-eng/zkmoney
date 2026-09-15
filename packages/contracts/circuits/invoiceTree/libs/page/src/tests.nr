//! `join` on hand-built claims: what a run publishes, and the seams it refuses. Proofs are the
//! node's job; these cost none.

use super::{
    assert_page_end, assert_page_start, assert_seam, empty, join, pack, PAGE_CLAIM_FIELDS,
    SCAN_STATE_FIELDS, unpack,
};
use invoice_claim::boundary::{zero_back_halo, zero_fwd_halo};
use invoice_commit::CONTENT_SEED;
use pdf_text::figures::SCAN_START;
use pdf_text::font::MAX_FONTS;

global FONTS: Field = 55;
global KEYS: (Field, Field) = (77, 78);

/// Leaf `i` of a page, cut at 372-byte windows, chained on every seam to `i - 1`.
pub fn leaf(i: u32, last: bool) -> super::PageClaim {
    let mut c = empty();
    c.leaf_index = i;
    c.window_offset = i * 372;
    c.window_len = 372;
    c.content_state_in = if i == 0 { CONTENT_SEED } else { 1000 + i as Field };
    c.content_state_out = 1001 + i as Field;
    c.fonts_commit = FONTS;
    c.font_in = if i == 0 { MAX_FONTS } else { 3 };
    c.font_out = 3;
    c.cand_chain_in = 500 + i as Field;
    c.cand_chain_out = 501 + i as Field;
    c.cand_count = 1;
    c.max_minor = (10_000 * (i + 1)) as Field;
    c.text_offset_in = i * 40;
    c.text_offset_out = (i + 1) * 40;
    c.last = last;
    c.halo_back = if i == 0 { 0 } else { 9 };
    c.halo_fwd = if last { [0; 2] } else { [7, 8] };
    c.own_head = [7, 8];
    c.own_tail = 9;
    c.text_head_commit = 200 + i as Field;
    c.text_fwd_halo_commit = if last { zero_fwd_halo() } else { 201 + i as Field };
    c.text_tail_commit = 300 + i as Field;
    c.text_back_halo_commit = if i == 0 { zero_back_halo() } else { 299 + i as Field };
    c.state_in.mode = if i == 0 { SCAN_START.mode } else { 3 };
    c.state_out.mode = if last { SCAN_START.mode } else { 3 };
    c.page_vk_hash = KEYS.0;
    c.node_vk_hash = KEYS.1;
    c
}

#[test]
fn a_run_enters_as_its_first_leaf_and_leaves_as_its_last() {
    let run = join(leaf(0, false), leaf(1, true));
    assert_eq(run.leaf_index, 0);
    assert_eq(run.window_offset, 0);
    assert_eq(run.window_len, 744);
    assert_eq(run.content_state_in, CONTENT_SEED);
    assert_eq(run.content_state_out, 1002);
    assert_eq(run.font_in, MAX_FONTS);
    assert_eq(run.cand_chain_in, 500);
    assert_eq(run.cand_chain_out, 502);
    assert_eq(run.cand_count, 2);
    assert_eq(run.max_minor, 20_000);
    assert_eq(run.text_offset_out, 80);
    assert(run.last);
    assert_eq(run.halo_back, 0);
    assert_eq(run.halo_fwd, [0; 2]);
    assert_eq(run.text_back_halo_commit, zero_back_halo());
    assert_eq(run.text_fwd_halo_commit, zero_fwd_halo());
    assert_eq(run.state_in.mode, SCAN_START.mode);
    assert_page_start(run);
    assert_page_end(run);
}

#[test]
fn a_run_joins_again_and_seams_to_a_leaf() {
    let run = join(join(leaf(0, false), leaf(1, false)), leaf(2, false));
    assert_eq(run.window_len, 1116);
    assert_eq(run.cand_count, 3);
    assert_seam(run, leaf(3, true));
    let whole = join(run, leaf(3, true));
    assert_eq(whole.window_len, 1488);
    assert(whole.last);
}

/// Offsets of the bools inside a flat `ScanState`.
global STATE_BOOLS: [u32; 7] = [7, 9, 11, 18, 19, 21, 33];

/// Whether claim field `i` is a bool: the three destination splits, `last`, and each state's.
fn is_bool(i: u32) -> bool {
    let mut found = (i == 15) | (i == 17) | (i == 19) | (i == 22);
    for base in [33, 33 + SCAN_STATE_FIELDS] {
        for at in STATE_BOOLS {
            found |= i == base + at;
        }
    }
    found
}

#[test]
fn pack_and_unpack_round_trip() {
    let mut f: [Field; PAGE_CLAIM_FIELDS] = [0; PAGE_CLAIM_FIELDS];
    for i in 0..PAGE_CLAIM_FIELDS {
        // Bools and u8s stay in range; everything else is distinct.
        f[i] = if is_bool(i) {
            1
        } else if i == PAGE_CLAIM_FIELDS - 1 {
            5
        } else {
            (i + 3) as Field
        };
    }
    assert_eq(pack(unpack(f)), f);
}

#[test(should_fail_with = "page windows are not adjacent")]
fn refuses_a_gap() {
    let mut right = leaf(1, true);
    right.window_offset = 400;
    let _ = join(leaf(0, false), right);
}

#[test(should_fail_with = "content sponge does not chain")]
fn refuses_a_content_chain_that_breaks() {
    let mut right = leaf(1, true);
    right.content_state_in = 4242;
    let _ = join(leaf(0, false), right);
}

#[test(should_fail_with = "page leaves are not in order")]
fn refuses_a_swap() {
    let mut left = leaf(0, false);
    left.leaf_index = 2;
    let _ = join(left, leaf(1, true));
}

#[test(should_fail_with = "a page continues past its last leaf")]
fn refuses_a_run_past_the_last_leaf() {
    let _ = join(leaf(0, true), leaf(1, true));
}

#[test(should_fail_with = "page node key does not chain")]
fn refuses_children_under_different_keys() {
    let mut right = leaf(1, true);
    right.node_vk_hash = 1;
    let _ = join(leaf(0, false), right);
}

#[test(should_fail_with = "text forward halo is not the next head")]
fn refuses_a_text_halo_that_is_not_the_neighbours() {
    let mut right = leaf(1, true);
    right.text_head_commit = 1;
    let _ = join(leaf(0, false), right);
}

#[test(should_fail_with = "scan mode does not chain")]
fn refuses_a_scan_state_that_breaks() {
    let mut right = leaf(1, true);
    right.state_in.mode = 0;
    let _ = join(leaf(0, false), right);
}

/// The masks union: a currency drawn in either leaf is one the page names.
#[test]
fn a_run_unions_the_currency_masks() {
    let mut first = leaf(0, false);
    let mut second = leaf(1, true);
    first.currency_mask = 4;
    second.currency_mask = 1;
    assert_eq(join(first, second).currency_mask, 5);
}

#[test(should_fail_with = "currency mask names no currency")]
fn refuses_a_mask_outside_the_alphabet() {
    let mut f = pack(leaf(0, true));
    f[PAGE_CLAIM_FIELDS - 1] = 8;
    let _ = unpack(f);
}

/// The first run to name a sender is the one the escrow reads.
#[test]
fn a_run_carries_the_sender_from_either_leaf() {
    let mut first = leaf(0, false);
    let mut second = leaf(1, true);
    second.sender_commit = 9;
    assert_eq(join(first, second).sender_commit, 9);
    first.sender_commit = 7;
    assert_eq(join(first, second).sender_commit, 7);
}
