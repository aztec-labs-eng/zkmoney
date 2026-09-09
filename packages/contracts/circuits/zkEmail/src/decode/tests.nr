use crate::{BODY_MAX_LEN, HEADER_MAX_LEN, MAX_CANDIDATES, MIN_MARGIN, SIGNED_MAX_LEN};
use crate::classify::{classify, ClassifyWitness, document_currency, scan_candidate, WEIGHTS};
use crate::part::{
    ENC_BASE64, ENC_IDENTITY, ENC_QUOTED_PRINTABLE, PART_MAX_LEN, text_part, TextPart,
};
use super::{decode, SUBSTITUTE};
use poseidon::poseidon2::Poseidon2;

global POUND: u8 = 0xa3;
global EURO: u8 = 0x80;

fn part_of<let N: u32>(source: [u8; N], encoding: u8, html: bool, utf8: bool) -> TextPart {
    let mut bytes: [u8; PART_MAX_LEN] = [0; PART_MAX_LEN];
    for i in 0..N {
        bytes[i] = source[i];
    }
    TextPart { bytes: BoundedVec::from_parts(bytes, N), encoding, html, utf8 }
}

/// The decoded window as a plain array, so an assertion can name the byte that moved.
fn read(part: TextPart) -> ([u8; BODY_MAX_LEN], u32) {
    let out = decode(part);
    (out.storage(), out.len())
}

fn assert_text<let N: u32>(part: TextPart, wanted: [u8; N]) {
    let (bytes, len) = read(part);
    assert_eq(len, N);
    for i in 0..N {
        assert_eq(bytes[i], wanted[i]);
    }
}

#[test]
unconstrained fn base64_comes_off() {
    // "Total due 1,234.56 GBP", wrapped the way a mail client wraps it.
    assert_text(
        part_of(
            "VG90YWwgZHVlIDEsMjM0LjU2\r\nIEdCUA==".as_bytes(),
            ENC_BASE64,
            false,
            false,
        ),
        "Total due 1,234.56 GBP".as_bytes(),
    );
}

/// Quoted-printable is an escape and a soft line break, and the break carries no byte.
#[test]
unconstrained fn quoted_printable_comes_off() {
    let (bytes, len) = read(part_of(
        "Total due =3D=A3760.=\r\n80".as_bytes(),
        ENC_QUOTED_PRINTABLE,
        false,
        false,
    ));
    assert_eq(len, 18);
    assert_eq(bytes[10], 61); // '=' from =3D
    assert_eq(bytes[11], POUND); // 0xa3 from =A3
    assert_eq(bytes[15], 46); // the '.' the soft break did not interrupt
    assert_eq(bytes[16], 56); // '8'
}

/// `&pound;760.80` carries no 0xa3, so without this the symbol scan misses the figure entirely.
#[test]
unconstrained fn entities_become_their_windows_1252_bytes() {
    let (bytes, len) = read(part_of(
        "&pound;7 &euro;8 &yen;9 &nbsp;&amp;&#163;&#8364;&#xA3;".as_bytes(),
        ENC_IDENTITY,
        true,
        false,
    ));
    assert_eq(len, 14);
    assert_eq(bytes[0], POUND);
    assert_eq(bytes[3], EURO);
    assert_eq(bytes[6], 0xa5);
    assert_eq(bytes[9], 0xa0);
    assert_eq(bytes[10], 38); // &amp;
    assert_eq(bytes[11], POUND); // &#163;
    assert_eq(bytes[12], EURO); // &#8364;
    assert_eq(bytes[13], POUND); // &#xA3;
}

/// A text/plain part carries `&pound;` as the seven characters it is.
#[test]
unconstrained fn entities_are_markup_and_only_html_carries_markup() {
    assert_text(
        part_of("&pound;7".as_bytes(), ENC_IDENTITY, false, false),
        "&pound;7".as_bytes(),
    );
}

/// UTF-8 folds to one byte per character, which is the alphabet the classifier reads.
#[test]
unconstrained fn utf8_folds_to_one_byte_per_character() {
    // The pound sign, a digit, the euro sign, a digit, then U+2026, which Windows-1252 has no
    // byte for.
    let source = [0xc2, 0xa3, 55, 0xe2, 0x82, 0xac, 56, 0xe2, 0x80, 0xa6];
    let (bytes, len) = read(part_of(source, ENC_IDENTITY, false, true));
    assert_eq(len, 5);
    assert_eq(bytes[0], POUND);
    assert_eq(bytes[2], EURO);
    assert_eq(bytes[4], SUBSTITUTE);
}

