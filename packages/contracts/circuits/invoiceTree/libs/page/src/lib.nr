//! A run of one page's leaves, as one claim.
//!
//! A page leaf publishes what it read over its window and everything that crosses its two cuts,
//! entering and leaving. A run of adjacent leaves of one page publishes the same shape: the first
//! leaf's entering values, the last leaf's leaving values, and the readings merged. `join` is that
//! fold, and `page_node` proves it over two children, each a leaf or a node, so the escrow verifies
//! a few roots instead of every leaf. A root is read exactly as a leaf is: `assert_page_start`,
//! `assert_seam` and `assert_page_end` are the rules between roots and between leaves alike.
//!
//! Which circuit made a claim is not in the claim. Both keys travel in it instead, `page_vk_hash`
//! and `node_vk_hash`: a leaf publishes the pair it is handed, a node requires both children to
//! carry its own and verifies each child against the key its kind names, and the escrow holds the
//! roots' pair to the registry. A node cannot pin its own key as a constant, so this is what binds
//! the circuits verifying under it.

use invoice_claim::{
    boundary::{zero_back_halo, zero_fwd_halo},
    currency::MASK_END,
    max_minor,
    recursion::{commit, HONK_IDENTIFIER, LEAF_PROOF_SIZE, VKEY_SIZE},
};
use invoice_commit::CONTENT_SEED;
use invoice_destination::{
    DEST_STATE_FIELDS, DestState, merge as merge_dest, pack as pack_dest, unpack as unpack_dest,
};
use pdf_text::figures::{SCAN_START, ScanState};
use pdf_text::font::MAX_FONTS;
use std::verify_proof_with_type;

/// `ScanState` flat, and a claim flat: 33 fixed fields, the state in and out, then the two keys,
/// the sender and the currency mask.
pub global SCAN_STATE_FIELDS: u32 = 34;
pub global PAGE_CLAIM_FIELDS: u32 = 37 + 2 * SCAN_STATE_FIELDS;
/// Where the two keys, the sender and the mask sit, after both states.
global KEYS_AT: u32 = 33 + 2 * SCAN_STATE_FIELDS;

/// One leaf of one page, or a run of them. Declaration order is the public-input order; `pack`
/// and `unpack` follow it, and `page_figures::LeafClaim` declares the same fields in the same order.
pub struct PageClaim {
    pub page_index: u32,
    /// The first leaf's index. Strictly rising across a seam; the windows are what must be adjacent.
    pub leaf_index: u32,
    pub window_offset: u32,
    pub window_len: u32,
    pub content_state_in: Field,
    pub content_state_out: Field,
    pub fonts_commit: Field,
    pub font_in: u32,
    pub font_out: u32,
    /// Glyph codes the table could not read, summed over the run. The escrow refuses any.
    pub unmapped: u32,
    pub cand_chain_in: Field,
    pub cand_chain_out: Field,
    pub cand_count: u32,
    pub max_minor: Field,
    pub dest: DestState,
    pub text_offset_in: u32,
    pub text_offset_out: u32,
    /// The run ends with the page's last leaf.
    pub last: bool,
    pub halo_back: u8,
    pub halo_fwd: [u8; 2],
    pub own_head: [u8; 2],
    pub own_tail: u8,
    pub text_head_commit: Field,
    pub text_fwd_halo_commit: Field,
    pub text_tail_commit: Field,
    pub text_back_halo_commit: Field,
    pub state_in: ScanState,
    pub state_out: ScanState,
    pub page_vk_hash: Field,
    pub node_vk_hash: Field,
    /// `invoice_dkim::payee_field` over a domain printed after an '@' in this run's drawn text, or
    /// zero. What the body's `RangeClaim` carries under the same name.
    pub sender_commit: Field,
    /// `invoice_claim::currency::MASK_*` bits for every mark drawn on a word boundary in this run.
    /// Unions across a seam, as the body's does.
    pub currency_mask: u8,
}

/// The two circuits a root or a child may come from, each held to its hash by the caller.
pub struct PageKeys {
    pub page: [Field; VKEY_SIZE],
    pub page_hash: Field,
    pub node: [Field; VKEY_SIZE],
    pub node_hash: Field,
}

