//! The walk as six steps, each reading only the blocks it opens.
//!
//! `file` hashes every byte into the block tree and absorbs it into the sponge the body's decoded
//! bytes are held to. `xref` follows the last `startxref` through the cross-reference to every
//! active object's location and the trailer's root. `open` reads the catalog, inflates the object
//! stream when the file has one, and fixes the glyph table. `visit` pops one pending read: a page-tree
//! node, whose kids it pushes, or whose page it records once its content stream is one Flate stream
//! the file frames; or a `/Resources` dictionary or `/Annots` array a node named by reference, which
//! it pushed to read the same way. What a page draws through is pushed for `draws`, which reads those
//! objects one `/XObject` entry or annotation at a time and inflates a text-free form XObject's
//! content, stacking what the form draws through. `font` justifies one table slot against its
//! font's dictionary, `/Encoding` and `/ToUnicode`. Every position is a hint checked against the
//! bytes, as in `document.nr`; `fold.nr` says how the steps chain.

use crate::blocks::{covers, file_root, open as region, Region};
use crate::bytes::{DIGIT, pack, SPACE};
use crate::cmap;
use crate::dict::{
    self, ANNOTS_MAX, Dict, F_ANNOTS, F_ENC, F_RES, F_TOP, K_ANNOTS, K_AP, K_CONTENTS, K_DESCENDANT_FONTS,
    K_ENCODING, K_FILTER, K_FIRST, K_FONT, K_KIDS, K_LENGTH, K_N, K_OTHER, K_PAGES, K_PATTERN,
    K_RESOURCES, K_ROOT, K_SUBTYPE, K_TO_UNICODE, K_TYPE, K_XOBJECT, K_COLUMNS, K_DECODE_PARMS,
    K_ENCRYPT, K_INDEX, K_PREDICTOR, K_PREV, K_SIZE, K_W, K_XREF_STM, V_ARR, V_DICT, V_NAME, V_NONE,
    V_NUM, V_REF, XINDEX_MAX, XOBJMAP_MAX,
};
use crate::fold::{
    DRAW_ANNOT, DRAW_XOBJECT, empty, FONTS_MAX, merge_fonts, PENDING_ANNOTS, PENDING_MAX, PENDING_RESOURCE,
    push_draw, State,
};
use crate::header::{endstream_at, keyword_at, number_at, object_at, stream_data_at};
use crate::plan::Loc;
use crate::source::Source;
use crate::xref::{self, StreamShape, XREF_MAX};
use crate::table::{FontRows, hints, justify};
use inflate::InflateWitness;
use invoice_commit::{file_flush, FILE_SEED, page_stream_commit, PAGE_STREAM_WINDOW};
use invoice_leaf_lib::absorb::file_absorb_aligned;
use pdf_text::font::{assert_sorted, FontTable, MAX_FONTS, table_commit};
use pdf_text::stream::window_commit;
use poseidon::poseidon2::Poseidon2;

// ------------------------------------------------------------------------ bounds

/// Bytes `open` hashes: 640 blocks.
pub global FILE_MAX: u32 = 163840;

/// Object-stream inflate bounds, and the `num offset` header bytes a member pair is aligned in.
pub global STM_C: u32 = 2048;
pub global STM_P: u32 = 4096;
pub global STM_T: u32 = 1024;
pub global STM_B: u32 = 1;
pub global STM_HEADER_MAX: u32 = 128;

/// `/ToUnicode` inflate bounds, and the tokens of the CMap it inflates to.
pub global CMAP_C: u32 = 1024;
pub global CMAP_P: u32 = 1536;
pub global CMAP_T: u32 = 512;
pub global CMAP_B: u32 = 1;
pub global CMAP_TOKENS: u32 = 384;

/// XRef-stream inflate bounds.
pub global XS_C: u32 = 1024;
pub global XS_P: u32 = 2048;
pub global XS_T: u32 = 384;
pub global XS_B: u32 = 1;

/// Blocks a cross-reference section is read from: a `XREF_MAX`-row classic table with its
/// subsection headers and `trailer`, or an XRef stream object, from the block before it.
pub global XREF_BLOCKS: u32 = 42;

/// Dictionary windows and their token bounds. The trailer window also holds an XRef stream's
/// dictionary, with its `/ID` strings.
pub global TRAILER_W: u32 = 320;
pub global TRAILER_T: u32 = 64;
pub global CATALOG_W: u32 = 256;
pub global CATALOG_T: u32 = 48;
pub global NODE_W: u32 = 512;
pub global NODE_T: u32 = 128;
pub global FONT_W: u32 = 256;
pub global FONT_T: u32 = 64;
pub global ENC_W: u32 = 128;
pub global ENC_T: u32 = 32;
pub global STREAM_W: u32 = 64;
pub global STREAM_T: u32 = 16;
pub global STM_DICT_W: u32 = 128;
pub global STM_DICT_T: u32 = 32;

/// Page-tree nodes one `visit` leaf reads.
pub global VISITS: u32 = 1;
/// Objects one `draws` leaf reads: an `/XObject` entry or an annotation each.
pub global DRAWS: u32 = 4;
pub global DRAW_W: u32 = 256;
pub global DRAW_T: u32 = 64;
/// The first slot's window: a form XObject's dictionary carries `/BBox`, `/Matrix` and inline
/// `/Resources`, and only that slot may hold a form. Its stream inflates at the `STM_*` bounds.
pub global FORM_W: u32 = 384;
pub global FORM_T: u32 = 96;

global STM_TAG: Field = 0x73746d; // "stm"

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
global N_FORM: Field = comptime { pack("Form") };

// ------------------------------------------------------------------------ reading objects

