//! Where everything is, derived from the file so the prover never states it.
//!
//! Everything here is unconstrained. `document::prove` checks each position and fact it takes
//! from the plan, so a wrong plan is a proof that does not exist rather than a proof of something
//! else. Objects are located by the last `<num> <gen> obj` header in the file, which is the
//! reference reader's rule; the README says what an honest cross-reference walk would add.

use crate::bytes::{DIGIT, SPACE};
use crate::cmap::{self, CMap};
use crate::dict::{
    self, ARR_MAX, Dict, F_RES, F_TOP, FONTMAP_MAX, K_CONTENTS, K_DESCENDANT_FONTS, K_ENCODING,
    K_FIRST, K_FONT, K_KIDS, K_LENGTH, K_OTHER, K_PAGES, K_RESOURCES, K_ROOT, K_SUBTYPE,
    K_TO_UNICODE, V_ARR, V_DICT, V_NAME, V_NONE, V_REF,
};
use crate::document::{
    CATALOG_T, CATALOG_W, CMAP_P, CMAP_TOKENS, FONT_T, FONT_W, FONTS_MAX, NODE_T, NODE_W, NODES_MAX,
    ObjectsWitness, RES_SLOTS, RES_T, RES_W, STREAM_T, STREAM_W, STREAMS_MAX, TRAILER_T, TRAILER_W,
    CONTENTS_MAX, MAX_PAGES,
};
use crate::source::Source;
use crate::table::{self, FontRows, no_rows};
use pdf_text::font::{FontDef, FontTable, GLYPH_OUT_MAX, GlyphRow, MAX_FONTS, MAX_GLYPH_ROWS};

/// Where an object's body starts: a file offset of its header, or an offset into an object
/// stream's header of its `num offset` pair.
pub struct Loc {
    pub in_objstm: bool,
    pub at: u32,
}

pub struct NodePlan {
    pub num: u32,
    pub loc: Loc,
    pub is_leaf: bool,
    /// Slot in `Plan::res` when the node's `/Resources` is a reference.
    pub res_slot: u32,
}

pub struct FontPlan {
    pub name: Field,
    pub num: u32,
    pub loc: Loc,
    /// The `/Encoding` object, when it is a reference.
    pub enc_loc: Loc,
    /// The `/ToUnicode` stream's header offset. Streams are never inside an object stream.
    pub cmap_loc: u32,
}

pub struct Plan {
    pub base: u32,
    pub startxref_at: u32,
    pub xref_is_stream: bool,
    pub xref_obj: u32,
    pub trailer_at: u32,
    pub objstm_at: u32,
    pub objstm_num: u32,
    pub catalog: Loc,
    pub nodes: [NodePlan; NODES_MAX],
    pub node_count: u32,
    pub res: [Loc; RES_SLOTS],
    pub res_num: [u32; RES_SLOTS],
    pub res_count: u32,
    pub streams: [u32; STREAMS_MAX],
    pub fonts: [FontPlan; FONTS_MAX],
    pub font_count: u32,
    pub table: FontTable,
    pub rows: [FontRows; FONTS_MAX],
}

global NOWHERE: Loc = Loc { in_objstm: false, at: 0 };

fn no_node() -> NodePlan {
    NodePlan { num: 0, loc: NOWHERE, is_leaf: false, res_slot: 0 }
}

fn no_font() -> FontPlan {
    FontPlan { name: 0, num: 0, loc: NOWHERE, enc_loc: NOWHERE, cmap_loc: 0 }
}

// ------------------------------------------------------------------------ finding bytes

unconstrained fn matches<let N: u32, let K: u32>(src: Source<N>, at: u32, word: str<K>) -> bool {
    let w = word.as_bytes();
    let mut same = true;
    for i in 0..K {
        same = same & (src.at(at + i) == w[i]);
    }
    same
}

