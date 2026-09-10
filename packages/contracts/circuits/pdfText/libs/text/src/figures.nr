//! A second reading of a content stream, for the figures and the account and nothing else, as a
//! chain of leaves over fixed windows of the stream.
//!
//! `scan::show_text` reads a page with a pen: every glyph advance, every `Td`, `Tm` and kern moves
//! it, and the gap between where it stopped and where the next run starts is what becomes a space
//! or a line. The pen is most of what a content byte costs (`crate::CONTENT_MAX_LEN`), and the
//! classifier does not need what it buys. A currency figure is digits, separators and a mark; a UK
//! account is eight digits beside a label. Neither needs to know where on the page it was drawn.
//! This reading keeps the tokeniser, `Tf`, the glyph decode and the show operators, and has no pen.
//! Numbers are still tokenised, because they have to be skipped, but their value is read in one
//! place: a kern inside a `TJ` array.
//!
//! # Word separation without a pen
//!
//! A space goes before the first glyph drawn after the pen was moved: after a positioning operator
//! (`Td`, `TD`, `Tm`, `T*`, `BT`, and `'` and `"`, which move before they draw), and after a kern
//! wider than `KERN_SPACE` inside a `TJ` array. That keeps a label beside its value,
//! `(Account number) Tj ... (93950476) Tj`, and keeps the cells of a table row apart when each is
//! placed by its own move. A show operator that follows another with no move between continues the
//! word, as the pen would read it: `(Total) Tj (due) Tj` is "Totaldue". Two spaces never run
//! together, none goes before the first glyph on the page, and none goes inside a figure a
//! producer split across two strings (`splits_a_figure`). There are no newlines: the classifier
//! reads a label across a space and a line break alike.
//!
//! A kern narrower than `KERN_SPACE` is letter spacing and draws nothing, so `[(W)-80(e)-20(l)]TJ`
//! is "Wel" and `[(Total)-400(due)]TJ` is "Total due".
//!
//! # What this cannot read
//!
//! A producer that draws one glyph per show operator positions each glyph with its own `Td`, and
//! without the pen every glyph is a word: "£1,350.65" arrives as "£ 1,3 5 0.6 5" and finds no
//! figure. Xero writes invoices that way, and so does about one corpus invoice in ten; the count is
//! in `crate::CONTENT_MAX_LEN`'s cost section. The pen reads those pages and this does not.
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
//! What a halo buys here is small and bounded: one byte behind, for `alone`'s test that `ID` and
//! `EI` stand on their own, and two ahead, for the tokeniser's lookahead. The drawn text crosses
//! the same cut as a stream of its own, with the classifier's halos over it; the leaf lays its text
//! into a body leaf's window and the bin publishes the body leaf's four edge commitments over it.

use crate::font::{decode, find_font, FontTable, MAX_FONTS};
use crate::scan::{
    alone, DIGIT, H_NONE, H_QUOTE, H_TJ, hex_byte, literal_byte, M_ARR, M_DICT, M_HEX, M_IMG_EI,
    M_IMG_ID, M_LIT, M_NAME, M_NUM, M_OP, M_OUT, M_SKIP_DICT, M_SKIP_OUT, name_of, NAME_BYTE,
    NUM_BYTE, OP_BI, OP_BT, OP_BYTE, OP_DQUOTE, OP_MAX_LEN, OP_OVERLONG, OP_QUOTE, OP_START,
    OP_TD_LOWER, OP_TD_UPPER, OP_TF, OP_TJ_LOWER, OP_TJ_UPPER, OP_TM, OP_TSTAR, op_cap, PageText,
    PageWitness, splits_a_figure, StringToken, T_ARR, T_NONE, T_OTHER, T_STR, take_code,
};
use crate::{CONTENT_MAX_LEN, MAX_CODES, MAX_RUNS, TEXT_MAX_LEN};

/// A kern whose integer part is below minus this, in thousandths of an em, is a word gap. The
/// reference's `SPACE_GAP`, in the unit a `TJ` kern is written in. The corpus writes word gaps at
/// -250 to -333 and letter spacing at 0 to -100; every threshold from 100 to 300 reads it the same.
pub global KERN_SPACE: u32 = 200;