/// The object stream's inflated bytes, as a leaf reading a member holds them.
pub struct Stm {
    pub src: Source<STM_P>,
    pub first: u32,
    pub used: bool,
    /// The stream's own object number, which a member's xref entry names.
    pub num: u32,
    pub xref_offsets: [u32; XREF_MAX],
}

/// `p` held to the object stream `open` committed, or an empty source when the file has none.
pub fn stm_of(s: State, p: [u8; STM_P]) -> Stm {
    let used = s.stm_commit != 0;
    assert(!used | (window_commit(STM_TAG, p, s.stm_len) == s.stm_commit), "object stream bytes are not the state's");
    Stm { src: Source::new(p, if used { s.stm_len } else { 0 }), first: s.stm_first, used, num: s.stm_num, xref_offsets: s.xref_offsets }
}

/// Whether `at` starts a `num offset` pair in the object stream's header (before `First`, on a
/// token start, an even number of tokens in), and which pair it is.
fn pair_index(stm: Source<STM_P>, first: u32, at: u32) -> (bool, u32) {
    let mut tokens_before: u32 = 0;
    let mut prev_digit = false;
    let mut starts_token = false;
    for i in 0..STM_HEADER_MAX {
        let d = DIGIT[stm.at(i) as u32];
        let start = d & !prev_digit & (i < first);
        if i < at {
            tokens_before += start as u32;
        }
        if i == at {
            starts_token = start;
        }
        prev_digit = d;
    }
    (starts_token & (at < first) & (tokens_before % 2 == 0), tokens_before / 2)
}

/// `W` bytes of object `num`'s body at `loc`: after its header in the file region (offset zero at
/// file offset `base`), or at `First + offset` in the object stream. Either way the location is
/// the one the cross-reference names for `num`. The second value is the body's region offset,
/// meaningful for a file object.
fn body_window<let N: u32, let W: u32>(file: Source<N>, base: u32, stm: Stm, loc: Loc, num: u32, live: bool) -> ([u8; W], u32) {
    let in_stm = loc.in_objstm;
    let file_live = live & !in_stm;
    xref::assert_object(stm.xref_offsets, num, loc.at, file_live);
    assert(!file_live | (loc.at >= base), "object header is before its region");
    let rel = if loc.at >= base { loc.at - base } else { 0 };
    assert(!file_live | (rel > 0) | (base == 0), "region does not hold the byte before the header");
    let body_rel = object_at(file, rel, num, file_live);
    covers(file, body_rel, W, file_live);

    let stm_live = live & in_stm;
    assert(!stm_live | stm.used, "object stream member without an object stream");
    let (aligned, index) = pair_index(stm.src, stm.first, loc.at);
    assert(!stm_live | aligned, "object stream pair is not aligned");
    xref::assert_member(stm.xref_offsets, num, stm.num, index, stm_live);
    let (n, after) = number_at::<STM_P, 8>(stm.src, loc.at, stm_live);
    assert(!stm_live | (n == num), "object stream pair names another object");
    assert(!stm_live | SPACE[stm.src.at(after) as u32], "object stream pair is not two numbers");
    let (off, _) = number_at::<STM_P, 8>(stm.src, after + 1, stm_live);
    let body = if in_stm { stm.first + off } else { body_rel };

    let mut win: [u8; W] = [0; W];
    for i in 0..W {
        win[i] = if in_stm { stm.src.at(body + i) } else { file.at(body + i) };
    }
    (win, body_rel)
}

/// Object `num` at `loc`, read as a dictionary.
fn dict_at<let N: u32, let W: u32, let T: u32>(
    file: Source<N>,
    base: u32,
    stm: Stm,
    loc: Loc,
    num: u32,
    focus0: u8,
    arr_key: u32,
    live: bool,
) -> Dict {
    let (win, _): ([u8; W], u32) = body_window(file, base, stm, loc, num, live);
    let (d, _) = dict::scan::<W, T>(win, focus0, arr_key, live);
    d
}

unconstrained fn skip_space<let N: u32>(src: Source<N>, at: u32) -> u32 {
    let mut i = at;
    for _ in 0..2 {
        if SPACE[src.at(i) as u32] & (src.at(i) != 0) {
            i += 1;
        }
    }
    i
}

/// White space before `stream`, and its end of line.
unconstrained fn framing<let N: u32>(src: Source<N>, end: u32) -> (u32, u32) {
    let ws = skip_space(src, end) - end;
    let e = end + ws + 6;
    let eol = if (src.at(e) == 13) & (src.at(e + 1) == 10) { 2 } else { 1 };
    (ws, eol)
}

/// A Flate stream object's dictionary and where its data starts in the region, with its length.
/// Streams are never object-stream members.
fn stream_head<let N: u32, let W: u32, let T: u32>(src: Source<N>, base: u32, at: u32, num: u32, live: bool) -> (Dict, u32, u32) {
    assert(!live | (at >= base), "stream header is before its region");
    let rel = if at >= base { at - base } else { 0 };
    assert(!live | (rel > 0) | (base == 0), "region does not hold the byte before the header");
    let body = object_at(src, rel, num, live);
    covers(src, body, W, live);
    let win: [u8; W] = src.window(body);
    let (d, end) = dict::scan::<W, T>(win, F_TOP, K_OTHER, live);
    assert(!live | (d.kind[K_LENGTH] == V_NUM), "stream length is not a direct number");
    assert(!live | ((d.kind[K_FILTER] == V_NAME) & (d.name[K_FILTER] == N_FLATE)), "stream is not FlateDecode");
    assert(!live | (d.kind[K_DECODE_PARMS] == V_NONE), "DecodeParms are outside the supported stream profile");
    // Safety: both hints are checked byte for byte by `stream_data_at`.
    let (ws, eol) = unsafe { framing(src, body + end) };
    covers(src, body + end, 12, live);
    let data = stream_data_at(src, body + end, ws, eol, live);
    (d, data, d.num[K_LENGTH])
}

