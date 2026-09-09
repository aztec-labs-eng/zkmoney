//! Turn one transfer-encoded text part into the window the classifier scans.
//!
//! The classifier reads one byte per character and nothing else in the circuit ever changes that,
//! so this is where a real message becomes readable: base64 and quoted-printable come off, HTML
//! character entities resolve, and UTF-8 sequences fold to a single byte. Every table here is
//! fixed by a standard, so the output is a function of the signed bytes.
//!
//! The output alphabet is Windows-1252. Bytes under 0x80 stand for themselves; the characters an
//! invoice's figures turn on become the byte that encoding gives them — 0xa3 for the pound sign,
//! 0x80 for the euro, 0xa5 for the yen, 0xa0 for a non-breaking space — and every other character
//! above 0x7f becomes `SUBSTITUTE`, which is not a digit, a currency symbol, a separator or a word
//! byte, so it can neither start a figure nor sit inside a label. That is the alphabet
//! `classify::SYM_EUR = 0x80` was always written against: the constant is the Windows-1252 euro,
//! and a euro invoice was unreachable only because nothing produced it. `classify.ts` scores a
//! JavaScript string one code point per character, so its `€` and this 0x80 are the same
//! character, and `mail-core`'s vector harness maps the two symbols to these bytes.
//!
//! Markup is kept. `htmlToText` in the extension's `invoice/extract.ts` strips tags before it
//! classifies; the circuit must not, because `<b>`, `<strong>` and `font-size:` are what the
//! emphasis feature reads.

mod tests;

use crate::BODY_MAX_LEN;
use crate::part::{ENC_BASE64, ENC_QUOTED_PRINTABLE, PART_MAX_LEN, TextPart};

/// What a character above 0x7f with no Windows-1252 byte becomes.
pub global SUBSTITUTE: u8 = 0x1a;

/// Longest character entity the scan resolves: `&#x20AC;`, and `&#65533;` at the same width.
global ENTITY_WIN: u32 = 8;

/// The entities an invoice's figures turn on, plus the four XML ones every HTML body carries.
///
/// A closed table rather than a parser, because the numeric forms worth resolving are the numeric
/// forms of these same four characters and there are eight of them. An entity outside the table
/// stays the characters it is written as, which is what a body's own text does anyway.
global NUM_ENTITIES: u32 = 16;
global ENTITY_LEN: [u32; NUM_ENTITIES] = [6, 7, 6, 5, 5, 4, 4, 6, 6, 6, 6, 7, 6, 6, 6, 8];
global ENTITY_BYTE: [u8; NUM_ENTITIES] =
    [0xa0, 0xa3, 0x80, 0xa5, 38, 60, 62, 34, 0xa0, 0xa3, 0xa5, 0x80, 0xa0, 0xa3, 0xa5, 0x80];
global ENTITY_PACKED: [Field; NUM_ENTITIES] = [
    pack_str("&nbsp;"),
    pack_str("&pound;"),
    pack_str("&euro;"),
    pack_str("&yen;"),
    pack_str("&amp;"),
    pack_str("&lt;"),
    pack_str("&gt;"),
    pack_str("&quot;"),
    pack_str("&#160;"),
    pack_str("&#163;"),
    pack_str("&#165;"),
    pack_str("&#8364;"),
    pack_str("&#xa0;"),
    pack_str("&#xa3;"),
    pack_str("&#xa5;"),
    pack_str("&#x20ac;"),
];

/// The scanned window, from the part's own bytes.
pub fn decode(part: TextPart) -> BoundedVec<u8, BODY_MAX_LEN> {
    normalise(transfer_decode(part), part.html, part.utf8)
}

// ---------------------------------------------------------------------------------------------
// output
// ---------------------------------------------------------------------------------------------

/// The window being built, plus the slot that absorbs a byte there is no room for.
///
/// Every write lands somewhere in range, so the index needs no branch; `over` is what refuses a
/// part whose decoded text outruns the window, because silently dropping the tail would hide
/// figures from a scan that then reports itself complete.
struct Sink {
    out: [u8; BODY_MAX_LEN + 1],
    len: u32,
    over: bool,
}

fn empty() -> Sink {
    Sink { out: [0; BODY_MAX_LEN + 1], len: 0, over: false }
}

fn push(mut sink: Sink, on: bool, byte: u8) -> Sink {
    let room = sink.len < BODY_MAX_LEN;
    sink.out[if on & room { sink.len } else { BODY_MAX_LEN }] = byte;
    sink.over = sink.over | (on & !room);
    sink.len += on as u32;
    sink
}

