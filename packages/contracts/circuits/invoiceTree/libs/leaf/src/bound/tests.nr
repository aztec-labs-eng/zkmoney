use super::decode;
use invoice_claim::bound::{DECODE_START, assert_decode_finished};
use invoice_commit::{FILE_SEED, NO_CARRY, file_absorb, file_flush};

#[test]
fn rfc4648_vectors_and_padding() {
    let one = decode("Zg==".as_bytes(), 0, 4, DECODE_START);
    assert_eq(one.count, 1); assert_eq(one.bytes[0], 102); assert_decode_finished(one.state);
    let two = decode("Zm8=".as_bytes(), 0, 4, DECODE_START);
    assert_eq(two.count, 2); assert_eq(two.bytes[0], 102); assert_eq(two.bytes[1], 111); assert_decode_finished(two.state);
    let three = decode("Zm9v".as_bytes(), 0, 4, DECODE_START);
    assert_eq(three.count, 3); assert_eq([three.bytes[0], three.bytes[1], three.bytes[2]], [102, 111, 111]); assert_decode_finished(three.state);
}

#[test]
fn every_split_preserves_every_byte_and_file_commitment() {
    let chars = "JVBERi0xLjQNCmZvb2Jhcg==\r\n".as_bytes();
    let whole = decode(chars, 0, 26, DECODE_START);
    let (s, c) = file_absorb(FILE_SEED, NO_CARRY, whole.bytes, whole.count);
    for split in 0..27 {
        let left = decode(chars, 0, split, DECODE_START);
        let right = decode(chars, split, 26, left.state);
        assert_decode_finished(right.state);
        assert_eq(left.count + right.count, whole.count);
        let (ls, lc) = file_absorb(FILE_SEED, NO_CARRY, left.bytes, left.count);
        let (rs, rc) = file_absorb(ls, lc, right.bytes, right.count);
        assert_eq(file_flush(rs, rc), file_flush(s, c));
    }
}

#[test]
fn line_breaks_and_owned_intersections_do_not_emit_bytes() {
    let got = decode("!!Z\rm\n9v??".as_bytes(), 2, 8, DECODE_START);
    assert_eq(got.count, 3); assert_eq([got.bytes[0], got.bytes[1], got.bytes[2]], [102, 111, 111]);
    assert_decode_finished(got.state);
}

#[test(should_fail_with = "base64 has nonzero one-byte padding bits")]
fn refuses_noncanonical_one_byte_padding() { let _ = decode("Zh==".as_bytes(), 0, 4, DECODE_START); }
#[test(should_fail_with = "base64 has nonzero two-byte padding bits")]
fn refuses_noncanonical_two_byte_padding() { let _ = decode("Zm9=".as_bytes(), 0, 4, DECODE_START); }
#[test(should_fail_with = "base64 data appears after padding")]
fn refuses_more_data_after_padding() { let _ = decode("Zg==Zm9v".as_bytes(), 0, 8, DECODE_START); }
#[test(should_fail_with = "base64 has excess padding")]
fn refuses_excess_padding() { let _ = decode("Zg===".as_bytes(), 0, 5, DECODE_START); }
#[test(should_fail_with = "base64 padding appears at the wrong phase")]
fn refuses_padding_before_any_data() { let _ = decode("====".as_bytes(), 0, 4, DECODE_START); }
#[test(should_fail_with = "payload ends inside a base64 quartet")]
fn refuses_truncated_quartet() { assert_decode_finished(decode("Zm8".as_bytes(), 0, 3, DECODE_START).state); }
#[test(should_fail_with = "payload ends inside a base64 quartet")]
fn refuses_missing_second_padding_across_chunks() {
    let first = decode("Zg=".as_bytes(), 0, 3, DECODE_START);
    assert_decode_finished(decode("\r\n".as_bytes(), 0, 2, first.state).state);
}
#[test(should_fail_with = "attachment holds a byte outside the base64 alphabet")]
fn refuses_mime_headers_inside_payload() { let _ = decode("Zg==--".as_bytes(), 0, 6, DECODE_START); }

