use super::{initial, parse, parse_gathered, assert_complete, header_step, empty_header, finish_header_block, pack, step, HeaderState, MimeState, BOUNDARY_BYTES, LIMBS, HEADERS};

fn limbs<let N: u32>(s: str<N>) -> [Field; LIMBS] {
    let mut out = [0; LIMBS]; for i in 0..N { out = pack(out, i, s.as_bytes()[i]); } out
}

fn boundary<let N: u32>(s: str<N>) -> [u8; BOUNDARY_BYTES] {
    let mut out = [0; BOUNDARY_BYTES]; for i in 0..N { out[i] = s.as_bytes()[i]; } out
}
fn headers<let N: u32>(s: str<N>) -> HeaderState {
    let mut h = empty_header();
    for c in s.as_bytes() { let (next, done) = header_step(h, c); assert(!done); h = next; }
    finish_header_block(h)
}
fn complete<let N: u32>(body: str<N>, start: u32, end: u32) -> super::MimeState {
    let state = parse(body.as_bytes(), N, 0, initial(boundary("b"), 1), start, end);
    assert_complete(state); state
}
fn locate<let N: u32, let M: u32>(s: str<N>, needle: str<M>) -> u32 {
    let bytes = s.as_bytes(); let chars = needle.as_bytes(); let mut at = N;
    for i in 0..N {
        let mut same = i + M <= N;
        for j in 0..M { let k = if i + j < N { i + j } else { 0 }; same = same & (bytes[k] == chars[j]); }
        if same & (at == N) { at = i; }
    }
    assert(at != N, "synthetic test substring missing"); at
}

#[test]
fn unpack_inverts_pack_at_every_limb_edge() {
    let text = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-.+=/~!";
    for len in [1, 23, 24, 25, 48, 49, 70] {
        let mut packed = [0; LIMBS];
        for i in 0..70 { if i < len { packed = pack(packed, i, text.as_bytes()[i]); } }
        let bytes = super::unpack(packed, len);
        for i in 0..70 { assert(bytes[i] == if i < len { text.as_bytes()[i] } else { 0 }); }
    }
}

#[test]
unconstrained fn header_case_order_folding_quoted_escapes_and_unrelated_fields() {
    let h = headers("X-Note: value\r\nCoNtEnT-TrAnSfEr-EnCoDiNg: 8bit\r\ncontent-type: MULTIPART/MIXED;\r\n\tboundary=\"a\\=b\"\r\n");
    assert_eq(h.media, 1); assert_eq(h.encoding, 2); assert(h.has_boundary);
    assert_eq(h.limbs, limbs("a=b")); assert_eq(h.boundary_len, 3);
}
#[test(should_fail_with = "duplicate MIME structural header")]
unconstrained fn duplicate_content_type_is_refused() { let _ = headers("Content-Type: application/pdf\r\ncontent-type: text/plain\r\n"); }
#[test(should_fail_with = "duplicate MIME structural header")]
unconstrained fn duplicate_encoding_is_refused() { let _ = headers("Content-Transfer-Encoding: base64\r\nCONTENT-TRANSFER-ENCODING: 7bit\r\n"); }
#[test(should_fail_with = "duplicate MIME structural header")]
unconstrained fn duplicate_disposition_is_refused() { let _ = headers("Content-Disposition: attachment\r\ncontent-disposition: inline\r\n"); }
#[test(should_fail_with = "duplicate MIME boundary parameter")]
unconstrained fn conflicting_boundary_parameter_is_refused() { let _ = headers("Content-Type: multipart/mixed; boundary=b; BOUNDARY=c\r\n"); }
#[test(should_fail_with = "extended MIME boundary parameters are unsupported")]
unconstrained fn extended_boundary_cannot_override_an_ordinary_parameter() { let _ = headers("Content-Type: multipart/mixed; boundary=b; boundary*=UTF-8''c\r\n"); }
#[test(should_fail_with = "incomplete MIME structural header")]
unconstrained fn unclosed_quoted_parameter_is_refused() { let _ = headers("Content-Type: multipart/mixed; boundary=\"b\r\n"); }
#[test(should_fail_with = "MIME header CR is not followed by LF")]
unconstrained fn malformed_header_newline_is_refused() { let _ = headers("Content-Type: application/pdf\rContent-Transfer-Encoding: base64"); }

#[test]
unconstrained fn opaque_money_bank_html_images_and_preamble_do_not_become_pdf_evidence() {
    let body = "Preamble: total GBP999999\r\n--b\r\nContent-Type: multipart/alternative; boundary=child\r\n\r\nInner preamble\r\n--child\r\nContent-Type: text/plain\r\n\r\nTotal GBP9999.99 IBAN GB82WEST12345698765432\r\n--child\r\nContent-Type: text/html\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<p>Pay USD1=2E00</p>\r\n--child--\r\nInner epilogue\r\n--b\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n--b\r\nContent-Disposition: attachment; filename=\"GBP9.00.pdf\"\r\nCONTENT-TRANSFER-ENCODING: BASE64\r\nContent-Type: APPLICATION/PDF;\r\n name=\"invoice.pdf\"\r\n\r\nJVBERi0xLjQ=\r\n--b\r\nX-Other: ignored\r\n\r\nMore terms and EUR999999\r\n--b-- \t\r\nEpilogue\r\n";
    let start = locate(body, "JVBERi0xLjQ=");
    let s = complete(body, start, start + 14);
    assert_eq(s.pdf_count, 1); assert_eq(s.parts, 6); assert_eq(s.depth, 0);
}

