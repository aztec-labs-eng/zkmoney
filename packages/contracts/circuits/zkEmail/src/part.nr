//! Scope the classifier to one text part of the signed body.
//!
//! A real invoice is a MIME multipart: an attachment carries most of the bytes and the figures sit
//! in a text part that is transfer-encoded. The classifier reads bytes and decodes nothing, so
//! without this module it scans base64 and finds no number at all. Scoping is also what makes the
//! sweep affordable, because the part is a fraction of the body and the sweep is what the body
//! costs.
//!
//! What is proven here is a string match, not a MIME parse. The boundary comes out of the signed
//! Content-Type header, so the signature fixes it; the part's delimiters are then matched literally
//! in the signed body. The part's own headers are read for the two facts the decoder needs — the
//! content is text, and how it is encoded — and both are taken from the FIRST matching field, so
//! they are functions of the signed bytes rather than things the prover names.
//!
//! `start` and `end` are pinned the same way: `start` is the first blank line after the delimiter
//! and `end` is the first following delimiter, so neither can be walked forward to hide figures
//! from the scan. `head` is the one genuine choice left. A message carrying two text parts that
//! name different totals therefore has two provable answers — the classifier's completeness holds
//! over the part it read, not over the message. Closing that costs a delimiter sweep of the whole
//! signed body, which is the pass this module exists to avoid; until a message is seen that needs
//! it, the narrower claim is the one the escrow gets.

mod tests;

use crate::{HEADER_MAX_LEN, SIGNED_MAX_LEN};

/// RFC 2046 caps a boundary at 70 characters.
pub global BOUNDARY_MAX_LEN: u32 = 70;

/// Shortest boundary the part scan will work over. The closing-delimiter sweep matches on eight
/// boundary bytes, so a shorter one would let content that opens a line with `--` end the part.
global BOUNDARY_MIN_LEN: u32 = 8;

/// Longest part header block the type and encoding scan reads.
pub global PART_HEAD_MAX_LEN: u32 = 512;

/// Longest transfer-encoded part the decoder accepts. A part cannot outrun the body it sits in, so
/// raising `SIGNED_MAX_LEN` alone raises this; the decoded text is bounded separately, by
/// `BODY_MAX_LEN`, and base64 spends four bytes on three.
pub global PART_MAX_LEN: u32 = SIGNED_MAX_LEN;

pub global ENC_IDENTITY: u8 = 0;
pub global ENC_BASE64: u8 = 1;
pub global ENC_QUOTED_PRINTABLE: u8 = 2;

/// One text part of the signed body, still encoded, with what `decode` needs to read it.
pub struct TextPart {
    pub bytes: BoundedVec<u8, PART_MAX_LEN>,
    pub encoding: u8,
    /// Content-Type is text/html, so character entities are markup rather than literal text.
    pub html: bool,
    /// charset is UTF-8, so multi-byte sequences fold to one byte per character.
    pub utf8: bool,
}

/// Where a part's header block puts the fields the decoder reads. Offsets are absolute.
struct PartHead {
    /// First content byte: one past the blank line that ends the headers.
    content: u32,
    ct: u32,
    ct_found: bool,
    cte: u32,
    cte_found: bool,
    charset: u32,
    charset_found: bool,
}

/// The first text part of the signed body, decoded down to its transfer encoding.
pub fn text_part(
    header: BoundedVec<u8, HEADER_MAX_LEN>,
    body: BoundedVec<u8, SIGNED_MAX_LEN>,
) -> TextPart {
    let boundary = boundary_in(header);
    let blen = boundary.len();
    let edge = boundary.storage();
    let store = body.storage();

    // Safety: a hint, and nothing below trusts it. Every byte it points at is matched against the
    // signed boundary and the signed header block, so a wrong head makes the body unprovable
    // rather than misread.
    let head = unsafe { first_text_head(store, body.len(), edge, blen) };

    assert(opens_at(store, head, edge, blen), "part does not open with the signed boundary");
    // The delimiter is at the body's first byte or on a line of its own, so a boundary quoted
    // inside a line is not one.
    let before = if head >= 2 { head - 2 } else { 0 };
    assert(
        (head == 0) | ((at(store, before) == 13) & (at(store, before + 1) == 10)),
        "part delimiter is not at the start of a line",
    );

    let after = head + 2 + blen;
    let part_head = read_head(store, after);
    assert(part_head.content != 0, "part headers have no blank line after them");

    let text = if part_head.ct_found {
        matches_at(store, value_at(store, part_head.ct), "text/".as_bytes())
    } else {
        // RFC 2045: a part with no Content-Type is text/plain, and an attachment always declares
        // one, so the default is safe to take.
        true
    };
    assert(text, "part is not a text part");

    TextPart {
        bytes: content(store, part_head.content, edge, blen),
        encoding: encoding_at(store, part_head),
        html: part_head.ct_found
            & matches_at(store, value_at(store, part_head.ct), "text/html".as_bytes()),
        utf8: part_head.charset_found & is_utf8(store, part_head.charset),
    }
}