fn envelope() -> ([u8; invoice_claim::boundary::LEAF_WINDOW], invoice_claim::RangeClaim, super::BindingWitness) {
    let prefix = "--b\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n\r\n--b\r\nContent-Type: application/pdf; name=\"invoice.pdf\"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=\"invoice.pdf\"\r\n\r\n".as_bytes();
    let tail = "JVBERi0xLjQ=\r\n--b--\r\n".as_bytes();
    let mut window = [0; invoice_claim::boundary::LEAF_WINDOW];
    for i in 0..prefix.len() { window[invoice_claim::boundary::HALO_BACK + i] = prefix[i]; }
    for i in 0..tail.len() { window[invoice_claim::boundary::HALO_BACK + prefix.len() + i] = tail[i]; }
    let mut range = invoice_claim::deserialize([0; invoice_claim::CLAIM_FIELDS]);
    range.chunk_count = 1; range.byte_len = prefix.len() + tail.len(); range.kind = invoice_claim::KIND_FINAL;
    let mut boundary = [0; super::MIME_BOUNDARY_MAX]; boundary[0] = 98;
    let mut filename = [0; super::MIME_FILENAME_MAX];
    for i in 0..11 { filename[i] = "invoice.pdf".as_bytes()[i]; }
    let binding = super::BindingWitness {
        payload_start: prefix.len(), payload_end: prefix.len() + 14,
        decode_in: DECODE_START, state_in: FILE_SEED, carry_in: NO_CARRY, count_in: 0,
        key_hashes: [11, 12, 13, 14], boundary, boundary_len: 1, filename, filename_len: 11,
    };
    (window, range, binding)
}

#[test]
fn complete_canonical_mime_has_exactly_one_attachment() {
    let (window, range, binding) = envelope();
    let got = super::canonical_mime(window, range, binding);
    assert_eq(got, invoice_commit::window_commit(super::MIME_BOUNDARY_TAG, binding.boundary, 1));
    super::assert_framing(window, range, binding);
}

#[test]
unconstrained fn a_final_leaf_binds_the_complete_file_including_padding() {
    let (window, range, binding) = envelope();
    let witness = crate::LeafWitness {
        window, first_index: 0, start_offset: 0, byte_len: range.byte_len,
        sha_state_in: invoice_claim::SHA256_IV,
        cand_chain_in: invoice_claim::candidate::CAND_CHAIN_SEED,
        ref_state_in: invoice_claim::refscan::REF_STATE_START,
        inflate_bit_in: invoice_claim::inflate::INFLATE_BIT_START,
        sender_at: 0, sender_len: 0,
    };
    let claim = super::prove_bound_final(witness, binding);
    let (body_len, file_commit, file_len) = invoice_claim::bound::assert_root(claim);
    assert_eq(body_len, range.byte_len); assert_eq(file_len, 8);
    let expected = [37, 80, 68, 70, 45, 49, 46, 52];
    let (state, carry) = file_absorb(FILE_SEED, NO_CARRY, expected, 8);
    assert_eq(file_commit, file_flush(state, carry));
}

#[test(should_fail_with = "unsupported canonical MIME envelope")]
fn extra_part_or_nonempty_text_is_refused() {
    let (mut window, range, binding) = envelope();
    // The empty text part's final CRLF cannot become another part or visible alternative text.
    window[invoice_claim::boundary::HALO_BACK + 80] = 65;
    let _ = super::canonical_mime(window, range, binding);
}
#[test(should_fail_with = "unsupported canonical MIME envelope")]
fn changed_header_case_or_nested_multipart_is_refused() {
    let (mut window, range, binding) = envelope();
    window[invoice_claim::boundary::HALO_BACK + 5] = 99;
    let _ = super::canonical_mime(window, range, binding);
}
#[test(should_fail_with = "MIME closing boundary is not the signed body's end")]
fn another_attachment_or_epilogue_after_closing_boundary_is_refused() {
    let (window, mut range, binding) = envelope(); range.byte_len += 64;
    let _ = super::canonical_mime(window, range, binding);
}
#[test(should_fail_with = "MIME boundary or filename differs")]
fn substituted_closing_boundary_is_refused() {
    let (mut window, range, binding) = envelope();
    window[invoice_claim::boundary::HALO_BACK + binding.payload_end + 2] = 99;
    let _ = super::canonical_mime(window, range, binding);
}
#[test(should_fail_with = "unsupported MIME filename character or padding")]
fn filename_header_injection_is_refused() {
    let (window, range, mut binding) = envelope(); binding.filename[2] = 13;
    let _ = super::canonical_mime(window, range, binding);
}
#[test(should_fail_with = "MIME prefix does not end at the payload start")]
fn cannot_start_at_a_later_quartet() {
    let (window, range, mut binding) = envelope(); binding.payload_start += 4;
    let _ = super::canonical_mime(window, range, binding);
}

fn append<let N: u32>(mut window: [u8; invoice_claim::boundary::LEAF_WINDOW], at: u32, text: str<N>) -> ([u8; invoice_claim::boundary::LEAF_WINDOW], u32) {
    for i in 0..N { window[at + i] = text.as_bytes()[i]; }
    (window, at + N)
}