/// Verify one claim against the key its kind names. The claim must carry this pair of hashes, so a
/// child made under other keys has no witness whatever `is_node` says.
pub fn verify_page(claim: PageClaim, proof: [Field; LEAF_PROOF_SIZE], is_node: bool, keys: PageKeys) {
    assert(claim.page_vk_hash == keys.page_hash, "claim names another page leaf key");
    assert(claim.node_vk_hash == keys.node_hash, "claim names another page node key");
    let mut vkey: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    for i in 0..VKEY_SIZE {
        vkey[i] = if is_node { keys.node[i] } else { keys.page[i] };
    }
    let vkey_hash = if is_node { keys.node_hash } else { keys.page_hash };
    verify_proof_with_type(vkey, proof, pack(claim), vkey_hash, HONK_IDENTIFIER);
}

/// The keys as a node holds them: hashed here, so what a node publishes is what it verified with.
pub fn keys_of(page: [Field; VKEY_SIZE], node: [Field; VKEY_SIZE]) -> PageKeys {
    PageKeys { page, page_hash: commit(page), node, node_hash: commit(node) }
}

/// Two adjacent runs of one page as one. Everything entering is the left's, everything leaving is
/// the right's, and the readings merge as the escrow merges them.
pub fn join(left: PageClaim, right: PageClaim) -> PageClaim {
    assert(left.window_len != 0, "page leaf owns no byte");
    assert(right.window_len != 0, "page leaf owns no byte");
    assert(left.page_vk_hash == right.page_vk_hash, "page leaf key does not chain");
    assert(left.node_vk_hash == right.node_vk_hash, "page node key does not chain");
    assert_seam(left, right);
    PageClaim {
        page_index: left.page_index,
        leaf_index: left.leaf_index,
        window_offset: left.window_offset,
        window_len: left.window_len + right.window_len,
        content_state_in: left.content_state_in,
        content_state_out: right.content_state_out,
        fonts_commit: left.fonts_commit,
        font_in: left.font_in,
        font_out: right.font_out,
        unmapped: left.unmapped + right.unmapped,
        cand_chain_in: left.cand_chain_in,
        cand_chain_out: right.cand_chain_out,
        cand_count: left.cand_count + right.cand_count,
        max_minor: max_minor(left.max_minor, right.max_minor),
        dest: merge_dest(left.dest, right.dest),
        text_offset_in: left.text_offset_in,
        text_offset_out: right.text_offset_out,
        last: right.last,
        halo_back: left.halo_back,
        halo_fwd: right.halo_fwd,
        own_head: left.own_head,
        own_tail: right.own_tail,
        text_head_commit: left.text_head_commit,
        text_fwd_halo_commit: right.text_fwd_halo_commit,
        text_tail_commit: right.text_tail_commit,
        text_back_halo_commit: left.text_back_halo_commit,
        state_in: left.state_in,
        state_out: right.state_out,
        page_vk_hash: left.page_vk_hash,
        node_vk_hash: left.node_vk_hash,
        sender_commit: if left.sender_commit != 0 { left.sender_commit } else { right.sender_commit },
        currency_mask: left.currency_mask | right.currency_mask,
    }
}

/// What the first run of a page enters with.
pub fn assert_page_start(c: PageClaim) {
    assert(c.leaf_index == 0, "a page does not start at its first leaf");
    assert(c.window_offset == 0, "a page does not start at its first byte");
    assert(c.content_state_in == CONTENT_SEED, "page content does not start at the seed");
    assert(c.font_in == MAX_FONTS, "a page does not start with no font selected");
    assert(c.text_offset_in == 0, "page text does not start at offset zero");
    assert(c.halo_back == 0, "first leaf read a non-zero back halo");
    assert(c.text_back_halo_commit == zero_back_halo(), "first leaf read a non-zero text back halo");
    assert_start_state(c.state_in);
}

