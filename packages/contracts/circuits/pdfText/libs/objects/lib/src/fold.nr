//! The walk's state between leaves, for the lane that proves one object read per proof.
//!
//! `document::prove` reads the whole document in one circuit, which is one measurement and many
//! browser leaves. The fold splits it at every object read: a leaf takes a state, reads one
//! object, and leaves a state, and the escrow (or the last leaf) checks each leaf's `state_out`
//! is the next leaf's `state_in`, the way `invoiceTree` chains a `RangeClaim`. What the state
//! carries is exactly what the walk in `document.nr` keeps between objects: the kids still to
//! visit, the pages seen and their content, the fonts named so far.
//!
//! Every field is absorbed into one Poseidon2 commitment. Pending kids carry whether an ancestor
//! had `/Resources`, since a page's fonts come from the nearest node that did.

use crate::document::{FONTS_MAX, MAX_PAGES};
use poseidon::poseidon2::Poseidon2;

/// Kids waiting to be visited across every open node.
pub global PENDING_MAX: u32 = 8;

pub struct State {
    /// The document's bytes: every leaf publishes the same.
    pub file_commit: Field,
    /// Object numbers still to visit, a stack: the top is the next node.
    pub pending: [u32; PENDING_MAX],
    /// Per pending kid, whether a node above it carried `/Resources`.
    pub pending_res: [bool; PENDING_MAX],
    pub sp: u32,
    pub page_count: u32,
    /// The inflate lane's commitment per page, taken as a witness and pinned by the escrow.
    pub content_commit: [Field; MAX_PAGES],
    /// Fonts named so far, in the order the walk first met them, which is the table's slot order.
    pub font_name: [Field; FONTS_MAX],
    pub font_num: [u32; FONTS_MAX],
    pub font_count: u32,
}

global STATE_TAG: Field = 0x6f626a73; // "objs"
global FIELDS: u32 = 2 + 2 * PENDING_MAX + 2 + MAX_PAGES + 2 * FONTS_MAX + 1;

pub fn commit(s: State) -> Field {
    let mut f: [Field; FIELDS] = [0; FIELDS];
    f[0] = STATE_TAG;
    f[1] = s.file_commit;
    for i in 0..PENDING_MAX {
        f[2 + i] = s.pending[i] as Field;
        f[2 + PENDING_MAX + i] = s.pending_res[i] as Field;
    }
    let mut k = 2 + 2 * PENDING_MAX;
    f[k] = s.sp as Field;
    f[k + 1] = s.page_count as Field;
    k += 2;
    for i in 0..MAX_PAGES {
        f[k + i] = s.content_commit[i];
    }
    k += MAX_PAGES;
    for i in 0..FONTS_MAX {
        f[k + i] = s.font_name[i];
        f[k + FONTS_MAX + i] = s.font_num[i] as Field;
    }
    f[k + 2 * FONTS_MAX] = s.font_count as Field;
    Poseidon2::hash(f, FIELDS)
}

/// Add a font map's entries to the state's list, once each. A name already listed must name the
/// same object, since the list is one table for the document.
pub fn merge_fonts<let M: u32>(mut s: State, names: [Field; M], nums: [u32; M], count: u32, live: bool) -> State {
    for i in 0..M {
        let on = live & (i < count);
        let name = names[i];
        let num = nums[i];
        let mut seen = false;
        for f in 0..FONTS_MAX {
            let same = (f < s.font_count) & (s.font_name[f] == name);
            assert(!on | !same | (s.font_num[f] == num), "one resource name for two fonts");
            seen = seen | same;
        }
        let add = on & !seen;
        assert(!add | (s.font_count < FONTS_MAX), "more fonts than the fold carries");
        let at = if s.font_count < FONTS_MAX { s.font_count } else { 0 };
        if add {
            s.font_name[at] = name;
            s.font_num[at] = num;
            s.font_count += 1;
        }
    }
    s
}