/// The substitute is not a digit, a symbol, a separator or a word byte, so it can neither start a
/// figure nor sit inside a label.
#[test]
fn the_substitute_starts_nothing() {
    assert(!((SUBSTITUTE >= 48) & (SUBSTITUTE <= 57)), "the substitute is not a digit");
    assert((SUBSTITUTE != 0xa3) & (SUBSTITUTE != 0x24) & (SUBSTITUTE != 0x80), "not a symbol");
    assert((SUBSTITUTE != 44) & (SUBSTITUTE != 46), "not a separator");
    assert(!((SUBSTITUTE >= 97) & (SUBSTITUTE <= 122)), "not a label byte");
}

// ---------------------------------------------------------------------------------------------

fn weights_hash() -> Field {
    let mut packed: [Field; 6] = [0; 6];
    for i in 0..6 {
        packed[i] = WEIGHTS[i] as Field;
    }
    Poseidon2::hash(packed, 6)
}

fn body_of<let N: u32>(source: [u8; N]) -> BoundedVec<u8, SIGNED_MAX_LEN> {
    let mut all: [u8; SIGNED_MAX_LEN] = [0; SIGNED_MAX_LEN];
    for i in 0..N {
        all[i] = source[i];
    }
    BoundedVec::from_parts(all, N)
}

/// Longest decoded body these tests classify. Past it the window is zeroed, so the scan finds
/// nothing there anyway.
global SCANNED_MAX: u32 = 256;

/// Every currency figure the classifier's own scan finds, which is the witness it demands. Read
/// off the body rather than written down, so what the scan admits stays the classifier's business.
fn figures_in(text: BoundedVec<u8, BODY_MAX_LEN>) -> BoundedVec<u32, MAX_CANDIDATES> {
    let mut offsets: BoundedVec<u32, MAX_CANDIDATES> = BoundedVec::new();
    let currency = document_currency(text);
    for i in 0..SCANNED_MAX {
        let (hit, _) = scan_candidate(text, i, currency);
        if hit {
            offsets.push(i);
        }
    }
    offsets
}

fn header_of<let N: u32>(source: [u8; N]) -> BoundedVec<u8, HEADER_MAX_LEN> {
    let mut all: [u8; HEADER_MAX_LEN] = [0; HEADER_MAX_LEN];
    for i in 0..N {
        all[i] = source[i];
    }
    BoundedVec::from_parts(all, N)
}

/// A message the circuit could not prove at all before: an attachment in front of the text part,
/// the figures in base64, and every pound sign written as `&pound;`.
///
/// The pick, the currency and the margin are the reference model's own output for the decoded
/// text, computed over the same three candidates at the same offsets.
#[test]
unconstrained fn a_real_multipart_invoice_reaches_the_classifier() {
    let part = text_part(header_of(MIXED_HEADER), body_of(MIXED_BODY));
    assert_eq(part.encoding, ENC_BASE64);

    let text = decode(part);
    assert_eq(text.len(), MIXED_TEXT.len());
    let bytes = text.storage();
    for i in 0..233 {
        assert_eq(bytes[i], MIXED_TEXT[i]);
    }

    let picked = classify(
        text,
        ClassifyWitness { candidate_offsets: figures_in(text), weights_hash: weights_hash() },
    );
    assert_eq(picked.amount, 76080);
    assert_eq(picked.currency, 0x474250);
    // What the model scores these three at is the classifier's own contract, pinned by its
    // vectors. What this pins is that the decode leaves a body it can pick from at all.
    assert(picked.margin >= MIN_MARGIN, "the decoded body is unambiguous");
    assert(picked.reference != 0, "TC-2026-04417 is the invoice reference");
}