/// `next` continues `prev` on the same page: every value published leaving is the value entering.
pub fn assert_seam(prev: PageClaim, next: PageClaim) {
    assert(!prev.last, "a page continues past its last leaf");
    assert(next.fonts_commit == prev.fonts_commit, "leaf read through another font table");
    assert(next.page_index == prev.page_index, "leaf changes page mid-stream");
    assert(next.leaf_index > prev.leaf_index, "page leaves are not in order");
    assert(next.window_offset == prev.window_offset + prev.window_len, "page windows are not adjacent");
    assert(next.content_state_in == prev.content_state_out, "content sponge does not chain");
    assert(next.font_in == prev.font_out, "selected font does not chain");
    assert(next.text_offset_in == prev.text_offset_out, "text offset does not chain");
    assert(next.halo_back == prev.own_tail, "leaf read a back halo that is not the previous tail");
    assert(prev.halo_fwd == next.own_head, "previous leaf read a forward halo that is not this head");
    assert(prev.text_fwd_halo_commit == next.text_head_commit, "text forward halo is not the next head");
    assert(prev.text_tail_commit == next.text_back_halo_commit, "text back halo is not the previous tail");
    assert(next.cand_chain_in == prev.cand_chain_out, "leaf candidate chain does not join");
    assert_states_chain(prev.state_out, next.state_in);
}

/// What the run ending a page leaves with: nothing read past the stream.
pub fn assert_page_end(c: PageClaim) {
    assert(c.halo_fwd == [0; 2], "last leaf read a non-zero forward halo");
    assert(c.text_fwd_halo_commit == zero_fwd_halo(), "last leaf read a non-zero text forward halo");
}

pub fn pack(c: PageClaim) -> [Field; PAGE_CLAIM_FIELDS] {
    let mut f: [Field; PAGE_CLAIM_FIELDS] = [0; PAGE_CLAIM_FIELDS];
    f[0] = c.page_index as Field;
    f[1] = c.leaf_index as Field;
    f[2] = c.window_offset as Field;
    f[3] = c.window_len as Field;
    f[4] = c.content_state_in;
    f[5] = c.content_state_out;
    f[6] = c.fonts_commit;
    f[7] = c.font_in as Field;
    f[8] = c.font_out as Field;
    f[9] = c.unmapped as Field;
    f[10] = c.cand_chain_in;
    f[11] = c.cand_chain_out;
    f[12] = c.cand_count as Field;
    f[13] = c.max_minor;
    let dest = pack_dest(c.dest);
    for i in 0..DEST_STATE_FIELDS {
        f[14 + i] = dest[i];
    }
    f[20] = c.text_offset_in as Field;
    f[21] = c.text_offset_out as Field;
    f[22] = c.last as Field;
    f[23] = c.halo_back as Field;
    for i in 0..2 {
        f[24 + i] = c.halo_fwd[i] as Field;
        f[26 + i] = c.own_head[i] as Field;
    }
    f[28] = c.own_tail as Field;
    f[29] = c.text_head_commit;
    f[30] = c.text_fwd_halo_commit;
    f[31] = c.text_tail_commit;
    f[32] = c.text_back_halo_commit;
    let state_in = pack_state(c.state_in);
    let state_out = pack_state(c.state_out);
    for i in 0..SCAN_STATE_FIELDS {
        f[33 + i] = state_in[i];
        f[33 + SCAN_STATE_FIELDS + i] = state_out[i];
    }
    f[KEYS_AT] = c.page_vk_hash;
    f[KEYS_AT + 1] = c.node_vk_hash;
    f[KEYS_AT + 2] = c.sender_commit;
    f[KEYS_AT + 3] = c.currency_mask as Field;
    f
}

pub fn unpack(f: [Field; PAGE_CLAIM_FIELDS]) -> PageClaim {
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
    PageClaim {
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
        page_vk_hash: f[KEYS_AT],
        node_vk_hash: f[KEYS_AT + 1],
        sender_commit: f[KEYS_AT + 2],
        currency_mask: as_mask(f[KEYS_AT + 3]),
    }
}

