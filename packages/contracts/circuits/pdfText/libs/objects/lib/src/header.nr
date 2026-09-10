//! Where an object's bytes are: `<num> <gen> obj` at a witnessed offset, and a stream's data.
//!
//! The offset is a hint. What pins it is the header: a read at an offset holding some other
//! object's header names the wrong number and has no proof, and the byte before the header has to
//! be white space so `12 0 obj` cannot be read from its second digit as object 2. What the header
//! does not pin is WHICH definition of a number this is when the file holds several: an
//! incremental update or an embedded PDF's decoy. Walking the cross-reference chain would, and
//! the lane's README says what that costs.

use crate::bytes::{digits, SPACE};
use crate::source::Source;

/// Bytes a header read looks at: two numbers, two separators, `obj`.
global HEADER_WINDOW: u32 = 24;
global NUM_DIGITS_MAX: u32 = 8;
global GEN_DIGITS_MAX: u32 = 5;

/// Assert `<num> <gen> obj` sits at `at` and return the offset of the body's first byte.
pub fn object_at<let N: u32>(src: Source<N>, at: u32, num: u32, live: bool) -> u32 {
    let before = if at == 0 { 32 } else { src.at(at - 1) };
    assert(!live | SPACE[before as u32], "object header does not start a token");
    let w: [u8; HEADER_WINDOW + 1] = src.window(at);
    let (n, n_len) = digits::<HEADER_WINDOW + 1, NUM_DIGITS_MAX>(w, 0, live);
    assert(!live | ((n == num) & (n_len > 0)), "object header names another object");
    let sep = w[n_len];
    assert(!live | SPACE[sep as u32], "object header number is not followed by white space");
    let (_, g_len) = digits::<HEADER_WINDOW + 1, GEN_DIGITS_MAX>(w, n_len + 1, live);
    assert(!live | (g_len > 0), "object header has no generation");
    let k = n_len + 1 + g_len;
    let keyword = (w[k] == 32) & (w[k + 1] == 111) & (w[k + 2] == 98) & (w[k + 3] == 106);
    assert(!live | keyword, "object header does not say obj");
    let after = w[k + 4];
    assert(!live | (SPACE[after as u32] | (after == 60) | (after == 91)), "obj is not a token");
    at + k + 4
}

/// Where a stream's data starts: `stream` after the dictionary, then CRLF or LF.
///
/// `ws` white-space bytes may sit between `>>` and `stream`; `eol` is one or two. Both are hints
/// checked byte for byte.
pub fn stream_data_at<let N: u32>(src: Source<N>, dict_end: u32, ws: u32, eol: u32, live: bool) -> u32 {
    assert(!live | (ws <= 2), "too much white space before stream");
    assert(!live | ((eol == 1) | (eol == 2)), "stream keyword ends in neither LF nor CRLF");
    let w: [u8; 12] = src.window(dict_end);
    for i in 0..2 {
        assert(!live | (i >= ws) | SPACE[w[i] as u32], "byte before stream is not white space");
    }
    let s = ws;
    let keyword = (w[s] == 115)
        & (w[s + 1] == 116)
        & (w[s + 2] == 114)
        & (w[s + 3] == 101)
        & (w[s + 4] == 97)
        & (w[s + 5] == 109);
    assert(!live | keyword, "dictionary is not followed by stream");
    let e = s + 6;
    let ends = if eol == 2 {
        (w[e] == 13) & (w[e + 1] == 10)
    } else {
        w[e] == 10
    };
    assert(!live | ends, "stream keyword is not followed by its end of line");
    dict_end + ws + 6 + eol
}

/// Assert `endstream` follows the data, after up to two end-of-line bytes.
pub fn endstream_at<let N: u32>(src: Source<N>, data_end: u32, pad: u32, live: bool) {
    assert(!live | (pad <= 2), "too much white space before endstream");
    let w: [u8; 12] = src.window(data_end);
    for i in 0..2 {
        assert(!live | (i >= pad) | SPACE[w[i] as u32], "byte before endstream is not white space");
    }
    let s = pad;
    let keyword = (w[s] == 101)
        & (w[s + 1] == 110)
        & (w[s + 2] == 100)
        & (w[s + 3] == 115)
        & (w[s + 4] == 116)
        & (w[s + 5] == 114)
        & (w[s + 6] == 101)
        & (w[s + 7] == 97)
        & (w[s + 8] == 109);
    assert(!live | keyword, "stream data is not followed by endstream");
}

/// Assert `keyword` (`K` bytes) sits at `at`, standing on its own.
pub fn keyword_at<let N: u32, let K: u32>(src: Source<N>, at: u32, keyword: str<K>, live: bool) {
    let w: [u8; K + 1] = src.window(at);
    let k = keyword.as_bytes();
    let mut same = true;
    for i in 0..K {
        same = same & (w[i] == k[i]);
    }
    assert(!live | same, "keyword is not at the offset stated");
    assert(!live | SPACE[w[K] as u32], "keyword does not stand alone");
}

/// The number written at `at`, up to `MAX` digits, and the offset past it.
pub fn number_at<let N: u32, let MAX: u32>(src: Source<N>, at: u32, live: bool) -> (u32, u32) {
    let w: [u8; MAX + 1] = src.window(at);
    let (n, len) = digits::<MAX + 1, MAX>(w, 0, live);
    assert(!live | (len > 0), "no number at the offset stated");
    (n, at + len)
}
