//! Streaming MIME transport grammar. It authenticates structure, not economic claims about covers.
//!
//! A boundary is held as three field limbs of 24 bytes rather than a byte array: a byte array in
//! the per-byte state is merged through every conditional on every byte, which is what made a
//! leaf 15M gates. A delimiter candidate is packed the same way as it is read, so matching a
//! boundary is a limb comparison at its length and never an indexed byte read.
use poseidon::poseidon2::Poseidon2;

pub global MAX_DEPTH: u32 = 3;
pub global MAX_PARTS: u32 = 16;
pub global BOUNDARY_BYTES: u32 = 70;
pub global LIMB_BYTES: u32 = 24;
pub global LIMBS: u32 = 3;
pub global HEADER_BYTES: u32 = 16384;
pub global HEADER_LINES: u32 = 64;
pub global MIME_STATE_TAG: Field = 0x6d696d657634;
pub global STATE_FIELDS: u32 = 54;
pub global BODY: u8 = 0;
pub global HEADERS: u8 = 1;
pub global DONE: u8 = 2;

/// Header mode: line 0=start,1=name,2=value,3=CR,4=after LF (fold or next header).
/// kind 0=other,1=Content-Type,2=Content-Transfer-Encoding,3=Content-Disposition.
/// value_phase:0=leading,1=main token,2=after main,3=parameter start,4=parameter name,
/// 5=after name,6=before value,7=token value,8=quoted value,9=quoted escape,10=after value.
/// media:0=opaque leaf,1=multipart/mixed,2=multipart/alternative,3=application/pdf.
/// encoding:0=absent,1=7bit,2=8bit,3=binary,4=base64,5=quoted-printable.
#[derive(Eq)]
pub struct HeaderState {
    pub line: u8,
    pub blank: bool,
    pub line_len: u32,
    pub bytes: u32,
    pub count: u32,
    pub name: Field,
    pub name_len: u32,
    pub kind: u8,
    pub seen: u8,
    pub value_phase: u8,
    pub word: Field,
    pub word_len: u32,
    pub major: Field,
    pub major_len: u32,
    pub media: u8,
    pub encoding: u8,
    pub param_boundary: bool,
    pub has_boundary: bool,
    pub limbs: [Field; LIMBS],
    pub boundary_len: u32,
    pub boundary_last: u8,
}

/// line_phase:0=start,1=first '-',2=delimiter candidate,3=ordinary body line.
/// match state per active boundary:0=dead,1=candidate,2=exact open,
/// 3=first closing '-',4=exact close,5=open+LWSP,6=close+LWSP.
#[derive(Eq)]
pub struct MimeState {
    pub mode: u8,
    pub depth: u32,
    pub parts: u32,
    pub pdf_count: u32,
    pub pdf_active: bool,
    pub limbs: [[Field; LIMBS]; MAX_DEPTH],
    pub boundary_lens: [u32; MAX_DEPTH],
    pub children: [u32; MAX_DEPTH],
    pub line_phase: u8,
    pub line_start: u32,
    pub line_pos: u32,
    pub line_limbs: [Field; LIMBS],
    pub matches: [u8; MAX_DEPTH],
    pub cr: bool,
    pub header: HeaderState,
}

pub fn empty_header() -> HeaderState {
    HeaderState { line: 0, blank: false, line_len: 0, bytes: 0, count: 0, name: 0, name_len: 0,
        kind: 0, seen: 0, value_phase: 0, word: 0, word_len: 0, major: 0, major_len: 0,
        media: 0, encoding: 0, param_boundary: false, has_boundary: false,
        limbs: [0; LIMBS], boundary_len: 0, boundary_last: 0 }
}

/// Byte `c` appended at position `at` of a packed boundary.
pub fn pack(mut limbs: [Field; LIMBS], at: u32, c: u8) -> [Field; LIMBS] {
    let q = (at >= LIMB_BYTES) as u32 + (at >= 2 * LIMB_BYTES) as u32;
    for k in 0..LIMBS { if k == q { limbs[k] = limbs[k] * 256 + c as Field; } }
    limbs
}

