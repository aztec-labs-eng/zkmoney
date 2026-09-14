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


/// The header bytes of `bytes` in order, as the reference walk reads them, padded to the hint.
fn gather<let N: u32>(state: super::mime::MimeState, bytes: [u8; N], start: u32, payload_start: u32, payload_end: u32) -> ([u8; super::MIME_HEADER_HINT], u32) {
    let mut s = state;
    let mut out = [0; super::MIME_HEADER_HINT];
    let mut n: u32 = 0;
    for i in 0..N {
        if s.mode == super::mime::HEADERS { out[n] = bytes[i]; n += 1; }
        s = super::mime::step(s, bytes[i], start + i, payload_start, payload_end);
    }
    (out, n)
}
fn full_transport() -> (crate::LeafWitness, super::BindingWitness) {
    let prefix = "Preamble GBP99999\r\n--b\r\nContent-Type: text/plain\r\n\r\nTotal GBP9999.99 IBAN GB82WEST12345698765432\r\n--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n".as_bytes();
    let tail = "JVBERi0xLjQ=\r\n--b\r\nContent-Type: text/html\r\n\r\n<p>Another total USD90000.00</p>\r\n--b--\r\nEpilogue\r\n".as_bytes();
    let mut window = [0; invoice_claim::boundary::LEAF_WINDOW];
    for i in 0..prefix.len() { window[invoice_claim::boundary::HALO_BACK + i] = prefix[i]; }
    for i in 0..tail.len() { window[invoice_claim::boundary::HALO_BACK + prefix.len() + i] = tail[i]; }
    let mut boundary = [0; super::MIME_BOUNDARY_MAX]; boundary[0] = 98;
    let mut body = [0; 300];
    for i in 0..prefix.len() { body[i] = prefix[i]; }
    for i in 0..tail.len() { body[prefix.len() + i] = tail[i]; }
    let (headers, header_len) = gather(super::mime::initial(boundary, 1), body, 0, prefix.len(), prefix.len() + 14);
    (crate::LeafWitness {
        window, first_index: 0, start_offset: 0, byte_len: prefix.len() + tail.len(),
        sha_state_in: invoice_claim::SHA256_IV,
        cand_chain_in: invoice_claim::candidate::CAND_CHAIN_SEED,
        ref_state_in: invoice_claim::refscan::REF_STATE_START,
        inflate_bit_in: invoice_claim::inflate::INFLATE_BIT_START,
        sender_at: 0, sender_len: 0,
    }, super::BindingWitness {
        payload_start: prefix.len(), payload_end: prefix.len() + 14,
        decode_in: DECODE_START, state_in: FILE_SEED, carry_in: NO_CARRY, count_in: 0,
        key_hashes: [11, 12, 13, 14], boundary, boundary_len: 1,
        mime_in: super::mime::initial(boundary, 1),
        headers, header_len,
    })
}
#[test]
unconstrained fn final_leaf_authenticates_transport_but_only_decodes_pdf() {
    let (witness, binding) = full_transport();
    let claim = super::prove_bound_final(witness, binding);
    let (body_len, file_commit, file_len) = invoice_claim::bound::assert_root(claim);
    assert_eq(body_len, witness.byte_len); assert_eq(file_len, 8);
    let (state, carry) = file_absorb(FILE_SEED, NO_CARRY, [37, 80, 68, 70, 45, 49, 46, 52], 8);
    assert_eq(file_commit, file_flush(state, carry));
    assert_eq(claim.transport_profile, 3); assert_eq(claim.range.cand_count, 0);
    assert_eq(claim.range.max_minor, 0); assert_eq(claim.range.cand_chain_in, claim.range.cand_chain_out);
    assert_eq(invoice_destination::pack(claim.range.dest), invoice_destination::pack(invoice_destination::DEST_NONE));
    assert_eq(claim.range.ref_state_in, claim.range.ref_state_out);
    assert_eq(claim.range.inflate_bit_in, claim.range.inflate_bit_out);
    assert_eq(claim.range.sender_commit, 0);
}
#[test(should_fail_with = "MIME parser does not start at the root boundary")]
unconstrained fn first_leaf_cannot_start_after_hidden_mime_parts() {
    let (witness, mut binding) = full_transport(); binding.mime_in.parts = 1;
    let _ = super::prove_bound_final(witness, binding);
}
#[test(should_fail_with = "transport-only candidate placeholder is not canonical")]
unconstrained fn transport_claim_cannot_smuggle_a_cover_candidate_chain() {
    let (mut witness, binding) = full_transport(); witness.cand_chain_in += 1;
    let _ = super::prove_bound_final(witness, binding);
}
#[test(should_fail_with = "fast PDF leaf is not inside an authenticated PDF part")]
unconstrained fn fast_payload_cannot_skip_mime_headers() {
    let (mut witness, mut binding) = full_transport();
    witness.first_index = 1; witness.byte_len = 64; witness.start_offset = binding.payload_start;
    binding.payload_end = binding.payload_start + 64;
    let _ = super::prove_bound_base64(witness, binding);
}
