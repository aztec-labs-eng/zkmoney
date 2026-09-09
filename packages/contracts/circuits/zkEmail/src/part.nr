//! Scope the classifier to one text part of the signed body.
//!
//! A real invoice is a MIME multipart: an attachment carries most of the bytes and the figures sit
//! in a text part that is transfer-encoded. The classifier reads bytes and decodes nothing, so
//! without this module it scans base64 and finds no number at all. Scoping is also what makes the
//! sweep affordable, because the part is a fraction of the body and the sweep is what the body
//! costs.
//!
//! What is proven is a string match, not a MIME parse. The boundary comes out of the signed
//! Content-Type field, so the signature fixes it, and the part's delimiters are matched literally
//! against it. A part that is itself a multipart declares the next boundary in its own headers,
//! which are equally signed, and one level of that is walked because it is the shape a forwarded
//! invoice has. The part's headers then say whether the content is text, how it is transfer
//! encoded, and what its characters are, each read at the field's first occurrence so all of them
//! are functions of the signed bytes rather than things the prover names.
//!
//! Where the content starts and ends is pinned the same way: the first blank line after the
//! delimiter, and the first delimiter after that, so neither end can be walked inward to hide
//! figures. WHICH part is read is the one genuine choice left. A message carrying two text parts
//! that name different totals therefore has two provable answers — the candidate set is complete
//! over the part that was read, not over the message. Closing that costs a delimiter sweep of the
//! whole signed body, which is the pass this module exists to avoid.

mod tests;

use crate::{HEADER_MAX_LEN, SIGNED_MAX_LEN};

/// RFC 2046 caps a boundary at 70 characters.
pub global BOUNDARY_MAX_LEN: u32 = 70;

/// Shortest boundary the part scan will work over. The closing-delimiter sweep matches on eight
/// boundary bytes, so a shorter one would let content that opens a line with `--` end the part.
global BOUNDARY_MIN_LEN: u32 = 8;

/// Longest part header block the type and encoding scan reads.
pub global PART_HEAD_MAX_LEN: u32 = 512;

/// Widest encoding of a window's worth of text: base64 spends four bytes on three and breaks lines
/// every 76 characters. A part longer than this cannot decode into `BODY_MAX_LEN` whatever it
/// holds.
global PART_ENCODED_MAX: u32 =
    (crate::BODY_MAX_LEN + 2) / 3 * 4 + (crate::BODY_MAX_LEN / 57 + 1) * 2;

/// Longest transfer-encoded part the scan reads. A part cannot outrun the body it sits in either,
/// so this is the tighter of the two bounds and raising `SIGNED_MAX_LEN` on its own does not move
/// it.
pub global PART_MAX_LEN: u32 = if PART_ENCODED_MAX < SIGNED_MAX_LEN {
    PART_ENCODED_MAX
} else {
    SIGNED_MAX_LEN
};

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
    /// The boundary this part declares, when it is itself a multipart.
    boundary: u32,
    boundary_found: bool,
}

/// Which delimiters the scan walks to reach the text part.
///
/// `outer` opens a part of the top-level multipart. When that part is itself a multipart, `head`
/// opens the text part inside it and `outer` is what proves the boundary it carries; otherwise the
/// two are the same offset.
struct Hint {
    outer: u32,
    head: u32,
}

