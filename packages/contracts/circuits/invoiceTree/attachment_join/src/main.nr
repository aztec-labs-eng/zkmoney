//! `invoice_escrow::attachment::join_attachment`, on its own: the lanes' public inputs held to one
//! another and to the body's decoded window, under the escrow's own assertions.
//!
//! Not shipped. A harness, as `finalize` is: the port verifies each lane's proof, and this runs the
//! join the escrow runs over what those proofs publish.

use invoice_escrow::attachment::{
    Attachment, INFLATE_CLAIM_FIELDS, join_attachment, MAX_PAGE_ROOTS, OBJECTS_CLAIM_FIELDS,
    unpack_inflate, unpack_objects,
};
use invoice_page::{empty, PAGE_CLAIM_FIELDS, unpack};

/// The pages' candidate chain, count and largest figure.
fn main(
    inflate: [Field; INFLATE_CLAIM_FIELDS],
    roots: [[Field; PAGE_CLAIM_FIELDS]; MAX_PAGE_ROOTS],
    root_count: u32,
    objects: [Field; OBJECTS_CLAIM_FIELDS],
    decoded_commit: Field,
    decoded_offset: u32,
    decoded_len: u32,
    seed: Field,
) -> pub (Field, u32, Field) {
    let mut read = [empty(); MAX_PAGE_ROOTS];
    for i in 0..MAX_PAGE_ROOTS {
        if i < root_count {
            read[i] = unpack(roots[i]);
        }
    }
    let a = Attachment {
        inflate: unpack_inflate(inflate),
        roots: read,
        root_count,
        objects: unpack_objects(objects),
    };
    let out = join_attachment(a, decoded_commit, decoded_offset, decoded_len, seed);
    (out.cand_chain_out, out.cand_count, out.max_minor)
}