/// Content bytes one leaf owns: whole 31-byte packs, so the content chain closes. Measured at
/// 248, 496, 744 and 992 (`crate::CONTENT_MAX_LEN`); thirty-two packs is the widest leaf under
/// the 1.8M browser wall with the sweeps sized to the text it draws.
pub global WINDOW_BYTES: u32 = 992;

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
    /// The number being tokenised: its sign, and its integer part saturated just past
    /// `KERN_SPACE`, which is all a kern comparison reads.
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
    /// A word gap is owed before the next glyph.
    pub sep: bool,
    pub code_hi: u32,
    pub code_have: bool,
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

/// The scan's whole state. One value in, one value out, per byte.
struct Fig {
    c: ScanState,
    /// Slot in the font table, or `MAX_FONTS` before any `Tf`, which reads as WinAnsi throughout.
    font: u32,
    font_width: u32,
    run_idx: u32,
    code_idx: u32,
    cursor: u32,
    unmapped: u32,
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
    let mut s = Fig {
        c: state_in,
        font: font_in,
        font_width: if live { table.fonts[if live { font_in } else { 0 }].width } else { 1 },
        run_idx: 0,
        code_idx: 0,
        cursor: 0,
        unmapped: 0,
    };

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
        assert(s.c.hint == H_NONE, "a run after the stream's last operator draws nothing");
    }

    assert(s.cursor == text_len, "leaf draws text the witness does not carry");
    LeafText { state_out: s.c, font_out: s.font, text_len, unmapped: s.unmapped }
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
    let ci = c as u32;
    // Every branch below keys off the mode the byte ARRIVED in, so a token this byte opens is not
    // also read as a byte of itself.
    let m0 = s.c.mode;

    if m0 == M_SKIP_DICT {
        s.c.mode = M_DICT;
    } else if m0 == M_SKIP_OUT {
        s.c.mode = M_OUT;
    }

    // ---------------------------------------------------------------------- scalar tokens
    let in_scalar = (m0 == M_NAME) | (m0 == M_NUM) | (m0 == M_OP);
    let keeps = (((m0 == M_NAME) & NAME_BYTE[ci])
        | ((m0 == M_NUM) & NUM_BYTE[ci])
        | ((m0 == M_OP) & OP_BYTE[ci]))
        & !end;
    let closing = in_scalar & !keeps;

    if in_scalar & keeps {
        if m0 == M_NUM {
            s = take_digit(s, c);
        } else {
            s.c.acc = if s.c.acc_len < op_cap(m0) {
                s.c.acc * 256 + c as Field
            } else {
                s.c.acc
            };
            s.c.acc_len += 1;
        }
    }
    if closing {
        if m0 == M_NAME {
            s.c.last_name = name_of(s.c.acc, s.c.acc_len);
            s.c.last_tok = T_OTHER;
            s.c.mode = M_OUT;
            s.c.ret = M_OUT;
        } else if m0 == M_NUM {
            s = close_number(s);
        } else {
            s = close_operator(s, table, w);
        }
    }

    // ---------------------------------------------------------------------- containers
    let cmode = s.c.mode;
    let container = (closing | (m0 == M_OUT) | (m0 == M_ARR) | (m0 == M_DICT))
        & ((cmode == M_OUT) | (cmode == M_ARR) | (cmode == M_DICT));

    if container {
        let dict_open = (c == 60) & (n1 == 60);
        let dict_close = (c == 62) & (n1 == 62);

        if cmode == M_DICT {
            if dict_open {
                s.c.dict_depth += 1;
                s.c.mode = M_SKIP_DICT;
            } else if dict_close {
                s.c.dict_depth -= 1;
                s.c.mode = if s.c.dict_depth == 0 {
                    M_SKIP_OUT
                } else {
                    M_SKIP_DICT
                };
            } else if c == 40 {
                s = open_literal(s, M_DICT);
            } else if c == 60 {
                s = open_hex(s, M_DICT);
            }
        } else {
            // `M_OUT` and `M_ARR` share every shape but the four only the outer one opens.
            let out = cmode == M_OUT;
            if c == 40 {
                s = open_literal(s, cmode);
            } else if out & dict_open {
                s.c.dict_depth = 1;
                s.c.mode = M_SKIP_DICT;
            } else if c == 60 {
                s = open_hex(s, cmode);
            } else if NUM_BYTE[ci] {
                s.c.mode = M_NUM;
                s.c.ret = cmode;
                s.c.num_neg = c == 45;
                s.c.num_int = 0;
                s.c.num_dot = false;
                s = take_digit(s, c);
            } else if out & (c == 91) {
                s.c.mode = M_ARR;
            } else if out & (c == 47) {
                s.c.mode = M_NAME;
                s.c.acc = 0;
                s.c.acc_len = 0;
            } else if out & OP_START[ci] {
                s.c.mode = M_OP;
                s.c.acc = c as Field;
                s.c.acc_len = 1;
            } else if !out & (c == 93) {
                s.c.mode = M_OUT;
                s.c.last_tok = T_ARR;
                s.c.shown += 1;
            }
        }

        // A run starts exactly where the block above opened a string.
        if (s.c.mode == M_LIT) | (s.c.mode == M_HEX) {
            s = open_run(s);
        }
    }

    // ---------------------------------------------------------------------- strings and images
    let mut byte: u8 = 0;
    let mut have = false;
    let mut closes = false;

    if m0 == M_LIT {
        let (st, b, h, cl) = literal_byte(string_of(s.c), c, n1);
        s.c = with_string(s.c, st);
        byte = b;
        have = h & !end;
        closes = cl | end;
    } else if m0 == M_HEX {
        let (st, b, h, cl) = hex_byte(string_of(s.c), c);
        s.c = with_string(s.c, st);
        byte = b;
        have = h & !end;
        closes = cl | end;
    } else if m0 == M_IMG_ID {
        // `ID` standing alone, so image samples spelling one do not end the scan early.
        if alone(prev, c, n1, n2, 73, 68) {
            s.c.mode = M_IMG_EI;
        }
    } else if m0 == M_IMG_EI {
        if alone(prev, c, n1, n2, 69, 73) {
            s.c.mode = M_SKIP_OUT;
        }
    }

    // Drawn before the run closes, so the padded nibble a hex string ends on is drawn too.
    if have & s.c.drawing {
        let (hi, held, code, complete) = take_code(s.font_width, s.c.code_hi, s.c.code_have, byte);
        s.c.code_hi = hi;
        s.c.code_have = held;
        if complete {
            s = draw_code(s, table, w, ts, text_start, code);
        }
    }

    if closes {
        s = close_run(s);
    }
    s
}

