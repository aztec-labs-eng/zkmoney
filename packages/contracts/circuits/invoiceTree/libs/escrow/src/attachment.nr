//! The figures and the account of an invoice whose body is a PDF, as three lanes prove them.
//!
//! A body whose total is drawn inside an attachment carries no candidate in its signed text: the
//! base64 leaves prove the attachment is part of the signed body and read nothing from inside it.
//! Three further proofs read it, and the escrow holds them to one another and to the body by commit
//! equality, so what the page leaves classified is provably the bytes the supplier's domain signed:
//!
//!   body.decoded_commit    == inflate.compressed_commit      the stream is the body's own bytes
//!   inflate.content_commit == last page root's content_state  the leaves read what the stream inflates to
//!   root.fonts_commit      == objects.fonts_commit            through the file's own font table
//!   objects.pages_commit   == fold over every page            and no page was left out
//!
//! A page's content stream is proved as a chain of leaves over consecutive windows, exactly as a
//! body is a chain of chunks, and the leaves are folded pairwise in the browser by `page_node` into
//! a few roots, each a run of one page's leaves in the leaf's own shape (`invoice_page`). The escrow
//! verifies the roots, at most `MAX_PAGE_ROOTS` of them, and reads a root exactly as it would read
//! a leaf: the first root of a page enters in the start state, each root's `*_out` is held to the
//! next root's `*_in`, and the root that is `last` leaves with empty halos.
//!
//! The roots publish their findings in the body leaf's own shape — a candidate chain from the seed,
//! a count, a maximum, a merged destination — so `finalize_attached` opens and scores them exactly as
//! `finalize` opens and scores a text body's.
//!
//! Every layout below is the contract the lane circuits meet. A lane that flattens its return value
//! in another order verifies a proof about different numbers, and nothing in the type system catches
//! it, so each is pinned by a test against the compiled artifact's `abi.return_type`.

use invoice_claim::recursion::{AttachmentKeys, LEAF_PROOF_SIZE, verify_attachment};
use invoice_commit::{Carry, CONTENT_SEED, file_flush};
use invoice_destination::{DestState, merge as merge_dest};
use invoice_page::{
    assert_page_end, assert_page_start, assert_seam, PAGE_CLAIM_FIELDS, PageClaim, PageKeys,
    unpack as unpack_page, verify_page,
};
use poseidon::poseidon2::Poseidon2;

/// Page roots an attachment may carry, across all its pages. Each is one recursive verification in
/// the transaction, beside the body's leaves, the inflate proof and the objects proof, and every
/// slot is verified whether or not it is filled: the transaction's ECCVM pays for the compiled
/// shape, not the invoice (`ECCVM.md`). Four is a root per page for the invoices that fit the
/// transaction at all; the browser folds each page's leaves down to one.
pub global MAX_PAGE_ROOTS: u32 = 4;

/// `inflate` bin public inputs, in order.
pub global INFLATE_CLAIM_FIELDS: u32 = 9;
/// `objects` bin public inputs, in order.
pub global OBJECTS_CLAIM_FIELDS: u32 = 2;
/// The objects root's public inputs where it also publishes the file it walked and its length.
pub global BOUND_OBJECTS_CLAIM_FIELDS: u32 = 4;

global PAGES_TAG: Field = 0x7061676573; // "pages"

pub struct InflateClaim {
    /// Over the compressed bytes the walk consumed, at this window of the decoded attachment.
    pub compressed_commit: Field,
    pub compressed_offset: u32,
    pub compressed_len: u32,
    /// The content sponge's final state over the plaintext, from `CONTENT_SEED`.
    pub content_commit: Field,
    /// The walk consumed the stream to its final end-of-block code, with the padding bits zero.
    pub closed: bool,
    /// Commitment of the key the chain's links verified one another against. The escrow holds it
    /// to the inflate key it admits, which is what makes every link behind this one its own.
    pub link_key: Field,
    /// Where this link left the walk: plaintext offset, bit, and the block header it stands in.
    pub p_out: u32,
    pub bit_out: u32,
    pub header_bit_out: u32,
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
        link_key: f[5],
        p_out: as_u32(f[6], "inflate plaintext offset"),
        bit_out: as_u32(f[7], "inflate bit"),
        header_bit_out: as_u32(f[8], "inflate header bit"),
    }
}