unconstrained fn find_first<let N: u32, let K: u32>(src: Source<N>, from: u32, word: str<K>) -> u32 {
    let mut at = from;
    let mut found = src.len;
    while (at + K <= src.len) & (found == src.len) {
        if matches(src, at, word) {
            found = at;
        }
        at += 1;
    }
    found
}

unconstrained fn find_last<let N: u32, let K: u32>(src: Source<N>, word: str<K>) -> u32 {
    let mut at = src.len;
    let mut found = src.len;
    while (at > 0) & (found == src.len) {
        at -= 1;
        if matches(src, at, word) {
            found = at;
        }
    }
    found
}

/// Decimal digits of `n` into `out` from `at`; returns the count.
unconstrained fn write_decimal(n: u32, out: &mut [u8; 12]) -> u32 {
    let mut digits: [u8; 12] = [0; 12];
    let mut count: u32 = 0;
    let mut v = n;
    if v == 0 {
        digits[0] = 48;
        count = 1;
    }
    while v > 0 {
        digits[count] = 48 + (v % 10) as u8;
        v /= 10;
        count += 1;
    }
    for i in 0..count {
        (*out)[i] = digits[count - 1 - i];
    }
    count
}

/// The number at `at`, and the offset past it. Zero digits reads as (0, at); a run longer than
/// nine digits stops counting, since no offset or object number is that long.
unconstrained fn read_number<let N: u32>(src: Source<N>, at: u32) -> (u32, u32) {
    let mut v: u32 = 0;
    let mut i = at;
    while DIGIT[src.at(i) as u32] & (i < src.len) {
        if i - at < 9 {
            v = v * 10 + (src.at(i) as u32 - 48);
        }
        i += 1;
    }
    (v, i)
}

/// The last `<num> <gen> obj` header in the file, as a header offset, or the file length.
unconstrained fn find_object<let N: u32>(src: Source<N>, num: u32) -> u32 {
    let mut digits: [u8; 12] = [0; 12];
    let count = write_decimal(num, &mut digits);
    let mut found = src.len;
    let mut at: u32 = 0;
    while at + count + 6 <= src.len {
        let before = if at == 0 { 32 } else { src.at(at - 1) };
        let mut same = SPACE[before as u32];
        for i in 0..count {
            same = same & (src.at(at + i) == digits[i]);
        }
        if same & (src.at(at + count) == 32) {
            let (_, after_gen) = read_number(src, at + count + 1);
            if (after_gen > at + count + 1) & matches(src, after_gen, " obj") {
                found = at;
            }
        }
        at += 1;
    }
    found
}

/// Skip up to two white-space bytes.
unconstrained fn skip_space<let N: u32>(src: Source<N>, at: u32) -> u32 {
    let mut i = at;
    for _ in 0..2 {
        if SPACE[src.at(i) as u32] & (src.at(i) != 0) {
            i += 1;
        }
    }
    i
}

/// The framing hints of a stream whose dictionary ends at `end`: white space before `stream`,
/// end-of-line bytes after it, white space before `endstream`.
pub unconstrained fn framing<let N: u32>(file: Source<N>, end: u32, len: u32) -> (u32, u32, u32) {
    let ws = skip_space(file, end) - end;
    let e = end + ws + 6;
    let eol = if (file.at(e) == 13) & (file.at(e + 1) == 10) { 2 } else { 1 };
    let data_end = end + ws + 6 + eol + len;
    let pad = skip_space(file, data_end) - data_end;
    (ws, eol, pad)
}

// ------------------------------------------------------------------------ the planner

struct Ctx<let F: u32> {
    file: Source<F>,
    stm: Source<crate::document::OBJSTM_P>,
    stm_first: u32,
    stm_used: bool,
}

