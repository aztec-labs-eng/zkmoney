//! One PDF, from its trailer to its glyph table: the walk `lib.nr` describes, constrained.
//!
//! Every position and every fact is a hint from `plan.nr`, and every one is checked here against
//! the bytes: an object header at each offset, a dictionary's tokens against its window, a
//! stream's data against the inflate witness. What a hint can choose is only what has no proof.

use crate::cmap::{self, CMap};
use crate::dict::{
    self, Dict, F_RES, F_TOP, K_CONTENTS, K_DESCENDANT_FONTS, K_ENCODING, K_FILTER, K_FIRST, K_FONT,
    K_KIDS, K_LENGTH, K_N, K_OTHER, K_PAGES, K_RESOURCES, K_ROOT, K_SUBTYPE, K_TO_UNICODE, K_TYPE,
    V_ARR, V_DICT, V_NAME, V_NONE, V_NUM, V_REF,
};
use crate::bytes::{DIGIT, SPACE, pack};
use crate::header::{endstream_at, keyword_at, number_at, object_at, stream_data_at};
use crate::plan::{Loc, Plan};
use crate::source::Source;
use crate::table::{FontRows, justify};
use inflate::InflateWitness;
use pdf_text::font::{assert_sorted, FontTable, MAX_FONTS, table_commit};
use pdf_text::stream::window_commit;
use poseidon::poseidon2::Poseidon2;

// ------------------------------------------------------------------------ bounds

/// Pages one proof folds. `MAX_ATTACHMENT_PAGES` in the escrow.
pub global MAX_PAGES: u32 = 2;
/// Page-tree nodes walked, the root and the pages included.
pub global NODES_MAX: u32 = 3;
pub global TREE_DEPTH_MAX: u32 = 2;
/// Content streams one page may list.
pub global CONTENTS_MAX: u32 = 1;
pub global STREAMS_MAX: u32 = MAX_PAGES * CONTENTS_MAX;
/// Fonts one proof resolves. Slots past the document's count run idle.
pub global FONTS_MAX: u32 = 2;
/// `/Resources` dictionaries read through a reference.
pub global RES_SLOTS: u32 = 1;

/// `/ToUnicode` inflate bounds.
pub global CMAP_C: u32 = 64;
pub global CMAP_P: u32 = 64;
pub global CMAP_T: u32 = 64;
pub global CMAP_B: u32 = 1;
/// Object-stream inflate bounds.
pub global OBJSTM_C: u32 = 64;
pub global OBJSTM_P: u32 = 128;
pub global OBJSTM_T: u32 = 32;
pub global OBJSTM_B: u32 = 1;
/// Bytes of an object stream's `num offset` header this reader aligns against.
pub global OBJSTM_HEADER_MAX: u32 = 32;

/// Dictionary windows and their token bounds.
pub global TRAILER_W: u32 = 128;
pub global TRAILER_T: u32 = 32;
pub global CATALOG_W: u32 = 128;
pub global CATALOG_T: u32 = 32;
pub global NODE_W: u32 = 256;
pub global NODE_T: u32 = 64;
pub global RES_W: u32 = 128;
pub global RES_T: u32 = 32;
pub global FONT_W: u32 = 128;
pub global FONT_T: u32 = 32;
pub global STREAM_W: u32 = 64;
pub global STREAM_T: u32 = 16;
/// Tokens of a CMap.
pub global CMAP_TOKENS: u32 = 32;

global FILE_TAG: Field = 0x70646666; // "pdff"
global PAGES_TAG: Field = 0x7061676573; // "pages"

global N_CATALOG: Field = comptime { pack("Catalog") };
global N_PAGES: Field = comptime { pack("Pages") };
global N_PAGE: Field = comptime { pack("Page") };
global N_FONT: Field = comptime { pack("Font") };
global N_XREF: Field = comptime { pack("XRef") };
global N_OBJSTM: Field = comptime { pack("ObjStm") };
global N_FLATE: Field = comptime { pack("FlateDecode") };
global N_TYPE0: Field = comptime { pack("Type0") };
global N_TYPE1: Field = comptime { pack("Type1") };
global N_TYPE3: Field = comptime { pack("Type3") };
global N_TRUETYPE: Field = comptime { pack("TrueType") };
global N_MMTYPE1: Field = comptime { pack("MMType1") };

// ------------------------------------------------------------------------ witness and claim