/// The chain behind a link is this circuit's only if the link verified its predecessor against
/// the admitted key.
pub fn assert_chain_key(claim: InflateClaim, inflate_hash: Field) {
    assert(claim.link_key == inflate_hash, "inflate chain names another key");
}

pub fn unpack_objects(f: [Field; OBJECTS_CLAIM_FIELDS]) -> ObjectsClaim {
    ObjectsClaim { fonts_commit: f[0], pages_commit: f[1] }
}

/// The objects claim, and the file the walk read.
pub struct BoundObjects {
    pub objects: ObjectsClaim,
    /// The decoded attachment, absorbed as the body's base64 leaves absorb what they decode.
    pub file_commit: Field,
    pub file_len: u32,
}

pub fn unpack_bound_objects(f: [Field; BOUND_OBJECTS_CLAIM_FIELDS]) -> BoundObjects {
    BoundObjects {
        objects: ObjectsClaim { fonts_commit: f[0], pages_commit: f[1] },
        file_commit: f[2],
        file_len: as_u32(f[3], "objects file length"),
    }
}

/// The three lanes' proofs, verified and read.
pub struct Attachment {
    pub inflate: InflateClaim,
    pub roots: [PageClaim; MAX_PAGE_ROOTS],
    pub root_count: u32,
    pub objects: ObjectsClaim,
}

/// `root_is_node[i]` names the key root `i` is verified against; both keys are admitted, so a
/// wrong kind is a verification with no witness rather than a choice.
pub fn verify_attachment_proofs(
    inflate: [Field; INFLATE_CLAIM_FIELDS],
    inflate_proof: [Field; LEAF_PROOF_SIZE],
    roots: [[Field; PAGE_CLAIM_FIELDS]; MAX_PAGE_ROOTS],
    root_proofs: [[Field; LEAF_PROOF_SIZE]; MAX_PAGE_ROOTS],
    root_is_node: [bool; MAX_PAGE_ROOTS],
    root_count: u32,
    objects: [Field; OBJECTS_CLAIM_FIELDS],
    objects_proof: [Field; LEAF_PROOF_SIZE],
    keys: AttachmentKeys,
) -> Attachment {
    assert(root_count != 0, "attachment has no page root");
    assert(root_count <= MAX_PAGE_ROOTS, "attachment has more roots than MAX_PAGE_ROOTS");

    verify_attachment(inflate, inflate_proof, keys.inflate, keys.inflate_hash);
    verify_attachment(objects, objects_proof, keys.objects, keys.objects_hash);

    let page_keys = PageKeys {
        page: keys.page,
        page_hash: keys.page_hash,
        node: keys.node,
        node_hash: keys.node_hash,
    };
    let mut read: [PageClaim; MAX_PAGE_ROOTS] = [invoice_page::empty(); MAX_PAGE_ROOTS];
    for i in 0..MAX_PAGE_ROOTS {
        if i < root_count {
            let claim = unpack_page(roots[i]);
            verify_page(claim, root_proofs[i], root_is_node[i], page_keys);
            read[i] = claim;
        }
    }

    let stream = unpack_inflate(inflate);
    assert_chain_key(stream, keys.inflate_hash);
    Attachment { inflate: stream, roots: read, root_count, objects: unpack_objects(objects) }
}

