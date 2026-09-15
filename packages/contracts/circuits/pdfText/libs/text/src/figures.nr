//! A second reading of a content stream, for the figures and the account and nothing else, as a
//! chain of leaves over fixed windows of the stream.
//!
//! `scan::show_text` reads a page with a full pen: every displacement, the leading, a range bound
//! on every byte. The classifier needs less. A currency figure is digits, separators and a mark; a
//! UK account is eight digits beside a label; what either needs from the layout is where a word
//! ends. This reading keeps the tokeniser, `Tf`, the glyph decode and the show operators, and a
//! trimmed pen: the x position, the baseline, the font size and the matrix scale, in field
//! arithmetic with one signed comparison a byte. `crate::CONTENT_MAX_LEN` says what each costs.
//!
//! The tokeniser itself is `tokens.nr`: a byte's class and the automaton's state index one row, and
//! the row says where the byte goes and what it does there. What is left here is what the row does
//! not decide - what a closing name, number or operator means, and what a drawn glyph does to the
//! text and the pen.
//!
//! # Word separation
//!
//! A space goes before the first glyph of a run that starts away from where the last run stopped:
//! further than `SPACE_GAP` thousandths of an em either way, or on another baseline. `Td`, `Tm`
//! and a kern inside a `TJ` array move the pen; a glyph advances it by the table's `adv` at the
//! font size and the matrix scale. So a producer that positions every glyph with its own `Td`
//! reads as words wherever each move is the glyph's own width and as a gap where it is wider, and
//! "£1,350.65" drawn one glyph at a time arrives whole. `T*`, `'` and `"` open a line whatever the
//! leading, which is why the leading is not kept. Two spaces never run together, none goes before
//! the first glyph on the page, and none goes inside a figure a producer split across two strings
//! (`splits_a_figure`). There are no newlines: the classifier reads a label across a space and a
//! line break alike.
//!
//! The advance is the table's, and the lane that builds the table writes `font::DEFAULT_ADV` into
//! every row. On a page positioned glyph by glyph that reads a word gap after a narrow letter as
//! the letter's width and a wide letter as a gap; digits sit near the default and a separator
//! never takes a space, so figures survive it. Every threshold from 100 to 300 reads the corpus
//! the same: word gaps are written at 250 to 333 thousandths and letter spacing at 0 to 100.
//!
//! # Numbers
//!
//! A number is read whole: sign, an integer part saturated past `NUM_INT_MAX`, three decimals.
//! Nothing refuses a malformed one; `1.2.3` reads as the digits it has. The last six operands ride
//! an operand stack, which is what `Tm` reaches six back into, and the stack crosses a cut packed
//! into one field.
//!
//! # A page is many leaves, and what crosses a cut
//!
//! A content stream is thousands of bytes and a leaf holds hundreds, so a page is a chain of leaves
//! over consecutive windows of the stream, and what crosses a cut is the automaton's state. That is
//! the CARRY shape `invoice_claim::boundary` rejects for the classifier, and it is the right one
//! here for the same reason it is the wrong one there: no bounded run of bytes behind a cut says
//! whether the cut is inside a string, a dictionary or an inline image, so the position is carried
//! rather than re-derived. `ScanState` is the whole of what crosses, and every field of it is a
//! function of the bytes before the cut. The cut itself is fixed - every leaf but the last owns
//! exactly `W` bytes - so a prover chooses nothing by chunking.
//!
//! What a halo buys here is small and bounded: one byte behind, for the test that `ID` and `EI`
//! stand on their own, and two ahead, for the tokeniser's lookahead. The drawn text crosses the
//! same cut as a stream of its own, with the classifier's halos over it; the leaf lays its text
//! into a body leaf's window and the bin publishes the body leaf's four edge commitments over it.

use crate::font::{decode, find_font, FontTable, MAX_FONTS, NAME_MAX_LEN};
use crate::scan::{
    ESCAPE, H_NONE, H_QUOTE, H_TJ, HEX_VAL, M_ARR, M_DICT, M_LIT, M_OUT, M_SKIP_OUT, name_of, OP_BI,
    OP_BT, OP_DQUOTE, OP_MAX_LEN, OP_OVERLONG, OP_QUOTE, OP_TD_LOWER, OP_TD_UPPER, OP_TF,
    OP_TJ_LOWER, OP_TJ_UPPER, OP_TM, OP_TSTAR, PageText, PageWitness, SPACE, splits_a_figure,
    T_ARR, T_NONE, T_OTHER, T_STR, take_code,
};
use crate::tokens;
use crate::{CONTENT_MAX_LEN, MAX_CODES, MAX_RUNS, TEXT_MAX_LEN};

/// How far from where the last run stopped a run must start to read as a word gap, in thousandths
/// of an em. The reference's `SPACE_GAP`.
pub global SPACE_GAP: Field = 200;