// ---------------------------------------------------------------------------------------------
// bytes
// ---------------------------------------------------------------------------------------------

/// `store[i]`, zero past the end. Every index here is a witness, so the bound is a comparison
/// rather than something the compiler folds away.
fn at<let N: u32>(store: [u8; N], i: u32) -> u8 {
    let v = store[if i < N { i } else { 0 }];
    if i < N {
        v
    } else {
        0
    }
}

fn lower(c: u8) -> u8 {
    if (c >= 65) & (c <= 90) {
        c + 32
    } else {
        c
    }
}

fn pack_str<let N: u32>(s: str<N>) -> Field {
    let b = s.as_bytes();
    let mut p: Field = 0;
    for i in 0..N {
        p = p * 256 + b[i] as Field;
    }
    p
}

/// The window's last `N` bytes packed big-endian. `win[0]` is the byte just read, so the packing
/// runs backwards to put the oldest byte in the high position.
fn pack_window<let W: u32, let N: u32>(win: [u8; W]) -> Field {
    let mut p: Field = 0;
    for k in 0..N {
        p = p * 256 + win[N - 1 - k] as Field;
    }
    p
}

/// `store[i..]` opens with `needle`, lowercased.
fn matches_at<let N: u32, let M: u32>(store: [u8; N], i: u32, needle: [u8; M]) -> bool {
    let mut ok = true;
    for k in 0..M {
        ok = ok & (lower(at(store, i + k)) == needle[k]);
    }
    ok
}

// ---------------------------------------------------------------------------------------------
// boundary
// ---------------------------------------------------------------------------------------------

/// The boundary the signed Content-Type declares.
///
/// Anchored to the first `content-type:` field and abandoned at that field's end, so a `boundary=`
/// written into another signed field cannot stand in for it. The Subject is the sender's to write,
/// and a boundary taken from it would scope the proof to a different part than the reader sees.
///
/// First rather than witnessed, so the value is a function of the bytes `h=` covers; a message
/// whose top-level Content-Type is not signed has no boundary here and no proof.
fn boundary_in(header: BoundedVec<u8, HEADER_MAX_LEN>) -> BoundedVec<u8, BOUNDARY_MAX_LEN> {
    let store = header.storage();
    let len = header.len();

    // A field name only counts at the start of a line, so a Content-Type named inside another
    // field's value is not one.
    let mut ct: u32 = 0;
    let mut ct_found = false;
    for i in 0..HEADER_MAX_LEN {
        let opens = if i < 2 {
            i == 0
        } else {
            (at(store, i - 2) == 13) & (at(store, i - 1) == 10)
        };
        let hit =
            opens & (i < len) & !ct_found & matches_at(store, i, "content-type:".as_bytes());
        if hit {
            ct_found = true;
            ct = i;
        }
    }
    assert(ct_found, "the signed headers carry no Content-Type");

    let mut win: [u8; 9] = [0; 9];
    let mut found = false;
    let mut value: u32 = 0;
    let mut inside = false;
    for i in 0..HEADER_MAX_LEN {
        for k in 0..8 {
            win[8 - k] = win[7 - k];
        }
        win[0] = lower(store[i]);
        inside = inside | (i == ct);
        let hit = inside & (pack_window::<9, 9>(win) == pack_str("boundary=")) & (i < len) & !found;
        if hit {
            found = true;
            value = i + 1;
        }
        // The field ends at the first CRLF no folding whitespace continues.
        let breaks = (at(store, i) == 13) & (at(store, i + 1) == 10);
        let folds = (at(store, i + 2) == 32) | (at(store, i + 2) == 9);
        inside = inside & !(breaks & !folds);
    }
    assert(found, "the signed Content-Type declares no MIME boundary");

    let quoted = at(store, value) == 34;
    let start = value + quoted as u32;
    let mut bytes: [u8; BOUNDARY_MAX_LEN] = [0; BOUNDARY_MAX_LEN];
    let mut blen: u32 = 0;
    let mut running = true;
    for k in 0..BOUNDARY_MAX_LEN {
        let c = at(store, start + k);
        let ends = if quoted {
            c == 34
        } else {
            (c == 59) | (c == 32) | (c == 9)
        };
        running = running & !ends & (c != 13) & (c != 10) & (c != 0) & (start + k < len);
        bytes[k] = if running { c } else { 0 };
        blen += running as u32;
    }
    assert(blen >= BOUNDARY_MIN_LEN, "MIME boundary is too short to scope a part");
    BoundedVec::from_parts(bytes, blen)
}