/// `verify_attachment_proofs`, where the objects proof publishes the file it walked as well.
pub fn verify_attachment_proofs_bound(
    inflate: [Field; INFLATE_CLAIM_FIELDS],
    inflate_proof: [Field; LEAF_PROOF_SIZE],
    roots: [[Field; PAGE_CLAIM_FIELDS]; MAX_PAGE_ROOTS],
    root_proofs: [[Field; LEAF_PROOF_SIZE]; MAX_PAGE_ROOTS],
    root_is_node: [bool; MAX_PAGE_ROOTS],
    root_count: u32,
    objects: [Field; BOUND_OBJECTS_CLAIM_FIELDS],
    objects_proof: [Field; LEAF_PROOF_SIZE],
    keys: AttachmentKeys,
) -> (Attachment, Field) {
    assert(root_count != 0, "attachment has no page root");
    assert(root_count <= MAX_PAGE_ROOTS, "attachment has more roots than MAX_PAGE_ROOTS");

    verify_attachment(inflate, inflate_proof, keys.inflate, keys.inflate_hash);
    verify_attachment(objects, objects_proof, keys.objects, keys.objects_hash);

    let page_keys = PageKeys {
        page: keys.page,
        page_hash: keys.page_hash,
        node: keys.node,
        node_hash: keys.node_hash,
    };
    let mut read: [PageClaim; MAX_PAGE_ROOTS] = [invoice_page::empty(); MAX_PAGE_ROOTS];
    for i in 0..MAX_PAGE_ROOTS {
        if i < root_count {
            let claim = unpack_page(roots[i]);
            verify_page(claim, root_proofs[i], root_is_node[i], page_keys);
            read[i] = claim;
        }
    }

    let bound = unpack_bound_objects(objects);
    let stream = unpack_inflate(inflate);
    assert_chain_key(stream, keys.inflate_hash);
    let attachment = Attachment { inflate: stream, roots: read, root_count, objects: bound.objects };
    (attachment, bound.file_commit)
}

/// What the leaves together claim, chained and merged the way body chunks are.
pub struct PagesClaim {
    pub cand_chain_out: Field,
    pub cand_count: u32,
    pub max_minor: Field,
    pub dest: DestState,
    /// The first root's non-zero `sender_commit`, or zero when no page names a sender.
    pub sender_commit: Field,
    /// Every currency mark the pages draw, as the union of the roots' masks.
    pub currency_mask: u8,
}

/// What the objects lane folds the pages into: per page in document order, the content sponge's
/// final state and the font table. Left to right, so a dropped page is a fold that does not close.
pub fn pages_fold<let N: u32>(
    content_finals: [Field; N],
    fonts: [Field; N],
    page_count: u32,
) -> Field {
    let mut acc = PAGES_TAG;
    for i in 0..N {
        if i < page_count {
            acc = Poseidon2::hash([acc, content_finals[i], fonts[i]], 3);
        }
    }
    acc
}

/// Hold the lanes to one another and to the body's decoded window, then reduce the roots to one
/// claim in the body leaf's shape. `seed` is the candidate chain's seed.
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

    let mut chain = seed;
    let mut count: u32 = 0;
    let mut max: Field = 0;
    let mut dest = invoice_destination::DEST_NONE;
    let mut sender: Field = 0;
    let mut currency_mask: u8 = 0;

    // Per page, the sponge's final state, for the fold the objects lane published.
    let mut content_finals: [Field; MAX_PAGE_ROOTS] = [0; MAX_PAGE_ROOTS];
    let mut fonts: [Field; MAX_PAGE_ROOTS] = [0; MAX_PAGE_ROOTS];
    let mut page_count: u32 = 0;
    let mut page_open = false;
    let mut page_closed_content: Field = 0;

    for i in 0..MAX_PAGE_ROOTS {
        if i < a.root_count {
            let root = a.roots[i];
            assert(root.unmapped == 0, "a glyph the font table could not read");
            assert(root.fonts_commit == a.objects.fonts_commit, "leaf read through another font table");
            assert(root.window_len != 0, "page leaf owns no byte");

            if !page_open {
                assert(root.page_index == page_count, "page leaves are not in page order");
                assert_page_start(root);
                page_open = true;
            } else {
                assert_seam(a.roots[i - 1], root);
            }

            assert(root.cand_chain_in == chain, "leaf candidate chain does not join");
            chain = root.cand_chain_out;
            count += root.cand_count;
            max = invoice_claim::max_minor(max, root.max_minor);
            dest = merge_dest(dest, root.dest);
            if sender == 0 {
                sender = root.sender_commit;
            }
            currency_mask = currency_mask | root.currency_mask;

            if root.last {
                assert_page_end(root);
                content_finals[page_count] = root.content_state_out;
                fonts[page_count] = root.fonts_commit;
                if page_count == 0 {
                    page_closed_content = root.content_state_out;
                }
                page_count += 1;
                page_open = false;
            }
        }
    }
    assert(!page_open, "a page's leaves do not reach its last");
    assert(page_count != 0, "attachment has no page");

    // One stream is joined today: the first page's content is the inflated stream. A second page's
    // stream is a second inflate proof, still owed.
    assert(page_closed_content == a.inflate.content_commit, "first page did not read the stream");
    assert(
        a.objects.pages_commit == pages_fold(content_finals, fonts, page_count),
        "page set is not the file's",
    );

    PagesClaim {
        cand_chain_out: chain,
        cand_count: count,
        max_minor: max,
        dest,
        sender_commit: sender,
        currency_mask,
    }
}