/// Every number a content stream carries is read in thousandths, so a glyph advance is
/// `adv * size * scale` with all three in thousandths and no division anywhere.
pub global NUM_SCALE: Field = 1000;

/// A `Tm` translation lifted into the pen's unit, billionths of a text-space unit.
global TEXT_UNIT: Field = 1_000_000;

/// Integer part past which a number stops growing. A page coordinate is under the media box's
/// 14,400 and a font size under legibility; the bound is what keeps a number's magnitude a `u32`.
pub global NUM_INT_MAX: u32 = 100_000;

/// Operands the stack holds. `Tm` reaches six back.
global OPS: u32 = 6;

/// One operand's slot in the packed stack: a `u32` magnitude and a sign bit.
global OP_SLOT_BITS: u32 = 33;
global OP_SLOT: Field = 0x200000000;

/// Content bytes one leaf owns: whole 31-byte packs, so the content chain closes. Thirty packs is
/// the widest leaf under the 1,800,718-gate browser wall with the sweeps sized to the text it
/// draws and the currency mask read off every byte: `page_figures` measures about 1,400 gates an
/// owned byte over about 451,000 fixed with `bb gates` at bb 5.2.0-nightly.20260807,
/// 1,757,312 at this width and 1,800,829 at thirty-one packs.
pub global WINDOW_BYTES: u32 = 930;

/// Bytes a leaf reads around its window: one behind, two ahead.
pub global LEAF_BACK: u32 = 1;
pub global LEAF_FWD: u32 = 2;

/// The automaton's state at a cut.
///
/// Sized field by field so the escrow can hold one leaf's `state_out` to the next leaf's
/// `state_in`. The first leaf's `state_in` is `SCAN_START`.
pub struct ScanState {
    /// Tokeniser mode, `scan::M_*`.
    pub mode: u8,
    /// Where a literal, hex string or number returns to: `M_OUT`, `M_ARR` or `M_DICT`.
    pub ret: u8,
    pub lit_depth: u32,
    /// 0 outside an escape, 1 just past the backslash, 2 inside an octal run.
    pub esc: u8,
    pub oct: u32,
    pub oct_n: u32,
    pub hex_hi: u32,
    pub hex_have: bool,
    pub dict_depth: u32,
    /// The number being tokenised: its sign, its integer part saturated past `NUM_INT_MAX`, and
    /// whether the point has been read.
    pub num_neg: bool,
    pub num_int: u32,
    pub num_dot: bool,
    /// Name or operator bytes packed big-endian, and how many there were.
    pub acc: Field,
    pub acc_len: u32,
    pub last_name: Field,
    pub last_tok: u8,
    /// Show operands in this run: top-level strings and arrays.
    pub shown: u32,
    /// The witness's hint for the run open at the cut. The leaf that closes the run asserts it.
    pub hint: u8,
    /// The string being scanned is drawn.
    pub drawing: bool,
    /// A line was opened since the last glyph, so the next one is owed a gap.
    pub sep: bool,
    pub code_hi: u32,
    pub code_have: bool,
    /// The number's first three decimals, and how many were read.
    pub num_frac: u32,
    pub num_fdigits: u32,
    /// The last six operands, most recent in the lowest slot, `OP_SLOT` wide each.
    pub ops: Field,
    /// Font size and matrix scale, in thousandths.
    pub size_fx: u32,
    pub scale_fx: u32,
    /// The line start, the pen, and where the last run stopped, in billionths of a text-space
    /// unit; the baseline the last glyph was drawn on.
    pub line_x: Field,
    pub line_y: Field,
    pub pen_x: Field,
    pub drawn_to: Field,
    pub drawn_y: Field,
    /// Advances of the open run's glyphs, in thousandths of an em, and whether one of them drew.
    pub run_width: Field,
    pub run_nonempty: bool,
}

/// The state before a stream's first byte, in every field but `hint`. The first run's hint is the
/// first leaf's own witness, checked by the operator that closes the run wherever that falls, so
/// the escrow pins every other field of the first leaf's `state_in` and leaves that one free.
pub global SCAN_START: ScanState = ScanState {
    mode: M_OUT,
    ret: M_OUT,
    lit_depth: 0,
    esc: 0,
    oct: 0,
    oct_n: 0,
    hex_hi: 0,
    hex_have: false,
    dict_depth: 0,
    num_neg: false,
    num_int: 0,
    num_dot: false,
    acc: 0,
    acc_len: 0,
    last_name: 0,
    last_tok: T_NONE,
    shown: 0,
    hint: H_NONE,
    drawing: false,
    sep: false,
    code_hi: 0,
    code_have: false,
    num_frac: 0,
    num_fdigits: 0,
    ops: 0,
    size_fx: 0,
    scale_fx: 1000,
    line_x: 0,
    line_y: 0,
    pen_x: 0,
    drawn_to: 0,
    drawn_y: 0,
    run_width: 0,
    run_nonempty: false,
};

