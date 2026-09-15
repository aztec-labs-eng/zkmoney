//! The authoritative location of every active object, from the cross-reference the last
//! `startxref` names.
//!
//! Two forms are read. A classic `xref` table, of up to `SUBSECTIONS` subsections, whose trailer
//! may name one older table through `/Prev`: the newer table's entries win, and an object the
//! newer table lists as free stays free. A `/Type /XRef` stream, whose rows are `/W`-wide binary
//! fields under an optional PNG predictor: a type-1 row is a file offset, a type-2 row a member of
//! an object stream. Every entry is one `u32` in `State::xref_offsets`: zero for free or unlisted,
//! a file offset, or `IN_OBJSTM | stream << 16 | index` for a member. Hybrid `/XRefStm`, a chain
//! longer than two tables, and chained XRef streams fail closed.

use crate::bytes::DIGIT;
use crate::dict::{XINDEX_MAX, XW_MAX};
use crate::header::{keyword_at, number_at};
use crate::source::Source;

pub global XREF_MAX: u32 = 512;
/// Subsections of a classic table, and `/Index` pairs of an XRef stream.
pub global SUBSECTIONS: u32 = 4;
/// Tag of an entry that names an object-stream member: `IN_OBJSTM | stream << 16 | index`.
pub global IN_OBJSTM: u32 = 0x80000000;
/// Bytes of one XRef stream row this reads: the predictor tag and the `/W` fields.
pub global ROW_MAX: u32 = 8;
/// An object a section lists as free, while sections are still being merged; `finish` clears it.
global FREE: u32 = 0xffffffff;

fn eol<let N: u32>(src: Source<N>, at: u32, live: bool) -> u32 {
    let cr = src.at(at) == 13;
    assert(!live | (src.at(at + cr as u32) == 10), "xref line requires LF or CRLF");
    at + 1 + cr as u32
}

/// Row bytes as a table writes them.
global ROW: u32 = 20;

fn decimal<let D: u32>(w: [u8; ROW], at: u32, live: bool) -> u32 {
    let mut out: u32 = 0;
    for i in 0..D {
        let c = w[at + i];
        let digit = DIGIT[c as u32];
        assert(!live | digit, "xref entry is not decimal");
        out = out * 10 + if live & digit { c as u32 - 48 } else { 0 };
    }
    out
}

/// Row `i` of a section whose subsections start at `firsts` and run `counts`: whether it exists,
/// the object it names, its subsection and its index within it.
fn row<let K: u32>(firsts: [u32; K], counts: [u32; K], i: u32) -> (bool, u32, u32, u32) {
    let mut cum: u32 = 0;
    let mut live = false;
    let mut num: u32 = 0;
    let mut sub: u32 = 0;
    let mut rel: u32 = 0;
    for k in 0..K {
        let in_k = (i >= cum) & (i < cum + counts[k]);
        if in_k {
            live = true;
            num = firsts[k] + i - cum;
            sub = k;
            rel = i - cum;
        }
        cum += counts[k];
    }
    (live, num, sub, rel)
}

/// Record object `num` as `value`, `FREE` for a free row. A newer section refuses a number it
/// already listed; an older one yields to what is listed. One unconditional write at a witnessed
/// index, so the array stays one memory block.
fn place(mut entries: [u32; XREF_MAX], num: u32, value: u32, live: bool, newest: bool) -> [u32; XREF_MAX] {
    assert(!live | (num < XREF_MAX), "object number exceeds supported xref bounds");
    let idx = if num < XREF_MAX { num } else { 0 };
    let old = entries[idx];
    let listed = old != 0;
    assert(!live | !newest | !listed, "cross-reference lists an object twice");
    entries[idx] = if live & !listed { value } else { old };
    entries
}

/// Every object a section listed as free reads as zero, like one no section listed.
pub fn finish(mut entries: [u32; XREF_MAX]) -> [u32; XREF_MAX] {
    for i in 0..XREF_MAX {
        if entries[i] == FREE {
            entries[i] = 0;
        }
    }
    entries
}

