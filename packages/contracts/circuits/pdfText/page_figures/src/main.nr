//! One leaf of a page's content stream: its figures, its account, and the state it hands on.
//!
//! A page proves as a chain of these over consecutive windows of its content stream. The drawn
//! text of the window is swept for currency figures and payout labels by the same code the body's
//! leaves run, over the same halos, so a figure inside an attachment and a figure in the body are
//! one kind of candidate, and a figure straddling a cut is read once, whole, by the leaf that
//! draws its first byte. Everything that crosses a cut is published twice, entering and leaving,
//! and the escrow holds each leaf's `*_out` to the next leaf's `*_in`:
//!
//!   the automaton      state_in / state_out, font_in / font_out         `figures::ScanState`
//!   the stream         content_state_in / content_state_out             a sponge over own bytes
//!   its halo           halo_back == previous own_tail, halo_fwd == next own_head
//!   the drawn text     text_tail_commit == next text_back_halo_commit,
//!                      text_fwd_halo_commit == next text_head_commit    `invoice_claim::boundary`
//!   the candidates     cand_chain_in / cand_chain_out
//!   the text offset    text_offset_in / text_offset_out, so records carry page text offsets
//!
//! The first leaf enters with `SCAN_START` in every field but `hint`, `MAX_FONTS`,
//! `invoice_commit::CONTENT_SEED`, a zero halo byte and the zero back halo; the last leaf leaves with a zero forward halo and two zero halo bytes, and its
//! `content_state_out` is what the inflate proof published over the whole stream. The escrow also
//! holds every leaf's `fonts_commit` to the font lane's and refuses any `unmapped`.
//!
//! Offsets in the candidate chain are offsets into the page's drawn text, not into the body:
//! `text_offset_in` plus the offset in this leaf's own text. They rise across a page's leaves, so
//! `replay` over a page's flat list accepts them.

use invoice_claim::{
    boundary::{back_halo_commit, fwd_halo_commit, HALO_BACK, HALO_FWD, head_commit, tail_commit},
    candidate::replay,
    max_minor,
};
use invoice_commit::{content_absorb, PACK_BYTES};
use invoice_destination::{DEST_STATE_FIELDS, pack, scan::scan_upto as scan_destination};
use invoice_leaf_lib::sender::sender_commit;
use invoice_leaf_lib::sweep::sweep_window;
use pdf_text::figures::{LEAF_BACK, LEAF_FWD, LeafHints, ScanState, show_figures_leaf, WINDOW_BYTES};
use pdf_text::font::{assert_sorted, table_commit, FontTable};

/// Drawn text one leaf may hold. A glyph draws at most `font::GLYPH_OUT_MAX` bytes and needs at
/// least one string byte, so text longer than the window it came from is a leaf of ligatures.
global TEXT_BYTES: u32 = WINDOW_BYTES;

/// The drawn text with the body leaf's halos either side: what both sweeps read.
global TEXT_WINDOW: u32 = HALO_BACK + TEXT_BYTES + HALO_FWD;

/// Currency figures one leaf's text may start, and the starts the sweep probes for them, three to
/// a figure as the body leaf keeps them. A leaf drawing more is unprovable rather than scanned in
/// part, so the count is what the widest corpus leaf needs: at `figures::WINDOW_BYTES` one page of
/// the corpus draws nine figures into a single leaf and eight would refuse the document. Each slot
/// is feature extraction paid whether or not it is filled, which is what holds the count down.
global MAX_LEAF_CANDIDATES: u32 = 9;
global MAX_LEAF_PROBES: u32 = 24;

/// Payout label starts one leaf's text may hold. An invoice names an account under a handful of
/// labels; a leaf naming more is unprovable rather than scanned in part.
global MAX_LEAF_LABELS: u32 = 8;

/// Everything the prover supplies about one leaf beyond the claim's own inputs.
pub struct LeafWitness {
    /// `LEAF_BACK` bytes behind the window, its `WINDOW_BYTES`, then `LEAF_FWD` ahead.
    pub window: [u8; WINDOW_BYTES + LEAF_BACK + LEAF_FWD],
    /// The drawn text laid into a body leaf's window: the previous leaf's last `HALO_BACK` drawn
    /// bytes, this leaf's own, the next leaf's first `HALO_FWD`, zero beyond.
    pub text: [u8; TEXT_WINDOW],
    pub text_len: u32,
    pub hints: LeafHints<WINDOW_BYTES>,
    /// Index in `text` of an '@' this leaf drew, and the length of the domain after it. A zero
    /// length names no sender; see `invoice_leaf_lib::sender`.
    pub sender_at: u32,
    pub sender_len: u32,
}