/// The header bytes in order, padded, as the reference walk reads them.
fn gathered<let N: u32, let H: u32>(state: MimeState, bytes: [u8; N], len: u32, start: u32, ps: u32, pe: u32) -> ([u8; H], u32) {
    let mut s = state; let mut out = [0; H]; let mut n: u32 = 0;
    for i in 0..N {
        if i < len {
            if s.mode == HEADERS { out[n] = bytes[i]; n += 1; }
            s = step(s, bytes[i], start + i, ps, pe);
        }
    }
    (out, n)
}

// The gathered parse is the reference parse at every seam, including one inside a header block.
#[test]
unconstrained fn gathered_parse_matches_the_reference_at_every_seam() {
    let body = "--b\r\nContent-Type: text/html\r\n\r\n<p>Invoice attached</p>\r\n--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQ=\r\n--b--\r\n";
    let start = locate(body, "JVBERi0xLjQ="); let end = start + 14;
    let bytes = body.as_bytes(); let n = bytes.len();
    let whole = complete(body, start, end);
    for split in 0..n + 1 {
        let s0 = initial(boundary("b"), 1);
        let (h1, l1) = gathered::<_, 200>(s0, bytes, split, 0, start, end);
        let s1 = parse_gathered(bytes, split, 0, s0, start, end, h1, l1);
        assert_eq(s1, parse(bytes, split, 0, s0, start, end));
        let mut rest = [0; 200]; let mut rest_len: u32 = 0;
        for i in split..n { rest[rest_len] = bytes[i]; rest_len += 1; }
        let (h2, l2) = gathered::<_, 200>(s1, rest, rest_len, split, start, end);
        let s2 = parse_gathered(rest, rest_len, split, s1, start, end, h2, l2);
        assert_eq(s2, whole);
    }
}
#[test(should_fail_with = "a gathered MIME header byte differs from the chunk")]
unconstrained fn gathered_headers_cannot_lie_about_a_byte() {
    let body = "--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n--b--\r\n";
    let start = locate(body, "eA=="); let bytes = body.as_bytes();
    let s0 = initial(boundary("b"), 1);
    let (mut h, l) = gathered::<_, 200>(s0, bytes, bytes.len(), 0, start, start + 6);
    h[0] = 88;
    let _ = parse_gathered(bytes, bytes.len(), 0, s0, start, start + 6, h, l);
}
#[test(should_fail_with = "the gathered MIME headers hold bytes the chunk does not")]
unconstrained fn gathered_headers_cannot_carry_extra_bytes() {
    let body = "--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n--b--\r\n";
    let start = locate(body, "eA=="); let bytes = body.as_bytes();
    let s0 = initial(boundary("b"), 1);
    let (mut h, l) = gathered::<_, 200>(s0, bytes, bytes.len(), 0, start, start + 6);
    // A plausible header start, so the header machine accepts it and only the walk can refuse it.
    h[l] = 88;
    let _ = parse_gathered(bytes, bytes.len(), 0, s0, start, start + 6, h, l + 1);
}

#[test]
unconstrained fn every_seam_preserves_header_boundary_and_pdf_parser_state() {
    let body = "--b\r\nContent-Type: text/html\r\n\r\n<p>Invoice attached</p>\r\n--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQ=\r\n--b--\r\n";
    let start = locate(body, "JVBERi0xLjQ="); let end = start + 14;
    let whole = complete(body, start, end);
    for split in 0..body.as_bytes().len() + 1 {
        let mut state = initial(boundary("b"), 1);
        state = parse(body.as_bytes(), split, 0, state, start, end);
        for i in split..body.as_bytes().len() { state = super::step(state, body.as_bytes()[i], i, start, end); }
        assert_eq(state, whole);
    }
}

#[test]
unconstrained fn fast_payload_matches_the_general_machine_with_split_crlf() {
    let prefix = "--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n";
    let payload = "JVBERi0xLjQ=\r\n".as_bytes();
    let state = parse(prefix.as_bytes(), prefix.as_bytes().len(), 0, initial(boundary("b"), 1), prefix.as_bytes().len(), prefix.as_bytes().len() + payload.len());
    let generic = parse(payload, payload.len(), prefix.as_bytes().len(), state, prefix.as_bytes().len(), prefix.as_bytes().len() + payload.len());
    let fast = super::fast_payload(payload, payload.len(), prefix.as_bytes().len(), state);
    assert_eq(fast, generic);
    let first = super::fast_payload(payload, payload.len() - 1, prefix.as_bytes().len(), state);
    let last = super::fast_payload("\n".as_bytes(), 1, prefix.as_bytes().len() + payload.len() - 1, first);
    assert_eq(last, generic);
}

