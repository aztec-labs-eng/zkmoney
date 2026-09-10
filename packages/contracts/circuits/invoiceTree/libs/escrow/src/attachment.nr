//! The figures and the account of an invoice whose body is a PDF, as three lanes prove them.
//!
//! A body whose total is drawn inside an attachment carries no candidate in its signed text: the
//! base64 leaves prove the attachment is part of the signed body and read nothing from inside it.
//! Three further proofs read it, and the escrow holds them to one another and to the body by commit
//! equality, so what the page leaves classified is provably the bytes the supplier's domain signed:
//!
//!   body.decoded_commit    == inflate.compressed_commit      the stream is the body's own bytes
//!   inflate.content_commit == last page leaf's content_state  the leaves read what the stream inflates to
//!   leaf.fonts_commit      == objects.fonts_commit            through the file's own font table
//!   objects.pages_commit   == fold over every page            and no page was left out
//!
//! A page's content stream is proved as a chain of leaves over consecutive windows, exactly as a
//! body is a chain of chunks. Everything that crosses a cut is published twice, entering and
//! leaving, and each leaf's `*_out` is held to the next leaf's `*_in`: the tokeniser's state, the
//! selected font, the content sponge, the drawn text's halos, the candidate chain and the text
//! offset. The first leaf of a page enters in the start state; the last leaves with empty halos.
//!
//! The leaves publish their findings in the body leaf's own shape — a candidate chain from the seed,
//! a count, a maximum, a merged destination — so `finalize_attached` opens and scores them exactly as
//! `finalize` opens and scores a text body's.
//!
//! Every layout below is the contract the lane circuits meet. A lane that flattens its return value
//! in another order verifies a proof about different numbers, and nothing in the type system catches
//! it, so each is pinned by a test against the compiled artifact's `abi.return_type`.

use invoice_claim::recursion::{AttachmentKeys, LEAF_PROOF_SIZE, verify_attachment};
use invoice_commit::CONTENT_SEED;
use invoice_destination::{DEST_STATE_FIELDS, DestState, merge as merge_dest, unpack as unpack_dest};
use pdf_text::figures::{SCAN_START, ScanState};
use pdf_text::font::MAX_FONTS;
use poseidon::poseidon2::Poseidon2;

/// Page leaves an attachment may carry, across all its pages. Each is one recursive verification in
/// the transaction, beside the body's leaves, the inflate proof and the objects proof.
pub global MAX_PAGE_LEAVES: u32 = 12;

/// `inflate` bin public inputs, in order.
pub global INFLATE_CLAIM_FIELDS: u32 = 5;
/// `page_figures` bin public inputs, in order: 33 fixed, then `ScanState` in and out.
pub global SCAN_STATE_FIELDS: u32 = 22;
pub global PAGE_LEAF_FIELDS: u32 = 33 + 2 * SCAN_STATE_FIELDS;
/// `objects` bin public inputs, in order.
pub global OBJECTS_CLAIM_FIELDS: u32 = 2;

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
}

