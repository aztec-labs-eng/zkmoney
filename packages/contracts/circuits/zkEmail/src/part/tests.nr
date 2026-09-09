use crate::{HEADER_MAX_LEN, SIGNED_MAX_LEN};
use super::{ENC_BASE64, ENC_IDENTITY, ENC_QUOTED_PRINTABLE, text_part, TextPart};

global DELIMITER: [u8; 21] = "--=_Part_9f2a1c7b4e8d".as_bytes();

/// A signed header block whose Content-Type declares the boundary the bodies below are cut on.
fn signed_header() -> BoundedVec<u8, HEADER_MAX_LEN> {
    header_of(
        "from:billing@telcom.example\r\ncontent-type:multipart/mixed; boundary=\"=_Part_9f2a1c7b4e8d\"\r\n",
    )
}

fn header_of<let N: u32>(source: str<N>) -> BoundedVec<u8, HEADER_MAX_LEN> {
    let bytes = source.as_bytes();
    let mut all: [u8; HEADER_MAX_LEN] = [0; HEADER_MAX_LEN];
    for i in 0..N {
        all[i] = bytes[i];
    }
    BoundedVec::from_parts(all, N)
}

/// One text part between an opening and a closing delimiter, with a PDF attachment in front of it
/// so the scan has to walk past a part it must not read.
fn body_with<let N: u32>(part: str<N>) -> BoundedVec<u8, SIGNED_MAX_LEN> {
    let mut body: BoundedVec<u8, SIGNED_MAX_LEN> = BoundedVec::new();
    body.extend_from_array(DELIMITER);
    body.extend_from_array(
        "\r\nContent-Type: application/pdf; name=\"invoice.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQKJcTl8uXrp/Og0MTGCg==\r\n"
            .as_bytes(),
    );
    body.extend_from_array(DELIMITER);
    body.extend_from_array("\r\n".as_bytes());
    body.extend_from_array(part.as_bytes());
    body.extend_from_array(DELIMITER);
    body.extend_from_array("--\r\n".as_bytes());
    body
}

fn part_of<let N: u32>(part: str<N>) -> TextPart {
    text_part(signed_header(), body_with(part))
}

/// The scan walks past the attachment and cuts the text part out at its own delimiters.
#[test]
unconstrained fn the_text_part_is_cut_at_the_signed_boundary() {
    let part = part_of(
        "Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\nVG90YWwgZHVlCg==\r\n",
    );
    assert_eq(part.encoding, ENC_BASE64);
    assert(part.html, "the part is text/html");
    assert(part.utf8, "the part declares charset=UTF-8");

    // The content, and neither the CRLF that opens the closing delimiter nor anything past it.
    assert_eq(part.bytes.len(), 16);
    let bytes = part.bytes.storage();
    assert_eq(bytes[0], 86); // 'V'
    assert_eq(bytes[15], 61); // '=', its padding
    assert_eq(bytes[16], 0);
}

/// The shape a forwarded invoice actually has: multipart/alternative inside multipart/mixed, with
/// the attachment beside it. The inner boundary comes out of the outer part's own signed headers.
#[test]
unconstrained fn a_nested_multipart_reaches_its_text_part() {
    let mut body: BoundedVec<u8, SIGNED_MAX_LEN> = BoundedVec::new();
    body.extend_from_array(DELIMITER);
    body.extend_from_array(
        "\r\nContent-Type: multipart/alternative; boundary=\"=_Alt_5c8e2d0a1b\"\r\n\r\n--=_Alt_5c8e2d0a1b\r\nContent-Type: text/plain\r\n\r\nTotal due 760.80 GBP\r\n--=_Alt_5c8e2d0a1b--\r\n"
            .as_bytes(),
    );
    body.extend_from_array(DELIMITER);
    body.extend_from_array(
        "\r\nContent-Type: application/pdf; name=\"invoice.pdf\"\r\n\r\nJVBERi0xLjQK\r\n".as_bytes(),
    );
    body.extend_from_array(DELIMITER);
    body.extend_from_array("--\r\n".as_bytes());

    let part = text_part(signed_header(), body);
    assert_eq(part.bytes.len(), 20);
    assert_eq(part.encoding, ENC_IDENTITY);
    assert(!part.html, "the alternative's first branch is text/plain");
}