/// The first text part of the signed body, decoded down to its transfer encoding.
pub fn text_part(
    header: BoundedVec<u8, HEADER_MAX_LEN>,
    body: BoundedVec<u8, SIGNED_MAX_LEN>,
) -> TextPart {
    let signed = signed_boundary(header.storage(), header.len());
    assert(signed.len() >= BOUNDARY_MIN_LEN, "MIME boundary is too short to scope a part");
    let store = body.storage();

    // Safety: a hint, and nothing below trusts it. Every byte it points at is matched against a
    // boundary the signature fixes and a header block the signature covers, so a wrong hint makes
    // the body unprovable rather than misread.
    let hint = unsafe { first_text_head(store, body.len(), signed.storage(), signed.len()) };

    // The outer part, against the boundary the top-level Content-Type declares.
    assert_opens(
        store,
        hint.outer,
        signed,
        "part does not open with the signed boundary",
    );
    let outer = read_head(store, hint.outer + 2 + signed.len());
    assert(outer.content != 0, "part headers have no blank line after them");

    // One level of nesting, which is what a forwarded invoice is: multipart/alternative inside
    // multipart/mixed, with the attachment beside it. The inner boundary is declared in the outer
    // part's own headers, and those are inside the body the signature covers. The inner delimiter
    // is only held to sit after the outer part opens, not before it closes — a delimiter carrying
    // that boundary anywhere else is still signed bytes, and MIME forbids it appearing there.
    let nested =
        outer.ct_found & matches_at(store, value_at(store, outer.ct), "multipart/".as_bytes());
    assert(!nested | outer.boundary_found, "nested multipart declares no boundary");
    let boundary = if nested {
        boundary_of(store, outer.boundary)
    } else {
        signed
    };
    assert(boundary.len() >= BOUNDARY_MIN_LEN, "MIME boundary is too short to scope a part");
    let head = if nested { hint.head } else { hint.outer };
    assert(!nested | (head >= outer.content), "nested part is outside the part that declares it");
    assert_opens(
        store,
        head,
        boundary,
        "part does not open with a declared boundary",
    );

    let part_head = read_head(store, head + 2 + boundary.len());
    assert(part_head.content != 0, "part headers have no blank line after them");

    // RFC 2045: a part with no Content-Type is text/plain, and an attachment always declares one,
    // so the default is safe to take.
    assert(is_text(store, part_head), "part is not a text part");

    TextPart {
        bytes: content(store, part_head.content, boundary),
        encoding: encoding_at(store, part_head),
        html: part_head.ct_found
            & matches_at(store, value_at(store, part_head.ct), "text/html".as_bytes()),
        utf8: part_head.charset_found & is_utf8(store, part_head.charset),
    }
}