/// `endstream` after the data ending at file offset `data_end`, in a region at `base`.
fn stream_end<let N: u32>(src: Source<N>, base: u32, data_end: u32, live: bool) {
    assert(!live | (data_end >= base), "stream end is before its region");
    let rel = if data_end >= base { data_end - base } else { 0 };
    // Safety: `endstream_at` checks every byte the pad skips.
    let pad = unsafe { skip_space(src, rel) } - rel;
    covers(src, rel, 12, live);
    endstream_at(src, rel, pad, live);
}

/// Bind an inflate witness's compressed bytes to the region at `data`, and check it.
fn inflate_at<let N: u32, let C: u32, let P: u32, let T: u32, let B: u32>(
    src: Source<N>,
    data: u32,
    len: u32,
    w: InflateWitness<C, P, T, B>,
    live: bool,
) {
    assert(!live | (len <= C), "stream longer than the inflate bound");
    assert(!live | (len >= 6), "stream shorter than a zlib wrapper");
    covers(src, data, len, live);
    let mut same = true;
    for i in 0..C {
        same = same & ((i >= len) | (w.c[i] == src.at(data + i)));
    }
    assert(!live | same, "inflate witness is not the stream's bytes");
    assert(!live | (w.start_bit == 16), "stream is not zlib-wrapped");
    assert(!live | (w.end_byte + 4 == len), "inflate witness does not end at the adler32");
    let cmf = w.c[0] as u32;
    let flg = w.c[1] as u32;
    assert(!live | ((cmf % 16 == 8) & (cmf / 16 <= 7)), "invalid zlib compression method or window");
    assert(!live | ((cmf * 256 + flg) % 31 == 0), "invalid zlib header checksum");
    assert(!live | ((flg / 32) % 2 == 0), "zlib preset dictionaries are unsupported");
    if live {
        inflate::verify(w);
    }
}

// ------------------------------------------------------------------------ file

/// The file, absorbed as the body's base64 leaves absorb what they decode: the same statement, so
/// the two states are equal exactly when the walk read the bytes the body decoded. Nothing is
/// carried in, so every pack starts at a multiple of `PACK_BYTES` and is packed out of the file
/// where it lies.
pub fn sponge<let F: u32>(file: [u8; F], len: u32) -> Field {
    let (state, carry) = file_absorb_aligned(FILE_SEED, file, len);
    file_flush(state, carry)
}

/// The walk's first state: the file's blocks, and the file itself.
pub fn file<let F: u32>(bytes: [u8; F], len: u32) -> State {
    assert((len != 0) & (len <= F), "file length is outside its bound");
    let mut s = empty();
    s.file_root = file_root(bytes);
    s.file_len = len;
    s.file_sponge = sponge(bytes, len);
    s
}

// ------------------------------------------------------------------------ xref

/// Where `xref` reads. Positions are file offsets.
pub struct XrefAt {
    /// `%PDF-`. A file mailed behind a prefix counts its offsets from here.
    pub base: u32,
    pub startxref_at: u32,
    pub xref_is_stream: bool,
    pub xref_obj: u32,
    /// `trailer` after a classic table.
    pub trailer_at: u32,
    /// The older table the trailer's `/Prev` names.
    pub prev_at: u32,
}

pub struct XrefRegions {
    pub head: Region<2>,
    pub tail: Region<2>,
    pub xref: Region<42>,
    pub trailer: Region<3>,
    pub prev: Region<42>,
}