/// `join_attachment`, with the objects walk held to the bytes the body decoded: `decoded_state`
/// is the sponge the base64 leaves leave over every byte of the attachment, and the objects root
/// publishes the same over the file it walked. Without this equality the walk proves a table and a
/// page list of a file nobody signed, which is a substituted glyph table.
pub fn join_attachment_bound(
    a: Attachment,
    bound: BoundObjects,
    body: DecodedChain,
    decoded_commit: Field,
    decoded_offset: u32,
    decoded_len: u32,
    seed: Field,
) -> PagesClaim {
    // The body's chain, flushed, is the file the walk read; and it covered the whole of it. Without
    // the count a chain that stopped short would agree with a walk over the prefix it did cover.
    assert(
        file_flush(body.state, body.carry) == bound.file_commit,
        "objects walked bytes the body did not decode",
    );
    assert(body.count == bound.file_len, "the body's leaves decoded less than the whole attachment");
    join_attachment(a, decoded_commit, decoded_offset, decoded_len, seed)
}

/// What the body's base64 leaves leave behind, as the escrow reads it off the folded claim.
pub struct DecodedChain {
    pub state: Field,
    pub carry: Carry,
    pub count: u32,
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
    //! `join_attachment` on hand-built roots: the chains it holds, and what it refuses. Proofs are
    //! the recursion's job; these build `Attachment` directly so a case costs no proof.

    use super::{
        Attachment, BOUND_OBJECTS_CLAIM_FIELDS, BoundObjects, DecodedChain, InflateClaim,
        join_attachment, join_attachment_bound, MAX_PAGE_ROOTS, ObjectsClaim, pages_fold,
        unpack_bound_objects,
    };
    use invoice_commit::{Carry, file_absorb, FILE_SEED, NO_CARRY};
    use invoice_claim::boundary::{zero_back_halo, zero_fwd_halo};
    use invoice_claim::candidate::CAND_CHAIN_SEED;
    use invoice_commit::CONTENT_SEED;
    use invoice_page::{empty, join, PageClaim};
    use pdf_text::figures::SCAN_START;
    use pdf_text::font::MAX_FONTS;

    global FONTS: Field = 55;

    /// One page as two leaves: `[0, 372)` then `[372, 600)`, chained on every seam.
    fn two_leaves(page: u32, chain_in: Field) -> [PageClaim; 2] {
        let mut first = empty();
        first.page_index = page;
        first.window_len = 372;
        first.content_state_in = CONTENT_SEED;
        first.content_state_out = 1000 + page as Field;
        first.fonts_commit = FONTS;
        first.font_in = MAX_FONTS;
        first.font_out = 3;
        first.cand_chain_in = chain_in;
        first.cand_chain_out = chain_in + 1;
        first.cand_count = 1;
        first.max_minor = 13_065;
        first.text_offset_out = 40;
        first.halo_fwd = [7, 8];
        first.own_tail = 9;
        first.text_head_commit = 501;
        first.text_fwd_halo_commit = 502;
        first.text_tail_commit = 503;
        first.text_back_halo_commit = zero_back_halo();
        first.state_out.mode = 3;
        first.state_out.lit_depth = 1;
        first.state_out.hint = 2;
        first.page_vk_hash = 77;
        first.node_vk_hash = 78;

        let mut second = empty();
        second.page_index = page;
        second.leaf_index = 1;
        second.window_offset = 372;
        second.window_len = 228;
        second.content_state_in = first.content_state_out;
        second.content_state_out = 2000 + page as Field;
        second.fonts_commit = FONTS;
        second.font_in = 3;
        second.font_out = 3;
        second.cand_chain_in = first.cand_chain_out;
        second.cand_chain_out = first.cand_chain_out + 1;
        second.cand_count = 1;
        second.max_minor = 99_999;
        second.text_offset_in = 40;
        second.text_offset_out = 70;
        second.last = true;
        second.halo_back = 9;
        second.own_head = [7, 8];
        second.text_head_commit = 502;
        second.text_fwd_halo_commit = zero_fwd_halo();
        second.text_back_halo_commit = 503;
        second.state_in = first.state_out;
        second.state_out = SCAN_START;
        second.page_vk_hash = 77;
        second.node_vk_hash = 78;
        [first, second]
    }