/// The delimiter at `i`, on a line of its own, so a boundary quoted inside a line is not one.
fn assert_opens<let N: u32, let M: u32>(
    store: [u8; N],
    i: u32,
    boundary: BoundedVec<u8, BOUNDARY_MAX_LEN>,
    message: str<M>,
) {
    assert(starts_a_part(store, i, boundary.storage(), boundary.len()), message);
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
/// Scoped to that field, because a `boundary=` in a Subject is the sender's to write and a proof
/// scoped by it would read a part no reader sees. The field is taken at its first line-initial
/// occurrence, so the value is a function of the bytes `h=` covers rather than something the prover
/// points at.
fn signed_boundary(store: [u8; HEADER_MAX_LEN], len: u32) -> BoundedVec<u8, BOUNDARY_MAX_LEN> {
    let mut win: [u8; 14] = [0; 14];
    let mut found = false;
    let mut inside = false;
    let mut value: u32 = 0;

    for i in 0..HEADER_MAX_LEN {
        for k in 0..13 {
            win[13 - k] = win[12 - k];
        }
        win[0] = lower(store[i]);
        let live = i < len;

        // Relaxed canonicalisation unfolds a field onto one line, so the field ends at its own CRLF.
        if (win[0] == 13) | (win[0] == 10) {
            inside = false;
        }
        if inside & live & (pack_window::<14, 9>(win) == pack_str("boundary=")) & (value == 0) {
            value = i + 1;
        }
        // The needle ends at `i`, so a field name starts a line when the byte in front of it is the
        // LF of the CRLF before it, or when there is no byte in front of it at all.
        let opens = (pack_window::<14, 13>(win) == pack_str("content-type:"))
            & ((i == 12) | (win[13] == 10));
        if live & opens & !found {
            found = true;
            inside = true;
        }
    }
    assert(found, "the signed headers carry no Content-Type");
    assert(value != 0, "the signed headers declare no MIME boundary");
    boundary_of(store, value)
}

/// The boundary value at `value`, quoted or bare. Empty when there is nothing there, which is a
/// length the caller refuses rather than a failure here: both boundaries are read before either is
/// known to be the one in use.
fn boundary_of<let N: u32>(store: [u8; N], value: u32) -> BoundedVec<u8, BOUNDARY_MAX_LEN> {
    let quoted = at(store, value) == 34;
    let start = value + quoted as u32;

    let mut bytes: [u8; BOUNDARY_MAX_LEN] = [0; BOUNDARY_MAX_LEN];
    let mut len: u32 = 0;
    let mut running = true;
    for k in 0..BOUNDARY_MAX_LEN {
        let c = at(store, start + k);
        let ends = if quoted {
            c == 34
        } else {
            (c == 59) | (c == 32) | (c == 9)
        };
        running = running & !ends & (c != 13) & (c != 10) & (c != 0);
        bytes[k] = if running { c } else { 0 };
        len += running as u32;
    }
    BoundedVec::from_parts(bytes, len)
}

/// `--` then the boundary then CRLF, at `i`.
fn opens_at<let N: u32>(store: [u8; N], i: u32, edge: [u8; BOUNDARY_MAX_LEN], blen: u32) -> bool {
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
        boundary: 0,
        boundary_found: false,
    };
    let mut win: [u8; HEAD_WIN] = [0; HEAD_WIN];
    let mut in_type = false;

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
        // Both parameters belong to Content-Type, so the scan tracks whether it is still inside
        // that field: relaxed canonicalisation is not applied to a part's own headers, but a field
        // still ends at its line ending.
        let charset = pack_window::<HEAD_WIN, 8>(win) == pack_str("charset=");
        let boundary = pack_window::<HEAD_WIN, 9>(win) == pack_str("boundary=");
        if (win[0] == 13) | (win[0] == 10) {
            in_type = false;
        }

        if scanning & ct & !out.ct_found {
            out.ct_found = true;
            out.ct = after + k + 1;
            in_type = true;
        }
        if scanning & cte & !out.cte_found {
            out.cte_found = true;
            out.cte = after + k + 1;
        }
        if scanning & in_type & charset & !out.charset_found {
            out.charset_found = true;
            out.charset = after + k + 1;
        }
        if scanning & in_type & boundary & !out.boundary_found {
            out.boundary_found = true;
            out.boundary = after + k + 1;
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
    boundary: BoundedVec<u8, BOUNDARY_MAX_LEN>,
) -> BoundedVec<u8, PART_MAX_LEN> {
    let edge = boundary.storage();
    let blen = boundary.len();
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

/// The delimiters that reach the first text part, one level of nesting deep.
unconstrained fn first_text_head(
    store: [u8; SIGNED_MAX_LEN],
    len: u32,
    edge: [u8; BOUNDARY_MAX_LEN],
    blen: u32,
) -> Hint {
    let mut hint = Hint { outer: 0, head: 0 };
    let mut found = false;
    for i in 0..SIGNED_MAX_LEN {
        if !found & (i < len) & starts_a_part(store, i, edge, blen) {
            let head = read_head(store, i + 2 + blen);
            if head.content != 0 {
                if is_text(store, head) {
                    found = true;
                    hint = Hint { outer: i, head: i };
                } else if head.boundary_found
                    & matches_at(store, value_at(store, head.ct), "multipart/".as_bytes()) {
                    let inner = boundary_of(store, head.boundary);
                    let (inner_found, inner_head) =
                        first_inner_head(store, len, head.content, inner.storage(), inner.len());
                    if inner_found {
                        found = true;
                        hint = Hint { outer: i, head: inner_head };
                    }
                }
            }
        }
    }
    hint
}

/// The first text part after `from`, against a boundary an enclosing part declared.
unconstrained fn first_inner_head(
    store: [u8; SIGNED_MAX_LEN],
    len: u32,
    from: u32,
    edge: [u8; BOUNDARY_MAX_LEN],
    blen: u32,
) -> (bool, u32) {
    let mut head: u32 = 0;
    let mut found = false;
    for i in 0..SIGNED_MAX_LEN {
        if !found & (i >= from) & (i < len) & starts_a_part(store, i, edge, blen) {
            let inner = read_head(store, i + 2 + blen);
            if (inner.content != 0) & is_text(store, inner) {
                found = true;
                head = i;
            }
        }
    }
    (found, head)
}

/// A delimiter for `edge` at `i`, on a line of its own.
fn starts_a_part<let N: u32>(
    store: [u8; N],
    i: u32,
    edge: [u8; BOUNDARY_MAX_LEN],
    blen: u32,
) -> bool {
    let before = if i >= 2 { i - 2 } else { 0 };
    let line = (i == 0) | ((at(store, before) == 13) & (at(store, before + 1) == 10));
    line & opens_at(store, i, edge, blen)
}

/// The part's Content-Type is text, or absent and therefore text/plain.
fn is_text(store: [u8; SIGNED_MAX_LEN], head: PartHead) -> bool {
    !head.ct_found | matches_at(store, value_at(store, head.ct), "text/".as_bytes())
}
