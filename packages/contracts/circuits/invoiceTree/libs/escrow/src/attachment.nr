//! The figures and the account of an invoice whose body is a PDF, as three lanes prove them.
//!
//! A body whose total is drawn inside an attachment carries no candidate in its signed text: the
//! base64 leaves prove the attachment is part of the signed body and read nothing from inside it.
//! Three further proofs read it, and the escrow holds them to one another and to the body by commit
//! equality, so what the page lane classified is provably the bytes the supplier's domain signed:
//!
//!   body.decoded_commit  == inflate.compressed_commit   the stream is the body's own bytes
//!   inflate.content_commit == page.content_commit        the page read what the stream inflates to
//!   page.fonts_commit    == objects.fonts_commit         through the file's own font table
//!   objects.pages_commit == fold over every page         and no page was left out
//!
//! The page lane publishes its findings in the leaf claim's own shape — a candidate chain from the
//! seed, a count, a maximum, a merged destination — so `finalize` opens and scores them exactly as
//! it opens and scores a text body's.
//!
//! Every layout below is the contract the lane circuits meet. A lane that flattens its return
//! value in another order verifies a proof about different numbers, and nothing in the type system
//! catches it, so each is pinned by a test against the compiled artifact's `abi.return_type`.

use invoice_claim::recursion::{AttachmentKeys, LEAF_PROOF_SIZE, verify_attachment};
use invoice_destination::{DEST_STATE_FIELDS, DestState, merge as merge_dest, unpack as unpack_dest};
use poseidon::poseidon2::Poseidon2;

/// Pages an attachment may carry. Each is one recursive verification in the transaction.
pub global MAX_ATTACHMENT_PAGES: u32 = 2;

/// `inflate` bin public inputs, in order.
pub global INFLATE_CLAIM_FIELDS: u32 = 5;
/// `page_figures` bin public inputs, in order.
pub global PAGE_CLAIM_FIELDS: u32 = 10 + DEST_STATE_FIELDS;
/// `objects` bin public inputs, in order.
pub global OBJECTS_CLAIM_FIELDS: u32 = 2;

global PAGES_TAG: Field = 0x7061676573; // "pages"

pub struct InflateClaim {
    /// Over the compressed bytes the walk consumed, at this window of the decoded attachment.
    pub compressed_commit: Field,
    pub compressed_offset: u32,
    pub compressed_len: u32,
    /// Over the plaintext the walk produced.
    pub content_commit: Field,
    /// The walk consumed the stream to its final end-of-block code, with the padding bits zero.
    pub closed: bool,
}

pub struct PageClaim {
    pub content_commit: Field,
    pub fonts_commit: Field,
    pub text_commit: Field,
    pub text_len: u32,
    /// Glyph codes the table could not read. A page with any is refused: a digit the reader could
    /// not follow is a figure the sweep never saw.
    pub unmapped: u32,
    /// Candidate chain entering and leaving this page's drawn text, so pages chain like chunks.
    pub cand_chain_in: Field,
    pub cand_chain_out: Field,
    pub cand_count: u32,
    pub max_minor: Field,
    pub dest: DestState,
}

pub struct ObjectsClaim {
    pub fonts_commit: Field,
    /// Fold over every page of the catalog's page tree, in order: `pages_fold`.
    pub pages_commit: Field,
}

pub fn unpack_inflate(f: [Field; INFLATE_CLAIM_FIELDS]) -> InflateClaim {
    InflateClaim {
        compressed_commit: f[0],
        compressed_offset: as_u32(f[1], "inflate offset"),
        compressed_len: as_u32(f[2], "inflate length"),
        content_commit: f[3],
        closed: as_bool(f[4], "inflate closed"),
    }
}

pub fn unpack_page(f: [Field; PAGE_CLAIM_FIELDS]) -> PageClaim {
    let mut dest: [Field; DEST_STATE_FIELDS] = [0; DEST_STATE_FIELDS];
    for i in 0..DEST_STATE_FIELDS {
        dest[i] = f[10 + i];
    }
    PageClaim {
        content_commit: f[0],
        fonts_commit: f[1],
        text_commit: f[2],
        text_len: as_u32(f[3], "page text len"),
        unmapped: as_u32(f[4], "page unmapped"),
        cand_chain_in: f[5],
        cand_chain_out: f[6],
        cand_count: as_u32(f[7], "page cand count"),
        max_minor: f[8],
        // f[9] is reserved: the page index, checked below against its slot.
        dest: unpack_dest(dest),
    }
}

pub fn unpack_objects(f: [Field; OBJECTS_CLAIM_FIELDS]) -> ObjectsClaim {
    ObjectsClaim { fonts_commit: f[0], pages_commit: f[1] }
}

