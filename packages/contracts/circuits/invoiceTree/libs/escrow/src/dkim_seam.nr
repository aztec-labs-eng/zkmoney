//! The escrow's DKIM witness, and the decode into the one verifier.
//!
//! `invoice_dkim::verify_dkim` does the work, in a lib crate `zkEmail` also depends on, so the two
//! circuits check the same signature rather than two shapes that happen to agree. What is here is
//! the decode: the escrow takes the witness FLAT, as fields, and this turns it into an
//! `invoice_dkim::DkimWitness`.
//!
//! # Why the witness is flat
//!
//! An Aztec private function's arguments are Fields, hashed into one `args_hash` by the circuit
//! itself, so every argument is paid for twice — once as a witness and once in that hash. The
//! header alone is a `BoundedVec<u8, 1024>`, which is 1,025 arguments carrying one byte each.
//! Packed 31 bytes to a field it is 34, and the whole witness fits in `DKIM_WITNESS_FIELDS`.

use invoice_dkim::{DkimWitnessOf, key::EitherKey, verify_dkim as verify_signature};
use invoice_leaf_lib::bound::mime::{empty_header, finish_header_block, header_step, unpack};
use zkemail::{KEY_LIMBS_2048, Sequence};

/// Largest canonicalised signed header block. Matches `zkEmail`.
pub global HEADER_MAX_LEN: u32 = 1024;

/// Bytes per field in the packed header. 31 keeps the packing injective under BN254.
pub global HEADER_PACK_BYTES: u32 = 31;

/// Fields the packed header occupies.
pub global HEADER_FIELDS: u32 = (HEADER_MAX_LEN + HEADER_PACK_BYTES - 1) / HEADER_PACK_BYTES;

/// Where each block of the flat witness begins.
///
/// `[packed header | header length | signature | modulus | redc | dkim_field | from_field |
///   body_hash_index | sdid | from_domain | expiry]`, with each `Sequence` a `(index, length)`
/// pair. The blocks after the header are `zkEmail::dkim::DkimWitness`'s own fields in declaration
/// order, so the promotion is a decode and not a reshape.
pub global HEADER_LEN_AT: u32 = HEADER_FIELDS;
pub global SIGNATURE_AT: u32 = HEADER_LEN_AT + 1;
pub global MODULUS_AT: u32 = SIGNATURE_AT + KEY_LIMBS_2048;
pub global REDC_AT: u32 = MODULUS_AT + KEY_LIMBS_2048;
pub global DKIM_FIELD_AT: u32 = REDC_AT + KEY_LIMBS_2048;
pub global FROM_FIELD_AT: u32 = DKIM_FIELD_AT + 2;
pub global BODY_HASH_INDEX_AT: u32 = FROM_FIELD_AT + 2;
pub global SDID_AT: u32 = BODY_HASH_INDEX_AT + 1;
pub global FROM_DOMAIN_AT: u32 = SDID_AT + 2;
pub global EXPIRY_AT: u32 = FROM_DOMAIN_AT + 2;

/// Arguments the escrow spends on one signature.
pub global DKIM_WITNESS_FIELDS: u32 = EXPIRY_AT + 1;

/// `invoice_dkim::VerifiedDkim`, re-exported so consumers need not name two crates.
pub use invoice_dkim::VerifiedDkim;

/// Verify the signature, bind the signing domain to the sender, and reject an expired one.
///
/// RSA over the header at the key's own width, `bh=` read from the pinned DKIM-Signature field,
/// `l=` rejected, `x=` checked against `now`, and the signing domain organizationally aligned with
/// the From domain — all of it `invoice_dkim`'s, over the witness decoded here.
pub fn verify_dkim(flat: [Field; DKIM_WITNESS_FIELDS], now: u64) -> VerifiedDkim {
    verify_signature(decode(flat), now)
}

/// The body's outer delimiter must come from a Content-Type field inside the RSA preimage.
/// Parsing delivered headers alone would let an unsigned header edit select another attachment.
/// This checks the very same packed bytes passed to verify_dkim, not a second header witness.
pub fn assert_pdf_mime(flat: [Field; DKIM_WITNESS_FIELDS], boundary_commit: Field) {
    let signed_header = header(flat, flat[HEADER_LEN_AT] as u32);
    let bytes = signed_header.storage();
    let mut state = empty_header();
    for i in 0..HEADER_MAX_LEN {
        if i < signed_header.len() {
            let (next, done) = header_step(state, bytes[i]);
            assert(!done, "signed MIME headers contain a premature blank line");
            state = next;
        }
    }
    state = finish_header_block(state);
    assert((state.seen & 1) != 0, "PDF Content-Type is not signed");
    assert((state.media == 1) | (state.media == 2), "signed PDF envelope is not multipart");
    assert(state.has_boundary, "signed PDF envelope has no boundary");
    assert(state.encoding <= 3, "signed multipart envelope has a nonidentity encoding");
    let boundary = unpack(state.limbs, state.boundary_len);
    assert(
        invoice_commit::window_commit(0x6d696d6562, boundary, state.boundary_len) == boundary_commit,
        "PDF MIME boundary differs from the signed Content-Type",
    );
}