/// One leaf of one page's content stream.
pub struct PageLeafClaim {
    pub page_index: u32,
    pub leaf_index: u32,
    pub window_offset: u32,
    pub window_len: u32,
    pub content_state_in: Field,
    pub content_state_out: Field,
    pub fonts_commit: Field,
    pub font_in: u32,
    pub font_out: u32,
    /// Glyph codes the table could not read. A leaf with any is refused: a digit the reader could
    /// not follow is a figure the sweep never saw.
    pub unmapped: u32,
    pub cand_chain_in: Field,
    pub cand_chain_out: Field,
    pub cand_count: u32,
    pub max_minor: Field,
    pub dest: DestState,
    /// Where this leaf's drawn text starts and ends in the page's, so candidate offsets rise.
    pub text_offset_in: u32,
    pub text_offset_out: u32,
    /// The page's last leaf, which leaves with empty halos.
    pub last: bool,
    /// Content bytes read past the window's edges, and the edges the neighbours read.
    pub halo_back: u8,
    pub halo_fwd: [u8; 2],
    pub own_head: [u8; 2],
    pub own_tail: u8,
    /// The drawn text's halos, as `invoice_claim::boundary` commits a body chunk's.
    pub text_head_commit: Field,
    pub text_fwd_halo_commit: Field,
    pub text_tail_commit: Field,
    pub text_back_halo_commit: Field,
    pub state_in: ScanState,
    pub state_out: ScanState,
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

pub fn unpack_page_leaf(f: [Field; PAGE_LEAF_FIELDS]) -> PageLeafClaim {
    let mut dest: [Field; DEST_STATE_FIELDS] = [0; DEST_STATE_FIELDS];
    for i in 0..DEST_STATE_FIELDS {
        dest[i] = f[14 + i];
    }
    let mut halo_fwd: [u8; 2] = [0; 2];
    let mut own_head: [u8; 2] = [0; 2];
    for i in 0..2 {
        halo_fwd[i] = as_u8(f[24 + i], "halo fwd");
        own_head[i] = as_u8(f[26 + i], "own head");
    }
    PageLeafClaim {
        page_index: as_u32(f[0], "page index"),
        leaf_index: as_u32(f[1], "leaf index"),
        window_offset: as_u32(f[2], "window offset"),
        window_len: as_u32(f[3], "window length"),
        content_state_in: f[4],
        content_state_out: f[5],
        fonts_commit: f[6],
        font_in: as_u32(f[7], "font in"),
        font_out: as_u32(f[8], "font out"),
        unmapped: as_u32(f[9], "unmapped"),
        cand_chain_in: f[10],
        cand_chain_out: f[11],
        cand_count: as_u32(f[12], "cand count"),
        max_minor: f[13],
        dest: unpack_dest(dest),
        text_offset_in: as_u32(f[20], "text offset in"),
        text_offset_out: as_u32(f[21], "text offset out"),
        last: as_bool(f[22], "last leaf"),
        halo_back: as_u8(f[23], "halo back"),
        halo_fwd,
        own_head,
        own_tail: as_u8(f[28], "own tail"),
        text_head_commit: f[29],
        text_fwd_halo_commit: f[30],
        text_tail_commit: f[31],
        text_back_halo_commit: f[32],
        state_in: unpack_state(f, 33),
        state_out: unpack_state(f, 33 + SCAN_STATE_FIELDS),
    }
}

/// `ScanState` in declaration order, which is how Noir flattens it.
fn unpack_state(f: [Field; PAGE_LEAF_FIELDS], at: u32) -> ScanState {
    ScanState {
        mode: as_u8(f[at], "scan mode"),
        ret: as_u8(f[at + 1], "scan ret"),
        lit_depth: as_u32(f[at + 2], "lit depth"),
        esc: as_u8(f[at + 3], "scan esc"),
        oct: as_u32(f[at + 4], "scan oct"),
        oct_n: as_u32(f[at + 5], "scan oct n"),
        hex_hi: as_u32(f[at + 6], "scan hex hi"),
        hex_have: as_bool(f[at + 7], "scan hex have"),
        dict_depth: as_u32(f[at + 8], "dict depth"),
        num_neg: as_bool(f[at + 9], "num neg"),
        num_int: as_u32(f[at + 10], "num int"),
        num_dot: as_bool(f[at + 11], "num dot"),
        acc: f[at + 12],
        acc_len: as_u32(f[at + 13], "acc len"),
        last_name: as_u64(f[at + 14], "last name"),
        last_tok: as_u8(f[at + 15], "last tok"),
        shown: as_u32(f[at + 16], "shown"),
        hint: as_u8(f[at + 17], "hint"),
        drawing: as_bool(f[at + 18], "drawing"),
        sep: as_bool(f[at + 19], "sep"),
        code_hi: as_u32(f[at + 20], "code hi"),
        code_have: as_bool(f[at + 21], "code have"),
    }
}

pub fn unpack_objects(f: [Field; OBJECTS_CLAIM_FIELDS]) -> ObjectsClaim {
    ObjectsClaim { fonts_commit: f[0], pages_commit: f[1] }
}

/// The three lanes' proofs, verified and read.
pub struct Attachment {
    pub inflate: InflateClaim,
    pub leaves: [PageLeafClaim; MAX_PAGE_LEAVES],
    pub leaf_count: u32,
    pub objects: ObjectsClaim,
}

pub fn verify_attachment_proofs(
    inflate: [Field; INFLATE_CLAIM_FIELDS],
    inflate_proof: [Field; LEAF_PROOF_SIZE],
    leaves: [[Field; PAGE_LEAF_FIELDS]; MAX_PAGE_LEAVES],
    leaf_proofs: [[Field; LEAF_PROOF_SIZE]; MAX_PAGE_LEAVES],
    leaf_count: u32,
    objects: [Field; OBJECTS_CLAIM_FIELDS],
    objects_proof: [Field; LEAF_PROOF_SIZE],
    keys: AttachmentKeys,
) -> Attachment {
    assert(leaf_count != 0, "attachment has no page leaf");
    assert(leaf_count <= MAX_PAGE_LEAVES, "attachment has more leaves than MAX_PAGE_LEAVES");

    verify_attachment(inflate, inflate_proof, keys.inflate, keys.inflate_hash);
    verify_attachment(objects, objects_proof, keys.objects, keys.objects_hash);

    let mut read: [PageLeafClaim; MAX_PAGE_LEAVES] = [empty_leaf(); MAX_PAGE_LEAVES];
    for i in 0..MAX_PAGE_LEAVES {
        if i < leaf_count {
            verify_attachment(leaves[i], leaf_proofs[i], keys.page, keys.page_hash);
            read[i] = unpack_page_leaf(leaves[i]);
        }
    }

    Attachment {
        inflate: unpack_inflate(inflate),
        leaves: read,
        leaf_count,
        objects: unpack_objects(objects),
    }
}

/// What the leaves together claim, chained and merged the way body chunks are.
pub struct PagesClaim {
    pub cand_chain_out: Field,
    pub cand_count: u32,
    pub max_minor: Field,
    pub dest: DestState,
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

/// Hold the lanes to one another and to the body's decoded window, then reduce the leaves to one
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

