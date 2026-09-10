//! One step of the objects fold: visit the next page-tree node.
//!
//! The measurement point for the lane's leaf shape, and the step the walk repeats most. It takes
//! the state `fold.nr` describes, pops the node the state expects, reads its dictionary at a
//! witnessed offset, and leaves the state with the node's kids pushed or its page recorded. The
//! escrow, or the last leaf, holds `state_out` to the next leaf's `state_in` and `file_commit`
//! to every other leaf's and to the signed attachment.
//!
//! Public inputs: `file_commit`, `state_in`, `state_out`.

use pdf_objects::bytes::pack;
use pdf_objects::dict::{
    F_TOP, K_CONTENTS, K_FILTER, K_FONT, K_KIDS, K_LENGTH, K_OTHER, K_RESOURCES, K_TYPE, scan,
    V_ARR, V_DICT, V_NAME, V_NONE, V_NUM, V_REF,
};
use pdf_objects::document::{MAX_PAGES, NODE_T, NODE_W, STREAM_T, STREAM_W};
use pdf_objects::fold::{commit, merge_fonts, PENDING_MAX, State};
use pdf_objects::header::{endstream_at, object_at, stream_data_at};
use pdf_objects::source::Source;
use pdf_text::stream::window_commit;

global FILE_MAX_LEN: u32 = 32768;
global FILE_TAG: Field = 0x70646666; // "pdff"
global N_PAGES: Field = comptime { pack("Pages") };
global N_PAGE: Field = comptime { pack("Page") };
global N_FLATE: Field = comptime { pack("FlateDecode") };

/// Where the node and, for a page, its content stream sit. Hints checked against the bytes.
pub struct Where {
    pub node_at: u32,
    pub stream_at: u32,
    pub stream_ws: u32,
    pub stream_eol: u32,
    pub stream_pad: u32,
    /// The inflate lane's commitment over this page's content, if the node is a page.
    pub content_commit: Field,
}

fn main(
    file: [u8; FILE_MAX_LEN],
    file_len: u32,
    state: State,
    w: Where,
) -> pub (Field, Field, Field) {
    let src = Source::new(file, file_len);
    let file_commit = window_commit(FILE_TAG, file, file_len);
    assert(state.file_commit == file_commit, "state is not over this file");
    let state_in = commit(state);
    let mut s = state;

    // The node the state expects.
    assert(s.sp > 0, "no node pending");
    let top = s.sp - 1;
    let num = s.pending[top];
    let inherited = s.pending_res[top];
    s.sp -= 1;

    let body = object_at(src, w.node_at, num, true);
    let win: [u8; NODE_W] = src.window(body);
    let (d, _) = scan::<NODE_W, NODE_T>(win, F_TOP, K_KIDS, true);
    let inner = d.kind[K_KIDS] == V_ARR;
    let own_res = d.kind[K_RESOURCES] != V_NONE;
    assert(d.kind[K_RESOURCES] != V_REF, "resources through a reference: not this leaf");
    assert(!own_res | (d.kind[K_FONT] != V_REF), "font map through a reference: not this leaf");
    s = merge_fonts(s, d.font_name, d.font_obj, d.font_count, own_res);

    if inner {
        assert((d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_PAGES), "inner node is not /Pages");
        // Kids pushed last first, so the first kid is the next node.
        for j in 0..pdf_objects::dict::ARR_MAX {
            let k = pdf_objects::dict::ARR_MAX - 1 - j;
            let on = k < d.arr_len;
            assert(!on | (d.arr_kind[k] == V_REF), "kid is not a reference");
            assert(!on | (s.sp < PENDING_MAX), "more pending kids than the fold carries");
            let at = if s.sp < PENDING_MAX { s.sp } else { 0 };
            if on {
                s.pending[at] = d.arr_val[k] as u32;
                s.pending_res[at] = own_res | inherited;
                s.sp += 1;
            }
        }
    } else {
        let typed = (d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_PAGE);
        assert(typed | (d.kind[K_CONTENTS] != V_NONE), "leaf is neither a page nor drawn");
        assert(own_res | inherited, "page has no resources to name fonts from");
        assert(d.kind[K_CONTENTS] == V_REF, "page content is not one stream: not this leaf");
        assert(s.page_count < MAX_PAGES, "more pages than the proof folds");
        // Its content stream: a Flate stream whose data the inflate lane reads.
        let sbody = object_at(src, w.stream_at, d.num[K_CONTENTS], true);
        let swin: [u8; STREAM_W] = src.window(sbody);
        let (sd, send) = scan::<STREAM_W, STREAM_T>(swin, F_TOP, K_OTHER, true);
        assert(sd.kind[K_LENGTH] == V_NUM, "stream length is not a direct number");
        assert((sd.kind[K_FILTER] == V_NAME) & (sd.name[K_FILTER] == N_FLATE), "stream is not FlateDecode");
        let data = stream_data_at(src, sbody + send, w.stream_ws, w.stream_eol, true);
        endstream_at(src, data + sd.num[K_LENGTH], w.stream_pad, true);
        let p = if s.page_count < MAX_PAGES { s.page_count } else { 0 };
        s.content_commit[p] = w.content_commit;
        s.page_count += 1;
    }

    (file_commit, state_in, commit(s))
}