/// What the prover supplies and the circuit cannot derive: the file, and the inflate witnesses
/// of the streams it reads, which `packages/mail-extension/src/prove/inflate` produces.
pub struct ObjectsWitness<let F: u32> {
    pub file: [u8; F],
    pub file_len: u32,
    /// One `/Type /ObjStm` container the page tree or the fonts live in.
    pub objstm_used: bool,
    pub objstm: InflateWitness<OBJSTM_C, OBJSTM_P, OBJSTM_T, OBJSTM_B>,
    /// `/ToUnicode` streams, one per font slot.
    pub cmaps: [InflateWitness<CMAP_C, CMAP_P, CMAP_T, CMAP_B>; FONTS_MAX],
    /// Per page, the inflate lane's `content_commit`. The escrow pins it against the page proofs.
    pub content_commit: [Field; MAX_PAGES],
}

pub struct ObjectsClaim {
    pub file_commit: Field,
    pub fonts_commit: Field,
    pub pages_commit: Field,
    pub page_count: u32,
    /// Where each page's content streams lie in the file, page-major: what the inflate lane's
    /// input has to be.
    pub content_at: [u32; STREAMS_MAX],
    pub content_len: [u32; STREAMS_MAX],
}

// ------------------------------------------------------------------------ reading objects

/// The two byte sources an object can be read from.
struct Sources<let F: u32> {
    file: Source<F>,
    stm: Source<OBJSTM_P>,
    stm_first: u32,
    stm_used: bool,
}

/// `W` bytes of an object body wherever it lives.
fn window_of<let F: u32, let W: u32>(s: Sources<F>, in_stm: bool, body: u32) -> [u8; W] {
    let mut out: [u8; W] = [0; W];
    for i in 0..W {
        out[i] = if in_stm { s.stm.at(body + i) } else { s.file.at(body + i) };
    }
    out
}

/// Whether `at` starts a `num offset` pair in the object stream's header: inside the header, on a
/// token start, and an even number of tokens in.
fn pair_aligned(stm: Source<OBJSTM_P>, first: u32, at: u32) -> bool {
    let mut tokens_before: u32 = 0;
    let mut prev_digit = false;
    let mut starts_token = false;
    for i in 0..OBJSTM_HEADER_MAX {
        let c = stm.at(i);
        let d = DIGIT[c as u32];
        let start = d & !prev_digit & (i < first);
        if i < at {
            tokens_before += start as u32;
        }
        if i == at {
            starts_token = start;
        }
        prev_digit = d;
    }
    starts_token & (at < first) & (tokens_before % 2 == 0)
}

/// The offset of object `num`'s body, at the location the plan names.
fn body_of<let F: u32>(s: Sources<F>, loc: Loc, num: u32, live: bool) -> u32 {
    let in_stm = loc.in_objstm;
    let direct = object_at(s.file, loc.at, num, live & !in_stm);
    // An object-stream member: `num offset` in the header, body at First + offset.
    let stm_live = live & in_stm;
    assert(!stm_live | s.stm_used, "object stream member without an object stream");
    assert(!stm_live | pair_aligned(s.stm, s.stm_first, loc.at), "object stream pair is not aligned");
    let (n, after) = number_at::<OBJSTM_P, 8>(s.stm, loc.at, stm_live);
    assert(!stm_live | (n == num), "object stream pair names another object");
    assert(!stm_live | SPACE[s.stm.at(after) as u32], "object stream pair is not two numbers");
    let (off, _) = number_at::<OBJSTM_P, 8>(s.stm, after + 1, stm_live);
    if in_stm { s.stm_first + off } else { direct }
}

/// Read object `num` as a dictionary.
fn dict_of<let F: u32, let W: u32, let T: u32>(
    s: Sources<F>,
    loc: Loc,
    num: u32,
    focus0: u8,
    arr_key: u32,
    live: bool,
) -> (Dict, u32) {
    let body = body_of(s, loc, num, live);
    let win: [u8; W] = window_of(s, loc.in_objstm, body);
    let (d, end) = dict::scan::<W, T>(win, focus0, arr_key, live);
    (d, body + end)
}