fn profiled_envelope<let N: u32, let B: u32>(name: str<N>, boundary: str<B>) -> ([u8; invoice_claim::boundary::LEAF_WINDOW], invoice_claim::RangeClaim, super::BindingWitness) {
    let (_, mut range, mut binding) = envelope();
    let (w, at) = append([0; invoice_claim::boundary::LEAF_WINDOW], invoice_claim::boundary::HALO_BACK, "--");
    let (w, at) = append(w, at, boundary);
    let (w, at) = append(w, at, "\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n\r\n--");
    let (w, at) = append(w, at, boundary);
    let (w, at) = append(w, at, "\r\nContent-Type: application/pdf; name=\"");
    let (w, at) = append(w, at, name);
    let (w, at) = append(w, at, "\"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=\"");
    let (w, at) = append(w, at, name);
    let (w, at) = append(w, at, "\"\r\n\r\n");
    binding.payload_start = at - invoice_claim::boundary::HALO_BACK;
    binding.payload_end = binding.payload_start + 14;
    binding.filename = [0; super::MIME_FILENAME_MAX]; binding.filename_len = N;
    for i in 0..N { binding.filename[i] = name.as_bytes()[i]; }
    binding.boundary = [0; super::MIME_BOUNDARY_MAX]; binding.boundary_len = B;
    for i in 0..B { binding.boundary[i] = boundary.as_bytes()[i]; }
    let (w, at) = append(w, at, "JVBERi0xLjQ=\r\n--");
    let (w, at) = append(w, at, boundary);
    let (w, at) = append(w, at, "--\r\n");
    range.byte_len = at - invoice_claim::boundary::HALO_BACK;
    (w, range, binding)
}

fn named_envelope<let N: u32>(name: str<N>) -> ([u8; invoice_claim::boundary::LEAF_WINDOW], invoice_claim::RangeClaim, super::BindingWitness) {
    profiled_envelope(name, "b")
}

#[test]
unconstrained fn canonical_body_claim_matches_the_existing_complete_sweeper() {
    for which in 0..4 {
        let (window, range, binding) = if which == 0 { named_envelope("GBP100.pdf") }
            else if which == 1 { named_envelope("IBAN-GB29NWBK60161331926819.pdf") }
            else if which == 2 { named_envelope("account_12345678.pdf") }
            else { named_envelope("invoice-2026-001.pdf") };
        let witness = crate::LeafWitness {
            window, first_index: 0, start_offset: 0, byte_len: range.byte_len,
            sha_state_in: invoice_claim::SHA256_IV, cand_chain_in: invoice_claim::candidate::CAND_CHAIN_SEED,
            ref_state_in: invoice_claim::refscan::REF_STATE_START, inflate_bit_in: invoice_claim::inflate::INFLATE_BIT_START,
            sender_at: 0, sender_len: 0,
        };
        let bound = super::prove_bound_final(witness, binding);
        let legacy = crate::prove_final(witness);
        assert_eq(invoice_claim::serialize(bound.range), invoice_claim::serialize(legacy));
    }
}

#[test(should_fail_with = "chunk carries more currency figures than MAX_CHUNK_CANDIDATES")]
unconstrained fn a_price_hidden_in_repeated_filename_is_refused() {
    let (window, range, binding) = named_envelope("GBP100.00.pdf");
    super::assert_empty_prefix(window, range, binding);
}

#[test(should_fail_with = "MIME prefix carries a payout destination")]
unconstrained fn an_iban_hidden_in_filename_is_refused() {
    let (window, range, binding) = named_envelope("IBAN GB29NWBK60161331926819.pdf");
    super::assert_empty_prefix(window, range, binding);
}

#[test(should_fail_with = "MIME prefix carries a payout destination")]
unconstrained fn an_account_hidden_in_filename_is_refused() {
    let (window, range, binding) = named_envelope("acc=12345678.pdf");
    super::assert_empty_prefix(window, range, binding);
}

#[test(should_fail_with = "base64 data appears after padding")]
fn bank_introduction_inside_payload_cannot_hide_a_destination() {
    let _ = decode("acc=12345678".as_bytes(), 0, 12, DECODE_START);
}

#[test(should_fail_with = "MIME prefix carries a payout destination")]
unconstrained fn account_token_hidden_in_a_closing_boundary_is_already_refused_in_prefix() {
    let (window, range, binding) = profiled_envelope("invoice.pdf", "acc=12345678");
    let _ = super::canonical_mime(window, range, binding);
    super::assert_empty_prefix(window, range, binding);
}

#[test(should_fail_with = "MIME prefix carries a payout destination")]
unconstrained fn mixed_case_iban_hidden_in_boundary_is_refused() {
    let (window, range, binding) = profiled_envelope("invoice.pdf", "iBaN=GB29NWBK60161331926819");
    let _ = super::canonical_mime(window, range, binding);
    super::assert_empty_prefix(window, range, binding);
}

#[test]
unconstrained fn existing_harness_boundary_is_admitted_and_scanned() {
    let (window, range, binding) = profiled_envelope("invoice.pdf", "----=_Part_invoice_0413");
    let _ = super::canonical_mime(window, range, binding);
    super::assert_empty_prefix(window, range, binding);
}