/// What the prover states about one leaf's window beyond its bytes.
///
/// `run_hints[0]` is the hint for the run open at the window's start and must equal the carried
/// `hint`; `run_hints[i]` is the run opened by the i-th operator the window closes. A window closes
/// at most one operator per two bytes, plus one carried in from before it.
pub struct LeafHints<let W: u32> {
    pub run_hints: [u8; W / 2 + 1],
    /// Per operand run, the font slot its `Tf` selects. Checked by name against the slot.
    pub font_hints: [u32; W / 2 + 1],
    /// Per drawn glyph code, the table row it resolves through. Checked against the sorted rows.
    pub glyph_hints: [u32; W],
}

/// What one leaf carries out.
pub struct LeafText {
    pub state_out: ScanState,
    pub font_out: u32,
    pub text_len: u32,
    /// Glyph codes that decoded to nothing.
    pub unmapped: u32,
}

// The one move the operand stack makes in a byte. A byte closes at most one token, so a site that
// would shift the stack records the move and the shift runs once, after every token has been read.
global OPS_HOLD: u8 = 0;
global OPS_OTHER: u8 = 1;
global OPS_NUM: u8 = 2;
global OPS_CLEAR: u8 = 3;

/// The scan's whole state. One value in, one value out, per byte.
///
/// The tokeniser's position is `tokens::Q_*` rather than `ScanState`'s `mode`, `esc` and escape
/// depth, which the head and the tail of a leaf translate. Carrying the state the table is indexed
/// by is what makes the index free on every byte but the first. The operand stack is unpacked the
/// same way.
struct Fig {
    q: u32,
    ret: u8,
    lit_depth: u32,
    oct: u32,
    oct_n: u32,
    hex_hi: u32,
    hex_have: bool,
    dict_depth: u32,
    num_neg: bool,
    num_int: u32,
    num_dot: bool,
    num_frac: u32,
    num_fdigits: u32,
    acc: Field,
    acc_len: u32,
    last_name: Field,
    last_tok: u8,
    shown: u32,
    hint: u8,
    drawing: bool,
    sep: bool,
    code_hi: u32,
    code_have: bool,
    /// The operand stack, most recent first; a non-number reads as zero.
    mag: [u32; OPS],
    neg: [bool; OPS],
    /// This byte's move, and the operand it pushes when that move is a number.
    ops_move: u8,
    ops_mag: u32,
    ops_neg: bool,
    size_fx: u32,
    scale_fx: u32,
    line_x: Field,
    line_y: Field,
    pen_x: Field,
    drawn_to: Field,
    drawn_y: Field,
    run_width: Field,
    run_nonempty: bool,
    /// Slot in the font table, or `MAX_FONTS` before any `Tf`, which reads as WinAnsi throughout.
    font: u32,
    font_width: u32,
    run_idx: u32,
    code_idx: u32,
    cursor: u32,
    unmapped: u32,
}

/// The stack as one field, most recent operand in the lowest slot.
pub fn pack_ops(mag: [u32; OPS], neg: [bool; OPS]) -> Field {
    let mut acc: Field = 0;
    for i in 0..OPS {
        let j = OPS - 1 - i;
        acc = acc * OP_SLOT + mag[j] as Field * 2 + neg[j] as Field;
    }
    acc
}

/// The stack a packed field carries, read off its bits. Paid once per leaf.
fn unpack_ops(ops: Field) -> ([u32; OPS], [bool; OPS]) {
    let bits: [bool; OPS * OP_SLOT_BITS] = ops.to_le_bits();
    let mut mag = [0; OPS];
    let mut neg = [false; OPS];
    for i in 0..OPS {
        let at = i * OP_SLOT_BITS;
        neg[i] = bits[at];
        let mut m: Field = 0;
        for k in 0..OP_SLOT_BITS - 1 {
            m = m * 2 + bits[at + OP_SLOT_BITS - 1 - k] as Field;
        }
        mag[i] = m as u32;
    }
    (mag, neg)
}

unconstrained fn gap_hint(d: Field, far: Field) -> (u64, bool, bool, u64) {
    let neg = !std::field::bn254::lt(d, 0x10000000000000000);
    let mag = if neg { (-d) as u64 } else { d as u64 };
    let far_int = far as u64;
    let gap = mag > far_int;
    let slack = if gap { mag - far_int - 1 } else { far_int - mag };
    (mag, neg, gap, slack)
}

