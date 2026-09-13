//! PDF v2 capsules: a folded body, one stream/root per page, and the authenticated objects root.

use aztec::{oracle::capsules, protocol::address::AztecAddress};
use crate::{
    attachment::{BOUND_OBJECTS_CLAIM_FIELDS, INFLATE_CLAIM_FIELDS},
    pdf::{MAX_PDF_PAGES, PdfAttachment},
};
use invoice_claim::{
    bound::{BOUND_FIELDS, BOUND_KEY_COUNT, BoundBodyClaim, key_hashes_of, unpack, verify_body},
    recursion::{AttachmentKeys, LEAF_PROOF_SIZE, VKEY_SIZE},
};
use invoice_page::PAGE_CLAIM_FIELDS;

pub global PDF_KEYS_SLOT: Field = 0x30000;
pub global PDF_BODY_SLOT: Field = 0x30001;
pub global PDF_STREAM_BASE: Field = 0x30010;
pub global PDF_PAGE_BASE: Field = 0x30020;
pub global PDF_OBJECTS_SLOT: Field = 0x30030;
pub global PDF_KEYS_FIELDS: u32 = 8 * VKEY_SIZE;

pub fn verify_slots(
    escrow: AztecAddress,
    page_count: u32,
    body_hashes: [Field; BOUND_KEY_COUNT],
    attachment_hashes: [Field; 4],
) -> (BoundBodyClaim, PdfAttachment) {
    // Safety: each key is hashed below and every claim is verified as the proof's public inputs.
    let keys = unsafe { load_keys(escrow) };
    let mut body_keys = [[0; VKEY_SIZE]; BOUND_KEY_COUNT];
    for i in 0..BOUND_KEY_COUNT { body_keys[i] = keys[i]; }
    assert(key_hashes_of(body_keys) == body_hashes, "PDF body keys are not admitted");
    // Safety: verified below using the keys pinned above.
    let (kind_field, body_fields, body_proof) = unsafe { body_slot(escrow) };
    let kind = kind_field as u32;
    assert(kind as Field == kind_field, "PDF body proof kind is not canonical");
    let body = unpack(body_fields);
    assert(kind <= 3, "PDF body proof has an unknown kind");
    assert((kind == 3) | (kind == body.range.kind), "PDF body proof kind differs from its claim");
    verify_body(body, body_proof, kind == 3, body_keys, body_hashes);

    let attachment_keys = AttachmentKeys {
        inflate: keys[4], inflate_hash: attachment_hashes[0],
        page: keys[5], page_hash: attachment_hashes[1],
        objects: keys[6], objects_hash: attachment_hashes[2],
        node: keys[7], node_hash: attachment_hashes[3],
    };
    let mut streams = [[0; INFLATE_CLAIM_FIELDS]; MAX_PDF_PAGES];
    let mut stream_proofs = [[0; LEAF_PROOF_SIZE]; MAX_PDF_PAGES];
    let mut pages = [[0; PAGE_CLAIM_FIELDS]; MAX_PDF_PAGES];
    let mut page_proofs = [[0; LEAF_PROOF_SIZE]; MAX_PDF_PAGES];
    let mut page_is_node = [false; MAX_PDF_PAGES];
    for i in 0..MAX_PDF_PAGES {
        if i < page_count {
            // Safety: each stream and page proof is verified by pdf::verify.
            let (stream, stream_proof) = unsafe { stream_slot(escrow, i) };
            // Safety: verified below against the admitted page or page-node key.
            let (page_kind, page, page_proof) = unsafe { page_slot(escrow, i) };
            assert((page_kind == 0) | (page_kind == 1), "PDF page proof has an unknown kind");
            streams[i] = stream;
            stream_proofs[i] = stream_proof;
            pages[i] = page;
            page_proofs[i] = page_proof;
            page_is_node[i] = page_kind == 1;
        }
    }
    // Safety: verified by pdf::verify against the admitted objects key.
    let (objects, objects_proof) = unsafe { objects_slot(escrow) };
    let attachment = crate::pdf::verify(
        streams, stream_proofs, pages, page_proofs, page_is_node, page_count,
        objects, objects_proof, attachment_keys,
    );
    (body, attachment)
}

unconstrained fn load_keys(escrow: AztecAddress) -> [[Field; VKEY_SIZE]; 8] {
    let flat: [Field; PDF_KEYS_FIELDS] = capsules::load(escrow, PDF_KEYS_SLOT, AztecAddress::zero()).unwrap();
    let mut keys = [[0; VKEY_SIZE]; 8];
    for i in 0..8 {
        for j in 0..VKEY_SIZE { keys[i][j] = flat[i * VKEY_SIZE + j]; }
    }
    keys
}

unconstrained fn body_slot(escrow: AztecAddress) -> (Field, [Field; BOUND_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; 1 + BOUND_FIELDS + LEAF_PROOF_SIZE] = capsules::load(escrow, PDF_BODY_SLOT, AztecAddress::zero()).unwrap();
    let mut rest = [0; BOUND_FIELDS + LEAF_PROOF_SIZE];
    for i in 0..BOUND_FIELDS + LEAF_PROOF_SIZE { rest[i] = flat[i + 1]; }
    let (claim, proof) = split::<BOUND_FIELDS>(rest);
    (flat[0], claim, proof)
}

unconstrained fn stream_slot(escrow: AztecAddress, i: u32) -> ([Field; INFLATE_CLAIM_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; INFLATE_CLAIM_FIELDS + LEAF_PROOF_SIZE] = capsules::load(escrow, PDF_STREAM_BASE + i as Field, AztecAddress::zero()).unwrap();
    split::<INFLATE_CLAIM_FIELDS>(flat)
}

unconstrained fn page_slot(escrow: AztecAddress, i: u32) -> (Field, [Field; PAGE_CLAIM_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; 1 + PAGE_CLAIM_FIELDS + LEAF_PROOF_SIZE] = capsules::load(escrow, PDF_PAGE_BASE + i as Field, AztecAddress::zero()).unwrap();
    let mut rest = [0; PAGE_CLAIM_FIELDS + LEAF_PROOF_SIZE];
    for j in 0..PAGE_CLAIM_FIELDS + LEAF_PROOF_SIZE { rest[j] = flat[j + 1]; }
    let (claim, proof) = split::<PAGE_CLAIM_FIELDS>(rest);
    (flat[0], claim, proof)
}

unconstrained fn objects_slot(escrow: AztecAddress) -> ([Field; BOUND_OBJECTS_CLAIM_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; BOUND_OBJECTS_CLAIM_FIELDS + LEAF_PROOF_SIZE] = capsules::load(escrow, PDF_OBJECTS_SLOT, AztecAddress::zero()).unwrap();
    split::<BOUND_OBJECTS_CLAIM_FIELDS>(flat)
}

fn split<let N: u32>(flat: [Field; N + LEAF_PROOF_SIZE]) -> ([Field; N], [Field; LEAF_PROOF_SIZE]) {
    let mut claim = [0; N];
    let mut proof = [0; LEAF_PROOF_SIZE];
    for i in 0..N { claim[i] = flat[i]; }
    for i in 0..LEAF_PROOF_SIZE { proof[i] = flat[N + i]; }
    (claim, proof)
}