/// The packed boundary as bytes again, for a check that commits to the bytes the leaf was handed.
pub fn unpack(limbs: [Field; LIMBS], len: u32) -> [u8; BOUNDARY_BYTES] {
    let mut out = [0; BOUNDARY_BYTES];
    for k in 0..LIMBS {
        let from = k * LIMB_BYTES;
        let held = if len <= from { 0 } else if len >= from + LIMB_BYTES { LIMB_BYTES } else { len - from };
        let bytes: [u8; LIMB_BYTES] = limbs[k].to_be_bytes();
        for j in 0..LIMB_BYTES {
            if (j < held) & (from + j < BOUNDARY_BYTES) { out[from + j] = bytes[LIMB_BYTES - held + j]; }
        }
    }
    out
}

/// bit 0 token, bit 1 boundary character, bit 2 linear whitespace. One table read classifies a byte.
comptime fn build_class() -> [u8; 256] {
    let mut t = [0; 256];
    for i in 0..256 {
        let c = i as u8;
        let mut f: u8 = 0;
        if (c > 32) & (c < 127) & (c != 40) & (c != 41) & (c != 60) & (c != 62) & (c != 64)
            & (c != 44) & (c != 59) & (c != 58) & (c != 92) & (c != 34) & (c != 47)
            & (c != 91) & (c != 93) & (c != 63) & (c != 61) { f |= 1; }
        if ((c >= 65) & (c <= 90)) | ((c >= 97) & (c <= 122)) | ((c >= 48) & (c <= 57))
            | (c == 39) | (c == 40) | (c == 41) | (c == 43) | (c == 95) | (c == 44)
            | (c == 45) | (c == 46) | (c == 47) | (c == 58) | (c == 61) | (c == 63) | (c == 32) { f |= 2; }
        if (c == 32) | (c == 9) { f |= 4; }
        t[i] = f;
    }
    t
}
global CLASS: [u8; 256] = comptime { build_class() };
fn class(c: u8) -> u8 { CLASS[c as u32] }
pub fn lower(c: u8) -> u8 { if (c >= 65) & (c <= 90) { c + 32 } else { c } }
pub fn boundary_char(c: u8) -> bool { (class(c) & 2) != 0 }
fn wsp(c: u8) -> bool { (class(c) & 4) != 0 }
fn token(c: u8) -> bool { (class(c) & 1) != 0 }
fn word<let N: u32>(s: str<N>) -> Field {
    let mut out: Field = 0;
    for c in s.as_bytes() { out = out * 256 + c as Field; }
    out
}
fn add_word(mut h: HeaderState, c: u8) -> HeaderState {
    assert(h.word_len < 31, "MIME structural token exceeds 31 bytes");
    h.word = h.word * 256 + lower(c) as Field; h.word_len += 1; h
}
fn finish_main(mut h: HeaderState) -> HeaderState {
    assert(h.word_len != 0, "MIME structural header has no value");
    if h.kind == 1 {
        assert(h.major_len != 0, "MIME Content-Type has no media slash");
        if h.major == word("multipart") {
            assert((h.word == word("mixed")) | (h.word == word("alternative")), "unsupported multipart subtype");
            h.media = if h.word == word("mixed") { 1 } else { 2 };
        } else {
            assert(h.major != word("message"), "embedded message MIME parts are unsupported");
            h.media = if (h.major == word("application")) & (h.word == word("pdf")) { 3 } else { 0 };
        }
    }
    if h.kind == 2 {
        h.encoding = if h.word == word("7bit") { 1 } else if h.word == word("8bit") { 2 }
            else if h.word == word("binary") { 3 } else if h.word == word("base64") { 4 }
            else if h.word == word("quoted-printable") { 5 } else { 0 };
        assert(h.encoding != 0, "unsupported MIME transfer encoding");
    }
    h.value_phase = 2; h
}
fn select_parameter(mut h: HeaderState) -> HeaderState {
    assert(h.word_len != 0, "MIME parameter has no name");
    h.param_boundary = (h.kind == 1) & (h.word == word("boundary"));
    assert(!h.param_boundary | !h.has_boundary, "duplicate MIME boundary parameter");
    h.value_phase = 6; h
}
fn parameter_byte(mut h: HeaderState, c: u8) -> HeaderState {
    if h.param_boundary {
        assert(boundary_char(c), "unsupported MIME boundary character");
        assert(h.boundary_len < BOUNDARY_BYTES, "MIME boundary exceeds 70 bytes");
        h.limbs = pack(h.limbs, h.boundary_len, c); h.boundary_len += 1; h.boundary_last = c;
    }
    h
}
fn finish_parameter(mut h: HeaderState) -> HeaderState {
    if h.param_boundary {
        assert(h.boundary_len != 0, "MIME boundary is empty");
        assert(h.boundary_last != 32, "MIME boundary ends with whitespace");
        h.has_boundary = true;
    }
    h.value_phase = 10; h
}
fn value_step(mut h: HeaderState, c: u8) -> HeaderState {
    assert(wsp(c) | ((c >= 32) & (c != 127)), "invalid MIME header value byte");
    if h.kind == 0 { h } else {
        let p = h.value_phase;
        if p == 0 {
            if !wsp(c) { assert(token(c), "invalid MIME main token"); h = add_word(h, c); h.value_phase = 1; }
        } else if p == 1 {
            if (h.kind == 1) & (c == 47) {
                assert((h.major_len == 0) & (h.word_len != 0), "invalid MIME media slash");
                h.major = h.word; h.major_len = h.word_len; h.word = 0; h.word_len = 0;
            } else if token(c) { h = add_word(h, c); }
            else {
                assert(wsp(c) | ((c == 59) & (h.kind != 2)), "invalid MIME main token suffix");
                h = finish_main(h); if c == 59 { h.value_phase = 3; }
            }
        } else if p == 2 {
            assert(wsp(c) | ((c == 59) & (h.kind != 2)), "invalid MIME header suffix");
            if c == 59 { h.value_phase = 3; }
        } else if p == 3 {
            if !wsp(c) { assert(token(c), "invalid MIME parameter name"); h.word = 0; h.word_len = 0; h = add_word(h, c); h.value_phase = 4; }
        } else if p == 4 {
            if token(c) {
                assert(!((h.kind == 1) & (h.word == word("boundary")) & (c == 42)), "extended MIME boundary parameters are unsupported");
                h = add_word(h, c);
            }
            else if c == 61 { h = select_parameter(h); }
            else { assert(wsp(c), "MIME parameter is missing equals"); h.value_phase = 5; }
        } else if p == 5 {
            assert(wsp(c) | (c == 61), "MIME parameter is missing equals");
            if c == 61 { h = select_parameter(h); }
        } else if p == 6 {
            if c == 34 { h.value_phase = 8; }
            else if !wsp(c) { assert(token(c), "invalid MIME parameter value"); h = parameter_byte(h, c); h.value_phase = 7; }
        } else if p == 7 {
            if token(c) { h = parameter_byte(h, c); }
            else {
                assert(wsp(c) | (c == 59), "invalid MIME parameter suffix");
                h = finish_parameter(h); if c == 59 { h.value_phase = 3; }
            }
        } else if p == 8 {
            if c == 34 { h = finish_parameter(h); }
            else if c == 92 { h.value_phase = 9; }
            else { h = parameter_byte(h, c); }
        } else if p == 9 { h = parameter_byte(h, c); h.value_phase = 8; }
        else {
            assert(p == 10, "invalid MIME value state");
            assert(wsp(c) | (c == 59), "invalid MIME quoted parameter suffix");
            if c == 59 { h.value_phase = 3; }
        }
        h
    }
}
pub fn finish_header(mut h: HeaderState) -> HeaderState {
    if h.kind != 0 {
        if h.value_phase == 1 { h = finish_main(h); }
        if h.value_phase == 7 { h = finish_parameter(h); }
        assert((h.value_phase == 2) | (h.value_phase == 10), "incomplete MIME structural header");
    }
    h.name = 0; h.name_len = 0; h.kind = 0; h.value_phase = 0; h.word = 0; h.word_len = 0;
    h.major = 0; h.major_len = 0; h.param_boundary = false; h.line = 0; h
}