/// Whether `|d| > far`, for a displacement and a threshold that fit a `u64`; wider ones have no
/// witness. The magnitude and the slack either side of the threshold are hinted and held.
fn word_gap(d: Field, far: Field) -> bool {
    // Safety: a `u64` magnitude names one field each way, and the slack is held to the threshold.
    let (mag, neg, gap, slack) = unsafe { gap_hint(d, far) };
    let back = if neg { -(mag as Field) } else { mag as Field };
    assert(back == d, "pen displacement is outside the pen's range");
    let lhs = if gap { mag as Field } else { far };
    let rhs = if gap { far + 1 } else { mag as Field };
    assert(lhs == rhs + slack as Field, "gap threshold is outside the pen's range");
    gap
}

fn signed(mag: u32, neg: bool) -> Field {
    if neg {
        -(mag as Field)
    } else {
        mag as Field
    }
}

fn enter(c: ScanState, font: u32, font_width: u32) -> Fig {
    assert(c.mode <= M_SKIP_OUT, "carried state is in no tokeniser mode");
    assert(c.esc <= 2, "carried state is at no escape depth");
    let (mag, neg) = unpack_ops(c.ops);
    Fig {
        q: tokens::state_of(c.mode, c.esc, c.oct_n, c.hex_have),
        ret: c.ret,
        lit_depth: c.lit_depth,
        oct: c.oct,
        oct_n: c.oct_n,
        hex_hi: c.hex_hi,
        hex_have: c.hex_have,
        dict_depth: c.dict_depth,
        num_neg: c.num_neg,
        num_int: c.num_int,
        num_dot: c.num_dot,
        num_frac: c.num_frac,
        num_fdigits: c.num_fdigits,
        acc: c.acc,
        acc_len: c.acc_len,
        last_name: c.last_name,
        last_tok: c.last_tok,
        shown: c.shown,
        hint: c.hint,
        drawing: c.drawing,
        sep: c.sep,
        code_hi: c.code_hi,
        code_have: c.code_have,
        mag,
        neg,
        ops_move: OPS_HOLD,
        ops_mag: 0,
        ops_neg: false,
        size_fx: c.size_fx,
        scale_fx: c.scale_fx,
        line_x: c.line_x,
        line_y: c.line_y,
        pen_x: c.pen_x,
        drawn_to: c.drawn_to,
        drawn_y: c.drawn_y,
        run_width: c.run_width,
        run_nonempty: c.run_nonempty,
        font,
        font_width,
        run_idx: 0,
        code_idx: 0,
        cursor: 0,
        unmapped: 0,
    }
}

fn leave(s: Fig) -> ScanState {
    ScanState {
        mode: tokens::mode_of(s.q),
        ret: s.ret,
        lit_depth: s.lit_depth,
        esc: tokens::esc_of(s.q),
        oct: s.oct,
        oct_n: s.oct_n,
        hex_hi: s.hex_hi,
        hex_have: s.hex_have,
        dict_depth: s.dict_depth,
        num_neg: s.num_neg,
        num_int: s.num_int,
        num_dot: s.num_dot,
        acc: s.acc,
        acc_len: s.acc_len,
        last_name: s.last_name,
        last_tok: s.last_tok,
        shown: s.shown,
        hint: s.hint,
        drawing: s.drawing,
        sep: s.sep,
        code_hi: s.code_hi,
        code_have: s.code_have,
        num_frac: s.num_frac,
        num_fdigits: s.num_fdigits,
        ops: pack_ops(s.mag, s.neg),
        size_fx: s.size_fx,
        scale_fx: s.scale_fx,
        line_x: s.line_x,
        line_y: s.line_y,
        pen_x: s.pen_x,
        drawn_to: s.drawn_to,
        drawn_y: s.drawn_y,
        run_width: s.run_width,
        run_nonempty: s.run_nonempty,
    }
}