/// A signed header block whose Content-Type declares the boundary the body is cut on.
global MIXED_HEADER: [u8; 91] = [
    102, 114, 111, 109, 58, 98, 105, 108, 108, 105, 110, 103, 64, 116, 101, 108, 99, 111, 109, 46,
    101, 120, 97, 109, 112, 108, 101, 13, 10, 99, 111, 110, 116, 101, 110, 116, 45, 116, 121, 112,
    101, 58, 109, 117, 108, 116, 105, 112, 97, 114, 116, 47, 109, 105, 120, 101, 100, 59, 32, 98,
    111, 117, 110, 100, 97, 114, 121, 61, 34, 61, 95, 80, 97, 114, 116, 95, 57, 102, 50, 97, 49, 99,
    55, 98, 52, 101, 56, 100, 34, 13, 10,
];

/// A PDF attachment ahead of the text part, so the scan has to walk past one.
global MIXED_BODY: [u8; 616] = [
    45, 45, 61, 95, 80, 97, 114, 116, 95, 57, 102, 50, 97, 49, 99, 55, 98, 52, 101, 56, 100, 13, 10,
    67, 111, 110, 116, 101, 110, 116, 45, 84, 121, 112, 101, 58, 32, 97, 112, 112, 108, 105, 99, 97,
    116, 105, 111, 110, 47, 112, 100, 102, 59, 32, 110, 97, 109, 101, 61, 34, 105, 110, 118, 111,
    105, 99, 101, 46, 112, 100, 102, 34, 13, 10, 67, 111, 110, 116, 101, 110, 116, 45, 84, 114, 97,
    110, 115, 102, 101, 114, 45, 69, 110, 99, 111, 100, 105, 110, 103, 58, 32, 98, 97, 115, 101, 54,
    52, 13, 10, 13, 10, 74, 86, 66, 69, 82, 105, 48, 120, 76, 106, 81, 75, 74, 99, 84, 108, 56, 117,
    88, 114, 112, 47, 79, 103, 48, 77, 84, 71, 67, 103, 61, 61, 13, 10, 45, 45, 61, 95, 80, 97, 114,
    116, 95, 57, 102, 50, 97, 49, 99, 55, 98, 52, 101, 56, 100, 13, 10, 67, 111, 110, 116, 101, 110,
    116, 45, 84, 121, 112, 101, 58, 32, 116, 101, 120, 116, 47, 104, 116, 109, 108, 59, 32, 99, 104,
    97, 114, 115, 101, 116, 61, 85, 84, 70, 45, 56, 13, 10, 67, 111, 110, 116, 101, 110, 116, 45,
    84, 114, 97, 110, 115, 102, 101, 114, 45, 69, 110, 99, 111, 100, 105, 110, 103, 58, 32, 98, 97,
    115, 101, 54, 52, 13, 10, 13, 10, 80, 71, 104, 48, 98, 87, 119, 43, 80, 71, 74, 118, 90, 72,
    107, 43, 80, 72, 65, 43, 83, 87, 53, 50, 98, 50, 108, 106, 90, 83, 65, 106, 86, 69, 77, 116, 77,
    106, 65, 121, 78, 105, 48, 119, 78, 68, 81, 120, 78, 122, 119, 118, 99, 68, 52, 56, 100, 71, 70,
    105, 98, 71, 85, 43, 80, 72, 82, 121, 80, 106, 120, 48, 90, 68, 53, 84, 13, 10, 100, 87, 74, 48,
    98, 51, 82, 104, 98, 68, 119, 118, 100, 71, 81, 43, 80, 72, 82, 107, 80, 105, 90, 119, 98, 51,
    86, 117, 90, 68, 115, 50, 77, 122, 81, 117, 77, 68, 65, 56, 76, 51, 82, 107, 80, 106, 119, 118,
    100, 72, 73, 43, 80, 72, 82, 121, 80, 106, 120, 48, 90, 68, 53, 87, 81, 86, 81, 103, 89, 88, 81,
    103, 77, 106, 65, 108, 13, 10, 80, 67, 57, 48, 90, 68, 52, 56, 100, 71, 81, 43, 74, 110, 66,
    118, 100, 87, 53, 107, 79, 122, 69, 121, 78, 105, 52, 52, 77, 68, 119, 118, 100, 71, 81, 43, 80,
    67, 57, 48, 99, 106, 52, 56, 100, 72, 73, 43, 80, 72, 82, 107, 80, 106, 120, 122, 100, 72, 74,
    118, 98, 109, 99, 43, 86, 71, 57, 48, 89, 87, 119, 103, 90, 72, 86, 108, 13, 10, 80, 67, 57,
    122, 100, 72, 74, 118, 98, 109, 99, 43, 80, 67, 57, 48, 90, 68, 52, 56, 100, 71, 81, 43, 80, 72,
    78, 48, 99, 109, 57, 117, 90, 122, 52, 109, 99, 71, 57, 49, 98, 109, 81, 55, 78, 122, 89, 119,
    76, 106, 103, 119, 80, 67, 57, 122, 100, 72, 74, 118, 98, 109, 99, 43, 80, 67, 57, 48, 90, 68,
    52, 56, 76, 51, 82, 121, 13, 10, 80, 106, 119, 118, 100, 71, 70, 105, 98, 71, 85, 43, 80, 67,
    57, 105, 98, 50, 82, 53, 80, 106, 119, 118, 97, 72, 82, 116, 98, 68, 52, 61, 13, 10, 45, 45, 61,
    95, 80, 97, 114, 116, 95, 57, 102, 50, 97, 49, 99, 55, 98, 52, 101, 56, 100, 45, 45, 13, 10,
];