/// A Flate stream object in the file: where its data is and how long. Its dictionary is checked
/// to say so.
fn stream_of<let F: u32>(s: Sources<F>, at: u32, num: u32, live: bool) -> (u32, u32) {
    let loc = Loc { in_objstm: false, at };
    let (d, end) = dict_of::<F, STREAM_W, STREAM_T>(s, loc, num, F_TOP, K_OTHER, live);
    assert(!live | (d.kind[K_LENGTH] == V_NUM), "stream length is not a direct number");
    assert(!live | ((d.kind[K_FILTER] == V_NAME) & (d.name[K_FILTER] == N_FLATE)), "stream is not FlateDecode");
    let len = d.num[K_LENGTH];
    // Safety: the framing hints are checked byte for byte.
    let (ws, eol, pad) = unsafe { crate::plan::framing(s.file, end, len) };
    let data = stream_data_at(s.file, end, ws, eol, live);
    endstream_at(s.file, data + len, pad, live);
    (data, len)
}

/// Bind an inflate witness's compressed bytes to the file at `data`, and check it.
fn inflate_from<let F: u32, let C: u32, let P: u32, let T: u32, let B: u32>(
    file: Source<F>,
    data: u32,
    len: u32,
    w: InflateWitness<C, P, T, B>,
    live: bool,
) {
    assert(!live | (len <= C), "stream longer than the inflate bound");
    assert(!live | (len >= 6), "stream shorter than a zlib wrapper");
    let mut same = true;
    for i in 0..C {
        same = same & ((i >= len) | (w.c[i] == file.at(data + i)));
    }
    assert(!live | same, "inflate witness is not the stream's bytes");
    assert(!live | (w.start_bit == 16), "stream is not zlib-wrapped");
    assert(!live | (w.end_byte + 4 == len), "inflate witness does not end at the adler32");
    if live {
        inflate::verify(w);
    }
}

// ------------------------------------------------------------------------ the document