/// What the objects lane folds the pages into. Left to right, so a page dropped from the end and a
/// page dropped from the middle are both a fold that does not close.
pub fn pages_fold(pages: [PageClaim; MAX_ATTACHMENT_PAGES], page_count: u32) -> Field {
    let mut acc = PAGES_TAG;
    for i in 0..MAX_ATTACHMENT_PAGES {
        if i < page_count {
            acc = Poseidon2::hash([acc, pages[i].content_commit, pages[i].fonts_commit], 3);
        }
    }
    acc
}

/// The three lanes' proofs, verified and read.
pub struct Attachment {
    pub inflate: InflateClaim,
    pub pages: [PageClaim; MAX_ATTACHMENT_PAGES],
    pub page_count: u32,
    pub objects: ObjectsClaim,
}

pub fn verify_attachment_proofs(
    inflate: [Field; INFLATE_CLAIM_FIELDS],
    inflate_proof: [Field; LEAF_PROOF_SIZE],
    pages: [[Field; PAGE_CLAIM_FIELDS]; MAX_ATTACHMENT_PAGES],
    page_proofs: [[Field; LEAF_PROOF_SIZE]; MAX_ATTACHMENT_PAGES],
    page_count: u32,
    objects: [Field; OBJECTS_CLAIM_FIELDS],
    objects_proof: [Field; LEAF_PROOF_SIZE],
    keys: AttachmentKeys,
) -> Attachment {
    assert(page_count != 0, "attachment has no page");
    assert(page_count <= MAX_ATTACHMENT_PAGES, "attachment has more pages than MAX_ATTACHMENT_PAGES");

    verify_attachment(inflate, inflate_proof, keys.inflate, keys.inflate_hash);
    verify_attachment(objects, objects_proof, keys.objects, keys.objects_hash);

    let mut read: [PageClaim; MAX_ATTACHMENT_PAGES] = [empty_page(); MAX_ATTACHMENT_PAGES];
    for i in 0..MAX_ATTACHMENT_PAGES {
        if i < page_count {
            // The page index rides in the claim, so a proof of page 2 cannot fill slot 1.
            assert(pages[i][9] == i as Field, "page proof is not for its slot");
            verify_attachment(pages[i], page_proofs[i], keys.page, keys.page_hash);
            read[i] = unpack_page(pages[i]);
        }
    }

    Attachment {
        inflate: unpack_inflate(inflate),
        pages: read,
        page_count,
        objects: unpack_objects(objects),
    }
}

/// What the pages together claim, chained and merged the way chunks are.
pub struct PagesClaim {
    pub cand_chain_out: Field,
    pub cand_count: u32,
    pub max_minor: Field,
    pub dest: DestState,
}

/// Hold the lanes to one another and to the body's decoded window, then reduce the pages to one
/// claim in the leaf's shape. `seed` is the candidate chain's seed.
pub fn join_attachment(
    a: Attachment,
    decoded_commit: Field,
    decoded_offset: u32,
    decoded_len: u32,
    seed: Field,
) -> PagesClaim {
    assert(a.inflate.compressed_commit == decoded_commit, "stream is not the body's decoded bytes");
    assert(a.inflate.compressed_offset == decoded_offset, "stream offset is not the body's window");
    assert(a.inflate.compressed_len == decoded_len, "stream length is not the body's window");
    assert(a.inflate.closed, "inflate walk did not consume the whole stream");

    assert(a.objects.pages_commit == pages_fold(a.pages, a.page_count), "page set is not the file's");

    let mut chain = seed;
    let mut count: u32 = 0;
    let mut max: Field = 0;
    let mut dest = invoice_destination::DEST_NONE;
    let mut content_seen = false;
    for i in 0..MAX_ATTACHMENT_PAGES {
        if i < a.page_count {
            let page = a.pages[i];
            assert(page.unmapped == 0, "a glyph the font table could not read");
            assert(page.fonts_commit == a.objects.fonts_commit, "page read through another font table");
            // One stream is joined today: the first page's content is the inflated stream. A second
            // page's stream is a second inflate proof, owed by the page lane.
            if i == 0 {
                assert(page.content_commit == a.inflate.content_commit, "page did not read the stream");
                content_seen = true;
            }
            assert(page.cand_chain_in == chain, "page candidate chain does not join");
            chain = page.cand_chain_out;
            count += page.cand_count;
            max = invoice_claim::max_minor(max, page.max_minor);
            dest = merge_dest(dest, page.dest);
        }
    }
    assert(content_seen, "no page read the stream");

    PagesClaim { cand_chain_out: chain, cand_count: count, max_minor: max, dest }
}