fn string_of(c: ScanState) -> StringToken {
    StringToken {
        lit_depth: c.lit_depth,
        esc: c.esc,
        oct: c.oct,
        oct_n: c.oct_n,
        hex_hi: c.hex_hi,
        hex_have: c.hex_have,
    }
}

fn with_string(mut c: ScanState, st: StringToken) -> ScanState {
    c.lit_depth = st.lit_depth;
    c.esc = st.esc;
    c.oct = st.oct;
    c.oct_n = st.oct_n;
    c.hex_hi = st.hex_hi;
    c.hex_have = st.hex_have;
    c
}

fn open_literal(mut s: Fig, ret: u8) -> Fig {
    s.c.mode = M_LIT;
    s.c.ret = ret;
    s.c = with_string(s.c, StringToken::literal());
    s
}

fn open_hex(mut s: Fig, ret: u8) -> Fig {
    s.c.mode = M_HEX;
    s.c.ret = ret;
    s.c = with_string(s.c, StringToken::hex());
    s
}

/// Start a drawn run. A dictionary's strings are never drawn, which is what keeps `<</MCID 0>>`
/// from painting its own contents onto the page. A run `'` or `"` will draw opens a line, so the
/// gap is owed before its first glyph rather than after it.
fn open_run(mut s: Fig) -> Fig {
    s.c.drawing = (s.c.hint != H_NONE) & (s.c.ret != M_DICT);
    if s.c.drawing {
        s.c.sep = s.c.sep | (s.c.hint == H_QUOTE);
        s.c.code_have = false;
        s.c.code_hi = 0;
    }
    s
}