    fn one_page() -> Attachment {
        let pair = two_leaves(0, CAND_CHAIN_SEED);
        let mut roots = [empty(); MAX_PAGE_ROOTS];
        roots[0] = pair[0];
        roots[1] = pair[1];
        let finals = [pair[1].content_state_out, 0, 0, 0];
        let fonts = [FONTS, 0, 0, 0];
        Attachment {
            inflate: InflateClaim {
                compressed_commit: 9,
                compressed_offset: 40,
                compressed_len: 512,
                content_commit: pair[1].content_state_out,
                closed: true,
                link_key: 0,
                p_out: 0,
                bit_out: 0,
                header_bit_out: 0,
            },
            roots,
            root_count: 2,
            objects: ObjectsClaim { fonts_commit: FONTS, pages_commit: pages_fold(finals, fonts, 1) },
        }
    }

    #[test]
    fn one_page_of_two_leaves_joins_to_the_leaf_shape() {
        let out = join_attachment(one_page(), 9, 40, 512, CAND_CHAIN_SEED);
        assert_eq(out.cand_chain_out, CAND_CHAIN_SEED + 2);
        assert_eq(out.cand_count, 2);
        assert_eq(out.max_minor, 99_999);
    }

    /// The node's fold of the same two leaves, as one root, reads the same.
    #[test]
    fn a_folded_page_reads_as_its_leaves() {
        let pair = two_leaves(0, CAND_CHAIN_SEED);
        let mut a = one_page();
        a.roots[0] = join(pair[0], pair[1]);
        a.roots[1] = empty();
        a.root_count = 1;
        let out = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
        assert_eq(out.cand_chain_out, CAND_CHAIN_SEED + 2);
        assert_eq(out.cand_count, 2);
        assert_eq(out.max_minor, 99_999);
    }