/// Read one leaf's window of a content stream.
///
/// `window` is `LEAF_BACK` bytes behind the leaf's own `W`, then `LEAF_FWD` ahead; the bin binds
/// the halo bytes to the neighbours' own. `own_len` is `W` for every leaf but the last, whose bytes
/// past it are zero. The last leaf also closes what the stream leaves open, the way the sealed end
/// of a whole stream does.
///
/// `text` is the drawn text the witness carries, with this leaf's own text at `text_start`; the
/// byte before it is the previous leaf's last drawn byte, or zero at the start of the page.
pub fn show_figures_leaf<let W: u32, let T: u32>(
    window: [u8; W + LEAF_BACK + LEAF_FWD],
    own_len: u32,
    last: bool,
    state_in: ScanState,
    font_in: u32,
    table: FontTable,
    text: [u8; T],
    text_start: u32,
    text_len: u32,
    w: LeafHints<W>,
) -> LeafText {
    assert(own_len <= W, "leaf owns more bytes than its window");
    assert(last | (own_len == W), "a leaf that is not the last owns less than its window");
    assert(text_start + text_len <= T, "leaf draws more text than the window holds");
    assert(font_in <= MAX_FONTS, "font slot is not in the table");
    assert(w.run_hints[0] == state_in.hint, "run hint at the cut is not the carried one");

    let mut cs: [u8; W + LEAF_BACK + LEAF_FWD] = window;
    for i in 0..W {
        if i >= own_len {
            cs[LEAF_BACK + i] = 0;
        }
    }

    let live = font_in < table.font_count;
    let width = if live { table.fonts[if live { font_in } else { 0 }].width } else { 1 };
    let mut s = enter(state_in, font_in, width);

    for i in 0..W {
        // Past the stream's last byte is a delimiter to every open token, whatever the sealed byte
        // is; a NUL before it is the byte it is.
        let end = i >= own_len;
        s = step(s, cs[i], cs[i + 1], cs[i + 2], cs[i + 3], end, table, w, text, text_start);
    }
    // The position past a stream's last byte is what closes an open token there. Inside the
    // branch, so an interior leaf neither closes nor asserts on a token its neighbour will finish.
    if last {
        s = step(s, cs[W], 0, 0, 0, true, table, w, text, text_start);
        // The run after the last operator has nothing to close it, so its hint is held here.
        assert(s.hint == H_NONE, "a run after the stream's last operator draws nothing");
    }

    assert(s.cursor == text_len, "leaf draws text the witness does not carry");
    LeafText { state_out: leave(s), font_out: s.font, text_len, unmapped: s.unmapped }
}

/// Read one page's content stream for its figures, as one leaf. The shape `tests` pin the drawn
/// text through; a page proves as a chain of `show_figures_leaf`.
pub fn show_figures(
    content: BoundedVec<u8, CONTENT_MAX_LEN>,
    table: FontTable,
    w: PageWitness,
) -> PageText {
    let clen = content.len();
    assert(clen <= CONTENT_MAX_LEN, "content stream longer than CONTENT_MAX_LEN");
    let raw = content.storage();
    let mut window: [u8; CONTENT_MAX_LEN + LEAF_BACK + LEAF_FWD] =
        [0; CONTENT_MAX_LEN + LEAF_BACK + LEAF_FWD];
    for i in 0..CONTENT_MAX_LEN {
        window[LEAF_BACK + i] = raw[i];
    }
    let mut hints: LeafHints<CONTENT_MAX_LEN> = LeafHints {
        run_hints: [H_NONE; CONTENT_MAX_LEN / 2 + 1],
        font_hints: [0; CONTENT_MAX_LEN / 2 + 1],
        glyph_hints: [0; CONTENT_MAX_LEN],
    };
    for i in 0..MAX_RUNS {
        hints.run_hints[i] = w.run_hints[i];
        hints.font_hints[i] = w.font_hints[i];
    }
    for i in 0..MAX_CODES {
        hints.glyph_hints[i] = w.glyph_hints[i];
    }
    let mut start = SCAN_START;
    start.hint = w.run_hints[0];
    let drawn = show_figures_leaf::<CONTENT_MAX_LEN, TEXT_MAX_LEN>(
        window,
        clen,
        true,
        start,
        MAX_FONTS,
        table,
        w.text.storage(),
        0,
        w.text.len(),
        hints,
    );
    PageText { text: w.text, unmapped: drawn.unmapped }
}

