//! The walk's state between leaves, and the claim every objects leaf and node publishes.
//!
//! The walk is split at object reads: `file` (the block tree and the sponge the body's decoded bytes
//! are held to), `xref` (the cross-reference and the trailer's root), `open` (the catalog, the
//! object stream, the glyph table), `visit`
//! (page-tree nodes, each page's content stream, and what the page draws through), `draws` (one read
//! per `/XObject` entry and per annotation a page carries) and `font` (one table slot), each in
//! `steps.nr`. A leaf takes a state and leaves one, and publishes
//! `Step { state_in, state_out, keys_commit }`. `objects_node` joins two adjacent steps and
//! `objects` closes the last: its first state is `STATE_START`, which only `file` consumes, and its
//! last opens to a walk with nothing pending, nothing undrawn and every table slot justified.
//!
//! Order is forced by the state rather than by the fold. A node visit pops the stack and needs it
//! non-empty; a font step needs it empty, and nothing refills it; so the fonts follow the whole walk
//! and every font a page names is in the list before any is justified.

use pdf_text::font::MAX_FONTS;
use poseidon::poseidon2::Poseidon2;
use crate::xref::XREF_MAX;

/// Page-tree nodes waiting across every open node.
pub global PENDING_MAX: u32 = 8;
/// Tags in a pending entry's high bits: a dictionary read as `/Resources`, or an array read as a
/// page's `/Annots`. Untagged entries are page-tree nodes; object numbers stay below `PENDING_ANNOTS`.
pub global PENDING_RESOURCE: u32 = 0x80000000;
pub global PENDING_ANNOTS: u32 = 0x40000000;
pub global FONTS_MAX: u32 = MAX_FONTS;

/// The first `state_in` of every chain. No state commits to it, so only `file` can start one.
pub global STATE_START: Field = 0;

/// `invoice_escrow::attachment::pages_fold`'s seed.
pub global PAGES_TAG: Field = 0x7061676573; // "pages"

/// What a `draws` entry is: an XObject a page's resources name, or an annotation it carries.
pub global DRAW_XOBJECT: u32 = 0;
pub global DRAW_ANNOT: u32 = 1;

pub struct State {
    pub file_root: Field,
    pub file_len: u32,
    /// The file absorbed as the body's base64 leaves absorb what they decode, which is what holds
    /// this walk to the signed bytes.
    pub file_sponge: Field,
    /// Where every active object is, as `xref` reads it: a file offset, or an object-stream member
    /// tagged `xref::IN_OBJSTM`.
    pub xref_offsets: [u32; XREF_MAX],
    /// The trailer's `/Root`, nonzero once `xref` has run.
    pub root_num: u32,
    /// The object stream's own number, when the file has one.
    pub stm_num: u32,
    /// `window_commit` over the object stream's inflated bytes, or zero when the file has none.
    pub stm_commit: Field,
    pub stm_len: u32,
    pub stm_first: u32,
    /// The glyph table every font step justifies a slot of.
    pub fonts_commit: Field,
    pub table_fonts: u32,
    pub table_rows: u32,
    /// Page-tree nodes, tagged resource dictionaries and tagged annotation arrays, top next.
    pub pending: [u32; PENDING_MAX],
    /// Whether an ancestor of a pending page-tree node carried `/Resources`.
    pub pending_res: [bool; PENDING_MAX],
    pub sp: u32,
    pub page_count: u32,
    /// `pages_fold` over the pages visited so far.
    pub pages_acc: Field,
    /// Objects a page draws through that no `draws` step has read yet: a stack, appended by `visit`
    /// and unwound by `draws`, so the walk cannot end with one unread.
    pub draws_acc: Field,
    pub draws_count: u32,
    /// Fonts the page tree names, once each, with the object each name resolves to.
    pub font_name: [Field; FONTS_MAX],
    pub font_num: [u32; FONTS_MAX],
    pub font_count: u32,
    /// Table slots justified so far, and the row the next slot's rows start at.
    pub fonts_done: u32,
    pub rows_end: u32,
}

pub fn empty() -> State {
    State {
        file_root: 0,
        file_len: 0,
        file_sponge: 0,
        xref_offsets: [0; XREF_MAX],
        root_num: 0,
        stm_num: 0,
        stm_commit: 0,
        stm_len: 0,
        stm_first: 0,
        fonts_commit: 0,
        table_fonts: 0,
        table_rows: 0,
        pending: [0; PENDING_MAX],
        pending_res: [false; PENDING_MAX],
        sp: 0,
        page_count: 0,
        pages_acc: PAGES_TAG,
        draws_acc: 0,
        draws_count: 0,
        font_name: [0; FONTS_MAX],
        font_num: [0; FONTS_MAX],
        font_count: 0,
        fonts_done: 0,
        rows_end: 0,
    }
}