/// Quoted-printable and a charset that is not UTF-8 are read off the part's own headers.
#[test]
unconstrained fn the_encoding_comes_from_the_part_headers() {
    let part = part_of(
        "Content-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: Quoted-Printable\r\n\r\nTotal due =A3760.80\r\n",
    );
    assert_eq(part.encoding, ENC_QUOTED_PRINTABLE);
    assert(!part.html, "text/plain is not html");
    assert(!part.utf8, "iso-8859-1 is not UTF-8");
}

/// A part with no headers at all is text/plain and 7bit, and its content opens at the blank line.
#[test]
unconstrained fn a_headerless_part_is_plain_text() {
    let part = part_of("\r\nTotal due 760.80 GBP\r\n");
    assert_eq(part.encoding, ENC_IDENTITY);
    assert_eq(part.bytes.len(), 20);
    assert(!part.html, "a part with no Content-Type is text/plain");
}

/// The boundary is the signed one, so a header that declares none proves nothing.
#[test(should_fail_with = "the signed headers declare no MIME boundary")]
unconstrained fn an_unsigned_boundary_has_no_proof() {
    let _ = text_part(
        header_of("from:billing@telcom.example\r\ncontent-type:text/html\r\n"),
        body_with("\r\nTotal due 760.80 GBP\r\n"),
    );
}

/// A boundary short enough for ordinary content to collide with is refused.
#[test(should_fail_with = "MIME boundary is too short to scope a part")]
unconstrained fn a_short_boundary_has_no_proof() {
    let _ = text_part(
        header_of("content-type:multipart/mixed; boundary=\"ab\"\r\n"),
        body_with("\r\nTotal due 760.80 GBP\r\n"),
    );
}

/// A boundary the body never carries cannot be matched at any offset.
#[test(should_fail_with = "part does not open with the signed boundary")]
unconstrained fn a_boundary_the_body_does_not_carry_has_no_proof() {
    let _ = text_part(
        header_of(
            "content-type:multipart/mixed; boundary=\"NotTheOneThatWasSigned\"\r\n",
        ),
        body_with("\r\nTotal due 760.80 GBP\r\n"),
    );
}

/// A part that never closes is unprovable rather than read to the end of the window.
#[test(should_fail_with = "part has no closing delimiter within PART_MAX_LEN")]
unconstrained fn an_unclosed_part_has_no_proof() {
    let mut body: BoundedVec<u8, SIGNED_MAX_LEN> = BoundedVec::new();
    body.extend_from_array(DELIMITER);
    body.extend_from_array("\r\nContent-Type: text/plain\r\n\r\nTotal due 760.80 GBP\r\n".as_bytes());
    let _ = text_part(signed_header(), body);
}

/// A transfer encoding no table here covers is refused, not read as plain text.
#[test(should_fail_with = "part carries a transfer encoding the decoder does not implement")]
unconstrained fn an_unknown_transfer_encoding_has_no_proof() {
    let _ = part_of(
        "Content-Type: text/plain\r\nContent-Transfer-Encoding: x-uuencode\r\n\r\nTotal due 760.80 GBP\r\n",
    );
}

/// Every part being an attachment leaves nothing to read, and says so rather than reading one.
#[test(should_fail_with = "part is not a text part")]
unconstrained fn a_message_with_no_text_part_has_no_proof() {
    let _ = part_of(
        "Content-Type: application/pdf; name=\"second.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n",
    );
}

/// A `boundary=` in another signed field is not the message's boundary. The Subject is the
/// sender's to write, and a proof scoped by it would read a different part than the reader sees.
#[test]
unconstrained fn a_boundary_in_another_field_is_not_the_boundary() {
    let header = header_of(
        "subject:Invoice boundary=\"decoy\"\r\ncontent-type:multipart/mixed; boundary=\"=_Part_9f2a1c7b4e8d\"\r\n",
    );
    let part = text_part(
        header,
        body_with("Content-Type: text/plain\r\n\r\nTotal due\r\n"),
    );
    assert_eq(part.encoding, ENC_IDENTITY);
    assert_eq(part.bytes.len(), 9);
}

/// Signing the body without signing Content-Type leaves how the bytes divide into parts to
/// whoever relayed them, so there is nothing here to scope a part with.
#[test(should_fail_with = "the signed headers carry no Content-Type")]
unconstrained fn an_unsigned_content_type_scopes_nothing() {
    let header = header_of("from:billing@telcom.example\r\nsubject:Invoice\r\n");
    let _ = text_part(
        header,
        body_with("Content-Type: text/plain\r\n\r\nTotal due\r\n"),
    );
}
