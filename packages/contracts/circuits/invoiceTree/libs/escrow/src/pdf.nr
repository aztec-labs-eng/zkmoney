//! Complete pages joined to authenticated streams and the signed attachment's file commitment.

use crate::attachment::{
    assert_chain_key, BOUND_OBJECTS_CLAIM_FIELDS, BoundObjects, INFLATE_CLAIM_FIELDS, InflateClaim,
    MAX_PAGE_ROOTS, PagesClaim, unpack_bound_objects, unpack_inflate,
};
use invoice_claim::{
    MAX_CANDIDATES, max_minor,
    candidate::{CAND_CHAIN_SEED, CandidateRecord, NO_CANDIDATE, replay},
    recursion::{AttachmentKeys, LEAF_PROOF_SIZE, assert_attachment_admitted, verify_attachment},
};
use invoice_destination::{DEST_NONE, merge as merge_dest};
use invoice_page::{
    PAGE_CLAIM_FIELDS, PageClaim, PageKeys, assert_page_end, assert_page_start, empty,
    unpack, verify_page,
};
use poseidon::poseidon2::Poseidon2;

pub global MAX_PDF_PAGES: u32 = MAX_PAGE_ROOTS;
pub global PAGES_TAG: Field = 0x7061676573;

pub struct PdfAttachment {
    pub streams: [InflateClaim; MAX_PDF_PAGES],
    pub pages: [PageClaim; MAX_PDF_PAGES],
    pub page_count: u32,
    pub objects: BoundObjects,
}

pub fn verify(
    streams: [[Field; INFLATE_CLAIM_FIELDS]; MAX_PDF_PAGES],
    stream_proofs: [[Field; LEAF_PROOF_SIZE]; MAX_PDF_PAGES],
    pages: [[Field; PAGE_CLAIM_FIELDS]; MAX_PDF_PAGES],
    page_proofs: [[Field; LEAF_PROOF_SIZE]; MAX_PDF_PAGES],
    page_is_node: [bool; MAX_PDF_PAGES],
    page_count: u32,
    objects: [Field; BOUND_OBJECTS_CLAIM_FIELDS],
    objects_proof: [Field; LEAF_PROOF_SIZE],
    keys: AttachmentKeys,
) -> PdfAttachment {
    assert_page_count(page_count);
    assert_attachment_admitted(keys);
    verify_attachment(objects, objects_proof, keys.objects, keys.objects_hash);
    let page_keys = PageKeys {
        page: keys.page,
        page_hash: keys.page_hash,
        node: keys.node,
        node_hash: keys.node_hash,
    };
    let mut read_streams = [unpack_inflate([0; INFLATE_CLAIM_FIELDS]); MAX_PDF_PAGES];
    let mut read_pages = [empty(); MAX_PDF_PAGES];
    for i in 0..MAX_PDF_PAGES {
        if i < page_count {
            verify_attachment(streams[i], stream_proofs[i], keys.inflate, keys.inflate_hash);
            let stream = unpack_inflate(streams[i]);
            assert_chain_key(stream, keys.inflate_hash);
            let page = unpack(pages[i]);
            verify_page(page, page_proofs[i], page_is_node[i], page_keys);
            read_streams[i] = stream;
            read_pages[i] = page;
        }
    }
    PdfAttachment {
        streams: read_streams,
        pages: read_pages,
        page_count,
        objects: unpack_bound_objects(objects),
    }
}

/// The objects walk authenticates these stream descriptors in catalog page order.
pub fn page_commit(previous: Field, stream: InflateClaim, fonts_commit: Field) -> Field {
    Poseidon2::hash([
        previous,
        stream.compressed_commit,
        stream.compressed_offset as Field,
        stream.compressed_len as Field,
        stream.content_commit,
        fonts_commit,
    ], 6)
}