/// Prove the document's page tree and fonts, and publish the claim.
pub fn prove<let F: u32>(w: ObjectsWitness<F>) -> ObjectsClaim {
    let file = Source::new(w.file, w.file_len);
    let file_commit = window_commit(FILE_TAG, w.file, w.file_len);

    // Safety: every field of the plan is checked below or is irrelevant.
    let plan: Plan = unsafe { crate::plan::plan_document(w) };

    // ---------------------------------------------------------------- the object stream
    let stm_source = Source::new(w.objstm.p, if w.objstm_used { w.objstm.p_len } else { 0 });
    let mut s = Sources { file, stm: stm_source, stm_first: 0, stm_used: w.objstm_used };
    if w.objstm_used {
        let loc = Loc { in_objstm: false, at: plan.objstm_at };
        let (d, end) = dict_of::<F, STREAM_W, STREAM_T>(s, loc, plan.objstm_num, F_TOP, K_OTHER, true);
        assert((d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_OBJSTM), "object stream is not one");
        assert((d.kind[K_LENGTH] == V_NUM) & (d.kind[K_FIRST] == V_NUM) & (d.kind[K_N] == V_NUM), "object stream header");
        assert((d.kind[K_FILTER] == V_NAME) & (d.name[K_FILTER] == N_FLATE), "object stream is not FlateDecode");
        let len = d.num[K_LENGTH];
        let (ws, eol, pad) = unsafe { crate::plan::framing(file, end, len) };
        let data = stream_data_at(file, end, ws, eol, true);
        endstream_at(file, data + len, pad, true);
        inflate_from(file, data, len, w.objstm, true);
        s.stm_first = d.num[K_FIRST];
        assert(s.stm_first <= OBJSTM_HEADER_MAX, "object stream header is longer than the reader aligns");
    }

    // ---------------------------------------------------------------- the trailer
    let root = trailer_root(s, plan);

    // ---------------------------------------------------------------- the catalog
    let (catalog, _) = dict_of::<F, CATALOG_W, CATALOG_T>(s, plan.catalog, root, F_TOP, K_OTHER, true);
    assert((catalog.kind[K_TYPE] == V_NAME) & (catalog.name[K_TYPE] == N_CATALOG), "root is not the catalog");
    assert(catalog.kind[K_PAGES] == V_REF, "catalog names no page tree");
    let pages_root = catalog.num[K_PAGES];

    // ---------------------------------------------------------------- resources through references
    let mut res_font_name: [[Field; dict::FONTMAP_MAX]; RES_SLOTS] = [[0; dict::FONTMAP_MAX]; RES_SLOTS];
    let mut res_font_obj: [[u32; dict::FONTMAP_MAX]; RES_SLOTS] = [[0; dict::FONTMAP_MAX]; RES_SLOTS];
    let mut res_font_count: [u32; RES_SLOTS] = [0; RES_SLOTS];
    for r in 0..RES_SLOTS {
        let used = r < plan.res_count;
        let (d, _) = dict_of::<F, RES_W, RES_T>(s, plan.res[r], plan.res_num[r], F_RES, K_OTHER, used);
        assert(!used | (d.kind[K_FONT] != V_REF), "font map through a second reference");
        res_font_name[r] = d.font_name;
        res_font_obj[r] = d.font_obj;
        res_font_count[r] = if used { d.font_count } else { 0 };
        check_map(plan, d.font_name, d.font_obj, d.font_count, used);
    }

    // ---------------------------------------------------------------- the page tree
    let mut kids: [Field; NODES_MAX * dict::ARR_MAX] = [0; NODES_MAX * dict::ARR_MAX];
    let mut kid_count: [u32; NODES_MAX] = [0; NODES_MAX];
    let mut has_res: [bool; NODES_MAX] = [false; NODES_MAX];
    let mut stack_node: [u32; TREE_DEPTH_MAX] = [0; TREE_DEPTH_MAX];
    let mut stack_next: [u32; TREE_DEPTH_MAX] = [0; TREE_DEPTH_MAX];
    let mut sp: u32 = 0;
    let mut page_count: u32 = 0;
    let mut stream_num: [u32; STREAMS_MAX] = [0; STREAMS_MAX];
    let mut stream_used: [bool; STREAMS_MAX] = [false; STREAMS_MAX];
    assert(plan.node_count <= NODES_MAX, "page tree has more nodes than the reader walks");
    assert(plan.node_count > 0, "page tree has no root");

    for i in 0..NODES_MAX {
        let on = i < plan.node_count;
        let node = plan.nodes[i];
        let arr_key = if node.is_leaf { K_CONTENTS } else { K_KIDS };
        let (d, _) = dict_of::<F, NODE_W, NODE_T>(s, node.loc, node.num, F_TOP, arr_key, on);

        // Its place in the tree: the root, or the next kid of the node on top of the stack.
        let top = if sp > 0 { sp - 1 } else { 0 };
        let parent = stack_node[top];
        let next = stack_next[top];
        let expected = kids[parent * dict::ARR_MAX + (if next < dict::ARR_MAX { next } else { 0 })];
        if on & (i == 0) {
            assert(node.num == pages_root, "first node is not the page tree root");
        } else if on {
            assert(sp > 0, "node has no parent on the stack");
            assert(expected == node.num as Field, "node is not the next kid of its parent");
            stack_next[top] = next + 1;
        }
        let own_res = d.kind[K_RESOURCES] != V_NONE;
        has_res[i] = own_res | ((i > 0) & has_res[parent]);

        // The node's own font map, wherever it is, is within the document's fonts.
        if on & (d.kind[K_RESOURCES] == V_DICT) {
            assert(d.kind[K_FONT] != V_REF, "font map through a reference inside inline resources");
            check_map(plan, d.font_name, d.font_obj, d.font_count, true);
        }
        if on & (d.kind[K_RESOURCES] == V_REF) {
            let r = node.res_slot;
            assert(r < plan.res_count, "resources reference names no slot");
            assert(plan.res_num[if r < RES_SLOTS { r } else { 0 }] == d.num[K_RESOURCES], "resources slot is another object");
        }
        assert(!on | (d.kind[K_RESOURCES] != V_ARR), "resources is an array");

        if on & !node.is_leaf {
            assert((d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_PAGES), "inner node is not /Pages");
            assert(d.kind[K_KIDS] == V_ARR, "inner node has no /Kids");
            for j in 0..dict::ARR_MAX {
                assert((j >= d.arr_len) | (d.arr_kind[j] == V_REF), "kid is not a reference");
                kids[i * dict::ARR_MAX + j] = d.arr_val[j];
            }
            kid_count[i] = d.arr_len;
            if d.arr_len > 0 {
                assert(sp < TREE_DEPTH_MAX, "page tree deeper than the reader walks");
                let spi = if sp < TREE_DEPTH_MAX { sp } else { 0 };
                stack_node[spi] = i;
                stack_next[spi] = 0;
                sp += 1;
            }
        }
        if on & node.is_leaf {
            let typed = (d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_PAGE);
            assert(d.kind[K_KIDS] == V_NONE, "page has /Kids");
            assert(typed | (d.kind[K_CONTENTS] != V_NONE), "leaf is neither a page nor drawn");
            assert(has_res[i], "page has no resources to name fonts from");
            assert(page_count < MAX_PAGES, "more pages than the proof folds");
            let p = if page_count < MAX_PAGES { page_count } else { 0 };
            // Its content streams, in `/Contents` order.
            let single = d.kind[K_CONTENTS] == V_REF;
            let listed = d.kind[K_CONTENTS] == V_ARR;
            assert(single | listed, "page has no content stream");
            assert(!listed | ((d.arr_len > 0) & (d.arr_len <= CONTENTS_MAX)), "page lists more streams than the reader holds");
            for j in 0..CONTENTS_MAX {
                let used = if single { j == 0 } else { j < d.arr_len };
                assert(!used | single | (d.arr_kind[j] == V_REF), "content entry is not a reference");
                let num = if single { d.num[K_CONTENTS] } else { d.arr_val[j] as u32 };
                stream_num[p * CONTENTS_MAX + j] = num;
                stream_used[p * CONTENTS_MAX + j] = used;
            }
            page_count += 1;
        }

        // Every kid of a finished parent has been walked, so pop what is exhausted.
        for _ in 0..TREE_DEPTH_MAX {
            let t = if sp > 0 { sp - 1 } else { 0 };
            let exhausted = (sp > 0) & (stack_next[t] == kid_count[stack_node[t]]);
            sp = if exhausted { sp - 1 } else { sp };
        }
    }
    assert(sp == 0, "page tree walk left kids unvisited");
    assert(page_count > 0, "document has no page");

    // ---------------------------------------------------------------- content streams
    let mut content_at: [u32; STREAMS_MAX] = [0; STREAMS_MAX];
    let mut content_len: [u32; STREAMS_MAX] = [0; STREAMS_MAX];
    for k in 0..STREAMS_MAX {
        let used = stream_used[k];
        let (data, len) = stream_of(s, plan.streams[k], stream_num[k], used);
        content_at[k] = if used { data } else { 0 };
        content_len[k] = if used { len } else { 0 };
    }

    // ---------------------------------------------------------------- fonts
    let table = plan.table;
    assert_sorted(table);
    assert(plan.font_count <= FONTS_MAX, "more fonts than the proof resolves");
    assert(table.font_count == plan.font_count, "table does not hold the document's fonts");
    let mut rows_end: u32 = 0;
    for f in 0..FONTS_MAX {
        let on = f < plan.font_count;
        let fh = plan.fonts[f];
        let fi = if f < MAX_FONTS { f } else { 0 };
        let def = table.fonts[fi];
        assert(!on | (def.name == fh.name), "table font is not the document's");

        let (d, _) = dict_of::<F, FONT_W, FONT_T>(s, fh.loc, fh.num, F_TOP, K_DESCENDANT_FONTS, on);
        assert(!on | ((d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_FONT)), "font object is not a font");
        let subtype = d.name[K_SUBTYPE];
        let composite = subtype == N_TYPE0;
        let simple = (subtype == N_TYPE1) | (subtype == N_TRUETYPE) | (subtype == N_TYPE3) | (subtype == N_MMTYPE1);
        assert(!on | ((d.kind[K_SUBTYPE] == V_NAME) & (composite | simple)), "font subtype is not one this reads");
        assert(!on | (def.width == (if composite { 2 } else { 1 })), "table font width is not the subtype's");
        assert(!on | !composite | (d.kind[K_ENCODING] == V_NAME), "composite font encoding is not a name");

        // `/Differences`: inline in the font, or in an encoding object.
        let enc_ref = d.kind[K_ENCODING] == V_REF;
        let (enc, _) = dict_of::<F, RES_W, RES_T>(s, fh.enc_loc, d.num[K_ENCODING], dict::F_ENC, K_OTHER, on & enc_ref);
        let diffs = if enc_ref { enc } else { d };

        // `/ToUnicode`: a Flate stream inflated by the witness, then read as a CMap.
        let has_cmap = d.kind[K_TO_UNICODE] == V_REF;
        assert(!on | (d.kind[K_TO_UNICODE] == V_REF) | (d.kind[K_TO_UNICODE] == V_NONE), "ToUnicode is not a reference");
        let (data, len) = stream_of(s, fh.cmap_loc, d.num[K_TO_UNICODE], on & has_cmap);
        inflate_from(file, data, len, w.cmaps[f], on & has_cmap);
        let cm_len = if has_cmap { w.cmaps[f].p_len } else { 0 };
        let cm: CMap = cmap::scan::<CMAP_P, CMAP_TOKENS>(w.cmaps[f].p, cm_len, on & has_cmap);
        let ranges = if has_cmap { cm } else { cmap::empty() };

        // The table's rows for this font are exactly what those two say.
        let h: FontRows = plan.rows[f];
        assert(!on | (h.row_start == rows_end), "font rows do not follow the previous font's");
        justify(table, f, ranges, diffs, h, on);
        rows_end = if on { h.row_end } else { rows_end };
    }
    assert(rows_end == table.row_count, "table holds rows past the last font's");
    let fonts_commit = table_commit(table);

    // ---------------------------------------------------------------- the fold
    let mut acc = PAGES_TAG;
    for p in 0..MAX_PAGES {
        if p < page_count {
            acc = Poseidon2::hash([acc, w.content_commit[p], fonts_commit], 3);
        }
    }

    ObjectsClaim { file_commit, fonts_commit, pages_commit: acc, page_count, content_at, content_len }
}