/// What the two decodes make of that part: base64 off, `&pound;` resolved to 0xa3.
global MIXED_TEXT: [u8; 233] = [
    60, 104, 116, 109, 108, 62, 60, 98, 111, 100, 121, 62, 60, 112, 62, 73, 110, 118, 111, 105, 99,
    101, 32, 35, 84, 67, 45, 50, 48, 50, 54, 45, 48, 52, 52, 49, 55, 60, 47, 112, 62, 60, 116, 97,
    98, 108, 101, 62, 60, 116, 114, 62, 60, 116, 100, 62, 83, 117, 98, 116, 111, 116, 97, 108, 60,
    47, 116, 100, 62, 60, 116, 100, 62, 163, 54, 51, 52, 46, 48, 48, 60, 47, 116, 100, 62, 60, 47,
    116, 114, 62, 60, 116, 114, 62, 60, 116, 100, 62, 86, 65, 84, 32, 97, 116, 32, 50, 48, 37, 60,
    47, 116, 100, 62, 60, 116, 100, 62, 163, 49, 50, 54, 46, 56, 48, 60, 47, 116, 100, 62, 60, 47,
    116, 114, 62, 60, 116, 114, 62, 60, 116, 100, 62, 60, 115, 116, 114, 111, 110, 103, 62, 84, 111,
    116, 97, 108, 32, 100, 117, 101, 60, 47, 115, 116, 114, 111, 110, 103, 62, 60, 47, 116, 100, 62,
    60, 116, 100, 62, 60, 115, 116, 114, 111, 110, 103, 62, 163, 55, 54, 48, 46, 56, 48, 60, 47,
    115, 116, 114, 111, 110, 103, 62, 60, 47, 116, 100, 62, 60, 47, 116, 114, 62, 60, 47, 116, 97,
    98, 108, 101, 62, 60, 47, 98, 111, 100, 121, 62, 60, 47, 104, 116, 109, 108, 62,
];

/// A euro invoice, which no configuration of this circuit could read before.
///
/// `classify::SYM_EUR` is 0x80, the Windows-1252 euro, and neither the UTF-8 sequence a real
/// message carries nor the `&euro;` an HTML one writes contains that byte. Producing it is the
/// decode's job, and this is the test that the constant was right and the pipeline was missing.
#[test]
unconstrained fn a_euro_invoice_reaches_the_classifier() {
    let source = "Subtotal &euro;634.00\nTotal Tax &euro;126.80\nTotal due &euro;760.80\n";
    let text = decode(part_of(source.as_bytes(), ENC_IDENTITY, true, false));
    let picked = classify(
        text,
        ClassifyWitness { candidate_offsets: figures_in(text), weights_hash: weights_hash() },
    );
    assert_eq(picked.amount, 76080);
    assert_eq(picked.currency, 0x455552);
    assert(picked.margin >= MIN_MARGIN, "the decoded body is unambiguous");
}

/// An entity the table does not carry stays the characters it is written as, so the scan reads the
/// body's own text rather than a guess at what it meant.
#[test]
unconstrained fn an_entity_outside_the_table_is_left_alone() {
    assert_text(
        part_of("&mdash;&#8212;7".as_bytes(), ENC_IDENTITY, true, false),
        "&mdash;&#8212;7".as_bytes(),
    );
}