pub fn join(a: PdfAttachment, file_commit: Field, file_len: u32) -> PagesClaim {
    assert_page_count(a.page_count);
    assert(file_len != 0, "the signed attachment is empty");
    assert(a.objects.file_commit == file_commit, "objects walked another attachment");
    assert(a.objects.file_len == file_len, "objects did not cover the whole attachment");

    let mut pages_commit = PAGES_TAG;
    let mut chain = CAND_CHAIN_SEED;
    let mut count: u32 = 0;
    let mut maximum: Field = 0;
    let mut dest = DEST_NONE;
    let mut sender: Field = 0;
    let mut currency_mask: u8 = 0;
    for i in 0..MAX_PDF_PAGES {
        if i < a.page_count {
            let page = a.pages[i];
            let stream = a.streams[i];
            assert(page.page_index == i, "PDF pages are not in catalog order");
            assert(page.window_len != 0, "PDF page owns no byte");
            assert(page.last, "PDF page proof ends before the page");
            assert(page.unmapped == 0, "PDF page contains an unmapped glyph");
            assert(page.fonts_commit == a.objects.objects.fonts_commit, "PDF page uses another font table");
            assert_page_start(page);
            assert_page_end(page);
            assert(stream.closed, "PDF inflate proof did not close its stream");
            assert(stream.compressed_len != 0, "PDF compressed stream is empty");
            assert(stream.compressed_offset + stream.compressed_len <= file_len, "PDF stream extends outside the file");
            assert(page.content_state_out == stream.content_commit, "PDF page did not read its inflated stream");
            pages_commit = page_commit(pages_commit, stream, page.fonts_commit);
            assert(page.cand_chain_in == chain, "PDF candidate chain does not join");
            chain = page.cand_chain_out;
            count += page.cand_count;
            assert(count <= MAX_CANDIDATES, "PDF carries too many candidates");
            maximum = max_minor(maximum, page.max_minor);
            dest = merge_dest(dest, page.dest);
            if sender == 0 {
                sender = page.sender_commit;
            }
            currency_mask = currency_mask | page.currency_mask;
        }
    }
    assert(pages_commit == a.objects.objects.pages_commit, "PDF streams or pages differ from the file");
    PagesClaim {
        cand_chain_out: chain,
        cand_count: count,
        max_minor: maximum,
        dest,
        sender_commit: sender,
        currency_mask,
    }
}

fn assert_page_count(count: u32) {
    assert(count != 0, "PDF has no page");
    assert(count <= MAX_PDF_PAGES, "PDF has more pages than the verifier supports");
}

/// Candidate offsets are local to a page's drawn text. Keep strict ordering within each verified
/// page, then use its authenticated count and chain endpoints to partition the flat document list.
/// The complete page join fixes catalog order, so an offset reset cannot reorder or duplicate a
/// candidate from another page. The scorer still receives the original complete flat list.
pub fn replay_candidates(a: PdfAttachment, records: [CandidateRecord; MAX_CANDIDATES]) {
    assert_page_count(a.page_count);
    let mut cursor: u32 = 0;
    let mut chain = CAND_CHAIN_SEED;
    for i in 0..MAX_PDF_PAGES {
        if i < a.page_count {
            let page = a.pages[i];
            assert(page.cand_chain_in == chain, "PDF candidate chain does not join");
            assert(cursor + page.cand_count <= MAX_CANDIDATES, "PDF carries too many candidates");
            let mut local = [NO_CANDIDATE; MAX_CANDIDATES];
            for j in 0..MAX_CANDIDATES {
                if j < page.cand_count {
                    local[j] = records[cursor + j];
                }
            }
            chain = replay(chain, local, page.cand_count);
            assert(chain == page.cand_chain_out, "candidate list does not open the PDF page's chain");
            cursor += page.cand_count;
        }
    }
}