/// Feed one raw header byte. A true result owns the LF ending the blank header line. Folding is
/// CRLF followed by SP/HTAB; the CRLF is removed and the actual whitespace byte is preserved.
pub fn header_step(mut h: HeaderState, c: u8) -> (HeaderState, bool) {
    h.bytes += 1; assert(h.bytes <= HEADER_BYTES, "MIME headers exceed 16384 bytes");
    if (c != 13) & (c != 10) { h.line_len += 1; }
    assert(h.line_len <= 998, "MIME header line exceeds 998 bytes");
    let mut done = false;
    if h.line == 3 {
        assert(c == 10, "MIME header CR is not followed by LF");
        h.line_len = 0;
        if h.blank { done = true; h.line = 0; } else { h.line = 4; }
    } else {
        if h.line == 4 {
            if wsp(c) { h.line = 2; } else { h = finish_header(h); }
        }
        if h.line == 0 {
            if c == 13 { h.blank = true; h.line = 3; }
            else {
                assert((c >= 33) & (c <= 126) & (c != 58), "invalid MIME header name");
                h.name = lower(c) as Field; h.name_len = 1; h.line = 1;
            }
        } else if h.line == 1 {
            if c == 58 {
                h.kind = if (h.name_len == 12) & (h.name == word("content-type")) { 1 }
                    else if (h.name_len == 25) & (h.name == word("content-transfer-encoding")) { 2 }
                    else if (h.name_len == 19) & (h.name == word("content-disposition")) { 3 } else { 0 };
                let bit: u8 = if h.kind == 1 { 1 } else if h.kind == 2 { 2 } else if h.kind == 3 { 4 } else { 0 };
                assert((h.seen & bit) == 0, "duplicate MIME structural header");
                h.seen = h.seen | bit; h.count += 1;
                assert(h.count <= HEADER_LINES, "MIME part has more than 64 headers");
                h.line = 2;
            } else {
                assert((c >= 33) & (c <= 126), "invalid MIME header name");
                if h.name_len < 31 { h.name = h.name * 256 + lower(c) as Field; }
                h.name_len += 1;
            }
        } else if h.line == 2 {
            if c == 13 { h.blank = false; h.line = 3; }
            else { h = value_step(h, c); }
        }
    }
    (h, done)
}

