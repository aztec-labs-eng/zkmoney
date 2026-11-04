//! The pot's pure rules: what its address commits to, what a well-formed proposal is, and how
//! many approvals run one. The contract applies them; `@obsidion/core` and the sdk mirror the
//! separators and hashes, pinned by the vectors in the tests.

pub mod approvals;
pub mod config;
pub mod notes;
pub mod proposal;

/// The creator plus one member per row.
pub global MAX_MEMBERS: u32 = 16;
pub global MAX_ROWS: u32 = MAX_MEMBERS - 1;
pub global MAX_PAYMENTS: u32 = 2;

/// A `Rows` event carries this many rows, a `ProposedChanges` event this many changes: an event
/// holds at most 10 fields.
pub global ROWS_PER_EVENT: u32 = 5;
pub global CHANGES_PER_EVENT: u32 = 3;

/// Rows and balance changes are applied in frames of their own, each with its own per-call limits.
pub global ROWS_PER_FRAME: u32 = 2 * ROWS_PER_EVENT;
pub global CHANGES_PER_FRAME: u32 = 8;

/// "POTC", "POTR", "POTI", "POTP". `@obsidion/core/constants` pins the same values.
pub global DOM_SEP__POT_CONFIG: u32 = 0x504f5443;
pub global DOM_SEP__POT_ROWS: u32 = 0x504f5452;
pub global DOM_SEP__POT_INVITE: u32 = 0x504f5449;
pub global DOM_SEP__POT_PROPOSAL: u32 = 0x504f5450;

/// `M` entries of `src` from `offset`, zero past its end: a frame's or an event's slice.
pub fn window<T, let N: u32, let M: u32>(src: [T; N], offset: u32) -> [T; M] {
    let mut out: [T; M] = std::mem::zeroed();
    for i in 0..M {
        if offset + i < N {
            out[i] = src[offset + i];
        }
    }
    out
}

mod test {
    use super::window;

    #[test]
    fn window_pads_past_the_end() {
        let src: [Field; 15] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
        let first: [Field; 10] = window(src, 0);
        let second: [Field; 10] = window(src, 10);
        assert_eq(first, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert_eq(second, [11, 12, 13, 14, 15, 0, 0, 0, 0, 0]);
        let last: [Field; 3] = window(src, 15);
        assert_eq(last, [0, 0, 0]);
    }
}