#[test(should_fail_with = "MIME message carries multiple PDF parts")]
unconstrained fn extra_pdf_is_refused_even_after_the_selected_pdf() {
    let body = "--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neQ==\r\n--b--\r\n";
    let start = locate(body, "eA=="); let _ = complete(body, start, start + 6);
}
#[test(should_fail_with = "PDF MIME part must be base64 encoded")]
unconstrained fn pdf_encoding_cannot_be_witness_selected() {
    let body = "--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: 7bit\r\n\r\neA==\r\n--b--\r\n";
    let start = locate(body, "eA=="); let _ = complete(body, start, start + 6);
}
#[test(should_fail_with = "parent MIME boundary appears before child closes")]
unconstrained fn parent_cannot_terminate_an_open_child() {
    let _ = complete("--b\r\nContent-Type: multipart/mixed; boundary=c\r\n\r\n--c\r\n\r\nText\r\n--b--\r\n", 10, 20);
}
// A boundary is decided at its own length, so a child that extends its parent is unambiguous
// until a line satisfies both; that line is what is refused.
#[test]
unconstrained fn child_boundary_may_extend_the_parent_when_no_line_is_ambiguous() {
    let body = "--b\r\nContent-Type: multipart/mixed; boundary=bc\r\n\r\n--bc\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n--bc--\r\n--b--\r\n";
    let start = locate(body, "eA=="); let _ = complete(body, start, start + 6);
}
#[test(should_fail_with = "ambiguous MIME boundary line")]
unconstrained fn a_line_closing_the_parent_and_opening_the_child_is_refused() {
    let _ = complete("--b\r\nContent-Type: multipart/mixed; boundary=b--\r\n\r\n--b--\r\n", 10, 20);
}
#[test(should_fail_with = "MIME body ends before every multipart closes")]
unconstrained fn missing_final_delimiter_is_refused() {
    let body = "--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n";
    let start = locate(body, "eA=="); let _ = complete(body, start, start + 6);
}
#[test(should_fail_with = "PDF headers do not end at the declared payload start")]
unconstrained fn cannot_omit_pdf_payload_prefix() {
    let body = "--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n--b--\r\n";
    let start = locate(body, "eA=="); let _ = complete(body, start + 1, start + 6);
}
#[test(should_fail_with = "PDF MIME delimiter does not begin at the declared payload end")]
unconstrained fn cannot_omit_pdf_payload_tail() {
    let body = "--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n--b--\r\n";
    let start = locate(body, "eA=="); let _ = complete(body, start, start + 4);
}

#[test]
unconstrained fn three_active_multipart_levels_are_supported() {
    let body = "--b\r\nContent-Type: multipart/mixed; boundary=c\r\n\r\n--c\r\nContent-Type: multipart/alternative; boundary=d\r\n\r\n--d\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n--d--\r\n--c--\r\n--b--\r\n";
    let start = locate(body, "eA=="); assert_eq(complete(body, start, start + 6).parts, 3);
}
#[test(should_fail_with = "MIME nesting exceeds depth three")]
unconstrained fn fourth_active_multipart_level_is_refused() {
    let _ = complete("--b\r\nContent-Type: multipart/mixed; boundary=c\r\n\r\n--c\r\nContent-Type: multipart/alternative; boundary=d\r\n\r\n--d\r\nContent-Type: multipart/mixed; boundary=e\r\n\r\n", 10, 20);
}
#[test(should_fail_with = "MIME message exceeds sixteen parts")]
unconstrained fn seventeenth_part_is_refused_even_when_opaque() {
    let body = "--b\r\n\r\nx\r\n".as_bytes(); let mut s = initial(boundary("b"), 1);
    for i in 0..17 { s = parse(body, body.len(), i * body.len(), s, 10, 20); }
}
#[test]
unconstrained fn shorter_child_boundary_opens_and_closes_under_a_longer_parent() {
    let s = initial(boundary("longboundary"), 12);
    let body = "--longboundary\r\nContent-Type: multipart/mixed; boundary=long\r\n\r\n--long\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\neA==\r\n--long--\r\n--longboundary--\r\n";
    let start = locate(body, "eA==");
    let state = parse(body.as_bytes(), body.as_bytes().len(), 0, s, start, start + 6);
    assert_complete(state);
}
#[test]
unconstrained fn long_transport_prefix_and_opaque_bare_newlines_are_supported() {
    let opaque = [65; 1024]; let mut s = initial(boundary("b"), 1);
    s = parse(opaque, 1024, 0, s, 1103, 1109);
    // The prefix exceeds the old768-byte grammar limit before its first part even begins.
    let prefix = "\nopaque\rbyte\r\n--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n".as_bytes();
    let start = 1024 + prefix.len();
    s = parse(prefix, prefix.len(), 1024, s, start, start + 6);
    let tail = "eA==\r\n--b--\r\n".as_bytes();
    s = parse(tail, tail.len(), start, s, start, start + 6); assert_complete(s);
}