fn close_run(mut s: Fig) -> Fig {
    s.c.drawing = false;
    if s.c.ret == M_OUT {
        s.c.last_tok = T_STR;
        s.c.shown += 1;
    }
    s.c.mode = s.c.ret;
    s
}

/// Draw one glyph: the word gap it is owed, then its bytes.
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
    if g.out_len == 0 {
        s.unmapped += 1;
    } else {
        if s.c.sep {
            let at = text_start + s.cursor;
            let before = ts[if at > 0 { at - 1 } else { 0 }];
            // Nothing drawn before is a zero: the start of the page, or of its halo.
            let last = if at > 0 { before } else { 0 };
            if (last != 0) & (last != 32) & !splits_a_figure(last, g.out[0]) {
                s.cursor = put_at(ts, text_start, s.cursor, 32);
            }
            s.c.sep = false;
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

/// One byte of a number. Only the sign and the integer part are kept, and the integer part stops
/// growing once it is past `KERN_SPACE`, so no width of digits can overflow it.
fn take_digit(mut s: Fig, c: u8) -> Fig {
    if c == 46 {
        s.c.num_dot = true;
    } else if DIGIT[c as u32] & !s.c.num_dot & (s.c.num_int <= KERN_SPACE) {
        s.c.num_int = s.c.num_int * 10 + (c as u32 - 48);
    }
    s
}

/// Close a number. A wide negative one owes a word gap. Only a kern between two strings of a drawn
/// array can reach a glyph before an operator does, and a show operator's own operands are behind
/// it, so the number's context is not tested.
fn close_number(mut s: Fig) -> Fig {
    if s.c.num_neg & (s.c.num_int > KERN_SPACE) {
        s.c.sep = true;
    }
    s.c.mode = s.c.ret;
    s
}

/// Close an operator token and apply it. `Tf` selects, `BI` opens an image, a positioning operator
/// owes a gap; the show operators are recomputed against the run's hint, which is what makes the
/// hint forced rather than chosen.
fn close_operator<let W: u32>(mut s: Fig, table: FontTable, w: LeafHints<W>) -> Fig {
    let op = if s.c.acc_len <= OP_MAX_LEN {
        s.c.acc
    } else {
        OP_OVERLONG + s.c.acc_len as Field
    };
    let is_tj = (op == OP_TJ_LOWER) | (op == OP_TJ_UPPER);
    let is_q = (op == OP_QUOTE) | (op == OP_DQUOTE);
    let shape = if op == OP_TJ_UPPER {
        s.c.last_tok == T_ARR
    } else {
        s.c.last_tok == T_STR
    };
    let draws = (is_tj | is_q) & shape & (s.c.shown == 1);
    let want = if draws {
        if is_tj {
            H_TJ
        } else {
            H_QUOTE
        }
    } else {
        H_NONE
    };
    assert(s.c.hint == want, "run hint is not the show operator that closes it");

    let runs = W / 2 + 1;
    let hit = find_font(
        table,
        s.c.last_name,
        w.font_hints[if s.run_idx < runs { s.run_idx } else { 0 }],
        op == OP_TF,
    );
    if op == OP_TF {
        if hit.found {
            s.font = hit.slot;
            s.font_width = hit.width;
        }
    } else if op == OP_BI {
        s.c.mode = M_IMG_ID;
    }

    // `'` and `"` open a line whether or not they had a string to draw; one that drew owed its gap
    // at `open_run`.
    let moves = (op == OP_TD_LOWER)
        | (op == OP_TD_UPPER)
        | (op == OP_TM)
        | (op == OP_TSTAR)
        | (op == OP_BT)
        | (is_q & (s.c.hint == H_NONE));
    s.c.sep = s.c.sep | moves;
    s.c.last_name = 0;
    s.c.last_tok = T_NONE;
    s.c.shown = 0;
    s.run_idx += 1;
    assert(s.run_idx < runs, "leaf closes more operators than its window can");
    s.c.hint = w.run_hints[if s.run_idx < runs { s.run_idx } else { 0 }];
    if s.c.mode != M_IMG_ID {
        s.c.mode = M_OUT;
    }
    s.c.ret = M_OUT;
    s
}