/// The cross-reference the last `startxref` names, onto the state `file` left: where every active
/// object is, and the trailer's root.
pub fn xref(state: State, at: XrefAt, r: XrefRegions, xs: InflateWitness<XS_C, XS_P, XS_T, XS_B>) -> State {
    let mut s = state;
    assert(s.file_len != 0, "the file is not open");
    assert(s.root_num == 0, "the cross-reference is already read");
    let root = s.file_root;
    let file_len = s.file_len;
    assert(at.base == 0, "PDF prefixes are outside the supported xref profile");

    // `%PDF-` at the base.
    let (head, hb) = region::<2, 512>(r.head, root, file_len, true);
    assert(at.base >= hb, "base is before its region");
    covers(head, at.base - hb, 5, true);
    let magic: [u8; 5] = head.window(at.base - hb);
    assert(magic == [37, 80, 68, 70, 45], "no %PDF- at the base offset");

    // The last `startxref`: its number, `%%EOF`, and the file's end.
    let (tail, tb) = region::<2, 512>(r.tail, root, file_len, true);
    assert(at.startxref_at >= tb, "startxref is before its region");
    let sx = at.startxref_at - tb;
    keyword_at(tail, sx, "startxref", true);
    // One end-of-line byte or two: a digit is not white space, so the byte after the first says.
    let crlf = SPACE[tail.at(sx + 10) as u32] & (tail.at(sx + 10) != 0);
    let (xref_off, after) = number_at::<512, 10>(tail, sx + 10 + crlf as u32, true);
    let t: [u8; 12] = tail.window(after);
    let mut i: u32 = 0;
    for _ in 0..2 {
        i += (SPACE[t[i] as u32] & (t[i] != 0)) as u32;
    }
    let eof = (t[i] == 37) & (t[i + 1] == 37) & (t[i + 2] == 69) & (t[i + 3] == 79) & (t[i + 4] == 70);
    assert(eof, "startxref is not followed by %%EOF");
    let mut e = i + 5;
    for _ in 0..2 {
        e += (SPACE[t[e] as u32] & (t[e] != 0)) as u32;
    }
    assert(after + e <= 512, "file end runs past its region");
    assert(tb + after + e == file_len, "startxref is not the file's last");
    let xref_at = at.base + xref_off;

    // The newest section: a classic table's rows, or an XRef stream's own dictionary.
    let is_stm = at.xref_is_stream;
    let (xr, xb) = region::<42, 10752>(r.xref, root, file_len, true);
    assert(xref_at >= xb, "cross-reference is before its region");
    let xrel = xref_at - xb;
    let (entries, implied, trailer_rel) = xref::read_table(xr, xrel, file_len, [0; XREF_MAX], true, !is_stm);
    assert(is_stm | (at.trailer_at == xb + trailer_rel), "trailer is not immediately after the authoritative xref table");
    let (tr, trb) = region::<3, 768>(r.trailer, root, file_len, !is_stm);
    assert(is_stm | (at.trailer_at >= trb), "trailer is before its region");
    let trel = if at.trailer_at >= trb { at.trailer_at - trb } else { 0 };
    keyword_at(tr, trel, "trailer", !is_stm);
    covers(tr, trel + 7, TRAILER_W, !is_stm);
    assert(!is_stm | (xrel > 0) | (xb == 0), "region does not hold the byte before the header");
    let xbody = object_at(xr, xrel, at.xref_obj, is_stm);
    covers(xr, xbody, TRAILER_W, is_stm);
    let mut win: [u8; TRAILER_W] = [0; TRAILER_W];
    for k in 0..TRAILER_W {
        win[k] = if is_stm { xr.at(xbody + k) } else { tr.at(trel + 7 + k) };
    }
    let (trailer, trailer_end) = dict::scan::<TRAILER_W, TRAILER_T>(win, F_TOP, K_OTHER, true);

    // A classic trailer is followed by the final startxref.
    let trailer_until = at.trailer_at + 7 + trailer_end;
    assert(is_stm | ((at.startxref_at >= trailer_until) & (at.startxref_at <= trailer_until + 2)), "trailer is not immediately followed by final startxref");
    for k in 0..2 {
        assert(is_stm | (trailer_until + k >= at.startxref_at) | SPACE[tr.at(trel + 7 + trailer_end + k) as u32], "non-whitespace between trailer and final startxref");
    }

    let has_prev = trailer.kind[K_PREV] != V_NONE;
    assert(!has_prev | (trailer.kind[K_PREV] == V_NUM), "trailer Prev is not a number");
    assert(!is_stm | !has_prev, "xref stream chains are unsupported");
    assert(trailer.kind[K_XREF_STM] == V_NONE, "hybrid xref streams are unsupported");
    assert(trailer.kind[K_ENCRYPT] == V_NONE, "encrypted PDFs are unsupported");
    assert(trailer.kind[K_SIZE] == V_NUM, "trailer has no Size");
    assert(is_stm | has_prev | (trailer.num[K_SIZE] == implied), "trailer Size disagrees with the xref table");
    assert(!is_stm | ((trailer.kind[K_TYPE] == V_NAME) & (trailer.name[K_TYPE] == N_XREF)), "startxref names no XRef stream");
    assert(trailer.kind[K_ROOT] == V_REF, "trailer names no root");

    // An XRef stream: one Flate stream framed by the object, inflated by the witness, then read as
    // rows and closed by `endobj` and the final startxref.
    assert(!is_stm | (trailer.kind[K_LENGTH] == V_NUM), "stream length is not a direct number");
    assert(!is_stm | ((trailer.kind[K_FILTER] == V_NAME) & (trailer.name[K_FILTER] == N_FLATE)), "stream is not FlateDecode");
    // Safety: both hints are checked byte for byte by `stream_data_at`.
    let (ws, eol) = unsafe { framing(xr, xbody + trailer_end) };
    covers(xr, xbody + trailer_end, 12, is_stm);
    let data = stream_data_at(xr, xbody + trailer_end, ws, eol, is_stm);
    let len = trailer.num[K_LENGTH];
    inflate_at(xr, data, len, xs, is_stm);
    let data_end = data + len;
    // Safety: `endstream_at` checks every byte the pad skips.
    let pad = unsafe { skip_space(xr, data_end) } - data_end;
    covers(xr, data_end, 24, is_stm);
    endstream_at(xr, data_end, pad, is_stm);
    let closing: [u8; 12] = xr.window(data_end + pad + 9);
    let mut c: u32 = 0;
    for _ in 0..2 {
        c += (SPACE[closing[c] as u32] & (closing[c] != 0)) as u32;
    }
    let endobj = (closing[c] == 101) & (closing[c + 1] == 110) & (closing[c + 2] == 100) & (closing[c + 3] == 111) & (closing[c + 4] == 98) & (closing[c + 5] == 106);
    assert(!is_stm | endobj, "xref stream is not closed by endobj");
    let mut d = c + 6;
    for _ in 0..2 {
        d += (SPACE[closing[d] as u32] & (closing[d] != 0)) as u32;
    }
    assert(!is_stm | (xb + data_end + pad + 9 + d == at.startxref_at), "xref stream is not immediately followed by final startxref");

    let parms = trailer.kind[K_DECODE_PARMS];
    assert(!is_stm | (parms == V_NONE) | (parms == V_DICT), "xref stream DecodeParms are not a dictionary");
    let predictor = if trailer.kind[K_PREDICTOR] == V_NUM { trailer.num[K_PREDICTOR] } else { 1 };
    let columns = if trailer.kind[K_COLUMNS] == V_NUM { trailer.num[K_COLUMNS] } else { 1 };
    assert(!is_stm | (trailer.kind[K_W] == V_ARR), "xref stream has no W");
    let has_index = trailer.kind[K_INDEX] != V_NONE;
    assert(!is_stm | !has_index | (trailer.kind[K_INDEX] == V_ARR), "xref stream Index is not an array");
    let mut index: [u32; XINDEX_MAX] = trailer.xindex;
    let mut index_len = trailer.xindex_len;
    if !has_index {
        index = [0; XINDEX_MAX];
        index[1] = trailer.num[K_SIZE];
        index_len = 2;
    }
    let shape = StreamShape { w: trailer.xw, w_len: trailer.xw_len, index, index_len, predictor, columns };
    let entries = xref::read_stream(xs.p, xs.p_len, shape, file_len, entries, is_stm);

    // The older table a classic trailer's `/Prev` names: its rows fill what the newer left unsaid.
    let prev_off = trailer.num[K_PREV];
    assert(!has_prev | (prev_off < xref_off), "Prev does not name an older cross-reference");
    assert(!has_prev | (at.prev_at == at.base + prev_off), "Prev is not where stated");
    let (pr, pb) = region::<42, 10752>(r.prev, root, file_len, has_prev);
    assert(!has_prev | (at.prev_at >= pb), "older xref is before its region");
    let prel = if at.prev_at >= pb { at.prev_at - pb } else { 0 };
    let (entries, _, _) = xref::read_table(pr, prel, file_len, entries, false, has_prev);

    s.xref_offsets = xref::finish(entries);
    s.root_num = trailer.num[K_ROOT];
    assert(s.root_num != 0, "trailer names no root");
    s
}