fn finish(sink: Sink) -> BoundedVec<u8, BODY_MAX_LEN> {
    let mut out: [u8; BODY_MAX_LEN] = [0; BODY_MAX_LEN];
    for i in 0..BODY_MAX_LEN {
        out[i] = sink.out[i];
    }
    BoundedVec::from_parts(out, sink.len)
}

// ---------------------------------------------------------------------------------------------
// bytes
// ---------------------------------------------------------------------------------------------

fn pack_str<let N: u32>(s: str<N>) -> Field {
    let b = s.as_bytes();
    let mut p: Field = 0;
    for i in 0..N {
        p = p * 256 + b[i] as Field;
    }
    p
}

/// `a - b`, floored at zero. Every subtraction here runs on a byte a range test has already
/// admitted; the floor is what keeps the arithmetic total for the bytes it has not.
fn minus(a: u32, b: u32) -> u32 {
    if a >= b {
        a - b
    } else {
        0
    }
}

fn ahead<let N: u32>(store: [u8; N], i: u32, d: u32) -> u8 {
    let j = i + d;
    if j < N {
        store[j]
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

/// A Unicode code point as its Windows-1252 byte.
fn fold(cp: u32) -> u8 {
    if cp == 0x20ac {
        0x80
    } else if cp < 256 {
        cp as u8
    } else {
        SUBSTITUTE
    }
}

// ---------------------------------------------------------------------------------------------
// transfer encoding
// ---------------------------------------------------------------------------------------------

/// Base64 alphabet position, RFC 4648 table 1.
fn base64_value(c: u8) -> (bool, u32) {
    let v = c as u32;
    let upper = (v >= 65) & (v <= 90);
    let lower = (v >= 97) & (v <= 122);
    let digit = (v >= 48) & (v <= 57);
    let plus = v == 43;
    let slash = v == 47;
    let base = if upper {
        65
    } else if lower {
        71
    } else {
        0
    };
    let value = if digit {
        v + 4
    } else if plus {
        62
    } else if slash {
        63
    } else {
        minus(v, base)
    };
    (upper | lower | digit | plus | slash, value)
}

fn hex_value(c: u8) -> (bool, u32) {
    let v = c as u32;
    let digit = (v >= 48) & (v <= 57);
    let upper = (v >= 65) & (v <= 70);
    let lower = (v >= 97) & (v <= 102);
    let base = if digit {
        48
    } else if upper {
        55
    } else {
        87
    };
    (digit | upper | lower, minus(v, base))
}

/// Strip the transfer encoding.
///
/// One output byte per input byte at most, which is what keeps the pass to a single write per
/// byte: base64 emits the byte its second, third and fourth symbols complete rather than three at
/// once, so a group of four symbols still yields three bytes and a partial group yields what its
/// symbols determine. Padding is not a symbol and so emits nothing, which is the same rule.
fn transfer_decode(part: TextPart) -> BoundedVec<u8, BODY_MAX_LEN> {
    let src = part.bytes.storage();
    let n = part.bytes.len();
    let base64 = part.encoding == ENC_BASE64;
    let quoted = part.encoding == ENC_QUOTED_PRINTABLE;

    let mut sink = empty();
    let mut phase: u32 = 0;
    let mut prev: u32 = 0;
    let mut skip: u32 = 0;

    for i in 0..PART_MAX_LEN {
        let c = src[i];
        let live = i < n;

        let (symbol, value) = base64_value(c);
        let take = live & base64 & symbol;
        let byte64 = if phase == 1 {
            prev * 4 + (value >> 4)
        } else if phase == 2 {
            (prev & 15) * 16 + (value >> 2)
        } else {
            (prev & 3) * 64 + value
        };
        let emit64 = take & (phase != 0);
        if take {
            prev = if phase == 3 { 0 } else { value };
            phase = if phase == 3 { 0 } else { phase + 1 };
        }

        let skipping = skip != 0;
        skip = minus(skip, 1);
        let (hex1, high) = hex_value(ahead(src, i, 1));
        let (hex2, low) = hex_value(ahead(src, i, 2));
        let escape = live & quoted & !skipping & (c == 61);
        // `=XX` is a byte and `=CRLF` is a soft line break that carries none, so both consume
        // two bytes and only the first emits.
        let escaped = escape & hex1 & hex2;
        if escape {
            skip = 2;
        }
        let emit_qp = live & quoted & !skipping & !escape;

        let emit_plain = live & !base64 & !quoted;

        let byte = if emit64 {
            byte64 as u8
        } else if escaped {
            (high * 16 + low) as u8
        } else {
            c
        };
        sink = push(sink, emit64 | escaped | emit_qp | emit_plain, byte);
    }
    assert(!sink.over, "decoded text is longer than BODY_MAX_LEN");
    finish(sink)
}

// ---------------------------------------------------------------------------------------------
// characters
// ---------------------------------------------------------------------------------------------

/// A character entity at the window's first byte: its byte and how many bytes it spans.
///
/// The needles all open with `&` and none is a prefix of another, so at most one matches and the
/// alternatives are summed rather than chained. The window is lowercased first, which is what makes
/// `&POUND;` and `&#XA3;` the same needle as their lowercase spellings.
fn entity(lowered: [u8; ENTITY_WIN]) -> (bool, u8, u32) {
    // Every prefix of the window, packed once: the needle of length L compares against `prefix[L]`.
    let mut prefix: [Field; ENTITY_WIN + 1] = [0; ENTITY_WIN + 1];
    for k in 0..ENTITY_WIN {
        prefix[k + 1] = prefix[k] * 256 + lowered[k] as Field;
    }

    let mut hit = false;
    let mut byte: Field = 0;
    let mut width: Field = 0;
    for e in 0..NUM_ENTITIES {
        let matched = prefix[ENTITY_LEN[e]] == ENTITY_PACKED[e];
        hit = hit | matched;
        byte += (matched as Field) * ENTITY_BYTE[e] as Field;
        width += (matched as Field) * ENTITY_LEN[e] as Field;
    }
    (hit, byte as u8, width as u32)
}

/// A UTF-8 sequence at the window's first byte: its Windows-1252 byte and how many bytes it spans.
fn utf8_char(win: [u8; ENTITY_WIN]) -> (bool, u8, u32) {
    let lead = win[0] as u32;
    let two = (lead >= 0xc2) & (lead <= 0xdf);
    let three = (lead >= 0xe0) & (lead <= 0xef);
    let four = (lead >= 0xf0) & (lead <= 0xf4);

    let mut trailing = true;
    let width = if two {
        2
    } else if three {
        3
    } else if four {
        4
    } else {
        0
    };
    for k in 1..4 {
        let c = win[k] as u32;
        trailing = trailing & ((k >= width) | ((c >= 0x80) & (c <= 0xbf)));
    }

    let mut cp = minus(
        lead,
        if two {
            0xc0
        } else if three {
            0xe0
        } else {
            0xf0
        },
    );
    for k in 1..4 {
        if k < width {
            cp = cp * 64 + minus(win[k] as u32, 0x80);
        }
    }
    (trailing & (two | three | four), fold(cp), width)
}

/// Resolve entities and fold characters to one byte each.
fn normalise(
    text: BoundedVec<u8, BODY_MAX_LEN>,
    html: bool,
    utf8: bool,
) -> BoundedVec<u8, BODY_MAX_LEN> {
    let src = text.storage();
    let n = text.len();

    // Lowercased once for the whole window rather than once per lookahead, because the entity scan
    // reads every byte eight times.
    let mut folded: [u8; BODY_MAX_LEN] = [0; BODY_MAX_LEN];
    for i in 0..BODY_MAX_LEN {
        folded[i] = lower(src[i]);
    }

    let mut sink = empty();
    let mut skip: u32 = 0;

    for i in 0..BODY_MAX_LEN {
        let mut win: [u8; ENTITY_WIN] = [0; ENTITY_WIN];
        let mut lowered: [u8; ENTITY_WIN] = [0; ENTITY_WIN];
        for d in 0..ENTITY_WIN {
            win[d] = ahead(src, i, d);
            lowered[d] = ahead(folded, i, d);
        }

        let skipping = skip != 0;
        skip = minus(skip, 1);
        let live = (i < n) & !skipping;

        let (named, entity_byte, entity_width) = entity(lowered);
        let (sequence, char_byte, char_width) = utf8_char(win);
        let take_entity = live & html & named;
        let take_char = live & utf8 & sequence & !take_entity;

        let byte = if take_entity {
            entity_byte
        } else if take_char {
            char_byte
        } else {
            win[0]
        };
        skip += (take_entity as u32) * minus(entity_width, 1)
            + (take_char as u32) * minus(char_width, 1);
        sink = push(sink, live, byte);
    }
    assert(!sink.over, "normalised text is longer than BODY_MAX_LEN");
    finish(sink)
}