/// Every entry of a font map names a font in the document's list, with the same object.
fn check_map(plan: Plan, names: [Field; dict::FONTMAP_MAX], objs: [u32; dict::FONTMAP_MAX], count: u32, live: bool) {
    let mut ok = count <= dict::FONTMAP_MAX;
    for i in 0..dict::FONTMAP_MAX {
        let on = i < count;
        let mut found = false;
        for f in 0..FONTS_MAX {
            found = found | ((f < plan.font_count) & (plan.fonts[f].name == names[i]) & (plan.fonts[f].num == objs[i]));
        }
        ok = ok & (!on | found);
    }
    assert(!live | ok, "page names a font the table does not carry");
}

/// The catalog's object number, from the last `startxref` and the trailer it names.
fn trailer_root<let F: u32>(s: Sources<F>, plan: Plan) -> u32 {
    let file = s.file;
    // The file's own origin, for a PDF stored behind a prefix.
    let head: [u8; 5] = file.window(plan.base);
    assert(head == [37, 80, 68, 70, 45], "no %PDF- at the base offset");
    // The last startxref: its number, then %%EOF, then the end of the file.
    keyword_at(file, plan.startxref_at, "startxref", true);
    let (xref_off, after) = number_at::<F, 10>(file, plan.startxref_at + 10, true);
    let tail: [u8; 12] = file.window(after);
    let mut i: u32 = 0;
    for _ in 0..2 {
        i += (SPACE[tail[i] as u32] & (tail[i] != 0)) as u32;
    }
    let eof = (tail[i] == 37) & (tail[i + 1] == 37) & (tail[i + 2] == 69) & (tail[i + 3] == 79) & (tail[i + 4] == 70);
    assert(eof, "startxref is not followed by %%EOF");
    let mut e = i + 5;
    for _ in 0..2 {
        e += (SPACE[tail[e] as u32] & (tail[e] != 0)) as u32;
    }
    assert(after + e == file.len, "startxref is not the file's last");
    let xref_at = plan.base + xref_off;

    let (d, _) = if plan.xref_is_stream {
        dict_of::<F, TRAILER_W, TRAILER_T>(s, Loc { in_objstm: false, at: xref_at }, plan.xref_obj, F_TOP, K_OTHER, true)
    } else {
        keyword_at(file, xref_at, "xref", true);
        assert(plan.trailer_at > xref_at, "trailer precedes its cross-reference table");
        keyword_at(file, plan.trailer_at, "trailer", true);
        let win: [u8; TRAILER_W] = file.window(plan.trailer_at + 7);
        let (d, end) = dict::scan::<TRAILER_W, TRAILER_T>(win, F_TOP, K_OTHER, true);
        (d, end)
    };
    assert(!plan.xref_is_stream | ((d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_XREF)), "startxref names no XRef stream");
    assert(d.kind[K_ROOT] == V_REF, "trailer names no root");
    d.num[K_ROOT]
}