// ------------------------------------------------------------------------ open

/// Where `open` reads. Positions are file offsets of an object header, or an offset into the
/// object stream's `num offset` header.
pub struct OpenAt {
    pub catalog: Loc,
    pub stm_used: bool,
    pub stm_at: u32,
    pub stm_num: u32,
}

pub struct OpenRegions {
    pub catalog: Region<3>,
    pub stm: Region<10>,
}

/// The object stream, the catalog and the glyph table, onto the state `xref` left: the page tree's
/// root pending, and every font step's table fixed.
pub fn open(
    state: State,
    at: OpenAt,
    r: OpenRegions,
    stm_w: InflateWitness<STM_C, STM_P, STM_T, STM_B>,
    table: FontTable,
) -> State {
    let mut s = state;
    assert(s.file_len != 0, "the file is not open");
    assert(s.root_num != 0, "the cross-reference is not read");
    assert(s.sp == 0, "the walk has already opened");
    assert(s.fonts_commit == 0, "the walk has already opened");
    let root = s.file_root;
    let file_len = s.file_len;

    // The object stream the catalog, the page tree or the fonts may sit in.
    let used = at.stm_used;
    xref::assert_object(s.xref_offsets, at.stm_num, at.stm_at, used);
    let (sr, sb) = region::<10, 2560>(r.stm, root, file_len, used);
    let (sd, data, len) = stream_head::<2560, STM_DICT_W, STM_DICT_T>(sr, sb, at.stm_at, at.stm_num, used);
    assert(!used | ((sd.kind[K_TYPE] == V_NAME) & (sd.name[K_TYPE] == N_OBJSTM)), "object stream is not one");
    assert(!used | ((sd.kind[K_FIRST] == V_NUM) & (sd.kind[K_N] == V_NUM)), "object stream header");
    stream_end(sr, sb, sb + data + len, used);
    inflate_at(sr, data, len, stm_w, used);
    let first = sd.num[K_FIRST];
    assert(!used | (first <= STM_HEADER_MAX), "object stream header is longer than the reader aligns");
    if used {
        s.stm_commit = window_commit(STM_TAG, stm_w.p, stm_w.p_len);
        s.stm_len = stm_w.p_len;
        s.stm_first = first;
        s.stm_num = at.stm_num;
    }
    let stm = Stm { src: Source::new(stm_w.p, s.stm_len), first: s.stm_first, used, num: s.stm_num, xref_offsets: s.xref_offsets };

    // The catalog, and the page tree's root as the first node pending.
    let (cr, cb) = region::<3, 768>(r.catalog, root, file_len, !at.catalog.in_objstm);
    let catalog = dict_at::<768, CATALOG_W, CATALOG_T>(cr, cb, stm, at.catalog, s.root_num, F_TOP, K_OTHER, true);
    assert((catalog.kind[K_TYPE] == V_NAME) & (catalog.name[K_TYPE] == N_CATALOG), "root is not the catalog");
    assert(catalog.kind[K_PAGES] == V_REF, "catalog names no page tree");
    assert(catalog.num[K_PAGES] < PENDING_ANNOTS, "page-tree object number is too large");
    s.pending[0] = catalog.num[K_PAGES];
    s.sp = 1;

    assert_sorted(table);
    s.fonts_commit = table_commit(table);
    s.table_fonts = table.font_count;
    s.table_rows = table.row_count;
    s
}

// ------------------------------------------------------------------------ visit

/// One node to visit, or an idle slot.
pub struct VisitAt {
    pub live: bool,
    pub node: Loc,
    /// The page's content stream's header offset, when the node is a page.
    pub stream_at: u32,
    /// The page proofs' final content state, when the node is a page: what `pages_fold` absorbs.
    pub content_commit: Field,
}

pub struct VisitRegions {
    pub node: Region<4>,
    /// The content stream's header and dictionary, and the bytes after its data.
    pub head: Region<2>,
    pub tail: Region<2>,
    /// All compressed bytes. One extra block covers an unaligned `PAGE_STREAM_WINDOW` stream.
    pub content: Region<49>,
}

/// A sealed compressed window from authenticated file bytes, at an absolute file offset. The
/// inflate lane commits to this same window; bytes after /Length are zero, not the following PDF.
pub fn compressed_at<let N: u32>(src: Source<N>, base: u32, offset: u32, len: u32, live: bool) -> Field {
    assert(!live | (len <= PAGE_STREAM_WINDOW), "content stream exceeds PAGE_STREAM_WINDOW");
    assert(!live | (offset >= base), "content stream starts before its authenticated region");
    let rel = if live { offset - base } else { 0 };
    assert(!live | (rel + len <= src.len), "content stream runs outside its authenticated region");
    let mut bytes: [u8; PAGE_STREAM_WINDOW] = [0; PAGE_STREAM_WINDOW];
    let source_bytes = src.bytes;
    for i in 0..PAGE_STREAM_WINDOW {
        let on = live & (i < len);
        let index = if on { rel + i } else { 0 };
        bytes[i] = if on { source_bytes[index] } else { 0 };
    }
    page_stream_commit(bytes, if live { len } else { 0 })
}