/// For an outer header preimage without its terminal blank line; ordinary body parsing uses the
/// done bit from header_step instead. The caller must require Content-Type + a multipart media.
pub fn finish_header_block(h: HeaderState) -> HeaderState {
    assert((h.line == 2) | (h.line == 4), "incomplete MIME header block");
    finish_header(h)
}

pub fn initial(boundary: [u8; BOUNDARY_BYTES], len: u32) -> MimeState {
    assert((len != 0) & (len <= BOUNDARY_BYTES), "unsupported root MIME boundary length");
    let mut limbs = [0; LIMBS];
    for i in 0..BOUNDARY_BYTES {
        assert(if i < len { boundary_char(boundary[i]) } else { boundary[i] == 0 }, "invalid root MIME boundary or padding");
        if i < len { limbs = pack(limbs, i, boundary[i]); }
    }
    let last = if len != 0 { len - 1 } else { 0 };
    assert(boundary[last] != 32, "root MIME boundary ends with whitespace");
    let mut table = [[0; LIMBS]; MAX_DEPTH]; table[0] = limbs;
    let mut lens = [0; MAX_DEPTH]; lens[0] = len;
    MimeState {
        mode: BODY, depth: 1, parts: 0, pdf_count: 0, pdf_active: false,
        limbs: table, boundary_lens: lens, children: [0; MAX_DEPTH],
        line_phase: 0, line_start: 0, line_pos: 0, line_limbs: [0; LIMBS], matches: [0; MAX_DEPTH], cr: false,
        header: empty_header(),
    }
}