/// Where object `num` is: in the file, or failing that in the object stream.
unconstrained fn locate<let F: u32>(c: Ctx<F>, num: u32) -> Loc {
    let at = find_object(c.file, num);
    if at < c.file.len {
        Loc { in_objstm: false, at }
    } else if c.stm_used {
        // `num offset` pairs up to First.
        let mut i: u32 = 0;
        let mut found = Loc { in_objstm: false, at: c.file.len };
        while i < c.stm_first {
            i = skip_space(c.stm, i);
            let pair_at = i;
            let (n, after) = read_number(c.stm, i);
            if after == i {
                i = c.stm_first;
            } else {
                let (_, after_off) = read_number(c.stm, skip_space(c.stm, after));
                if n == num {
                    found = Loc { in_objstm: true, at: pair_at };
                }
                i = after_off;
            }
        }
        found
    } else {
        Loc { in_objstm: false, at: c.file.len }
    }
}

unconstrained fn body_of<let F: u32>(c: Ctx<F>, loc: Loc, num: u32) -> u32 {
    if loc.in_objstm {
        let (_, after) = read_number(c.stm, loc.at);
        let (off, _) = read_number(c.stm, skip_space(c.stm, after));
        c.stm_first + off
    } else {
        let mut digits: [u8; 12] = [0; 12];
        let count = write_decimal(num, &mut digits);
        let (_, after_gen) = read_number(c.file, loc.at + count + 1);
        after_gen + 4
    }
}

unconstrained fn window_of<let F: u32, let W: u32>(c: Ctx<F>, loc: Loc, body: u32) -> [u8; W] {
    let mut out: [u8; W] = [0; W];
    for i in 0..W {
        out[i] = if loc.in_objstm { c.stm.at(body + i) } else { c.file.at(body + i) };
    }
    out
}

unconstrained fn read_dict<let F: u32, let W: u32, let T: u32>(c: Ctx<F>, loc: Loc, num: u32, focus0: u8, arr_key: u32) -> (Dict, u32) {
    let body = body_of(c, loc, num);
    let win: [u8; W] = window_of(c, loc, body);
    let (d, end) = dict::read_at::<W, T>(win, focus0, arr_key);
    (d, body + end)
}

/// Where a stream object's data starts and how long it is.
unconstrained fn stream_data<let F: u32>(c: Ctx<F>, at: u32, num: u32) -> (u32, u32) {
    let loc = Loc { in_objstm: false, at };
    let (d, end) = read_dict::<F, STREAM_W, STREAM_T>(c, loc, num, F_TOP, K_OTHER);
    let len = d.num[K_LENGTH];
    let (ws, eol, _) = framing(c.file, end, len);
    (end + ws + 6 + eol, len)
}