/// Pop a page-tree node, or the `/Resources` dictionary or `/Annots` array a node named by
/// reference; every object is opened from the file.
pub fn visit(mut s: State, stm: Stm, at: VisitAt, r: VisitRegions) -> State {
    let on = at.live;
    assert(!on | (s.sp > 0), "no node pending");
    let top = if s.sp > 0 { s.sp - 1 } else { 0 };
    let tag = s.pending[top] / PENDING_ANNOTS;
    let resource = tag == 2;
    let annots = tag == 1;
    let num = s.pending[top] % PENDING_ANNOTS;
    let inherited = s.pending_res[top];
    // Cleared, so a state commits to its stack and not to what was once on it.
    if on {
        s.sp = top;
        s.pending[top] = 0;
        s.pending_res[top] = false;
    }

    let (nr, nb) = region::<4, 1024>(r.node, s.file_root, s.file_len, on & !at.node.in_objstm);
    let focus = if resource { F_RES } else if annots { F_ANNOTS } else { F_TOP };
    let d = dict_at::<1024, NODE_W, NODE_T>(nr, nb, stm, at.node, num, focus, K_KIDS, on);
    let node = !resource & !annots;
    let inner = node & (d.kind[K_KIDS] == V_ARR);
    let res = d.kind[K_RESOURCES];
    let own_res = res != V_NONE;
    assert(!on | (res == V_NONE) | (res == V_DICT) | (res == V_REF), "resources is neither a dictionary nor a reference");
    assert(!on | !(own_res | resource) | (d.kind[K_FONT] != V_REF), "font map through a reference is not read");

    // What a page draws has to be in the content stream the page lane reads. A tiling pattern's own
    // content stream draws text through an operator set nothing reads, and distinguishing it from a
    // shading pattern costs a read per entry that the corpus never needs, so any pattern is refused.
    // An `/XObject` entry and an annotation are pushed instead: a `draws` step reads each, admits
    // an image, a bare annotation and a text-free form, and refuses the rest. An `/Annots` array
    // named by reference is pushed as a pending read and its entries stacked by that visit.
    assert(!on | (d.kind[K_PATTERN] == V_NONE), "resources name a pattern, which no lane reads");
    assert(!on | (d.kind[K_XOBJECT] != V_REF), "resources name an XObject map through a reference");
    for i in 0..XOBJMAP_MAX {
        let push = on & (i < d.xobj_count);
        if push {
            s.draws_acc = push_draw(s.draws_acc, d.xobj_obj[i], DRAW_XOBJECT);
            s.draws_count += 1;
        }
    }
    for i in 0..ANNOTS_MAX {
        let push = on & (i < d.annot_count);
        if push {
            s.draws_acc = push_draw(s.draws_acc, d.annot_obj[i], DRAW_ANNOT);
            s.draws_count += 1;
        }
    }
    s = merge_fonts(s, d.font_name, d.font_obj, d.font_count, on & (own_res | resource));

    // An inner node: its kids, last first, so the first kid is the next node.
    let push = on & inner;
    assert(!push | ((d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_PAGES)), "inner node is not /Pages");
    for j in 0..dict::ARR_MAX {
        let k = dict::ARR_MAX - 1 - j;
        let kid = push & (k < d.arr_len);
        assert(!kid | (d.arr_kind[k] == V_REF), "kid is not a reference");
        assert(!kid | (d.arr_val[k] as u32 < PENDING_ANNOTS), "page-tree object number is too large");
        assert(!kid | (s.sp < PENDING_MAX), "more pending nodes than the walk carries");
        let slot = if s.sp < PENDING_MAX { s.sp } else { 0 };
        if kid {
            s.pending[slot] = d.arr_val[k] as u32;
            s.pending_res[slot] = own_res | inherited;
            s.sp += 1;
        }
    }

    // A page: one Flate content stream, folded in with the table.
    let page = on & node & !inner;
    let typed = (d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_PAGE);
    assert(!page | (d.kind[K_KIDS] == V_NONE), "page has /Kids that are not an array");
    assert(!page | typed, "page-tree leaf is not a Page");
    assert(!page | own_res | inherited, "page has no resources to name fonts from");
    assert(!page | (d.kind[K_CONTENTS] == V_REF), "page content is not one stream");
    let (hr, hb) = region::<2, 512>(r.head, s.file_root, s.file_len, page);
    xref::assert_object(s.xref_offsets, d.num[K_CONTENTS], at.stream_at, page);
    let (_, data, len) = stream_head::<512, STREAM_W, STREAM_T>(hr, hb, at.stream_at, d.num[K_CONTENTS], page);
    let (tr, tb) = region::<2, 512>(r.tail, s.file_root, s.file_len, page);
    stream_end(tr, tb, hb + data + len, page);
    let offset = hb + data;
    let (cr, cb) = region::<49, 12544>(r.content, s.file_root, s.file_len, page);
    let compressed = compressed_at(cr, cb, offset, len, page);
    if page {
        s.pages_acc = Poseidon2::hash([s.pages_acc, compressed, offset as Field, len as Field, at.content_commit, s.fonts_commit], 6);
        s.page_count += 1;
    }
    let res_ref = on & node & (res == V_REF);
    assert(!res_ref | (d.num[K_RESOURCES] < PENDING_ANNOTS), "resources object number is too large");
    assert(!res_ref | (s.sp < PENDING_MAX), "more pending nodes than the walk carries");
    let slot = if s.sp < PENDING_MAX { s.sp } else { 0 };
    if res_ref {
        s.pending[slot] = d.num[K_RESOURCES] + PENDING_RESOURCE;
        s.pending_res[slot] = false;
        s.sp += 1;
    }
    let annots_ref = on & node & (d.kind[K_ANNOTS] == V_REF);
    assert(!annots_ref | (d.num[K_ANNOTS] < PENDING_ANNOTS), "annotation array object number is too large");
    assert(!annots_ref | (s.sp < PENDING_MAX), "more pending nodes than the walk carries");
    let slot = if s.sp < PENDING_MAX { s.sp } else { 0 };
    if annots_ref {
        s.pending[slot] = d.num[K_ANNOTS] + PENDING_ANNOTS;
        s.pending_res[slot] = false;
        s.sp += 1;
    }
    s
}