mod tests {
    use super::{PdfAttachment, PAGES_TAG, MAX_PDF_PAGES, join, page_commit, replay_candidates};
    use crate::attachment::{BoundObjects, INFLATE_CLAIM_FIELDS, InflateClaim, ObjectsClaim, unpack_inflate};
    use invoice_claim::{
        MAX_CANDIDATES,
        boundary::{zero_back_halo, zero_fwd_halo},
        candidate::{CAND_CHAIN_SEED, CandidateRecord, NO_CANDIDATE, absorb},
    };
    use invoice_commit::CONTENT_SEED;
    use invoice_page::empty;
    use pdf_text::font::MAX_FONTS;

    #[test]
    fn every_page_and_stream_join_to_the_signed_file() {
        let a = fixture();
        let result = join(a, 90, 2000);
        assert_eq(result.cand_count, 2);
        assert_eq(result.cand_chain_out, CAND_CHAIN_SEED + 2);
        assert_eq(result.max_minor, 200);
        assert_eq(result.currency_mask, 5);
    }

    #[test(should_fail_with = "objects walked another attachment")]
    fn a_substituted_file_is_refused() {
        let _ = join(fixture(), 91, 2000);
    }

    #[test(should_fail_with = "objects did not cover the whole attachment")]
    fn an_incomplete_file_is_refused() {
        let _ = join(fixture(), 90, 1999);
    }