/// The flat witness as `invoice_dkim` takes it.
///
/// Every pointer is read as a `u32` without a range check, and every byte of the header without one
/// either. Neither needs one: `verify_dkim` re-hashes the header it is handed and every other field
/// indexes into it, so a pointer that does not land where it claims fails there. The one cast that
/// does carry a check is the header's own bytes — `to_be_bytes` refuses a field too large to be 31
/// of them, which is what keeps the packing injective and stops one field standing for two headers.
fn decode(flat: [Field; DKIM_WITNESS_FIELDS]) -> DkimWitnessOf<EitherKey, KEY_LIMBS_2048> {
    DkimWitnessOf {
        header: header(flat, flat[HEADER_LEN_AT] as u32),
        signature: limbs(flat, SIGNATURE_AT),
        pubkey: EitherKey { modulus: limbs(flat, MODULUS_AT), redc: limbs(flat, REDC_AT) },
        dkim_field: sequence(flat, DKIM_FIELD_AT),
        from_field: sequence(flat, FROM_FIELD_AT),
        body_hash_index: flat[BODY_HASH_INDEX_AT] as u32,
        sdid: sequence(flat, SDID_AT),
        from_domain: sequence(flat, FROM_DOMAIN_AT),
        expiry: flat[EXPIRY_AT] as u64,
    }
}

/// The header, unpacked 31 bytes to a field, big-endian.
///
/// `HEADER_FIELDS * HEADER_PACK_BYTES` overruns `HEADER_MAX_LEN` by the last field's tail, which is
/// dropped: the packer leaves it zero and nothing reads past `len`.
fn header(flat: [Field; DKIM_WITNESS_FIELDS], len: u32) -> BoundedVec<u8, HEADER_MAX_LEN> {
    assert(len <= HEADER_MAX_LEN, "signed header is longer than the escrow verifies");

    let mut bytes: [u8; HEADER_MAX_LEN] = [0; HEADER_MAX_LEN];
    for f in 0..HEADER_FIELDS {
        let chunk: [u8; HEADER_PACK_BYTES] = flat[f].to_be_bytes();
        for k in 0..HEADER_PACK_BYTES {
            let at = f * HEADER_PACK_BYTES + k;
            if at < HEADER_MAX_LEN {
                bytes[at] = chunk[k];
            }
        }
    }
    BoundedVec::from_parts(bytes, len)
}

fn limbs(flat: [Field; DKIM_WITNESS_FIELDS], at: u32) -> [Field; KEY_LIMBS_2048] {
    let mut out: [Field; KEY_LIMBS_2048] = [0; KEY_LIMBS_2048];
    for i in 0..KEY_LIMBS_2048 {
        out[i] = flat[at + i];
    }
    out
}

/// An `(index, length)` pair, in the order the layout above lists them.
fn sequence(flat: [Field; DKIM_WITNESS_FIELDS], at: u32) -> Sequence {
    Sequence { index: flat[at] as u32, length: flat[at + 1] as u32 }
}

mod mime_tests {
    use super::{assert_pdf_mime, DKIM_WITNESS_FIELDS, HEADER_LEN_AT};

    fn witness<let N: u32>(text: str<N>) -> [Field; DKIM_WITNESS_FIELDS] {
        let mut out = [0; DKIM_WITNESS_FIELDS];
        for i in 0..N {
            let f = i / 31;
            let mut scale: Field = 1;
            for k in 0..31 { if k < 30 - i % 31 { scale *= 256; } }
            out[f] += text.as_bytes()[i] as Field * scale;
        }
        out[HEADER_LEN_AT] = N as Field;
        out
    }

    fn boundary_commit() -> Field {
        let mut boundary = [0; 70];
        boundary[0] = 97; boundary[1] = 98; boundary[2] = 99;
        invoice_commit::window_commit(0x6d696d6562, boundary, 3)
    }

    #[test]
    fn signed_outer_boundary_uses_the_authenticated_header_grammar() {
        assert_pdf_mime(witness("from:billing@example.com\r\ncontent-type: Multipart/Mixed; boundary=\"abc\"\r\ndkim-signature:v=1; b="), boundary_commit());
        assert_pdf_mime(witness("Content-Transfer-Encoding: 8bit\r\nContent-Type: multipart/alternative;\r\n boundary=abc"), boundary_commit());
    }

    #[test(should_fail_with = "PDF Content-Type is not signed")]
    fn unsigned_content_type_is_not_an_anchor() {
        assert_pdf_mime(witness("from:billing@example.com\r\ndkim-signature:v=1; h=from:content-type; b="), boundary_commit());
    }

    #[test(should_fail_with = "PDF MIME boundary differs from the signed Content-Type")]
    fn another_signed_boundary_is_refused() {
        assert_pdf_mime(witness("content-type:multipart/mixed; boundary=def"), boundary_commit());
    }

    #[test(should_fail_with = "duplicate MIME structural header")]
    fn duplicate_signed_content_type_is_refused() {
        assert_pdf_mime(witness("content-type:multipart/mixed; boundary=abc\r\nContent-Type:multipart/mixed; boundary=abc"), boundary_commit());
    }

    #[test(should_fail_with = "signed multipart envelope has a nonidentity encoding")]
    fn encoded_outer_multipart_is_refused() {
        assert_pdf_mime(witness("content-type:multipart/mixed; boundary=abc\r\ncontent-transfer-encoding:base64"), boundary_commit());
    }

    #[test(should_fail_with = "signed MIME headers contain a premature blank line")]
    fn structural_text_after_header_separator_is_not_a_header() {
        assert_pdf_mime(witness("from:billing@example.com\r\n\r\ncontent-type:multipart/mixed; boundary=abc"), boundary_commit());
    }
}