// ------------------------------------------------------------------------ draws

/// One object a page draws through, as the state stacked it.
pub struct DrawAt {
    pub live: bool,
    pub num: u32,
    /// `fold::DRAW_XOBJECT` or `fold::DRAW_ANNOT`.
    pub kind: u32,
    pub at: Loc,
}

pub struct DrawRegions {
    pub object: Region<3>,
}

/// One draw entry's dictionary against what it may be. A form XObject is admitted only in the
/// first slot, where `form_content` reads its stream; an annotation may carry no `/AP`, since an
/// appearance stream is painted over the page and read by no lane. Whether the entry is a form.
fn draw_check(d: Dict, at: DrawAt, on: bool, form_slot: bool) -> bool {
    let xobject = at.kind == DRAW_XOBJECT;
    assert(!on | xobject | (at.kind == DRAW_ANNOT), "a draw entry is neither an XObject nor an annotation");
    assert(!on | !xobject | (d.kind[K_SUBTYPE] == V_NAME), "an XObject has no subtype");
    let form = on & xobject & (d.name[K_SUBTYPE] == N_FORM);
    assert(!form | form_slot, "a page draws a form XObject in a slot that reads no content");
    assert(
        !on | xobject | (d.kind[K_AP] == V_NONE),
        "a page carries an annotation that paints, whose text no lane reads",
    );
    form
}

/// A form XObject's content, framed by its dictionary at `dict_end` in the region and inflated by
/// `w`: it may show no text, since the page lane reads only the page's own stream, and every
/// XObject its own resources name is stacked for a later step, so a form drawn inside it is read
/// under this same rule. Any `BT`, `Tj`, `TJ`, `'` or `"` byte sequence refuses, inside a string
/// or inline image data as well; a text-free form is what this admits.
fn form_content<let N: u32>(
    mut s: State,
    src: Source<N>,
    base: u32,
    dict_end: u32,
    d: Dict,
    w: InflateWitness<STM_C, STM_P, STM_T, STM_B>,
    live: bool,
) -> State {
    assert(!live | (d.kind[K_LENGTH] == V_NUM), "stream length is not a direct number");
    assert(!live | ((d.kind[K_FILTER] == V_NAME) & (d.name[K_FILTER] == N_FLATE)), "stream is not FlateDecode");
    assert(!live | (d.kind[K_DECODE_PARMS] == V_NONE), "DecodeParms are outside the supported stream profile");
    assert(!live | (d.kind[K_RESOURCES] != V_REF), "form resources through a reference are not read");
    assert(!live | (d.kind[K_PATTERN] == V_NONE), "resources name a pattern, which no lane reads");
    assert(!live | (d.kind[K_XOBJECT] != V_REF), "resources name an XObject map through a reference");
    // Safety: both hints are checked byte for byte by `stream_data_at`.
    let (ws, eol) = unsafe { framing(src, dict_end) };
    covers(src, dict_end, 12, live);
    let data = stream_data_at(src, dict_end, ws, eol, live);
    let len = d.num[K_LENGTH];
    inflate_at(src, data, len, w, live);
    stream_end(src, base, base + data + len, live);

    let mut text = false;
    for i in 0..STM_P {
        let b = w.p[i];
        let n = if i + 1 < STM_P { w.p[i + 1] } else { 0 };
        let quotes = (b == 39) | (b == 34);
        let bt = (b == 66) & (n == 84);
        let tj = (b == 84) & ((n == 106) | (n == 74));
        text = text | ((i < w.p_len) & (quotes | bt | tj));
    }
    assert(!live | !text, "a form XObject shows text, which no lane reads");

    for i in 0..XOBJMAP_MAX {
        let push = live & (i < d.xobj_count);
        if push {
            s.draws_acc = push_draw(s.draws_acc, d.xobj_obj[i], DRAW_XOBJECT);
            s.draws_count += 1;
        }
    }
    s
}