pub fn serialize(s: MimeState) -> [Field; STATE_FIELDS] {
    let h = s.header;
    [MIME_STATE_TAG, s.mode as Field, s.depth as Field, s.parts as Field,
        s.pdf_count as Field, s.pdf_active as Field,
        s.limbs[0][0], s.limbs[0][1], s.limbs[0][2], s.boundary_lens[0] as Field,
        s.limbs[1][0], s.limbs[1][1], s.limbs[1][2], s.boundary_lens[1] as Field,
        s.limbs[2][0], s.limbs[2][1], s.limbs[2][2], s.boundary_lens[2] as Field,
        s.children[0] as Field, s.children[1] as Field, s.children[2] as Field,
        s.line_phase as Field, s.line_start as Field, s.line_pos as Field,
        s.line_limbs[0], s.line_limbs[1], s.line_limbs[2],
        s.matches[0] as Field, s.matches[1] as Field, s.matches[2] as Field, s.cr as Field,
        h.line as Field, h.blank as Field, h.line_len as Field, h.bytes as Field, h.count as Field,
        h.name, h.name_len as Field, h.kind as Field, h.seen as Field, h.value_phase as Field,
        h.word, h.word_len as Field, h.major, h.major_len as Field, h.media as Field,
        h.encoding as Field, h.param_boundary as Field, h.has_boundary as Field,
        h.limbs[0], h.limbs[1], h.limbs[2], h.boundary_len as Field, h.boundary_last as Field]
}
pub fn commit(s: MimeState) -> Field { Poseidon2::hash(serialize(s), STATE_FIELDS) }

fn finish_part(mut s: MimeState, at: u32, payload_start: u32) -> MimeState {
    let h = s.header;
    if (h.media == 1) | (h.media == 2) {
        assert(h.has_boundary, "multipart part has no boundary");
        assert(h.encoding <= 3, "multipart part has a nonidentity transfer encoding");
        assert(s.depth < MAX_DEPTH, "MIME nesting exceeds depth three");
        for d in 0..MAX_DEPTH {
            if d == s.depth { s.limbs[d] = h.limbs; s.boundary_lens[d] = h.boundary_len; s.children[d] = 0; }
        }
        s.depth += 1;
    } else if h.media == 3 {
        assert(h.encoding == 4, "PDF MIME part must be base64 encoded");
        assert(s.pdf_count == 0, "MIME message carries multiple PDF parts");
        assert(at == payload_start, "PDF headers do not end at the declared payload start");
        s.pdf_count = 1; s.pdf_active = true;
    }
    s.header = empty_header(); s.mode = BODY; s.line_phase = 0; s.line_start = at;
    s.line_pos = 0; s.line_limbs = [0; LIMBS]; s.matches = [0; MAX_DEPTH]; s.cr = false; s
}