/// Read the classic table at `at`, its subsections in file order, and record its rows. Returns
/// the size it implies (one past its highest object) and the exact start of `trailer`.
pub fn read_table<let N: u32>(
    src: Source<N>,
    at: u32,
    file_len: u32,
    mut entries: [u32; XREF_MAX],
    newest: bool,
    live: bool,
) -> ([u32; XREF_MAX], u32, u32) {
    keyword_at(src, at, "xref", live);
    let mut pos = eol(src, at + 4, live);
    let mut firsts: [u32; SUBSECTIONS] = [0; SUBSECTIONS];
    let mut counts: [u32; SUBSECTIONS] = [0; SUBSECTIONS];
    let mut starts: [u32; SUBSECTIONS] = [0; SUBSECTIONS];
    let mut more = live;
    let mut total: u32 = 0;
    let mut implied: u32 = 0;
    for k in 0..SUBSECTIONS {
        // A subsection header is where a digit follows the rows; anything else must be `trailer`.
        let on = more;
        let (first, a) = number_at::<N, 4>(src, pos, on);
        assert(!on | (src.at(a) == 32), "xref subsection header");
        let (count, b) = number_at::<N, 4>(src, a + 1, on);
        assert(!on | (first + count <= XREF_MAX), "xref subsection exceeds supported bounds");
        let rows = eol(src, b, on);
        firsts[k] = if on { first } else { 0 };
        counts[k] = if on { count } else { 0 };
        starts[k] = rows;
        if on {
            pos = rows + count * 20;
            total += count;
            implied = if first + count > implied { first + count } else { implied };
        }
        more = on & DIGIT[src.at(pos) as u32];
    }
    assert(!live | !more, "xref has more subsections than the reader holds");
    assert(!live | (total <= XREF_MAX), "xref has more rows than the reader holds");
    // Every row lies before `trailer`, which lies inside the live bytes, so rows are read raw.
    assert(!live | (pos + 8 <= src.len), "xref table runs outside its authenticated region");
    for i in 0..XREF_MAX {
        let (on, num, sub, rel) = row(firsts, counts, i);
        let on = live & on;
        let pos = if on { starts[sub] + rel * ROW } else { 0 };
        let mut w: [u8; ROW] = [0; ROW];
        for k in 0..ROW {
            w[k] = src.raw(pos + k);
        }
        let offset = decimal::<10>(w, 0, on);
        let flag = w[17];
        let used = flag == 110;
        // A live generation is written `00000`; object zero's is `65535`. Both are read as bytes.
        let zero_gen = (w[11] == 48) & (w[12] == 48) & (w[13] == 48) & (w[14] == 48) & (w[15] == 48);
        let max_gen = (w[11] == 54) & (w[12] == 53) & (w[13] == 53) & (w[14] == 51) & (w[15] == 53);
        assert(!on | ((w[10] == 32) & (w[16] == 32)), "xref entry separators");
        assert(!on | used | (flag == 102), "xref entry has no status");
        assert(!on | ((w[18] == 32) | (w[18] == 13)), "xref entry line ending");
        assert(!on | (w[19] == 10), "xref entry line ending");
        assert(!on | !used | zero_gen, "active xref entry has nonzero generation");
        assert(!on | (num != 0) | (!used & max_gen), "xref object zero must be free");
        assert(!on | !used | ((offset > 0) & (offset < file_len)), "active xref entry is outside the file");
        entries = place(entries, num, if used { offset } else { FREE }, on, newest);
    }
    keyword_at(src, pos, "trailer", live);
    (entries, implied, pos)
}

/// What an XRef stream's dictionary says about its rows.
pub struct StreamShape {
    /// `/W`: the type, second and third field widths.
    pub w: [u32; XW_MAX],
    pub w_len: u32,
    /// `/Index` pairs, or `[0 Size]`.
    pub index: [u32; XINDEX_MAX],
    pub index_len: u32,
    /// `/DecodeParms /Predictor`, one when absent.
    pub predictor: u32,
    pub columns: u32,
}

/// Undo a PNG predictor over `p`: rows of `stride` bytes, the first the row's filter tag. Only
/// None, Sub and Up are read. Without a predictor the bytes are their own. The row above is kept
/// in a `ROW_MAX` ring rather than read back out of the output, which keeps the output one block;
/// the ring starts as zeros, which is what the first row is predicted from.
fn unpredict<let P: u32>(p: [u8; P], stride: u32, predicted: bool, live: bool) -> [u8; P] {
    let mut out: [u8; P] = [0; P];
    let mut recent: [u32; ROW_MAX] = [0; ROW_MAX];
    let mut above: [bool; ROW_MAX] = [false; ROW_MAX];
    for k in 0..ROW_MAX {
        above[k] = stride == k + 1;
    }
    let mut col: u32 = 0;
    let mut filter: u32 = 0;
    let mut left: u32 = 0;
    let on = live & predicted;
    for i in 0..P {
        let raw = p[i] as u32;
        let tag = col == 0;
        if on & tag {
            filter = raw;
            assert(filter <= 2, "xref stream predictor filter is not None, Sub or Up");
        }
        let mut up: u32 = 0;
        for k in 0..ROW_MAX {
            up += if above[k] { recent[k] } else { 0 };
        }
        let pred = if filter == 1 { left } else if filter == 2 { up } else { 0 };
        let v = if on & !tag { (raw + pred) as u8 } else { p[i] };
        out[i] = v;
        for k in 0..ROW_MAX - 1 {
            recent[ROW_MAX - 1 - k] = recent[ROW_MAX - 2 - k];
        }
        recent[0] = v as u32;
        left = if tag { 0 } else { v as u32 };
        col = if col + 1 == stride { 0 } else { col + 1 };
    }
    out
}