/// Read the objects on top of the state's draw stack and refuse the ones that paint what the page
/// lane never sees: an annotation's appearance stream, or a form XObject that shows text. An image
/// XObject and an annotation with no `/AP` draw nothing it misses. A text-free form is admitted in
/// the first slot alone, its stream inflated by `form`; a form elsewhere in the batch is refused, so
/// the planner starts a batch at every form.
///
/// `prev` is the stack under the entries this step reads; rebuilding the pushes from it is what
/// makes a step unwind only entries a `visit` really made. The form's own XObjects are pushed
/// above `prev` once the batch is unwound.
pub fn draws(
    mut s: State,
    stm: Stm,
    prev: Field,
    at: [DrawAt; DRAWS],
    r: [DrawRegions; DRAWS],
    form: InflateWitness<STM_C, STM_P, STM_T, STM_B>,
) -> State {
    let mut acc = prev;
    let mut count: u32 = 0;

    let on0 = at[0].live;
    let (fr, fb) = region::<3, 768>(r[0].object, s.file_root, s.file_len, on0 & !at[0].at.in_objstm);
    let (win, body): ([u8; FORM_W], u32) = body_window(fr, fb, stm, at[0].at, at[0].num, on0);
    let (d0, end0) = dict::scan::<FORM_W, FORM_T>(win, F_TOP, K_OTHER, on0);
    let is_form = draw_check(d0, at[0], on0, true);
    assert(!is_form | !at[0].at.in_objstm, "a form XObject is an object-stream member, which no stream is");
    if on0 {
        acc = push_draw(acc, at[0].num, at[0].kind);
        count += 1;
    }

    for i in 1..DRAWS {
        let on = at[i].live;
        let (dr, db) = region::<3, 768>(r[i].object, s.file_root, s.file_len, on & !at[i].at.in_objstm);
        let d = dict_at::<768, DRAW_W, DRAW_T>(dr, db, stm, at[i].at, at[i].num, F_TOP, K_OTHER, on);
        let _ = draw_check(d, at[i], on, false);
        if on {
            acc = push_draw(acc, at[i].num, at[i].kind);
            count += 1;
        }
    }
    assert(acc == s.draws_acc, "the entries read are not the ones the walk stacked");
    assert(count <= s.draws_count, "more entries read than the walk stacked");
    s.draws_acc = prev;
    s.draws_count -= count;
    form_content(s, fr, fb, body + end0, d0, form, is_form)
}

// ------------------------------------------------------------------------ font

pub struct FontAt {
    /// Where the table slot's name sits in the state's font list.
    pub listed: u32,
    pub font: Loc,
    /// The `/Encoding` object, when the font names one by reference.
    pub enc: Loc,
    /// The `/ToUnicode` stream's header offset, when the font has one.
    pub cmap_at: u32,
}

pub struct FontRegions {
    pub font: Region<3>,
    pub enc: Region<2>,
    pub cmap: Region<6>,
}

/// Justify the next table slot: its rows are exactly what its font's CMap and `/Differences` say.
pub fn font(
    mut s: State,
    stm: Stm,
    table: FontTable,
    at: FontAt,
    r: FontRegions,
    cmap_w: InflateWitness<CMAP_C, CMAP_P, CMAP_T, CMAP_B>,
) -> State {
    assert(s.sp == 0, "a font before the page tree is walked");
    let slot = s.fonts_done;
    assert(slot < s.table_fonts, "every table slot is justified");
    assert(table_commit(table) == s.fonts_commit, "table is not the state's");
    let fi = if slot < MAX_FONTS { slot } else { 0 };
    let def = table.fonts[fi];
    assert(at.listed < s.font_count, "table slot names a font the pages do not");
    let li = if at.listed < FONTS_MAX { at.listed } else { 0 };
    assert(s.font_name[li] == def.name, "table slot names a font the pages do not");
    let num = s.font_num[li];

    let (fr, fb) = region::<3, 768>(r.font, s.file_root, s.file_len, !at.font.in_objstm);
    let d = dict_at::<768, FONT_W, FONT_T>(fr, fb, stm, at.font, num, F_TOP, K_DESCENDANT_FONTS, true);
    assert((d.kind[K_TYPE] == V_NAME) & (d.name[K_TYPE] == N_FONT), "font object is not a font");
    let subtype = d.name[K_SUBTYPE];
    let composite = subtype == N_TYPE0;
    assert(subtype != N_TYPE3, "Type3 font painting is unsupported");
    let simple = (subtype == N_TYPE1) | (subtype == N_TRUETYPE) | (subtype == N_MMTYPE1);
    assert((d.kind[K_SUBTYPE] == V_NAME) & (composite | simple), "font subtype is not one this reads");
    assert(def.width == (if composite { 2 } else { 1 }), "table font width is not the subtype's");
    assert(!composite | (d.kind[K_ENCODING] == V_NAME), "composite font encoding is not a name");

    // `/Differences`: inline in the font, or in an encoding object.
    let enc_ref = d.kind[K_ENCODING] == V_REF;
    let (er, eb) = region::<2, 512>(r.enc, s.file_root, s.file_len, enc_ref & !at.enc.in_objstm);
    let enc = dict_at::<512, ENC_W, ENC_T>(er, eb, stm, at.enc, d.num[K_ENCODING], F_ENC, K_OTHER, enc_ref);
    let diffs = if enc_ref { enc } else { d };

    // `/ToUnicode`: a Flate stream inflated by the witness, then read as a CMap.
    let has_cmap = d.kind[K_TO_UNICODE] == V_REF;
    assert(has_cmap | (d.kind[K_TO_UNICODE] == V_NONE), "ToUnicode is not a reference");
    let (cr, cb) = region::<6, 1536>(r.cmap, s.file_root, s.file_len, has_cmap);
    xref::assert_object(s.xref_offsets, d.num[K_TO_UNICODE], at.cmap_at, has_cmap);
    let (_, data, len) = stream_head::<1536, STREAM_W, STREAM_T>(cr, cb, at.cmap_at, d.num[K_TO_UNICODE], has_cmap);
    stream_end(cr, cb, cb + data + len, has_cmap);
    inflate_at(cr, data, len, cmap_w, has_cmap);
    let cm = cmap::scan::<CMAP_P, CMAP_TOKENS>(cmap_w.p, if has_cmap { cmap_w.p_len } else { 0 }, has_cmap);
    let ranges = if has_cmap { cm } else { cmap::empty() };

    // Safety: `justify` checks every citation the hint makes.
    let h: FontRows = unsafe { hints(table, fi, ranges, diffs) };
    assert(h.row_start == s.rows_end, "font rows do not follow the previous slot's");
    justify(table, fi, ranges, diffs, h, true);
    s.rows_end = h.row_end;
    s.fonts_done += 1;
    s
}