    #[test(should_fail_with = "PDF streams or pages differ from the file")]
    fn a_dropped_page_is_refused() {
        let mut a = fixture();
        a.page_count = 1;
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF pages are not in catalog order")]
    fn a_repeated_page_is_refused() {
        let mut a = fixture();
        a.pages[1] = a.pages[0];
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF page did not read its inflated stream")]
    fn a_second_page_without_its_own_inflate_is_refused() {
        let mut a = fixture();
        a.streams[1] = a.streams[0];
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF streams or pages differ from the file")]
    fn a_substituted_stream_with_matching_plaintext_is_refused() {
        let mut a = fixture();
        a.streams[1].compressed_commit += 1;
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF streams or pages differ from the file")]
    fn a_chunk_relative_stream_offset_is_refused() {
        let mut a = fixture();
        a.streams[1].compressed_offset = 0;
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF page uses another font table")]
    fn a_substituted_font_table_is_refused() {
        let mut a = fixture();
        a.pages[1].fonts_commit += 1;
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF page proof ends before the page")]
    fn a_partial_page_is_refused() {
        let mut a = fixture();
        a.pages[1].last = false;
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF inflate proof did not close its stream")]
    fn an_unfinished_inflate_is_refused() {
        let mut a = fixture();
        a.streams[1].closed = false;
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF candidate chain does not join")]
    fn omitted_candidates_are_refused() {
        let mut a = fixture();
        a.pages[1].cand_chain_in += 1;
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF stream extends outside the file")]
    fn an_out_of_file_stream_is_refused() {
        let mut a = fixture();
        a.streams[1].compressed_offset = 1999;
        let _ = join(a, 90, 2000);
    }

    #[test(should_fail_with = "PDF has no page")]
    fn an_empty_pdf_is_refused() {
        let mut a = fixture();
        a.page_count = 0;
        let _ = join(a, 90, 2000);
    }

    #[test]
    fn unused_slots_cannot_change_the_result() {
        let mut a = fixture();
        a.pages[2] = a.pages[1];
        a.streams[2] = a.streams[1];
        let result = join(a, 90, 2000);
        assert_eq(result.cand_count, 2);
    }

    #[test]
    fn descriptor_order_is_fixed() {
        let a = fixture();
        assert(page_commit(PAGES_TAG, a.streams[0], 55) != page_commit(PAGES_TAG, a.streams[1], 55));
    }

    #[test]
    fn candidate_offsets_restart_on_the_next_authenticated_page() {
        let (a, records) = candidate_fixture(9, 2);
        replay_candidates(a, records);
    }

    #[test]
    fn equal_offsets_on_different_pages_are_distinct_evidence() {
        let (a, records) = candidate_fixture(9, 9);
        replay_candidates(a, records);
    }

    #[test(should_fail_with = "candidate offsets are not increasing")]
    fn reversed_offsets_within_one_page_are_refused() {
        let (mut a, records) = candidate_fixture(9, 2);
        a.pages[0].cand_count = 2;
        replay_candidates(a, records);
    }

    #[test(should_fail_with = "candidate offsets are not increasing")]
    fn a_repeated_offset_within_one_page_is_refused() {
        let (mut a, records) = candidate_fixture(9, 9);
        a.pages[0].cand_count = 2;
        replay_candidates(a, records);
    }

    #[test(should_fail_with = "candidate list does not open the PDF page's chain")]
    fn moving_a_candidate_to_another_page_is_refused() {
        let (mut a, records) = candidate_fixture(2, 9);
        a.pages[0].cand_count = 2;
        replay_candidates(a, records);
    }

    #[test(should_fail_with = "candidate list does not open the PDF page's chain")]
    fn omitting_a_second_page_candidate_is_refused() {
        let (a, mut records) = candidate_fixture(9, 2);
        records[1] = NO_CANDIDATE;
        replay_candidates(a, records);
    }

    #[test]
    fn a_page_without_candidates_keeps_its_chain_endpoint() {
        let (mut a, records) = candidate_fixture(9, 2);
        a.pages[1].cand_count = 0;
        a.pages[1].cand_chain_out = a.pages[1].cand_chain_in;
        replay_candidates(a, records);
    }

    fn candidate_fixture(first: u32, second: u32) -> (PdfAttachment, [CandidateRecord; MAX_CANDIDATES]) {
        let mut a = fixture();
        let mut records = [NO_CANDIDATE; MAX_CANDIDATES];
        records[0] = CandidateRecord { offset: first, minor: 100, currency: 0x455552, label_biased: 8, emph: false };
        records[1] = CandidateRecord { offset: second, minor: 200, currency: 0x455552, label_biased: 8, emph: false };
        let mut chain = CAND_CHAIN_SEED;
        for i in 0..2 {
            a.pages[i].cand_chain_in = chain;
            chain = absorb(chain, records[i]);
            a.pages[i].cand_chain_out = chain;
        }
        (a, records)
    }

    fn fixture() -> PdfAttachment {
        let mut pages = [empty(); MAX_PDF_PAGES];
        let mut streams = [unpack_inflate([0; INFLATE_CLAIM_FIELDS]); MAX_PDF_PAGES];
        let mut pages_commit = PAGES_TAG;
        for i in 0..2 {
            pages[i].page_index = i;
            pages[i].window_len = 100;
            pages[i].content_state_in = CONTENT_SEED;
            pages[i].content_state_out = 1000 + i as Field;
            pages[i].fonts_commit = 55;
            pages[i].font_in = MAX_FONTS;
            pages[i].last = true;
            pages[i].text_back_halo_commit = zero_back_halo();
            pages[i].text_fwd_halo_commit = zero_fwd_halo();
            pages[i].cand_chain_in = CAND_CHAIN_SEED + i as Field;
            pages[i].cand_chain_out = CAND_CHAIN_SEED + i as Field + 1;
            pages[i].cand_count = 1;
            pages[i].max_minor = (i as Field + 1) * 100;
            pages[i].currency_mask = if i == 0 { 1 } else { 4 };
            streams[i] = InflateClaim {
                compressed_commit: 500 + i as Field,
                compressed_offset: 100 + i * 500,
                compressed_len: 80,
                content_commit: pages[i].content_state_out,
                closed: true,
                link_key: 0,
                p_out: 0,
                bit_out: 0,
                header_bit_out: 0,
            };
            pages_commit = page_commit(pages_commit, streams[i], 55);
        }
        PdfAttachment {
            streams,
            pages,
            page_count: 2,
            objects: BoundObjects {
                objects: ObjectsClaim { fonts_commit: 55, pages_commit },
                file_commit: 90,
                file_len: 2000,
            },
        }
    }
}
