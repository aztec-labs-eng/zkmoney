//! Test harness for the escrow's signature, full-file join and candidate decision.
//! The caller must verify the constituent proofs separately; claim_pdf does that in settlement.

use invoice_claim::bound::{BOUND_FIELDS, unpack as unpack_body};
use invoice_escrow::{
    CANDIDATE_LIST_FIELDS, finalize_pdf,
    attachment::{BOUND_OBJECTS_CLAIM_FIELDS, INFLATE_CLAIM_FIELDS, unpack_bound_objects, unpack_inflate},
    dkim_seam::DKIM_WITNESS_FIELDS,
    pdf::{MAX_PDF_PAGES, PdfAttachment},
};
use invoice_page::{PAGE_CLAIM_FIELDS, empty, unpack as unpack_page};

fn main(
    body: [Field; BOUND_FIELDS],
    streams: [[Field; INFLATE_CLAIM_FIELDS]; MAX_PDF_PAGES],
    pages: [[Field; PAGE_CLAIM_FIELDS]; MAX_PDF_PAGES],
    page_count: u32,
    objects: [Field; BOUND_OBJECTS_CLAIM_FIELDS],
    dkim: [Field; DKIM_WITNESS_FIELDS],
    candidates: [Field; CANDIDATE_LIST_FIELDS],
    now: u64,
) -> pub [Field; 7] {
    let mut read_streams = [unpack_inflate([0; INFLATE_CLAIM_FIELDS]); MAX_PDF_PAGES];
    let mut read_pages = [empty(); MAX_PDF_PAGES];
    for i in 0..MAX_PDF_PAGES {
        if i < page_count {
            read_streams[i] = unpack_inflate(streams[i]);
            read_pages[i] = unpack_page(pages[i]);
        }
    }
    let attachment = PdfAttachment {
        streams: read_streams,
        pages: read_pages,
        page_count,
        objects: unpack_bound_objects(objects),
    };
    let claim = finalize_pdf(unpack_body(body), dkim, candidates, now, attachment);
    [claim.payee_domain_hash, claim.amount, claim.currency, claim.reference, claim.nullifier, claim.signer_key_hash, claim.iban_hash]
}