    /// Every root's marks are the document's, so a bare figure on one page reads a heading on
    /// another.
    #[test]
    fn the_currency_mask_is_the_union_over_every_root() {
        let mut a = one_page();
        a.roots[0].currency_mask = 4;
        a.roots[1].currency_mask = 1;
        assert_eq(join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED).currency_mask, 5);
    }

    /// The first root to name a sender is the one the escrow holds to the From domain.
    #[test]
    fn the_sender_is_the_first_root_that_names_one() {
        let mut a = one_page();
        a.roots[1].sender_commit = 9;
        assert_eq(join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED).sender_commit, 9);
        a.roots[0].sender_commit = 7;
        assert_eq(join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED).sender_commit, 7);
    }

    #[test]
    fn two_pages_fold_in_order() {
        let a0 = two_leaves(0, CAND_CHAIN_SEED);
        let a1 = two_leaves(1, a0[1].cand_chain_out);
        let mut roots = [empty(); MAX_PAGE_ROOTS];
        roots[0] = a0[0];
        roots[1] = a0[1];
        roots[2] = a1[0];
        roots[3] = a1[1];
        let finals = [a0[1].content_state_out, a1[1].content_state_out, 0, 0];
        let fonts = [FONTS, FONTS, 0, 0];
        let mut a = one_page();
        a.roots = roots;
        a.root_count = 4;
        a.objects.pages_commit = pages_fold(finals, fonts, 2);
        let out = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
        assert_eq(out.cand_count, 4);
        assert_eq(out.cand_chain_out, CAND_CHAIN_SEED + 4);
    }

    /// A body that decoded forty bytes of an attachment, and the walk over the same forty.
    fn decoded(count: u32) -> (BoundObjects, DecodedChain) {
        let mut bytes: [Field; 40] = [0; 40];
        for i in 0..40 {
            bytes[i] = ((i * 7 + 3) % 256) as Field;
        }
        let (state, carry) = file_absorb(FILE_SEED, NO_CARRY, bytes, 40);
        let walked = super::file_flush(state, carry);
        let bound = BoundObjects {
            objects: ObjectsClaim { fonts_commit: 55, pages_commit: 0 },
            file_commit: walked,
            file_len: 40,
        };
        (bound, DecodedChain { state, carry, count })
    }

    /// The bound join is the plain one, plus the walk having read the bytes the body decoded, all
    /// of them.
    #[test]
    fn the_bound_join_reads_a_walk_over_the_bodys_own_bytes() {
        let (mut bound, chain) = decoded(40);
        bound.objects.pages_commit = one_page().objects.pages_commit;
        let out = join_attachment_bound(one_page(), bound, chain, 9, 40, 512, CAND_CHAIN_SEED);
        assert_eq(out.cand_count, 2);
    }

    #[test(should_fail_with = "objects walked bytes the body did not decode")]
    fn the_bound_join_refuses_a_walk_over_another_file() {
        let (mut bound, chain) = decoded(40);
        bound.file_commit += 1;
        let _ = join_attachment_bound(one_page(), bound, chain, 9, 40, 512, CAND_CHAIN_SEED);
    }

    /// The check that turns a chain stopping short into a refusal rather than a silent pass.
    #[test(should_fail_with = "the body's leaves decoded less than the whole attachment")]
    fn the_bound_join_refuses_a_chain_that_covers_less_than_the_file() {
        let (bound, mut chain) = decoded(40);
        chain.count = 38;
        let _ = join_attachment_bound(one_page(), bound, chain, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test]
    fn a_bound_claim_reads_its_four_fields_in_order() {
        let read = unpack_bound_objects([11, 12, 13, 14]);
        assert_eq(read.objects.fonts_commit, 11);
        assert_eq(read.objects.pages_commit, 12);
        assert_eq(read.file_commit, 13);
        assert_eq(read.file_len, 14);
        assert_eq(BOUND_OBJECTS_CLAIM_FIELDS, 4);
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

    #[test(should_fail_with = "first page did not read the stream")]
    fn refuses_leaves_over_other_content() {
        let mut a = one_page();
        a.inflate.content_commit = 4242;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "content sponge does not chain")]
    fn refuses_a_content_chain_that_breaks() {
        let mut a = one_page();
        a.roots[1].content_state_in = 4242;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "scan mode does not chain")]
    fn refuses_a_scan_state_that_breaks() {
        let mut a = one_page();
        a.roots[1].state_in.mode = 0;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "leaf read through another font table")]
    fn refuses_a_font_table_that_is_not_the_files() {
        let mut a = one_page();
        a.objects.fonts_commit = 56;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "a glyph the font table could not read")]
    fn refuses_an_unmapped_glyph() {
        let mut a = one_page();
        a.roots[0].unmapped = 1;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "leaf read a back halo that is not the previous tail")]
    fn refuses_a_halo_that_is_not_the_neighbours() {
        let mut a = one_page();
        a.roots[1].halo_back = 1;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "a page's leaves do not reach its last")]
    fn refuses_a_page_cut_short() {
        let mut a = one_page();
        a.roots[1].last = false;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "page leaves are not in order")]
    fn refuses_a_root_out_of_order() {
        let mut a = one_page();
        a.roots[1].leaf_index = 0;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "page set is not the file's")]
    fn refuses_a_dropped_page() {
        let a0 = two_leaves(0, CAND_CHAIN_SEED);
        let a1 = two_leaves(1, a0[1].cand_chain_out);
        let finals = [a0[1].content_state_out, a1[1].content_state_out, 0, 0];
        let fonts = [FONTS, FONTS, 0, 0];
        let mut a = one_page();
        // Two pages in the file, one presented.
        a.objects.pages_commit = pages_fold(finals, fonts, 2);
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }
}