/// `--` then the boundary then CRLF, at `i`.
fn opens_at(store: [u8; SIGNED_MAX_LEN], i: u32, edge: [u8; BOUNDARY_MAX_LEN], blen: u32) -> bool {
    let mut ok = (at(store, i) == 45) & (at(store, i + 1) == 45);
    for k in 0..BOUNDARY_MAX_LEN {
        ok = ok & ((k >= blen) | (at(store, i + 2 + k) == edge[k]));
    }
    ok & (at(store, i + 2 + blen) == 13) & (at(store, i + 3 + blen) == 10)
}

// ---------------------------------------------------------------------------------------------
// part headers
// ---------------------------------------------------------------------------------------------

/// Longest field name the header scan matches, plus the byte in front of it that proves the name
/// opens a line ("content-transfer-encoding:").
global HEAD_WIN: u32 = 27;

/// Read a part's header block, starting at the CRLF that ends its delimiter line.
///
/// Every field is taken at its first occurrence and only before the blank line, so a Content-Type
/// written into the part's own content decides nothing. A part with no headers at all is the
/// degenerate case and falls out: the delimiter's CRLF and the blank line are adjacent, so the
/// blank line is found at once and no field is.
fn read_head(store: [u8; SIGNED_MAX_LEN], after: u32) -> PartHead {
    let mut out = PartHead {
        content: 0,
        ct: 0,
        ct_found: false,
        cte: 0,
        cte_found: false,
        charset: 0,
        charset_found: false,
    };
    let mut win: [u8; HEAD_WIN] = [0; HEAD_WIN];

    for k in 0..PART_HEAD_MAX_LEN {
        for j in 0..(HEAD_WIN - 1) {
            win[HEAD_WIN - 1 - j] = win[HEAD_WIN - 2 - j];
        }
        win[0] = lower(at(store, after + k));

        let scanning = out.content == 0;
        // A field name starts a line, so the byte in front of the match is the LF of the CRLF
        // before it.
        let ct = (pack_window::<HEAD_WIN, 13>(win) == pack_str("content-type:")) & (win[13] == 10);
        let cte = (pack_window::<HEAD_WIN, 26>(win) == pack_str("content-transfer-encoding:"))
            & (win[26] == 10);
        let charset = pack_window::<HEAD_WIN, 8>(win) == pack_str("charset=");

        if scanning & ct & !out.ct_found {
            out.ct_found = true;
            out.ct = after + k + 1;
        }
        if scanning & cte & !out.cte_found {
            out.cte_found = true;
            out.cte = after + k + 1;
        }
        if scanning & charset & !out.charset_found {
            out.charset_found = true;
            out.charset = after + k + 1;
        }
        // CRLFCRLF: the last field's line ending and the blank line that closes the block.
        if scanning & (pack_window::<HEAD_WIN, 4>(win) == 0x0d0a0d0a) {
            out.content = after + k + 1;
        }
    }
    out
}

/// A field value's first byte, past the space a part header writes after its colon.
fn value_at(store: [u8; SIGNED_MAX_LEN], colon: u32) -> u32 {
    let mut i = colon;
    for _ in 0..2 {
        let c = at(store, i);
        i += ((c == 32) | (c == 9)) as u32;
    }
    i
}