    // Per page, the sponge's final state, for the fold the objects lane published.
    let mut content_finals: [Field; MAX_PAGE_LEAVES] = [0; MAX_PAGE_LEAVES];
    let mut fonts: [Field; MAX_PAGE_LEAVES] = [0; MAX_PAGE_LEAVES];
    let mut page_count: u32 = 0;
    let mut page_open = false;
    let mut page_closed_content: Field = 0;

    for i in 0..MAX_PAGE_LEAVES {
        if i < a.leaf_count {
            let leaf = a.leaves[i];
            assert(leaf.unmapped == 0, "a glyph the font table could not read");
            assert(leaf.fonts_commit == a.objects.fonts_commit, "leaf read through another font table");
            assert(leaf.window_len != 0, "page leaf owns no byte");

            if !page_open {
                // The first leaf of a page enters in the start state.
                assert(leaf.page_index == page_count, "page leaves are not in page order");
                assert(leaf.leaf_index == 0, "a page does not start at its first leaf");
                assert(leaf.window_offset == 0, "a page does not start at its first byte");
                assert(leaf.content_state_in == CONTENT_SEED, "page content does not start at the seed");
                assert(leaf.font_in == MAX_FONTS, "a page does not start with no font selected");
                assert(leaf.text_offset_in == 0, "page text does not start at offset zero");
                assert(leaf.halo_back == 0, "first leaf read a non-zero back halo");
                assert(leaf.text_back_halo_commit == invoice_claim::boundary::zero_back_halo(), "first leaf read a non-zero text back halo");
                assert_start_state(leaf.state_in);
                page_open = true;
            } else {
                let prev = a.leaves[i - 1];
                assert(leaf.page_index == prev.page_index, "leaf changes page mid-stream");
                assert(leaf.leaf_index == prev.leaf_index + 1, "page leaves are not in order");
                assert(leaf.window_offset == prev.window_offset + prev.window_len, "page windows are not adjacent");
                assert(leaf.content_state_in == prev.content_state_out, "content sponge does not chain");
                assert(leaf.font_in == prev.font_out, "selected font does not chain");
                assert(leaf.text_offset_in == prev.text_offset_out, "text offset does not chain");
                assert(leaf.halo_back == prev.own_tail, "leaf read a back halo that is not the previous tail");
                assert(prev.halo_fwd == leaf.own_head, "previous leaf read a forward halo that is not this head");
                assert(prev.text_fwd_halo_commit == leaf.text_head_commit, "text forward halo is not the next head");
                assert(prev.text_tail_commit == leaf.text_back_halo_commit, "text back halo is not the previous tail");
                assert_states_chain(prev.state_out, leaf.state_in);
            }

            assert(leaf.cand_chain_in == chain, "leaf candidate chain does not join");
            chain = leaf.cand_chain_out;
            count += leaf.cand_count;
            max = invoice_claim::max_minor(max, leaf.max_minor);
            dest = merge_dest(dest, leaf.dest);

            if leaf.last {
                assert(leaf.halo_fwd == [0; 2], "last leaf read a non-zero forward halo");
                assert(leaf.text_fwd_halo_commit == invoice_claim::boundary::zero_fwd_halo(), "last leaf read a non-zero text forward halo");
                content_finals[page_count] = leaf.content_state_out;
                fonts[page_count] = leaf.fonts_commit;
                if page_count == 0 {
                    page_closed_content = leaf.content_state_out;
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

    PagesClaim { cand_chain_out: chain, cand_count: count, max_minor: max, dest }
}

/// The start state in every field but `hint`, which the first run's closing operator checks.
fn assert_start_state(s: ScanState) {
    let z = SCAN_START;
    assert(s.mode == z.mode, "first leaf does not start in the out mode");
    assert(s.ret == z.ret, "first leaf carries a return mode");
    assert(s.lit_depth == 0, "first leaf starts inside a string");
    assert(s.esc == 0, "first leaf starts inside an escape");
    assert(s.oct == 0, "first leaf carries an octal");
    assert(s.oct_n == 0, "first leaf carries an octal count");
    assert(s.hex_hi == 0, "first leaf carries a hex digit");
    assert(!s.hex_have, "first leaf carries a hex digit");
    assert(s.dict_depth == 0, "first leaf starts inside a dict");
    assert(!s.num_neg, "first leaf carries a number sign");
    assert(s.num_int == 0, "first leaf carries a number");
    assert(!s.num_dot, "first leaf carries a decimal point");
    assert(s.acc == 0, "first leaf carries a name");
    assert(s.acc_len == 0, "first leaf carries a name");
    assert(s.last_name == 0, "first leaf carries a last name");
    assert(s.last_tok == z.last_tok, "first leaf carries a last token");
    assert(s.shown == 0, "first leaf carries shown operands");
    assert(!s.drawing, "first leaf starts drawing");
    assert(!s.sep, "first leaf owes a separator");
    assert(s.code_hi == 0, "first leaf carries a glyph code");
    assert(!s.code_have, "first leaf carries a glyph code");
}

/// Every field, `hint` included: the run open at the cut is one run.
fn assert_states_chain(out: ScanState, next: ScanState) {
    assert(out.mode == next.mode, "scan mode does not chain");
    assert(out.ret == next.ret, "scan return mode does not chain");
    assert(out.lit_depth == next.lit_depth, "string depth does not chain");
    assert(out.esc == next.esc, "escape state does not chain");
    assert(out.oct == next.oct, "octal does not chain");
    assert(out.oct_n == next.oct_n, "octal count does not chain");
    assert(out.hex_hi == next.hex_hi, "hex digit does not chain");
    assert(out.hex_have == next.hex_have, "hex state does not chain");
    assert(out.dict_depth == next.dict_depth, "dict depth does not chain");
    assert(out.num_neg == next.num_neg, "number sign does not chain");
    assert(out.num_int == next.num_int, "number does not chain");
    assert(out.num_dot == next.num_dot, "decimal point does not chain");
    assert(out.acc == next.acc, "name accumulator does not chain");
    assert(out.acc_len == next.acc_len, "name length does not chain");
    assert(out.last_name == next.last_name, "last name does not chain");
    assert(out.last_tok == next.last_tok, "last token does not chain");
    assert(out.shown == next.shown, "shown operands do not chain");
    assert(out.hint == next.hint, "run hint does not chain");
    assert(out.drawing == next.drawing, "drawing state does not chain");
    assert(out.sep == next.sep, "separator state does not chain");
    assert(out.code_hi == next.code_hi, "glyph code does not chain");
    assert(out.code_have == next.code_have, "glyph state does not chain");
}

fn empty_leaf() -> PageLeafClaim {
    PageLeafClaim {
        page_index: 0,
        leaf_index: 0,
        window_offset: 0,
        window_len: 0,
        content_state_in: 0,
        content_state_out: 0,
        fonts_commit: 0,
        font_in: 0,
        font_out: 0,
        unmapped: 0,
        cand_chain_in: 0,
        cand_chain_out: 0,
        cand_count: 0,
        max_minor: 0,
        dest: invoice_destination::DEST_NONE,
        text_offset_in: 0,
        text_offset_out: 0,
        last: false,
        halo_back: 0,
        halo_fwd: [0; 2],
        own_head: [0; 2],
        own_tail: 0,
        text_head_commit: 0,
        text_fwd_halo_commit: 0,
        text_tail_commit: 0,
        text_back_halo_commit: 0,
        state_in: SCAN_START,
        state_out: SCAN_START,
    }
}

fn as_u32<let N: u32>(f: Field, what: str<N>) -> u32 {
    let v = f as u32;
    assert(v as Field == f, what);
    v
}

fn as_u64<let N: u32>(f: Field, what: str<N>) -> u64 {
    let v = f as u64;
    assert(v as Field == f, what);
    v
}

fn as_u8<let N: u32>(f: Field, what: str<N>) -> u8 {
    let v = f as u8;
    assert(v as Field == f, what);
    v
}

fn as_bool<let N: u32>(f: Field, what: str<N>) -> bool {
    assert((f == 0) | (f == 1), what);
    f == 1
}

mod tests {
    //! `join_attachment` on hand-built leaves: the chains it holds, and what it refuses. Proofs are
    //! the recursion's job; these build `Attachment` directly so a case costs no proof.

    use super::{
        Attachment, InflateClaim, join_attachment, MAX_PAGE_LEAVES, ObjectsClaim, PageLeafClaim,
        pages_fold,
    };
    use invoice_claim::boundary::{zero_back_halo, zero_fwd_halo};
    use invoice_claim::candidate::CAND_CHAIN_SEED;
    use invoice_commit::CONTENT_SEED;
    use invoice_destination::DEST_NONE;
    use pdf_text::figures::SCAN_START;
    use pdf_text::font::MAX_FONTS;

    global FONTS: Field = 55;

    /// One page as two leaves: `[0, 372)` then `[372, 600)`, chained on every seam.
    fn two_leaves(page: u32, chain_in: Field) -> [PageLeafClaim; 2] {
        let mut first = super::empty_leaf();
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

        let mut second = super::empty_leaf();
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
        [first, second]
    }

    fn one_page() -> Attachment {
        let pair = two_leaves(0, CAND_CHAIN_SEED);
        let mut leaves = [super::empty_leaf(); MAX_PAGE_LEAVES];
        leaves[0] = pair[0];
        leaves[1] = pair[1];
        let finals = [pair[1].content_state_out, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let fonts = [FONTS, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        Attachment {
            inflate: InflateClaim {
                compressed_commit: 9,
                compressed_offset: 40,
                compressed_len: 512,
                content_commit: pair[1].content_state_out,
                closed: true,
            },
            leaves,
            leaf_count: 2,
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

    #[test]
    fn two_pages_fold_in_order() {
        let a0 = two_leaves(0, CAND_CHAIN_SEED);
        let a1 = two_leaves(1, a0[1].cand_chain_out);
        let mut leaves = [super::empty_leaf(); MAX_PAGE_LEAVES];
        leaves[0] = a0[0];
        leaves[1] = a0[1];
        leaves[2] = a1[0];
        leaves[3] = a1[1];
        let finals = [a0[1].content_state_out, a1[1].content_state_out, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let fonts = [FONTS, FONTS, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let mut a = one_page();
        a.leaves = leaves;
        a.leaf_count = 4;
        a.objects.pages_commit = pages_fold(finals, fonts, 2);
        let out = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
        assert_eq(out.cand_count, 4);
        assert_eq(out.cand_chain_out, CAND_CHAIN_SEED + 4);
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
        a.leaves[1].content_state_in = 4242;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "scan mode does not chain")]
    fn refuses_a_scan_state_that_breaks() {
        let mut a = one_page();
        a.leaves[1].state_in.mode = 0;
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
        a.leaves[0].unmapped = 1;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "leaf read a back halo that is not the previous tail")]
    fn refuses_a_halo_that_is_not_the_neighbours() {
        let mut a = one_page();
        a.leaves[1].halo_back = 1;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "a page's leaves do not reach its last")]
    fn refuses_a_page_cut_short() {
        let mut a = one_page();
        a.leaves[1].last = false;
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }

    #[test(should_fail_with = "page set is not the file's")]
    fn refuses_a_dropped_page() {
        let a0 = two_leaves(0, CAND_CHAIN_SEED);
        let a1 = two_leaves(1, a0[1].cand_chain_out);
        let finals = [a0[1].content_state_out, a1[1].content_state_out, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let fonts = [FONTS, FONTS, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let mut a = one_page();
        // Two pages in the file, one presented.
        a.objects.pages_commit = pages_fold(finals, fonts, 2);
        let _ = join_attachment(a, 9, 40, 512, CAND_CHAIN_SEED);
    }
}