/// One byte of the stream. `prev` is the byte before it and `n1`, `n2` the two after; `end` says
/// the position is past the stream's last byte.
///
/// Three phases, disjoint by the state the byte arrives in: the token it may close, the token it
/// may open, and the string byte it may draw. A byte that closes a scalar is read again under the
/// container the close leaves it in, which is why the open phase is indexed by `qx` rather than by
/// the state the byte arrived in.
fn step<let W: u32, let T: u32>(
    mut s: Fig,
    prev: u8,
    c: u8,
    n1: u8,
    n2: u8,
    end: bool,
    table: FontTable,
    w: LeafHints<W>,
    ts: [u8; T],
    text_start: u32,
) -> Fig {
    let cls = tokens::class_of(c, n1, end);
    let digit = tokens::is_digit_class(cls);
    let q = s.q;

    // ------------------------------------------------------------------------- scalar tokens
    let scal = tokens::scal_of(q, cls);
    let is_name = q == tokens::Q_NAME;
    let is_num = q == tokens::Q_NUM;

    if scal == tokens::SC_KEEP {
        if is_num {
            s = take_digit(s, c, cls, digit);
        } else {
            let cap = if is_name { NAME_MAX_LEN } else { OP_MAX_LEN };
            s.acc = if s.acc_len < cap { s.acc * 256 + c as Field } else { s.acc };
            s.acc_len += 1;
        }
    }
    let closing = scal == tokens::SC_CLOSE;
    let mut image = false;
    if closing {
        if is_name {
            s.last_name = name_of(s.acc, s.acc_len);
            s.last_tok = T_OTHER;
            s.ops_move = OPS_OTHER;
            s.ret = M_OUT;
        } else if is_num {
            s = close_number(s);
        } else {
            let (next, opened) = close_operator(s, table, w);
            s = next;
            image = opened;
        }
    }

    // An operator that opened an inline image leaves no container, so its closing byte opens
    // nothing; a number returns to whatever held it, and a name and an operator to the outside.
    let after = if is_num { s.ret as u32 } else { tokens::Q_OUT };
    let qx = if closing {
        if image {
            tokens::Q_NONE
        } else {
            after
        }
    } else {
        q
    };
    let row = tokens::row_of(qx, cls);

    // ---------------------------------------------------------------------------- containers
    let open = row.open;
    let o_lit = open == tokens::O_LIT;
    let o_hex = open == tokens::O_HEX;
    let o_num = open == tokens::O_NUM;
    if o_lit | o_hex | o_num {
        s.ret = qx as u8;
    }
    if o_lit | o_hex {
        // A literal opens one deep; a hex string counts no parentheses.
        s.lit_depth = o_lit as u32;
        s.oct = 0;
        s.oct_n = 0;
        s.hex_hi = 0;
        s.hex_have = false;
        // A run starts exactly where a string opened. A dictionary's strings are never drawn, which
        // is what keeps `<</MCID 0>>` from painting its own contents onto the page. A run `'` or
        // `"` will draw opens a line first.
        s.drawing = (s.hint != H_NONE) & (s.ret != M_DICT);
        if s.drawing {
            if s.hint == H_QUOTE {
                s.pen_x = s.line_x;
                s.sep = true;
            }
            s.run_nonempty = false;
            s.run_width = 0;
            s.code_have = false;
            s.code_hi = 0;
        }
    }
    if o_num {
        s.num_neg = cls == tokens::C_MINUS;
        s.num_int = 0;
        s.num_dot = false;
        s.num_frac = 0;
        s.num_fdigits = 0;
        s = take_digit(s, c, cls, digit);
    }
    if open == tokens::O_DINC {
        s.dict_depth += 1;
    }
    if open == tokens::O_DSET {
        s.dict_depth = 1;
    }
    if open == tokens::O_DDEC {
        s.dict_depth -= 1;
    }
    if open == tokens::O_NAME {
        s.acc = 0;
        s.acc_len = 0;
    }
    if open == tokens::O_OP {
        s.acc = c as Field;
        s.acc_len = 1;
    }
    if open == tokens::O_ACLS {
        s.last_tok = T_ARR;
        s.shown += 1;
        s.ops_move = OPS_OTHER;
    }

    // --------------------------------------------------------------------- strings and images
    let act = row.str_act;
    // A digit's value, and a hex letter's. The one thing the class does not carry.
    let v = HEX_VAL[c as u32] as u32;

    let lit_open = act == tokens::S_LIT_OPEN;
    let lit_close = act == tokens::S_LIT_CLOSE;
    if lit_open {
        s.lit_depth += 1;
    }
    if lit_close {
        s.lit_depth -= 1;
    }
    let popped = lit_close & (s.lit_depth == 0);

    // An octal escape runs to three digits or to the first byte that is not one, and the one-byte
    // lookahead is what put that in the class rather than in a second read of the byte.
    let oct_last = act == tokens::S_OCT_LAST;
    if act == tokens::S_ESC_BEGIN {
        s.oct = 0;
        s.oct_n = 0;
    } else if oct_last | (act == tokens::S_OCT_MORE) {
        s.oct = s.oct * 8 + v;
        s.oct_n += 1;
    }
    assert(!oct_last | (s.oct < 256), "octal escape is wider than a byte");

    let hex_pair = act == tokens::S_HEX_PAIR;
    let hex_pad = act == tokens::S_HEX_ENDPAD;
    let paired = (s.hex_hi * 16 + v) as u8;
    let padded = (s.hex_hi * 16) as u8;
    if act == tokens::S_HEX_HOLD {
        s.hex_hi = v;
        s.hex_have = true;
    }
    if hex_pair {
        s.hex_have = false;
    }

    let esc_byte = act == tokens::S_ESC_BYTE;
    let byte: u8 = if esc_byte {
        ESCAPE[c as u32]
    } else if oct_last {
        s.oct as u8
    } else if hex_pair {
        paired
    } else if hex_pad {
        padded
    } else {
        c
    };
    let have = (act == tokens::S_LIT_BYTE)
        | lit_open
        | (lit_close & !popped)
        | esc_byte
        | oct_last
        | hex_pair
        | hex_pad;
    let closes = popped | (act == tokens::S_HEX_END) | hex_pad | (act == tokens::S_STR_END);

    // `ID` and `EI` standing alone, so image samples spelling one do not end the scan early.
    let image_word = act == tokens::S_IMG_HIT;
    let alone = SPACE[prev as u32] & (SPACE[n2 as u32] | (n2 == 0));

    let mut qn = tokens::resolve(row.next, s.ret, s.lit_depth, s.dict_depth);
    if image_word & !alone {
        qn = q;
    }
    if image {
        qn = tokens::Q_IMG_ID;
    }
    s.q = qn;

    // Drawn before the run closes, so the padded nibble a hex string ends on is drawn too.
    if have & s.drawing {
        let (hi, held, code, complete) = take_code(s.font_width, s.code_hi, s.code_have, byte);
        s.code_hi = hi;
        s.code_have = held;
        if complete {
            s = draw_code(s, table, w, ts, text_start, code);
        }
    }

    if closes {
        // The pen advances by every glyph the run held, mapped or not.
        if s.drawing {
            s.pen_x += s.run_width * em_of(s);
            s.drawn_to = s.pen_x;
        }
        s.drawing = false;
        if s.ret == M_OUT {
            s.last_tok = T_STR;
            s.shown += 1;
            s.ops_move = OPS_OTHER;
        }
    }

    // The push sites are reached under disjoint arrival states and the operator that clears the
    // stack under a state that excludes them, so this stands for all of them.
    if s.ops_move != OPS_HOLD {
        let shift = s.ops_move != OPS_CLEAR;
        for i in 0..OPS - 1 {
            let j = OPS - 1 - i;
            s.mag[j] = if shift { s.mag[j - 1] } else { 0 };
            s.neg[j] = if shift { s.neg[j - 1] } else { false };
        }
        let num = s.ops_move == OPS_NUM;
        s.mag[0] = if num { s.ops_mag } else { 0 };
        s.neg[0] = if num { s.ops_neg } else { false };
        s.ops_move = OPS_HOLD;
    }
    s
}