/// What one leaf claims. Flattened in declaration order, which `invoice_page::PageClaim` mirrors.
pub struct LeafClaim {
    /// Which page of the file this is, 0-based.
    pub page_index: u32,
    /// Which leaf of the page's stream, 0-based.
    pub leaf_index: u32,
    /// First content byte this leaf owns, and how many.
    pub window_offset: u32,
    pub window_len: u32,
    pub content_state_in: Field,
    pub content_state_out: Field,
    /// The glyph table the font lane must publish the same value over.
    pub fonts_commit: Field,
    /// The font slot selected entering the window, and leaving it.
    pub font_in: u32,
    pub font_out: u32,
    /// Glyph codes that decoded to nothing. The escrow refuses a leaf with any.
    pub unmapped: u32,
    pub cand_chain_in: Field,
    pub cand_chain_out: Field,
    pub cand_count: u32,
    pub max_minor: Field,
    /// `invoice_destination::pack` of what the window's labels name.
    pub dest: [Field; DEST_STATE_FIELDS],
    /// Offset in the page's drawn text of this leaf's first drawn byte, and of the next leaf's.
    pub text_offset_in: u32,
    pub text_offset_out: u32,
    /// The leaf whose window ends the stream. Its bytes past `window_len` are zero, and it closes
    /// what the stream leaves open.
    pub last: bool,
    /// The byte before the window and the two after it, as read; and the window's own first two
    /// and last byte, for the neighbours to be held to.
    pub halo_back: u8,
    pub halo_fwd: [u8; LEAF_FWD],
    pub own_head: [u8; LEAF_FWD],
    pub own_tail: u8,
    /// The body leaf's four edge commitments, over the drawn text.
    pub text_head_commit: Field,
    pub text_fwd_halo_commit: Field,
    pub text_tail_commit: Field,
    pub text_back_halo_commit: Field,
    /// The automaton entering the window, and leaving it.
    pub state_in: ScanState,
    pub state_out: ScanState,
    /// The page leaf key and the page node key, as handed in. A node requires both children to
    /// carry its own pair, and the escrow holds a root's to the registry; see `invoice_page`.
    pub page_vk_hash: Field,
    pub node_vk_hash: Field,
    /// `invoice_dkim::payee_field` over a domain printed after an '@' in the drawn text, or zero.
    pub sender_commit: Field,
    /// `invoice_claim::currency::MASK_*` bits for every mark drawn on a word boundary.
    pub currency_mask: u8,
}

fn main(
    page_index: u32,
    leaf_index: u32,
    window_offset: u32,
    window_len: u32,
    last: bool,
    content_state_in: Field,
    cand_chain_in: Field,
    text_offset_in: u32,
    state_in: ScanState,
    font_in: u32,
    table: FontTable,
    witness: LeafWitness,
    page_vk_hash: Field,
    node_vk_hash: Field,
) -> pub LeafClaim {
    // The content chain closes against one absorb over the whole stream only if every window but
    // the last is whole packs.
    std::static_assert(WINDOW_BYTES % PACK_BYTES == 0, "a leaf window is whole content packs");
    assert_sorted(table);
    assert(window_len <= WINDOW_BYTES, "leaf owns more bytes than its window");
    assert(witness.text_len <= TEXT_BYTES, "leaf draws more text than TEXT_BYTES");

    // Own bytes past `window_len` are zero; the halo bytes are published as read.
    let mut window = witness.window;
    let mut own: [u8; WINDOW_BYTES] = [0; WINDOW_BYTES];
    for i in 0..WINDOW_BYTES {
        let b = if i < window_len { window[LEAF_BACK + i] } else { 0 };
        window[LEAF_BACK + i] = b;
        own[i] = b;
    }

    // The drawn text past its forward halo is zero, so the sweeps see the end of a body there.
    let text_end = HALO_BACK + witness.text_len + HALO_FWD;
    let mut text = witness.text;
    for i in 0..TEXT_WINDOW {
        if i >= text_end {
            text[i] = 0;
        }
    }

    let drawn = show_figures_leaf::<WINDOW_BYTES, TEXT_WINDOW>(
        window,
        window_len,
        last,
        state_in,
        font_in,
        table,
        text,
        HALO_BACK,
        witness.text_len,
        witness.hints,
    );

    // The body leaves' sweeps, over the drawn text as one chunk of a body of its own, sized to it.
    let (records, cand_count, currency_mask) =
        sweep_window::<TEXT_WINDOW, TEXT_BYTES, MAX_LEAF_PROBES, MAX_LEAF_CANDIDATES>(
            text,
            text_offset_in,
            witness.text_len,
        );
    let mut max: Field = 0;
    for i in 0..MAX_LEAF_CANDIDATES {
        if i < cand_count {
            max = max_minor(max, records[i].minor);
        }
    }
    let dest = scan_destination::<TEXT_WINDOW, HALO_BACK, HALO_BACK + TEXT_BYTES, MAX_LEAF_LABELS>(
        text,
        HALO_BACK + witness.text_len,
    );
    let sender_commit = sender_commit(
        text,
        HALO_BACK + witness.text_len,
        witness.sender_at,
        witness.sender_len,
    );

    LeafClaim {
        page_index,
        leaf_index,
        window_offset,
        window_len,
        content_state_in,
        content_state_out: content_absorb(content_state_in, own, window_len),
        fonts_commit: table_commit(table),
        font_in,
        font_out: drawn.font_out,
        unmapped: drawn.unmapped,
        cand_chain_in,
        cand_chain_out: replay(cand_chain_in, records, cand_count),
        cand_count,
        max_minor: max,
        dest: pack(dest),
        text_offset_in,
        text_offset_out: text_offset_in + witness.text_len,
        last,
        halo_back: window[0],
        halo_fwd: [window[LEAF_BACK + WINDOW_BYTES], window[LEAF_BACK + WINDOW_BYTES + 1]],
        own_head: [own[0], own[1]],
        own_tail: own[WINDOW_BYTES - 1],
        text_head_commit: head_commit(text),
        text_fwd_halo_commit: fwd_halo_commit(text, witness.text_len),
        text_tail_commit: tail_commit(text, witness.text_len),
        text_back_halo_commit: back_halo_commit(text),
        state_in,
        state_out: drawn.state_out,
        page_vk_hash,
        node_vk_hash,
        sender_commit,
        currency_mask,
    }
}