/// The transfer encoding the part declares. Absent is 7bit, which is no encoding at all; anything
/// the decoder does not implement has no proof rather than a body read under the wrong table.
fn encoding_at(store: [u8; SIGNED_MAX_LEN], head: PartHead) -> u8 {
    let value = value_at(store, head.cte);
    let base64 = matches_at(store, value, "base64".as_bytes());
    let quoted = matches_at(store, value, "quoted-printable".as_bytes());
    let plain = matches_at(store, value, "7bit".as_bytes())
        | matches_at(store, value, "8bit".as_bytes())
        | matches_at(store, value, "binary".as_bytes());
    assert(
        !head.cte_found | base64 | quoted | plain,
        "part carries a transfer encoding the decoder does not implement",
    );

    if head.cte_found & base64 {
        ENC_BASE64
    } else if head.cte_found & quoted {
        ENC_QUOTED_PRINTABLE
    } else {
        ENC_IDENTITY
    }
}

fn is_utf8(store: [u8; SIGNED_MAX_LEN], charset: u32) -> bool {
    let value = charset + (at(store, charset) == 34) as u32;
    matches_at(store, value, "utf-8".as_bytes()) | matches_at(store, value, "utf8".as_bytes())
}

// ---------------------------------------------------------------------------------------------
// content
// ---------------------------------------------------------------------------------------------

/// The part's content, from its first byte to the delimiter that closes it.
///
/// The closing delimiter is the first CRLF `--` carrying eight bytes of the signed boundary, and
/// the whole boundary is then matched there, so the end cannot be pulled in to hide figures. A
/// part whose content itself opens a line with the boundary's first eight bytes fails the second
/// check and has no proof, which is the safe direction.
fn content(
    store: [u8; SIGNED_MAX_LEN],
    start: u32,
    edge: [u8; BOUNDARY_MAX_LEN],
    blen: u32,
) -> BoundedVec<u8, PART_MAX_LEN> {
    let mut needle: Field = 0x0d0a2d2d; // CRLF "--"
    for k in 0..BOUNDARY_MIN_LEN {
        needle = needle * 256 + edge[k] as Field;
    }
    let width = 4 + BOUNDARY_MIN_LEN;

    let mut bytes: [u8; PART_MAX_LEN] = [0; PART_MAX_LEN];
    let mut win: [u8; 12] = [0; 12];
    let mut len: u32 = 0;
    let mut ended = false;
    for k in 0..PART_MAX_LEN {
        let c = at(store, start + k);
        for j in 0..(12 - 1) {
            win[12 - 1 - j] = win[12 - 2 - j];
        }
        win[0] = c;
        bytes[k] = c;
        // The needle ends at `k`, so the content ends where it starts.
        if !ended & (k + 1 >= width) & (pack_window::<12, 12>(win) == needle) {
            ended = true;
            len = k + 1 - width;
        }
    }
    assert(ended, "part has no closing delimiter within PART_MAX_LEN");

    let close = start + len;
    let mut closes = true;
    for k in 0..BOUNDARY_MAX_LEN {
        closes = closes & ((k >= blen) | (at(store, close + 4 + k) == edge[k]));
    }
    assert(closes, "closing delimiter is not the signed boundary");

    // Past the end the array still holds the delimiter and whatever follows it. Zeroing licenses
    // the decoder to walk the whole array, the way `body::seal` licenses the classifier's sweep.
    for k in 0..PART_MAX_LEN {
        if k >= len {
            bytes[k] = 0;
        }
    }
    BoundedVec::from_parts(bytes, len)
}

// ---------------------------------------------------------------------------------------------
// hint
// ---------------------------------------------------------------------------------------------

/// The first delimiter in the body whose part declares a text Content-Type.
unconstrained fn first_text_head(
    store: [u8; SIGNED_MAX_LEN],
    len: u32,
    edge: [u8; BOUNDARY_MAX_LEN],
    blen: u32,
) -> u32 {
    let mut head: u32 = 0;
    let mut found = false;
    for i in 0..SIGNED_MAX_LEN {
        if !found & (i < len) {
            let before = if i >= 2 { i - 2 } else { 0 };
            let line = (i == 0) | ((at(store, before) == 13) & (at(store, before + 1) == 10));
            if line & opens_at(store, i, edge, blen) {
                let part_head = read_head(store, i + 2 + blen);
                let text = !part_head.ct_found
                    | matches_at(store, value_at(store, part_head.ct), "text/".as_bytes());
                if (part_head.content != 0) & text {
                    found = true;
                    head = i;
                }
            }
        }
    }
    head
}