/// One em in the pen's unit, `size * scale`.
fn em_of(s: Fig) -> Field {
    s.size_fx as Field * s.scale_fx as Field
}

/// Draw one glyph: the word gap its run opens with, then its bytes, and its advance.
fn draw_code<let W: u32, let T: u32>(
    mut s: Fig,
    table: FontTable,
    w: LeafHints<W>,
    ts: [u8; T],
    text_start: u32,
    code: u32,
) -> Fig {
    assert(s.code_idx < W, "leaf draws more glyphs than its window");
    let slot = w.glyph_hints[if s.code_idx < W { s.code_idx } else { 0 }];
    s.code_idx += 1;

    let g = decode(table, s.font, code, slot);
    s.run_width += g.adv as Field;
    if g.out_len == 0 {
        s.unmapped += 1;
    } else {
        if !s.run_nonempty {
            // Taken either way round. A run starting BEHIND the pen was positioned, not continued:
            // the next cell of a table row, drawn left of where the last one ended.
            let gap = word_gap(s.pen_x - s.drawn_to, em_of(s) * SPACE_GAP);
            let owed = s.sep | (s.line_y != s.drawn_y) | gap;
            let at = text_start + s.cursor;
            let before = ts[if at > 0 { at - 1 } else { 0 }];
            // Nothing drawn before is a zero: the start of the page, or of its halo.
            let last = if at > 0 { before } else { 0 };
            if owed & (last != 0) & (last != 32) & !splits_a_figure(last, g.out[0]) {
                s.cursor = put_at(ts, text_start, s.cursor, 32);
            }
            s.sep = false;
            s.drawn_y = s.line_y;
            s.run_nonempty = true;
        }
        s.cursor = put_at(ts, text_start, s.cursor, g.out[0]);
        if g.out_len > 1 {
            s.cursor = put_at(ts, text_start, s.cursor, g.out[1]);
        }
        if g.out_len > 2 {
            s.cursor = put_at(ts, text_start, s.cursor, g.out[2]);
        }
    }
    s
}

/// Check the witness carries `b` at `cursor`, and return the cursor after it.
fn put_at<let T: u32>(ts: [u8; T], text_start: u32, cursor: u32, b: u8) -> u32 {
    let at = text_start + cursor;
    assert(at < T, "leaf draws more text than the window holds");
    assert(ts[if at < T { at } else { 0 }] == b, "text is not what the show operators draw");
    cursor + 1
}

/// One byte of a number: the point, a decimal, or an integer digit that stops counting past
/// `NUM_INT_MAX`.
fn take_digit(mut s: Fig, c: u8, cls: u32, digit: bool) -> Fig {
    if cls == tokens::C_DOT {
        s.num_dot = true;
    } else if digit {
        let v = HEX_VAL[c as u32] as u32;
        if s.num_dot {
            if s.num_fdigits < 3 {
                s.num_frac = s.num_frac * 10 + v;
                s.num_fdigits += 1;
            }
        } else if s.num_int <= NUM_INT_MAX {
            s.num_int = s.num_int * 10 + v;
        }
    }
    s
}