/// The plan for `w`. Everything `document::prove` needs, derived.
pub unconstrained fn plan_document<let F: u32>(w: ObjectsWitness<F>) -> Plan {
    let file = Source::new(w.file, w.file_len);
    let mut plan = Plan {
        base: 0,
        startxref_at: 0,
        xref_is_stream: false,
        xref_obj: 0,
        trailer_at: 0,
        objstm_at: 0,
        objstm_num: 0,
        catalog: NOWHERE,
        nodes: [no_node(); NODES_MAX],
        node_count: 0,
        res: [NOWHERE; RES_SLOTS],
        res_num: [0; RES_SLOTS],
        res_count: 0,
        streams: [0; STREAMS_MAX],
        fonts: [no_font(); FONTS_MAX],
        font_count: 0,
        table: FontTable {
            fonts: [FontDef { name: 0, width: 1 }; MAX_FONTS],
            font_count: 0,
            rows: [GlyphRow { key: 0, span: 0, out: [0; GLYPH_OUT_MAX], out_len: 0, adv: 0, has_out: false, next_key: 0 }; MAX_GLYPH_ROWS],
            row_count: 0,
        },
        rows: [no_rows(); FONTS_MAX],
    };

    // ---------------------------------------------------------------- the object stream
    let mut c = Ctx { file, stm: Source::new(w.objstm.p, 0), stm_first: 0, stm_used: false };
    if w.objstm_used {
        let mark = find_first(file, 0, "/ObjStm");
        // Back to the header that opens the object holding it.
        let mut at = mark;
        while (at > 0) & !matches(file, at, " obj") {
            at -= 1;
        }
        let mut start = at;
        // Two numbers precede ` obj`: walk back over `gen`, a space, and `num`.
        while (start > 0) & DIGIT[file.at(start - 1) as u32] {
            start -= 1;
        }
        start = if start > 0 { start - 1 } else { 0 };
        while (start > 0) & DIGIT[file.at(start - 1) as u32] {
            start -= 1;
        }
        plan.objstm_at = start;
        let (num, _) = read_number(file, start);
        plan.objstm_num = num;
        let (d, _) = read_dict::<F, STREAM_W, STREAM_T>(c, Loc { in_objstm: false, at: start }, num, F_TOP, K_OTHER);
        c = Ctx { file, stm: Source::new(w.objstm.p, w.objstm.p_len), stm_first: d.num[K_FIRST], stm_used: true };
    }

    // ---------------------------------------------------------------- the trailer
    plan.base = find_first(file, 0, "%PDF-");
    plan.startxref_at = find_last(file, "startxref");
    let (xref_off, _) = read_number(file, skip_space(file, plan.startxref_at + 9));
    let xref_at = plan.base + xref_off;
    let root = if matches(file, xref_at, "xref") {
        plan.trailer_at = find_first(file, xref_at, "trailer");
        let win: [u8; TRAILER_W] = file.window(plan.trailer_at + 7);
        let (d, _) = dict::read_at::<TRAILER_W, TRAILER_T>(win, F_TOP, K_OTHER);
        d.num[K_ROOT]
    } else {
        plan.xref_is_stream = true;
        let (num, _) = read_number(file, xref_at);
        plan.xref_obj = num;
        let (d, _) = read_dict::<F, TRAILER_W, TRAILER_T>(c, Loc { in_objstm: false, at: xref_at }, num, F_TOP, K_OTHER);
        d.num[K_ROOT]
    };

    // ---------------------------------------------------------------- the catalog
    plan.catalog = locate(c, root);
    let (catalog, _) = read_dict::<F, CATALOG_W, CATALOG_T>(c, plan.catalog, root, F_TOP, K_OTHER);

    // ---------------------------------------------------------------- the page tree, preorder
    let mut font_names: [Field; FONTMAP_MAX] = [0; FONTMAP_MAX];
    let mut font_nums: [u32; FONTMAP_MAX] = [0; FONTMAP_MAX];
    let mut font_count: u32 = 0;
    let mut pending: [u32; NODES_MAX * ARR_MAX] = [0; NODES_MAX * ARR_MAX];
    let mut pending_count: u32 = 0;
    let mut page_count: u32 = 0;
    pending[0] = catalog.num[K_PAGES];
    pending_count = 1;
    // A stack of kids still to visit, pushed in reverse so the first kid comes off first.
    while (pending_count > 0) & (plan.node_count < NODES_MAX) {
        pending_count -= 1;
        let num = pending[pending_count];
        let loc = locate(c, num);
        let (d, _) = read_dict::<F, NODE_W, NODE_T>(c, loc, num, F_TOP, K_KIDS);
        let is_leaf = d.kind[K_KIDS] == V_NONE;
        let mut node = NodePlan { num, loc, is_leaf, res_slot: 0 };
        if d.kind[K_RESOURCES] == V_REF {
            let rnum = d.num[K_RESOURCES];
            let mut slot = plan.res_count;
            for r in 0..plan.res_count {
                if plan.res_num[r] == rnum {
                    slot = r;
                }
            }
            if (slot == plan.res_count) & (slot < RES_SLOTS) {
                plan.res[slot] = locate(c, rnum);
                plan.res_num[slot] = rnum;
                plan.res_count += 1;
                let (rd, _) = read_dict::<F, RES_W, RES_T>(c, plan.res[slot], rnum, F_RES, K_OTHER);
                font_count = merge_fonts(&mut font_names, &mut font_nums, font_count, rd);
            }
            node.res_slot = slot;
        } else if d.kind[K_RESOURCES] == V_DICT {
            font_count = merge_fonts(&mut font_names, &mut font_nums, font_count, d);
        }
        plan.nodes[plan.node_count] = node;
        plan.node_count += 1;
        if is_leaf {
            // Content streams, in `/Contents` order.
            let (cd, _) = read_dict::<F, NODE_W, NODE_T>(c, loc, num, F_TOP, K_CONTENTS);
            if page_count < MAX_PAGES {
                for j in 0..CONTENTS_MAX {
                    let snum = if cd.kind[K_CONTENTS] == V_REF {
                        if j == 0 { cd.num[K_CONTENTS] } else { 0 }
                    } else if j < cd.arr_len {
                        cd.arr_val[j] as u32
                    } else {
                        0
                    };
                    if snum != 0 {
                        plan.streams[page_count * CONTENTS_MAX + j] = find_object(file, snum);
                    }
                }
            }
            page_count += 1;
        } else {
            let mut j = d.arr_len;
            while j > 0 {
                j -= 1;
                if pending_count < NODES_MAX * ARR_MAX {
                    pending[pending_count] = d.arr_val[j] as u32;
                    pending_count += 1;
                }
            }
        }
    }

    // ---------------------------------------------------------------- fonts, in the order the walk met them
    plan.font_count = if font_count < FONTS_MAX { font_count } else { FONTS_MAX };
    let mut maps: [CMap; FONTS_MAX] = [cmap::empty(); FONTS_MAX];
    let mut diffs: [Dict; FONTS_MAX] = [dict::empty(); FONTS_MAX];
    for f in 0..FONTS_MAX {
        if f < plan.font_count {
            let num = font_nums[f];
            let loc = locate(c, num);
            let (d, _) = read_dict::<F, FONT_W, FONT_T>(c, loc, num, F_TOP, K_DESCENDANT_FONTS);
            let mut fp = FontPlan { name: font_names[f], num, loc, enc_loc: NOWHERE, cmap_loc: 0 };
            let composite = (d.kind[K_SUBTYPE] == V_NAME) & (d.name[K_SUBTYPE] == comptime { crate::bytes::pack("Type0") });
            plan.table.fonts[f] = FontDef { name: font_names[f], width: if composite { 2 } else { 1 } };
            diffs[f] = d;
            if d.kind[K_ENCODING] == V_REF {
                fp.enc_loc = locate(c, d.num[K_ENCODING]);
                let (ed, _) = read_dict::<F, RES_W, RES_T>(c, fp.enc_loc, d.num[K_ENCODING], dict::F_ENC, K_OTHER);
                diffs[f] = ed;
            }
            if d.kind[K_TO_UNICODE] == V_REF {
                fp.cmap_loc = find_object(file, d.num[K_TO_UNICODE]);
                maps[f] = cmap::read_at::<CMAP_P, CMAP_TOKENS>(w.cmaps[f].p, w.cmaps[f].p_len);
            }
            plan.fonts[f] = fp;
        }
    }
    plan.table.font_count = plan.font_count;
    plan.table = table::derive_rows(plan.table, plan.font_count, maps, diffs);
    for f in 0..FONTS_MAX {
        if f < plan.font_count {
            plan.rows[f] = table::hints(plan.table, f, maps[f], diffs[f]);
        }
    }
    plan
}

/// Add a font map's entries to the document's list, once each.
unconstrained fn merge_fonts(names: &mut [Field; FONTMAP_MAX], nums: &mut [u32; FONTMAP_MAX], count: u32, d: Dict) -> u32 {
    let mut n = count;
    for i in 0..d.font_count {
        let mut seen = false;
        for j in 0..n {
            seen = seen | (((*names)[j] == d.font_name[i]) & ((*nums)[j] == d.font_obj[i]));
        }
        if !seen & (n < FONTMAP_MAX) {
            (*names)[n] = d.font_name[i];
            (*nums)[n] = d.font_obj[i];
            n += 1;
        }
    }
    n
}