fn end_line(mut s: MimeState, next_at: u32, payload_end: u32) -> MimeState {
    let mut found = false;
    let mut slot: u32 = 0;
    let mut close = false;
    if s.line_phase == 2 {
        for i in 0..MAX_DEPTH {
            let m = s.matches[i];
            let yes = (i < s.depth) & ((m == 2) | (m == 4) | (m == 5) | (m == 6));
            assert(!yes | !found, "ambiguous MIME boundary line");
            if yes { found = true; slot = i; close = (m == 4) | (m == 6); }
        }
    }
    if found {
        assert(slot + 1 == s.depth, "parent MIME boundary appears before child closes");
        if s.pdf_active {
            assert(s.line_start == payload_end, "PDF MIME delimiter does not begin at the declared payload end");
            s.pdf_active = false;
        }
        if close {
            for d in 0..MAX_DEPTH {
                if d == slot {
                    assert(s.children[d] != 0, "multipart MIME has no body part");
                    s.limbs[d] = [0; LIMBS]; s.boundary_lens[d] = 0; s.children[d] = 0;
                }
            }
            s.depth -= 1;
            if s.depth == 0 { s.mode = DONE; }
        } else {
            assert(s.parts < MAX_PARTS, "MIME message exceeds sixteen parts");
            s.parts += 1;
            for d in 0..MAX_DEPTH { if d == slot { s.children[d] += 1; } }
            s.mode = HEADERS; s.header = empty_header();
        }
    }
    s.line_phase = 0; s.line_start = next_at; s.line_pos = 0; s.line_limbs = [0; LIMBS]; s.cr = false;
    s.matches = [0; MAX_DEPTH];
    s
}

fn body_step(mut s: MimeState, c: u8, at: u32, payload_end: u32) -> MimeState {
    if (c == 10) & s.cr { end_line(s, at + 1, payload_end) }
    else {
        if s.cr { s.line_phase = 3; s.matches = [0; MAX_DEPTH]; s.line_pos = 0; s.line_limbs = [0; LIMBS]; }
        s.cr = c == 13;
        if c != 13 {
            if s.line_phase == 0 { s.line_phase = if c == 45 { 1 } else { 3 }; }
            else if s.line_phase == 1 {
                s.line_phase = if c == 45 { 2 } else { 3 };
                if c == 45 {
                    for i in 0..MAX_DEPTH { s.matches[i] = if i < s.depth { 1 } else { 0 }; }
                }
            } else if s.line_phase == 2 {
                let inside = s.line_pos < BOUNDARY_BYTES;
                let packed = if inside { pack(s.line_limbs, s.line_pos, c) } else { s.line_limbs };
                let mut any = false;
                for i in 0..MAX_DEPTH {
                    let m = s.matches[i];
                    let mut next: u8 = 0;
                    if m == 1 {
                        // A candidate is decided at the boundary's own length, by the packed bytes.
                        if s.line_pos + 1 == s.boundary_lens[i] { next = if packed == s.limbs[i] { 2 } else { 0 }; }
                        else if s.line_pos + 1 < s.boundary_lens[i] { next = 1; }
                    } else if m == 2 { next = if c == 45 { 3 } else if wsp(c) { 5 } else { 0 }; }
                    else if m == 3 { next = if c == 45 { 4 } else { 0 }; }
                    else if m == 4 { next = if wsp(c) { 6 } else { 0 }; }
                    else if (m == 5) | (m == 6) { next = if wsp(c) { m } else { 0 }; }
                    s.matches[i] = next; any = any | (next != 0);
                }
                s.line_limbs = packed;
                if inside { s.line_pos += 1; }
                if !any { s.line_phase = 3; s.line_pos = 0; s.line_limbs = [0; LIMBS]; }
            }
        }
        s
    }
}

pub fn step(mut s: MimeState, c: u8, at: u32, payload_start: u32, payload_end: u32) -> MimeState {
    if s.mode == HEADERS {
        let (header, done) = header_step(s.header, c);
        s.header = header;
        if done { s = finish_part(s, at + 1, payload_start); }
        s
    } else if s.mode == BODY { body_step(s, c, at, payload_end) }
    else { assert(s.mode == DONE, "invalid MIME parser mode"); s }
}

pub fn parse<let N: u32>(bytes: [u8; N], len: u32, start: u32, state: MimeState, payload_start: u32, payload_end: u32) -> MimeState {
    assert(len <= N, "MIME parser interval exceeds its chunk");
    let mut s = state;
    for i in 0..N { if i < len { s = step(s, bytes[i], start + i, payload_start, payload_end); } }
    s
}