/// Close a number: an operand where it stands alone, a kern where it sits inside a drawn array.
/// A kern moves the pen by its integer part; whether that reads as a space is `draw_code`'s.
fn close_number(mut s: Fig) -> Fig {
    let scaled = if s.num_fdigits == 0 {
        0
    } else if s.num_fdigits == 1 {
        s.num_frac * 100
    } else if s.num_fdigits == 2 {
        s.num_frac * 10
    } else {
        s.num_frac
    };
    if s.ret == M_OUT {
        s.last_tok = T_OTHER;
        s.ops_move = OPS_NUM;
        s.ops_mag = s.num_int * 1000 + scaled;
        s.ops_neg = s.num_neg;
    } else if (s.ret == M_ARR) & (s.hint != H_NONE) {
        let k = s.num_int as Field * em_of(s);
        s.pen_x = if s.num_neg { s.pen_x + k } else { s.pen_x - k };
    }
    s
}

/// Close an operator token and apply it, and say whether it opened an inline image. `Tf` selects,
/// the positioning operators move the pen; the show operators are recomputed against the run's
/// hint, which is what makes the hint forced rather than chosen.
fn close_operator<let W: u32>(mut s: Fig, table: FontTable, w: LeafHints<W>) -> (Fig, bool) {
    let op = if s.acc_len <= OP_MAX_LEN {
        s.acc
    } else {
        OP_OVERLONG + s.acc_len as Field
    };
    let is_tj = (op == OP_TJ_LOWER) | (op == OP_TJ_UPPER);
    let is_q = (op == OP_QUOTE) | (op == OP_DQUOTE);
    let shape = if op == OP_TJ_UPPER {
        s.last_tok == T_ARR
    } else {
        s.last_tok == T_STR
    };
    let draws = (is_tj | is_q) & shape & (s.shown == 1);
    let want = if draws {
        if is_tj {
            H_TJ
        } else {
            H_QUOTE
        }
    } else {
        H_NONE
    };
    assert(s.hint == want, "run hint is not the show operator that closes it");

    let runs = W / 2 + 1;
    let hit = find_font(
        table,
        s.last_name,
        w.font_hints[if s.run_idx < runs { s.run_idx } else { 0 }],
        op == OP_TF,
    );

    // The last two operands in the pen's unit, twice over. `Tm` names a position on the page, so it
    // takes them as they are written; `Td` displaces in text space, so it takes them through the
    // matrix scale.
    let op0 = signed(s.mag[0], s.neg[0]);
    let op1 = signed(s.mag[1], s.neg[1]);
    let scale = s.scale_fx as Field;
    let px = op1 * TEXT_UNIT;
    let py = op0 * TEXT_UNIT;
    let sx = op1 * NUM_SCALE * scale;
    let sy = op0 * NUM_SCALE * scale;

    if op == OP_TF {
        if hit.found {
            s.font = hit.slot;
            s.font_width = hit.width;
        }
        s.size_fx = s.mag[0];
    } else if op == OP_BT {
        s.scale_fx = 1000;
        s.line_x = 0;
        s.line_y = 0;
        s.pen_x = 0;
    } else if op == OP_TM {
        let a = s.mag[5];
        s.scale_fx = if a == 0 { 1000 } else { a };
        s.line_x = px;
        s.line_y = py;
        s.pen_x = px;
    } else if (op == OP_TD_LOWER) | (op == OP_TD_UPPER) {
        s.line_x += sx;
        s.line_y += sy;
        s.pen_x = s.line_x;
    } else if (op == OP_TSTAR) | (is_q & (s.hint == H_NONE)) {
        // A line opens whether or not it had a string to draw; one that drew opened it where its
        // run began.
        s.pen_x = s.line_x;
        s.sep = true;
    }

    s.ops_move = OPS_CLEAR;
    s.last_name = 0;
    s.last_tok = T_NONE;
    s.shown = 0;
    s.run_idx += 1;
    assert(s.run_idx < runs, "leaf closes more operators than its window can");
    s.hint = w.run_hints[if s.run_idx < runs { s.run_idx } else { 0 }];
    s.ret = M_OUT;
    (s, op == OP_BI)
}

/// `M_LIT` is named so a reader of `ScanState`'s `mode` can find where the modes are declared.
#[test]
fn the_literal_mode_is_the_one_the_state_carries() {
    assert_eq(tokens::mode_of(tokens::Q_LIT), M_LIT);
}

#[test]
fn the_operand_stack_packs_and_unpacks() {
    let mag = [7, 0, 1_000_009_999, 3, 0xffffffff, 12];
    let neg = [true, false, true, false, true, false];
    let (m, n) = unpack_ops(pack_ops(mag, neg));
    assert_eq(m, mag);
    assert_eq(n, neg);
}
