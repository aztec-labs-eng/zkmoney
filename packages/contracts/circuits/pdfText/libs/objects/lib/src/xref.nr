//! The authoritative active object offsets for the supported classic cross-reference profile.
//! One subsection starts at object zero, every live entry has generation zero, and the table is
//! immediately followed by the trailer. Incremental and stream cross-references fail closed.

use crate::bytes::DIGIT;
use crate::header::{keyword_at, number_at};
use crate::source::Source;

pub global XREF_MAX: u32 = 256;

fn eol<let N: u32>(src: Source<N>, at: u32) -> u32 {
    let cr = src.at(at) == 13;
    assert(src.at(at + cr as u32) == 10, "xref line requires LF or CRLF");
    at + 1 + cr as u32
}

fn decimal<let N: u32, let D: u32>(src: Source<N>, at: u32, live: bool) -> u32 {
    let mut out: u32 = 0;
    for i in 0..D {
        let c = src.at(at + i);
        assert(!live | DIGIT[c as u32], "xref entry is not decimal");
        out = out * 10 + if live & DIGIT[c as u32] { c as u32 - 48 } else { 0 };
    }
    out
}

/// Return active absolute offsets, subsection size and the exact start of `trailer`.
pub fn read<let N: u32>(src: Source<N>, at: u32, file_len: u32) -> ([u32; XREF_MAX], u32, u32) {
    keyword_at(src, at, "xref", true);
    let first = eol(src, at + 4);
    assert((src.at(first) == 48) & (src.at(first + 1) == 32), "xref must have one subsection beginning at zero");
    let (count, after) = number_at::<N, 3>(src, first + 2, true);
    assert((count > 1) & (count <= XREF_MAX), "xref object count exceeds supported bounds");
    let rows = eol(src, after);
    let end = rows + count * 20;
    assert(end + 8 <= src.len, "xref table runs outside its authenticated region");
    let mut offsets: [u32; XREF_MAX] = [0; XREF_MAX];
    for i in 0..XREF_MAX {
        let live = i < count;
        let pos = rows + i * 20;
        let offset = decimal::<N, 10>(src, pos, live);
        let generation = decimal::<N, 5>(src, pos + 11, live);
        let flag = src.at(pos + 17);
        let used = flag == 110;
        assert(!live | ((src.at(pos + 10) == 32) & (src.at(pos + 16) == 32)), "xref entry separators");
        assert(!live | used | (flag == 102), "xref entry has no status");
        assert(!live | ((src.at(pos + 18) == 32) | (src.at(pos + 18) == 13)), "xref entry line ending");
        assert(!live | (src.at(pos + 19) == 10), "xref entry line ending");
        assert(!live | !used | (generation == 0), "active xref entry has nonzero generation");
        assert(!live | (i != 0) | (!used & (generation == 65535)), "xref object zero must be free");
        assert(!live | !used | ((offset > 0) & (offset < file_len)), "active xref entry is outside the file");
        offsets[i] = if live & used { offset } else { 0 };
    }
    keyword_at(src, end, "trailer", true);
    (offsets, count, end)
}

/// No witnessed header can substitute a prior definition, free object, or embedded decoy.
pub fn assert_object(offsets: [u32; XREF_MAX], num: u32, at: u32, live: bool) {
    assert(!live | (num < XREF_MAX), "object number exceeds supported xref bounds");
    let index = if num < XREF_MAX { num } else { 0 };
    assert(!live | ((offsets[index] != 0) & (offsets[index] == at)), "object is not the active xref definition");
}