/// `ScanState` in declaration order, which is how Noir flattens it.
fn pack_state(s: ScanState) -> [Field; SCAN_STATE_FIELDS] {
    [
        s.mode as Field,
        s.ret as Field,
        s.lit_depth as Field,
        s.esc as Field,
        s.oct as Field,
        s.oct_n as Field,
        s.hex_hi as Field,
        s.hex_have as Field,
        s.dict_depth as Field,
        s.num_neg as Field,
        s.num_int as Field,
        s.num_dot as Field,
        s.acc,
        s.acc_len as Field,
        s.last_name,
        s.last_tok as Field,
        s.shown as Field,
        s.hint as Field,
        s.drawing as Field,
        s.sep as Field,
        s.code_hi as Field,
        s.code_have as Field,
        s.num_frac as Field,
        s.num_fdigits as Field,
        s.ops,
        s.size_fx as Field,
        s.scale_fx as Field,
        s.line_x,
        s.line_y,
        s.pen_x,
        s.drawn_to,
        s.drawn_y,
        s.run_width,
        s.run_nonempty as Field,
    ]
}

fn unpack_state(f: [Field; PAGE_CLAIM_FIELDS], at: u32) -> ScanState {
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
        last_name: f[at + 14],
        last_tok: as_u8(f[at + 15], "last tok"),
        shown: as_u32(f[at + 16], "shown"),
        hint: as_u8(f[at + 17], "hint"),
        drawing: as_bool(f[at + 18], "drawing"),
        sep: as_bool(f[at + 19], "sep"),
        code_hi: as_u32(f[at + 20], "code hi"),
        code_have: as_bool(f[at + 21], "code have"),
        num_frac: as_u32(f[at + 22], "num frac"),
        num_fdigits: as_u32(f[at + 23], "num fdigits"),
        ops: f[at + 24],
        size_fx: as_u32(f[at + 25], "size"),
        scale_fx: as_u32(f[at + 26], "scale"),
        line_x: f[at + 27],
        line_y: f[at + 28],
        pen_x: f[at + 29],
        drawn_to: f[at + 30],
        drawn_y: f[at + 31],
        run_width: f[at + 32],
        run_nonempty: as_bool(f[at + 33], "run nonempty"),
    }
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
    assert(s.num_frac == 0, "first leaf carries a decimal");
    assert(s.num_fdigits == 0, "first leaf carries a decimal count");
    assert(s.ops == 0, "first leaf carries operands");
    assert(s.size_fx == 0, "first leaf carries a font size");
    assert(s.scale_fx == z.scale_fx, "first leaf carries a matrix scale");
    assert(s.line_x == 0, "first leaf carries a line start");
    assert(s.line_y == 0, "first leaf carries a baseline");
    assert(s.pen_x == 0, "first leaf carries a pen");
    assert(s.drawn_to == 0, "first leaf carries a drawn run");
    assert(s.drawn_y == 0, "first leaf carries a drawn baseline");
    assert(s.run_width == 0, "first leaf carries a run width");
    assert(!s.run_nonempty, "first leaf starts inside a run");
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
    assert(out.num_frac == next.num_frac, "decimals do not chain");
    assert(out.num_fdigits == next.num_fdigits, "decimal count does not chain");
    assert(out.ops == next.ops, "operand stack does not chain");
    assert(out.size_fx == next.size_fx, "font size does not chain");
    assert(out.scale_fx == next.scale_fx, "matrix scale does not chain");
    assert(out.line_x == next.line_x, "line start does not chain");
    assert(out.line_y == next.line_y, "baseline does not chain");
    assert(out.pen_x == next.pen_x, "pen does not chain");
    assert(out.drawn_to == next.drawn_to, "drawn run does not chain");
    assert(out.drawn_y == next.drawn_y, "drawn baseline does not chain");
    assert(out.run_width == next.run_width, "run width does not chain");
    assert(out.run_nonempty == next.run_nonempty, "run state does not chain");
}

pub fn empty() -> PageClaim {
    PageClaim {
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
        page_vk_hash: 0,
        node_vk_hash: 0,
        sender_commit: 0,
        currency_mask: 0,
    }
}

fn as_mask(f: Field) -> u8 {
    let v = as_u8(f, "currency mask");
    assert(v < MASK_END, "currency mask names no currency");
    v
}

fn as_u32<let N: u32>(f: Field, what: str<N>) -> u32 {
    let v = f as u32;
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

mod tests;