global STATE_TAG: Field = 0x6f626a73; // "objs"
global FIELDS: u32 = 20 + 2 * PENDING_MAX + 2 * FONTS_MAX + XREF_MAX;

pub fn commit(s: State) -> Field {
    let mut f: [Field; FIELDS] = [0; FIELDS];
    f[0] = STATE_TAG;
    f[1] = s.file_root;
    f[2] = s.file_len as Field;
    f[3] = s.stm_commit;
    f[4] = s.stm_len as Field;
    f[5] = s.stm_first as Field;
    f[6] = s.fonts_commit;
    f[7] = s.table_fonts as Field;
    f[8] = s.table_rows as Field;
    f[9] = s.sp as Field;
    f[10] = s.page_count as Field;
    f[11] = s.pages_acc;
    f[12] = s.font_count as Field;
    f[13] = s.fonts_done as Field;
    f[14] = s.rows_end as Field;
    f[15] = s.file_sponge;
    f[16] = s.draws_acc;
    f[17] = s.draws_count as Field;
    f[18] = s.root_num as Field;
    f[19] = s.stm_num as Field;
    for i in 0..PENDING_MAX {
        f[20 + i] = s.pending[i] as Field;
        f[20 + PENDING_MAX + i] = s.pending_res[i] as Field;
    }
    for i in 0..FONTS_MAX {
        f[20 + 2 * PENDING_MAX + i] = s.font_name[i];
        f[20 + 2 * PENDING_MAX + FONTS_MAX + i] = s.font_num[i] as Field;
    }
    for i in 0..XREF_MAX {
        f[20 + 2 * PENDING_MAX + 2 * FONTS_MAX + i] = s.xref_offsets[i] as Field;
    }
    Poseidon2::hash(f, FIELDS)
}

/// Push one object a page draws through. The stack is a hash chain, so a `draws` step unwinds it
/// only by naming the entries that built it.
pub fn push_draw(acc: Field, num: u32, kind: u32) -> Field {
    Poseidon2::hash([acc, num as Field, kind as Field], 3)
}

/// What every objects leaf and node publishes, in this order.
pub struct Step {
    pub state_in: Field,
    pub state_out: Field,
    /// The admitted keys a node verified its children against. A leaf echoes it; the root holds it
    /// to the keys it was compiled with.
    pub keys_commit: Field,
}

pub global STEP_FIELDS: u32 = 3;

pub fn pack(s: Step) -> [Field; STEP_FIELDS] {
    [s.state_in, s.state_out, s.keys_commit]
}

/// Two adjacent steps as one.
pub fn join(left: Step, right: Step) -> Step {
    assert(left.state_out == right.state_in, "objects steps do not chain");
    assert(left.keys_commit == right.keys_commit, "objects steps name other keys");
    Step { state_in: left.state_in, state_out: right.state_out, keys_commit: left.keys_commit }
}

/// The walk is over: every node visited, everything a page draws through read, at least one page,
/// every table slot justified and every row claimed. What the escrow reads comes out: the table,
/// the page fold, the file the walk read, and how long that file is — the length is what the body's
/// chain is held to, so a chain covering less than the whole attachment cannot pass.
pub fn close(s: State) -> (Field, Field, Field, Field) {
    assert(s.file_len != 0, "the walk never opened a file");
    assert(s.sp == 0, "the page tree has nodes left to visit");
    assert(s.page_count != 0, "the page tree has no page");
    assert(s.draws_count == 0, "a page draws through an object no step read");
    assert(s.draws_acc == 0, "a page draws through an object no step read");
    assert(s.font_count == s.table_fonts, "the table does not hold the fonts the pages name");
    assert(s.fonts_done == s.table_fonts, "a table slot is not justified");
    assert(s.rows_end == s.table_rows, "the table holds rows no font justified");
    (s.fonts_commit, s.pages_acc, s.file_sponge, s.file_len as Field)
}

/// Add a font map's entries to the list, once each. A name already listed must name the same
/// object, since the table is one for the document.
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
        assert(!add | (s.font_count < FONTS_MAX), "more fonts than the table holds");
        let at = if s.font_count < FONTS_MAX { s.font_count } else { 0 };
        if add {
            s.font_name[at] = name;
            s.font_num[at] = num;
            s.font_count += 1;
        }
    }
    s
}