fn empty_page() -> PageClaim {
    PageClaim {
        content_commit: 0,
        fonts_commit: 0,
        text_commit: 0,
        text_len: 0,
        unmapped: 0,
        cand_chain_in: 0,
        cand_chain_out: 0,
        cand_count: 0,
        max_minor: 0,
        dest: invoice_destination::DEST_NONE,
    }
}

fn as_u32<let N: u32>(f: Field, what: str<N>) -> u32 {
    let v = f as u32;
    assert(v as Field == f, what);
    v
}

fn as_bool<let N: u32>(f: Field, what: str<N>) -> bool {
    assert((f == 0) | (f == 1), what);
    f == 1
}

mod tests {
    //! `join_attachment` on hand-built claims: the equalities it holds, and what it refuses. Proofs
    //! are the recursion's job; these build `Attachment` directly so a case costs no proof.

    use super::{
        Attachment, InflateClaim, join_attachment, ObjectsClaim, PageClaim, pages_fold,
    };
    use invoice_claim::candidate::CAND_CHAIN_SEED;
    use invoice_destination::DEST_NONE;

    fn page(i: u32, chain_in: Field, chain_out: Field, count: u32, max: Field) -> PageClaim {
        PageClaim {
            content_commit: 100 + i as Field,
            fonts_commit: 55,
            text_commit: 200 + i as Field,
            text_len: 40,
            unmapped: 0,
            cand_chain_in: chain_in,
            cand_chain_out: chain_out,
            cand_count: count,
            max_minor: max,
            dest: DEST_NONE,
        }
    }

    fn one_page() -> Attachment {
        let pages = [page(0, CAND_CHAIN_SEED, 777, 2, 13_065), page(1, 0, 0, 0, 0)];
        Attachment {
            inflate: InflateClaim {
                compressed_commit: 9,
                compressed_offset: 40,
                compressed_len: 512,
                content_commit: 100,
                closed: true,
            },
            pages,
            page_count: 1,
            objects: ObjectsClaim { fonts_commit: 55, pages_commit: pages_fold(pages, 1) },
        }
    }

    #[test]
    fn one_page_joins_to_the_leaf_shape() {
        let out = join_attachment(one_page(), 9, 40, 512, CAND_CHAIN_SEED);
        assert_eq(out.cand_chain_out, 777);
        assert_eq(out.cand_count, 2);
        assert_eq(out.max_minor, 13_065);
    }

    #[test]
    fn two_pages_chain_like_chunks() {
        let pages = [page(0, CAND_CHAIN_SEED, 777, 2, 13_065), page(1, 777, 888, 1, 99_999)];
        let mut a = one_page();
        a.pages = pages;
        a.page_count = 2;
        a.objects.pages_commit = pages_fold(pages, 2);
        let out = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
        assert_eq(out.cand_chain_out, 888);
        assert_eq(out.cand_count, 3);
        assert_eq(out.max_minor, 99_999);
    }

    #[test(should_fail_with = "stream is not the body's decoded bytes")]
    fn refuses_a_stream_that_is_not_the_bodys() {
        let _ = join_attachment(one_page(), 10, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "inflate walk did not consume the whole stream")]
    fn refuses_an_open_walk() {
        let mut a = one_page();
        a.inflate.closed = false;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "page did not read the stream")]
    fn refuses_a_page_over_other_content() {
        let mut a = one_page();
        a.pages[0].content_commit = 101;
        a.objects.pages_commit = pages_fold(a.pages, 1);
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "page read through another font table")]
    fn refuses_a_font_table_that_is_not_the_files() {
        let mut a = one_page();
        a.objects.fonts_commit = 56;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "a glyph the font table could not read")]
    fn refuses_an_unmapped_glyph() {
        let mut a = one_page();
        a.pages[0].unmapped = 1;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "page candidate chain does not join")]
    fn refuses_a_page_that_does_not_chain() {
        let pages = [page(0, CAND_CHAIN_SEED, 777, 2, 13_065), page(1, 776, 888, 1, 99_999)];
        let mut a = one_page();
        a.pages = pages;
        a.page_count = 2;
        a.objects.pages_commit = pages_fold(pages, 2);
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "page set is not the file's")]
    fn refuses_a_dropped_page() {
        let pages = [page(0, CAND_CHAIN_SEED, 777, 2, 13_065), page(1, 777, 888, 1, 99_999)];
        let mut a = one_page();
        a.pages = pages;
        a.page_count = 1;
        a.objects.pages_commit = pages_fold(pages, 2);
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }
}
