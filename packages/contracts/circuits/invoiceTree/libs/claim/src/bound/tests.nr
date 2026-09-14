use super::{BoundBodyClaim, DECODE_START, join, pack, unpack, assert_root};
use crate::tests::{chunk, behind};
use invoice_commit::{FILE_SEED, NO_CARRY, Carry};

fn bound(range: crate::RangeClaim) -> BoundBodyClaim {
    BoundBodyClaim {
        range, payload_start: 64, payload_end: 124, mime_boundary_commit: 123,
        decode_in: DECODE_START, decode_out: DECODE_START,
        state_in: FILE_SEED, carry_in: NO_CARRY, count_in: 0,
        state_out: FILE_SEED, carry_out: NO_CARRY, count_out: 0,
        key_hashes: [11, 12, 13, 14],
        transport_profile: super::BOUND_TRANSPORT_PROFILE, mime_state_in_commit: 0, mime_state_out_commit: 0,
    }
}

fn pair() -> (BoundBodyClaim, BoundBodyClaim) {
    let l = chunk(0, 0, 64);
    (bound(l), bound(behind(l, chunk(1, 64, 64))))
}

#[test]
fn bound_serialization_is_canonical_and_declaration_ordered() {
    let (c, _) = pair();
    assert_eq(pack(unpack(pack(c))), pack(c));
    assert_eq(pack(c)[crate::CLAIM_FIELDS], 64);
    assert_eq(pack(c)[crate::CLAIM_FIELDS + 20], 14);
}
#[test(should_fail_with = "bound claim fields are not canonical")]
fn widened_decoder_fields_are_refused() {
    let (c, _) = pair(); let mut fields = pack(c); fields[crate::CLAIM_FIELDS + 3] = 256;
    let _ = unpack(fields);
}
#[test]
fn binary_folding_preserves_the_original_body_claim() {
    let (left, right) = pair();
    let got = join(left, right);
    assert_eq(crate::serialize(got.range), crate::serialize(crate::fold(left.range, right.range)));
    assert_eq(got.key_hashes, left.key_hashes);
}
#[test(should_fail_with = "payload start does not chain")]
fn cannot_skip_a_payload_prefix() { let (l, mut r) = pair(); r.payload_start += 4; let _ = join(l, r); }
#[test(should_fail_with = "payload end does not chain")]
fn cannot_omit_a_payload_tail() { let (l, mut r) = pair(); r.payload_end -= 4; let _ = join(l, r); }
#[test(should_fail_with = "base64 decoder state does not chain")]
fn cannot_realign_a_quartet() { let (l, mut r) = pair(); r.decode_in.phase = 1; let _ = join(l, r); }
#[test(should_fail_with = "decoded file state does not chain")]
fn cannot_substitute_a_file_state() { let (l, mut r) = pair(); r.state_in += 1; let _ = join(l, r); }
#[test(should_fail_with = "decoded file carry does not chain")]
fn cannot_substitute_a_partial_pack() { let (l, mut r) = pair(); r.carry_in.value += 1; let _ = join(l, r); }
#[test(should_fail_with = "decoded file count does not chain")]
fn cannot_skip_a_decoded_byte() { let (l, mut r) = pair(); r.count_in += 1; let _ = join(l, r); }
#[test(should_fail_with = "body verification keys do not chain")]
fn cannot_mix_a_different_node_key() { let (l, mut r) = pair(); r.key_hashes[3] += 1; let _ = join(l, r); }
#[test(should_fail_with = "chunk indices are not adjacent")]
fn cannot_duplicate_a_body_leaf() { let (l, _) = pair(); let _ = join(l, l); }
#[test(should_fail_with = "chunk indices are not adjacent")]
fn cannot_reorder_body_leaves() { let (l, r) = pair(); let _ = join(r, l); }

fn root() -> BoundBodyClaim {
    let mut r = chunk(0, 0, 128);
    r.sha_state_in = crate::SHA256_IV; r.kind = crate::KIND_FINAL;
    r.back_halo_commit = crate::boundary::zero_back_halo(); r.fwd_halo_commit = crate::boundary::zero_fwd_halo();
    r.cand_chain_in = crate::candidate::CAND_CHAIN_SEED; r.cand_chain_out = r.cand_chain_in;
    r.ref_state_in = crate::refscan::REF_STATE_START; r.ref_state_out = r.ref_state_in; r.inflate_bit_in = crate::inflate::INFLATE_BIT_START; r.inflate_bit_out = r.inflate_bit_in;
    let mut c = bound(r); c.count_out = 1; c.carry_out = Carry { value: 65, len: 1 }; c
}
#[test]
fn root_flushes_the_file_and_keeps_signed_body_length() {
    let c = root(); let (len, commitment, file_len) = assert_root(c);
    assert_eq(len, 128); assert_eq(file_len, 1);
    assert_eq(commitment, invoice_commit::file_flush(c.state_out, c.carry_out));
}
#[test(should_fail_with = "decoded file does not start at FILE_SEED")]
fn cannot_prepend_unproven_decoded_bytes() { let mut c = root(); c.state_in += 1; let _ = assert_root(c); }
#[test(should_fail_with = "decoded file starts after its first byte")]
fn cannot_start_after_a_missing_prefix() { let mut c = root(); c.count_in = 31; let _ = assert_root(c); }
#[test(should_fail_with = "attachment MIME boundary extends past the signed body")]
fn cannot_end_outside_signed_bytes() { let mut c = root(); c.payload_end = 128; let _ = assert_root(c); }

#[test(should_fail_with = "MIME boundary does not chain")]
fn cannot_replace_the_closing_mime_boundary() {
    let (left, mut right) = pair(); right.mime_boundary_commit += 1;
    let _ = join(left, right);
}

#[test(should_fail_with = "MIME parser state does not chain")]
fn cannot_skip_or_replace_mime_parser_state() { let (l, mut r) = pair(); r.mime_state_in_commit += 1; let _ = join(l, r); }
#[test(should_fail_with = "body transport profile is not version3")]
fn cannot_reinterpret_legacy_semantic_body_as_pdf_transport() { let mut c = root(); c.transport_profile = 2; let _ = assert_root(c); }