/// `parse`, with the header bytes gathered.
///
/// Unrolled, every byte pays for both machines. Here the prover lists the chunk's header bytes in
/// order in `headers`, the header machine runs over that shorter array once, and the walk over the
/// chunk only checks each header byte against the list and reads back what the byte settled. The
/// list is held to the walk: a byte is a header byte exactly when the state says so, the walk
/// consumes the list in order, and it must consume all of it.
pub fn parse_gathered<let N: u32, let H: u32>(
    bytes: [u8; N], len: u32, start: u32, state: MimeState, payload_start: u32, payload_end: u32,
    headers: [u8; H], header_len: u32,
) -> MimeState {
    assert(len <= N, "MIME parser interval exceeds its chunk");
    assert(header_len <= H, "gathered MIME headers exceed the hint");

    // The header machine over the gathered bytes; what a block-ending byte settles is kept by its index.
    let mut h = state.header;
    let mut ended = [false; H];
    let mut media = [0 as u8; H];
    let mut encoding = [0 as u8; H];
    let mut has_boundary = [false; H];
    let mut limbs = [[0; LIMBS]; H];
    let mut boundary_len = [0 as u32; H];
    for k in 0..H {
        if k < header_len {
            let (next, done) = header_step(h, headers[k]);
            ended[k] = done;
            media[k] = next.media; encoding[k] = next.encoding; has_boundary[k] = next.has_boundary;
            limbs[k] = next.limbs; boundary_len[k] = next.boundary_len;
            h = if done { empty_header() } else { next };
        }
    }

    // The walk over the chunk.
    let mut s = state;
    let mut k: u32 = 0;
    for i in 0..N {
        if i < len {
            let c = bytes[i];
            let at = start + i;
            if s.mode == HEADERS {
                assert(k < header_len, "a MIME header byte is missing from the gathered list");
                assert(c == headers[k], "a gathered MIME header byte differs from the chunk");
                if ended[k] {
                    let mut settled = empty_header();
                    settled.media = media[k]; settled.encoding = encoding[k]; settled.has_boundary = has_boundary[k];
                    settled.limbs = limbs[k]; settled.boundary_len = boundary_len[k];
                    s.header = settled;
                    s = finish_part(s, at + 1, payload_start);
                }
                k += 1;
            } else if s.mode == BODY {
                s = body_step(s, c, at, payload_end);
            } else {
                assert(s.mode == DONE, "invalid MIME parser mode");
            }
        }
    }
    assert(k == header_len, "the gathered MIME headers hold bytes the chunk does not");
    // A header block still open at the chunk's end carries its machine state to the next leaf.
    s.header = h;
    s
}

/// The decoder separately constrains every byte to base64/CR/LF/=. Such a chunk cannot contain
/// '-' or a MIME delimiter. Preserve the exact ordinary-line continuation for the next MIME leaf.
pub fn fast_payload<let N: u32>(bytes: [u8; N], len: u32, start: u32, mut s: MimeState) -> MimeState {
    assert((s.mode == BODY) & s.pdf_active, "fast PDF leaf is not inside an authenticated PDF part");
    assert((s.line_phase == 0) | (s.line_phase == 3), "fast PDF leaf begins inside a MIME delimiter");
    assert(s.matches == [0; MAX_DEPTH], "fast PDF leaf carries boundary matches");
    assert(len <= N, "fast PDF leaf exceeds its chunk");
    for i in 0..N {
        if i < len {
            let c = bytes[i];
            assert(c != 45, "fast PDF leaf contains a MIME delimiter byte");
            if (c == 10) & s.cr { s.line_phase = 0; s.line_start = start + i + 1; s.cr = false; }
            else {
                if s.cr { s.line_phase = 3; }
                s.cr = c == 13;
                if c != 13 { s.line_phase = 3; }
            }
        }
    }
    s
}
pub fn assert_complete(s: MimeState) {
    assert((s.mode == DONE) & (s.depth == 0), "MIME body ends before every multipart closes");
    assert((s.pdf_count == 1) & !s.pdf_active, "MIME body does not contain exactly one complete PDF");
}

mod tests;