/// Decode the rows of an XRef stream's inflated bytes and record every entry.
pub fn read_stream<let P: u32>(
    p: [u8; P],
    len: u32,
    shape: StreamShape,
    file_len: u32,
    mut entries: [u32; XREF_MAX],
    live: bool,
) -> [u32; XREF_MAX] {
    assert(!live | (shape.w_len == XW_MAX), "xref stream /W is not three widths");
    let w0 = shape.w[0];
    let w1 = shape.w[1];
    let w2 = shape.w[2];
    assert(!live | (w0 <= 1), "xref stream type field is wider than one byte");
    assert(!live | ((w1 <= 4) & (w2 <= 4)), "xref stream field is wider than four bytes");
    let width = w0 + w1 + w2;
    assert(!live | (width > 0), "xref stream rows are empty");
    let predicted = shape.predictor >= 10;
    assert(!live | predicted | (shape.predictor == 1), "xref stream predictor is not PNG");
    assert(!live | !predicted | (shape.columns == width), "xref stream predictor columns are not the row");
    let stride = width + predicted as u32;
    assert(!live | (stride <= ROW_MAX), "xref stream row is wider than the reader holds");
    assert(!live | (shape.index_len % 2 == 0), "xref stream /Index is not pairs");
    let mut firsts: [u32; SUBSECTIONS] = [0; SUBSECTIONS];
    let mut counts: [u32; SUBSECTIONS] = [0; SUBSECTIONS];
    let mut total: u32 = 0;
    for k in 0..SUBSECTIONS {
        if 2 * k < shape.index_len {
            firsts[k] = shape.index[2 * k];
            counts[k] = shape.index[2 * k + 1];
            total += counts[k];
        }
        assert(!live | (firsts[k] + counts[k] <= XREF_MAX), "xref stream index exceeds supported bounds");
    }
    assert(!live | (total <= XREF_MAX), "xref stream has more rows than the reader holds");
    assert(!live | (total * stride <= len), "xref stream is shorter than its index");
    // Padded so a live row's `ROW_MAX` reads never leave the array; a dead row reads offset zero.
    let decoded = unpredict(p, stride, predicted, live);
    let mut bytes: [u8; P + ROW_MAX] = [0; P + ROW_MAX];
    for i in 0..P {
        bytes[i] = decoded[i];
    }
    // Which field each column of a row belongs to, settled once.
    let mut is_type: [bool; ROW_MAX] = [false; ROW_MAX];
    let mut is_second: [bool; ROW_MAX] = [false; ROW_MAX];
    let mut is_third: [bool; ROW_MAX] = [false; ROW_MAX];
    for j in 0..ROW_MAX {
        is_type[j] = j < w0;
        is_second[j] = (j >= w0) & (j < w0 + w1);
        is_third[j] = (j >= w0 + w1) & (j < width);
    }
    for r in 0..XREF_MAX {
        let (on, num, _, _) = row(firsts, counts, r);
        let on = live & on;
        let base = if on { r * stride + predicted as u32 } else { 0 };
        let mut kind: u32 = 1;
        let mut f2: u32 = 0;
        let mut f3: u32 = 0;
        for j in 0..ROW_MAX {
            let b = bytes[base + j] as u32;
            if is_type[j] {
                kind = b;
            }
            if is_second[j] {
                f2 = f2 * 256 + b;
            }
            if is_third[j] {
                f3 = f3 * 256 + b;
            }
        }
        let offset = kind == 1;
        let member = kind == 2;
        assert(!on | (kind == 0) | offset | member, "xref stream entry has an unknown type");
        assert(!on | !offset | (f3 == 0), "active xref entry has nonzero generation");
        assert(!on | !offset | ((f2 > 0) & (f2 < file_len)), "active xref entry is outside the file");
        assert(!on | !member | ((f2 < XREF_MAX) & (f3 < 65536)), "object stream member is outside supported bounds");
        let value = if offset { f2 } else if member { IN_OBJSTM + f2 * 65536 + f3 } else { FREE };
        entries = place(entries, num, value, on, true);
    }
    entries
}

/// No witnessed header can substitute a prior definition, free object, embedded decoy or member.
pub fn assert_object(entries: [u32; XREF_MAX], num: u32, at: u32, live: bool) {
    assert(!live | (num < XREF_MAX), "object number exceeds supported xref bounds");
    let index = if num < XREF_MAX { num } else { 0 };
    let entry = entries[index];
    assert(!live | ((entry != 0) & (entry < IN_OBJSTM) & (entry == at)), "object is not the active xref definition");
}

/// The object is the `index`th member of object stream `stm_num`.
pub fn assert_member(entries: [u32; XREF_MAX], num: u32, stm_num: u32, index: u32, live: bool) {
    assert(!live | (num < XREF_MAX), "object number exceeds supported xref bounds");
    let i = if num < XREF_MAX { num } else { 0 };
    assert(!live | (entries[i] == IN_OBJSTM + stm_num * 65536 + index), "object is not the active xref definition");
}
